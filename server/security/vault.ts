import crypto from 'node:crypto';

export const MIN_MASTER_KEY_LENGTH = 32;

export const MASTER_KEY_MISSING_ERROR =
  'ENCRYPTION_SECRET atau CARMEN_MASTER_KEY belum diatur. Atur minimal 32 karakter di Secrets sebelum menyimpan key.';

export const MASTER_KEY_TOO_SHORT_ERROR =
  'ENCRYPTION_SECRET atau CARMEN_MASTER_KEY terlalu pendek (minimal 32 karakter).';

const VAULT_V2_PREFIX = 'v2:';
const VAULT_V3_PREFIX = 'v3:';
const VAULT_SCRYPT_SALT = 'carmen-secret-vault-scrypt-v2';

interface DerivedVaultKey {
  raw: string;
  kid: string;
  scryptKey: Buffer;
  legacyShaKey: Buffer;
}

const derivedVaultKeyCache = new Map<string, DerivedVaultKey>();

function deriveVaultKeyMaterial(raw: string): DerivedVaultKey {
  const cached = derivedVaultKeyCache.get(raw);
  if (cached) return cached;
  const scryptKey = crypto.scryptSync(raw, VAULT_SCRYPT_SALT, 32, { N: 16384, r: 8, p: 1 });
  const legacyShaKey = crypto.createHash('sha256').update(raw, 'utf8').digest();
  const kid = crypto.createHash('sha256').update(scryptKey).digest('hex').slice(0, 8);
  const entry: DerivedVaultKey = { raw, kid, scryptKey, legacyShaKey };
  if (derivedVaultKeyCache.size > 16) derivedVaultKeyCache.clear();
  derivedVaultKeyCache.set(raw, entry);
  return entry;
}

function readEncryptionSecretRaw(): string | undefined {
  const enc = process.env.ENCRYPTION_SECRET?.trim();
  if (enc) return enc;
  const master = process.env.CARMEN_MASTER_KEY?.trim();
  return master || undefined;
}

function readPreviousEncryptionSecretsRaw(): string[] {
  const combined = [
    process.env.ENCRYPTION_SECRET_PREVIOUS || '',
    process.env.CARMEN_MASTER_KEY_PREVIOUS || '',
  ]
    .filter(Boolean)
    .join(',');
  if (!combined.trim()) return [];
  return Array.from(
    new Set(
      combined
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length >= MIN_MASTER_KEY_LENGTH)
    )
  );
}

export function getMasterKeyConfigurationError(): string | null {
  const raw = readEncryptionSecretRaw();
  if (!raw) return MASTER_KEY_MISSING_ERROR;
  if (raw.length < MIN_MASTER_KEY_LENGTH) return MASTER_KEY_TOO_SHORT_ERROR;
  return null;
}

export function isMasterKeyConfigured(): boolean {
  return getMasterKeyConfigurationError() === null;
}

function getValidatedSecretRaw(): string {
  const raw = readEncryptionSecretRaw();
  if (!raw) {
    throw new Error(MASTER_KEY_MISSING_ERROR);
  }
  if (raw.length < MIN_MASTER_KEY_LENGTH) {
    throw new Error(MASTER_KEY_TOO_SHORT_ERROR);
  }
  return raw;
}

function getAllVaultKeyMaterials(): DerivedVaultKey[] {
  const current = deriveVaultKeyMaterial(getValidatedSecretRaw());
  const all: DerivedVaultKey[] = [current];
  for (const prevRaw of readPreviousEncryptionSecretsRaw()) {
    if (prevRaw === current.raw) continue;
    all.push(deriveVaultKeyMaterial(prevRaw));
  }
  return all;
}

export function getCurrentVaultKeyId(): string {
  return deriveVaultKeyMaterial(getValidatedSecretRaw()).kid;
}

function decryptWithKey(raw: Buffer, key: Buffer): string {
  if (raw.length < 28) {
    throw new Error('Encrypted payload is corrupted');
  }
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/**
 * Encrypts sensitive strings (API keys, env secrets, custom headers) with AES-256-GCM.
 * Stored format: "v3:<kid>:" + base64(iv[12] + authTag[16] + ciphertext) using scrypt-derived key.
 */
export function encryptSecret(plaintext: string): string {
  const mat = deriveVaultKeyMaterial(getValidatedSecretRaw());
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', mat.scryptKey, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VAULT_V3_PREFIX}${mat.kid}:${Buffer.concat([iv, tag, encrypted]).toString('base64')}`;
}

export function decryptSecret(payload: string): string {
  const materials = getAllVaultKeyMaterials();

  if (payload.startsWith(VAULT_V3_PREFIX)) {
    const rest = payload.slice(VAULT_V3_PREFIX.length);
    const sep = rest.indexOf(':');
    if (sep <= 0) {
      throw new Error('Encrypted v3 payload missing key id');
    }
    const kid = rest.slice(0, sep);
    const raw = Buffer.from(rest.slice(sep + 1), 'base64');
    // Prioritize matching key id first, then fallback across configured rotation keys
    const ordered = [...materials.filter((m) => m.kid === kid), ...materials.filter((m) => m.kid !== kid)];
    let lastErr: unknown;
    for (const mat of ordered) {
      try {
        return decryptWithKey(raw, mat.scryptKey);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Failed to decrypt v3 payload');
  }

  if (payload.startsWith(VAULT_V2_PREFIX)) {
    const raw = Buffer.from(payload.slice(VAULT_V2_PREFIX.length), 'base64');
    let lastErr: unknown;
    for (const mat of materials) {
      try {
        return decryptWithKey(raw, mat.scryptKey);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('Failed to decrypt v2 payload');
  }

  const raw = Buffer.from(payload, 'base64');
  let lastErr: unknown;
  for (const mat of materials) {
    try {
      return decryptWithKey(raw, mat.scryptKey);
    } catch {
      try {
        return decryptWithKey(raw, mat.legacyShaKey);
      } catch (err) {
        lastErr = err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed to decrypt legacy payload');
}

export function maskSecretLast4(secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length <= 4) return '****';
  return trimmed.slice(-4);
}

const PASSWORD_SCRYPT_PREFIX = 'scrypt';
const PASSWORD_SCRYPT_N = 32768;
const PASSWORD_SCRYPT_R = 8;
const PASSWORD_SCRYPT_P = 1;
const PASSWORD_SCRYPT_KEYLEN = 64;
const PASSWORD_SCRYPT_MAXMEM = 64 * 1024 * 1024;
const DUMMY_PASSWORD_HASH = `${PASSWORD_SCRYPT_PREFIX}$${PASSWORD_SCRYPT_N}$${PASSWORD_SCRYPT_R}$${PASSWORD_SCRYPT_P}$${'0'.repeat(32)}$${'a'.repeat(128)}`;

function scryptAsync(
  password: string,
  salt: string,
  keylen: number,
  options?: crypto.ScryptOptions
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const cb = (err: Error | null, derivedKey: Buffer) => {
      if (err) reject(err);
      else resolve(derivedKey);
    };
    if (options) {
      crypto.scrypt(password, salt, keylen, options, cb);
    } else {
      crypto.scrypt(password, salt, keylen, cb);
    }
  });
}

function parseScryptHash(stored: string): {
  format: 'v2' | 'legacy';
  N?: number;
  r?: number;
  p?: number;
  salt: string;
  hashHex: string;
} | null {
  if (!stored || typeof stored !== 'string') return null;
  if (stored.startsWith(`${PASSWORD_SCRYPT_PREFIX}$`)) {
    const parts = stored.split('$');
    if (parts.length !== 6) return null;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = parts[4];
    const hashHex = parts[5];
    if (!Number.isInteger(N) || N < 16384 || N > 131072) return null;
    if (!Number.isInteger(r) || r < 4 || r > 32) return null;
    if (!Number.isInteger(p) || p < 1 || p > 8) return null;
    if (!salt || !/^[0-9a-f]+$/i.test(hashHex) || hashHex.length % 2 !== 0) return null;
    if (128 * N * r > PASSWORD_SCRYPT_MAXMEM) return null;
    if (hashHex.length < 32 || hashHex.length > 256) return null;
    return { format: 'v2', N, r, p, salt, hashHex };
  }
  const parts = stored.split(':');
  if (parts.length !== 2) return null;
  const [salt, hashHex] = parts;
  if (!salt || !/^[0-9a-f]+$/i.test(hashHex) || hashHex.length % 2 !== 0) return null;
  return { format: 'legacy', salt, hashHex };
}

/**
 * Non-blocking password hashing using async Node crypto.scrypt with stored N,r,p parameters.
 */
export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = await scryptAsync(password, salt, PASSWORD_SCRYPT_KEYLEN, {
    N: PASSWORD_SCRYPT_N,
    r: PASSWORD_SCRYPT_R,
    p: PASSWORD_SCRYPT_P,
    maxmem: PASSWORD_SCRYPT_MAXMEM,
  });
  return `${PASSWORD_SCRYPT_PREFIX}$${PASSWORD_SCRYPT_N}$${PASSWORD_SCRYPT_R}$${PASSWORD_SCRYPT_P}$${salt}$${derived.toString('hex')}`;
}

const MAX_VERIFY_PASSWORD_LENGTH = 1024;

export async function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  if (typeof password !== 'string' || password.length > MAX_VERIFY_PASSWORD_LENGTH) return false;
  const parsed = parseScryptHash(stored);
  if (!parsed) return false;
  const expected = Buffer.from(parsed.hashHex, 'hex');
  const derived =
    parsed.format === 'v2'
      ? await scryptAsync(password, parsed.salt, expected.length, {
          N: parsed.N!,
          r: parsed.r!,
          p: parsed.p!,
          maxmem: PASSWORD_SCRYPT_MAXMEM,
        })
      : await scryptAsync(password, parsed.salt, expected.length);
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

/**
 * Performs a dummy scrypt derivation when an account email is not found so login timing
 * does not leak account existence.
 */
export async function verifyDummyPasswordAsync(password: string): Promise<void> {
  await verifyPasswordAsync(password.slice(0, 256), DUMMY_PASSWORD_HASH).catch(() => {});
}

export function passwordNeedsRehash(stored: string): boolean {
  const parsed = parseScryptHash(stored);
  if (!parsed || parsed.format !== 'v2') return true;
  return parsed.N !== PASSWORD_SCRYPT_N || parsed.r !== PASSWORD_SCRYPT_R || parsed.p !== PASSWORD_SCRYPT_P;
}

/**
 * Synchronous password hashing retained for startup seed / backward-compatible unit tests.
 * Uses the same v2 parameterized scrypt format.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto
    .scryptSync(password, salt, PASSWORD_SCRYPT_KEYLEN, {
      N: PASSWORD_SCRYPT_N,
      r: PASSWORD_SCRYPT_R,
      p: PASSWORD_SCRYPT_P,
      maxmem: PASSWORD_SCRYPT_MAXMEM,
    })
    .toString('hex');
  return `${PASSWORD_SCRYPT_PREFIX}$${PASSWORD_SCRYPT_N}$${PASSWORD_SCRYPT_R}$${PASSWORD_SCRYPT_P}$${salt}$${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  if (typeof password !== 'string' || password.length > MAX_VERIFY_PASSWORD_LENGTH) return false;
  const parsed = parseScryptHash(stored);
  if (!parsed) return false;
  const expected = Buffer.from(parsed.hashHex, 'hex');
  const derived =
    parsed.format === 'v2'
      ? crypto.scryptSync(password, parsed.salt, expected.length, {
          N: parsed.N!,
          r: parsed.r!,
          p: parsed.p!,
          maxmem: PASSWORD_SCRYPT_MAXMEM,
        })
      : crypto.scryptSync(password, parsed.salt, expected.length);
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export interface PasswordValidationResult {
  valid: boolean;
  code?: 'PASSWORD_LENGTH_INVALID' | 'WEAK_OR_COMMON_PASSWORD';
  error?: string;
}

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'password12345',
  'password123!', 'password!', 'password@123', 'passw0rd', 'p@ssw0rd', 'p@ssword',
  'pass1234', 'passwd123', '12345678', '123456789', '1234567890', '0123456789',
  '987654321', '9876543210', '87654321', '00000000', '11111111', '22222222', '33333333',
  '44444444', '55555555', '66666666', '77777777', '88888888', '99999999', '12341234',
  '12344321', '11223344', '12121212', '10293847', 'qwerty12', 'qwerty123', 'qwerty1234',
  'qwertyui', 'qwertyuiop', 'qazwsxedc', '1qaz2wsx', '1q2w3e4r', '1q2w3e4r5t',
  'asdfghjk', 'asdfghjkl', 'zxcvbnm1', 'zxcvbnm123', 'abc12345', 'abcd1234', 'abcdefgh',
  'admin123', 'admin1234', 'admin123!', 'administrator', 'root1234', 'rootroot',
  'welcome1', 'welcome123', 'welcome!', 'letmein1', 'letmein123', 'letmein!',
  'iloveyou', 'iloveyou1', 'iloveyou123', 'sunshine', 'sunshine1', 'princess',
  'football', 'baseball', 'basketball', 'liverpool', 'manchester', 'barcelona',
  'superman', 'batman12', 'spiderman', 'dragon12', 'dragon123', 'monkey12', 'monkey123',
  'master12', 'master123', 'shadow12', 'shadow123', 'trustno1', 'changeme', 'changeme1',
  'changeme123', 'default1', 'default123', 'test1234', 'test12345', 'testing1', 'testing123',
  'demo1234', 'demo12345', 'guest123', 'user1234', 'login123', 'access123',
  'carmen12', 'carmen123', 'carmen1234', 'carmen2026', 'carmen2025',
  'indonesia', 'indonesia1', 'indonesia123', 'rahasia1', 'rahasia12', 'rahasia123',
  'katasandi', 'katasandi1', 'katasandi123', 'bismillah', 'bismillah1', 'bismillah123',
  'alhamdulillah', 'assalamualaikum', 'sayang12', 'sayang123', 'sayangku',
  'jakarta1', 'jakarta123', 'bandung1', 'bandung123', 'surabaya', 'surabaya123',
  'merdeka1', 'merdeka123', 'santoso123', 'jokowi123', 'garuda123', 'nusantara',
  'developer', 'computer', 'internet', 'security', 'secret12', 'secret123',
  'starwars', 'pokemon1', 'minecraft', 'whatsapp', 'facebook', 'instagram',
  'google123', 'microsoft', 'freedom1', 'forever1', 'whatever', 'nothing1',
  'charlie1', 'jessica1', 'michael1', 'jennifer', 'ashley12', 'nicole12',
  'diamond1', 'butterfly', 'chocolate', 'flower12', 'lovely12', 'hunter12',
  'killer12', 'ranger12', 'soccer12', 'hockey12', 'pepper12', 'summer12',
  'winter12', 'spring12', 'autumn12', 'matrix12', 'ninja123', 'pirate12',
  'qwerty@123', 'admin@123', 'p@ssword1', 'p@ssw0rd1', 'p@ssw0rd123', 'pass@123',
  'a1b2c3d4', 'aa123456', 'aaa12345', 'abcde123', '12345abc', '123456ab',
]);

const COMMON_PASSWORD_BASES = new Set([
  'password', 'passwd', 'passwrd', 'qwerty', 'qwertyui', 'qwertyuiop',
  'admin', 'administrator', 'root', 'welcome', 'letmein', 'iloveyou',
  'rahasia', 'katasandi', 'carmen', 'changeme', 'secret', 'default',
  'testing', 'test', 'demo', 'guest', 'user', 'login', 'indonesia',
  'bismillah', 'sayang', 'jakarta', 'bandung', 'surabaya', 'merdeka',
  'asdfgh', 'asdfghjk', 'asdfghjkl', 'zxcvbn', 'zxcvbnm', 'abcdef', 'abcdefgh',
  'sunshine', 'princess', 'football', 'superman', 'dragon', 'monkey', 'master', 'shadow',
]);

const SEQUENTIAL_ALPHABETS = [
  '0123456789',
  '9876543210',
  'abcdefghijklmnopqrstuvwxyz',
  'zyxwvutsrqponmlkjihgfedcba',
  'qwertyuiop',
  'poiuytrewq',
  'asdfghjkl',
  'lkjhgfdsa',
  'zxcvbnm',
  'mnbvcxz',
];

function normalizeLeet(input: string): string {
  return input
    .toLowerCase()
    .replace(/@/g, 'a')
    .replace(/0/g, 'o')
    .replace(/1/g, 'l')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/7/g, 't')
    .replace(/\$/g, 's');
}

export function validateNewPassword(
  password: unknown,
  context?: { email?: string; name?: string }
): PasswordValidationResult {
  if (typeof password !== 'string' || password.length < 8 || password.length > 256 || !password.trim()) {
    return {
      valid: false,
      code: 'PASSWORD_LENGTH_INVALID',
      error: 'Kata sandi harus terdiri dari 8 hingga 256 karakter.',
    };
  }

  const trimmed = password.trim();
  const lower = trimmed.toLowerCase();

  if (new Set(trimmed).size < 3 || /(.)\1{5,}/.test(trimmed)) {
    return {
      valid: false,
      code: 'WEAK_OR_COMMON_PASSWORD',
      error: 'Kata sandi terlalu lemah karena menggunakan karakter berulang. Gunakan kombinasi kata yang lebih unik.',
    };
  }

  if (COMMON_PASSWORDS.has(lower)) {
    return {
      valid: false,
      code: 'WEAK_OR_COMMON_PASSWORD',
      error: 'Kata sandi terlalu umum dan mudah ditebak. Gunakan kata sandi atau frasa sandi yang lebih kuat.',
    };
  }

  if (SEQUENTIAL_ALPHABETS.some((seq) => seq.includes(lower))) {
    return {
      valid: false,
      code: 'WEAK_OR_COMMON_PASSWORD',
      error: 'Kata sandi tidak boleh berupa urutan karakter sederhana. Gunakan kombinasi yang lebih kuat.',
    };
  }

  if (trimmed.length < 16) {
    const stripped = lower.replace(/^[\d!@#$%^&*._\-+]+|[\d!@#$%^&*._\-+]+$/g, '');
    const strippedLeet = normalizeLeet(stripped).replace(/[^a-z]/g, '');
    const leetAlt = stripped.replace(/1/g, 'i');
    const strippedLeetAlt = normalizeLeet(leetAlt).replace(/[^a-z]/g, '');
    if (
      COMMON_PASSWORD_BASES.has(stripped) ||
      COMMON_PASSWORD_BASES.has(strippedLeet) ||
      COMMON_PASSWORD_BASES.has(strippedLeetAlt)
    ) {
      return {
        valid: false,
        code: 'WEAK_OR_COMMON_PASSWORD',
        error: 'Kata sandi terlalu umum dan mudah ditebak (variasi kata sandi populer). Gunakan kata sandi yang lebih unik.',
      };
    }
  }

  const cleanEmail = typeof context?.email === 'string' ? context.email.trim().toLowerCase() : '';
  if (cleanEmail) {
    const localPart = cleanEmail.split('@')[0] || '';
    if (lower === cleanEmail || (localPart.length >= 4 && lower === localPart)) {
      return {
        valid: false,
        code: 'WEAK_OR_COMMON_PASSWORD',
        error: 'Kata sandi tidak boleh sama dengan alamat email akun Anda.',
      };
    }
  }

  return { valid: true };
}
