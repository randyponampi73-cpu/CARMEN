import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface SafeStorageAdapter {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface StoredSecretRecord {
  encrypted: boolean;
  valueBase64: string;
  updatedAt: string;
}

export class DesktopSecretStore {
  private readonly filePath: string;
  private readonly safeStorage: SafeStorageAdapter | null;

  constructor(userDataDir: string, safeStorage: SafeStorageAdapter | null = null) {
    this.filePath = path.join(path.resolve(userDataDir), 'desktop-secrets.json');
    this.safeStorage = safeStorage;
  }

  isOsEncryptionAvailable(): boolean {
    try {
      return Boolean(this.safeStorage && this.safeStorage.isEncryptionAvailable());
    } catch {
      return false;
    }
  }

  private readAll(): Record<string, StoredSecretRecord> {
    try {
      if (!fs.existsSync(this.filePath)) return {};
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      return parsed as Record<string, StoredSecretRecord>;
    } catch {
      return {};
    }
  }

  private writeAll(records: Record<string, StoredSecretRecord>): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, `${JSON.stringify(records, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
  }

  private validateKey(key: string): string {
    const trimmed = String(key || '').trim();
    if (!/^[a-zA-Z0-9_.-]{1,80}$/.test(trimmed)) {
      throw new Error('Nama kunci rahasia desktop tidak valid.');
    }
    return trimmed;
  }

  saveSecret(rawKey: string, value: string): { ok: true; encrypted: boolean } {
    const key = this.validateKey(rawKey);
    const plain = String(value ?? '');
    const records = this.readAll();

    if (this.isOsEncryptionAvailable()) {
      const cipher = this.safeStorage!.encryptString(plain);
      records[key] = {
        encrypted: true,
        valueBase64: cipher.toString('base64'),
        updatedAt: new Date().toISOString(),
      };
      this.writeAll(records);
      return { ok: true, encrypted: true };
    }

    // Honest fallback when OS keyring is unavailable (e.g. headless Linux):
    // store with strict 0600 file permissions and explicitly report encrypted: false.
    records[key] = {
      encrypted: false,
      valueBase64: Buffer.from(plain, 'utf8').toString('base64'),
      updatedAt: new Date().toISOString(),
    };
    this.writeAll(records);
    return { ok: true, encrypted: false };
  }

  loadSecret(rawKey: string): string | null {
    const key = this.validateKey(rawKey);
    const records = this.readAll();
    const rec = records[key];
    if (!rec) return null;
    try {
      const buf = Buffer.from(rec.valueBase64, 'base64');
      if (rec.encrypted) {
        if (!this.isOsEncryptionAvailable()) return null;
        return this.safeStorage!.decryptString(buf);
      }
      return buf.toString('utf8');
    } catch {
      return null;
    }
  }

  deleteSecret(rawKey: string): boolean {
    const key = this.validateKey(rawKey);
    const records = this.readAll();
    if (!(key in records)) return false;
    delete records[key];
    this.writeAll(records);
    return true;
  }

  getOrCreateSecret(rawKey: string, bytes = 32): string {
    const existing = this.loadSecret(rawKey);
    if (existing && existing.length >= 32) return existing;
    const generated = crypto.randomBytes(bytes).toString('hex');
    this.saveSecret(rawKey, generated);
    return generated;
  }
}
