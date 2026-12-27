import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { validateCustomBaseUrl } from '../security';

const execFileAsync = promisify(execFile);

export const MAX_PLUGIN_FILES = 200;
export const MAX_PLUGIN_TOTAL_BYTES = 10 * 1024 * 1024; // 10 MB uncompressed
export const MAX_PLUGIN_FILE_BYTES = 1 * 1024 * 1024; // 1 MB per text file

const TEXT_EXTENSIONS = new Set([
  '.md',
  '.markdown',
  '.json',
  '.yaml',
  '.yml',
  '.txt',
  '.toml',
  '.sh',
  '.ps1',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.py',
]);

const FORBIDDEN_FOLDER_PREFIXES = [
  '/etc',
  '/proc',
  '/sys',
  '/dev',
  '/root',
  '/boot',
  '/var/run',
  '/opt/antigravity/tokens',
];

function isSafeRelativeZipEntry(entryPath: string): boolean {
  const normalized = entryPath.replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return false;
  const parts = normalized.split('/');
  return !parts.some((seg) => seg === '..' || seg.includes('\0'));
}

function isTextFilePath(filePath: string): boolean {
  const base = path.basename(filePath).toLowerCase();
  if (base === 'skill.md' || base === '.mcp.json' || base === 'mcp.json' || base === 'plugin.json' || base === 'carmen-plugin.json') {
    return true;
  }
  return TEXT_EXTENSIONS.has(path.extname(base));
}

function assertNoUnsafeRawZipEntries(zipBuffer: Buffer): void {
  // Scan Central Directory File Headers (PK\x01\x02) before JSZip normalizes paths
  let offset = 0;
  while (offset + 46 <= zipBuffer.length) {
    const idx = zipBuffer.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]), offset);
    if (idx === -1 || idx + 46 > zipBuffer.length) break;
    const nameLen = zipBuffer.readUInt16LE(idx + 28);
    const nameStart = idx + 46;
    if (nameStart + nameLen <= zipBuffer.length && nameLen > 0) {
      const rawName = zipBuffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
      if (!isSafeRelativeZipEntry(rawName)) {
        throw new Error(`Entri ZIP tidak aman ditolak: ${rawName}`);
      }
    }
    offset = idx + 4;
  }
}

export async function loadPluginFilesFromZip(zipBuffer: Buffer): Promise<Record<string, string>> {
  if (!Buffer.isBuffer(zipBuffer) || zipBuffer.length === 0) {
    throw new Error('File ZIP plugin kosong.');
  }
  if (zipBuffer.length > MAX_PLUGIN_TOTAL_BYTES) {
    throw new Error('Ukuran arsip ZIP plugin melebihi batas maksimal 10 MB.');
  }

  assertNoUnsafeRawZipEntries(zipBuffer);
  const zip = await JSZip.loadAsync(zipBuffer);
  const files: Record<string, string> = {};
  let totalBytes = 0;
  let fileCount = 0;

  for (const [entryName, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    if (!isSafeRelativeZipEntry(entryName)) {
      throw new Error(`Entri ZIP tidak aman ditolak: ${entryName}`);
    }
    const cleanName = entryName.replace(/\\/g, '/');
    if (cleanName.includes('/.git/') || cleanName.startsWith('.git/') || cleanName.includes('/node_modules/')) {
      continue;
    }
    if (!isTextFilePath(cleanName)) continue;

    fileCount += 1;
    if (fileCount > MAX_PLUGIN_FILES) {
      throw new Error(`Jumlah file plugin melebihi batas maksimal ${MAX_PLUGIN_FILES}.`);
    }

    const buf = await entry.async('nodebuffer');
    if (buf.length > MAX_PLUGIN_FILE_BYTES) {
      throw new Error(`File "${cleanName}" melebihi batas ukuran 1 MB.`);
    }
    totalBytes += buf.length;
    if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
      throw new Error('Total ukuran file plugin hasil ekstraksi melebihi batas 10 MB.');
    }
    files[cleanName] = buf.toString('utf8');
  }

  if (Object.keys(files).length === 0) {
    throw new Error('Arsip ZIP tidak berisi file plugin teks yang valid (manifest/SKILL.md/.mcp.json).');
  }
  return files;
}

export function loadPluginFilesFromFolder(
  folderPath: string,
  opts?: { isAdmin?: boolean }
): Record<string, string> {
  const raw = String(folderPath || '').trim();
  if (!raw) throw new Error('Path folder plugin wajib diisi.');
  if (raw.includes('\0')) throw new Error('Path folder plugin tidak valid.');

  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Folder plugin tidak ditemukan: ${raw}`);
  }
  const real = fs.realpathSync(resolved);
  const stat = fs.statSync(real);
  if (!stat.isDirectory()) {
    throw new Error('Path plugin harus berupa direktori/folder.');
  }

  const lowerReal = real.toLowerCase();
  for (const prefix of FORBIDDEN_FOLDER_PREFIXES) {
    if (lowerReal === prefix || lowerReal.startsWith(`${prefix}/`)) {
      throw new Error(`Akses ke direktori sistem sensitif ditolak: ${prefix}`);
    }
  }
  if (/\/\.ssh(?:\/|$)|\/\.aws(?:\/|$)|\/\.gnupg(?:\/|$)/i.test(lowerReal)) {
    throw new Error('Akses ke folder kredensial pengguna ditolak.');
  }

  // Prevent non-admin users from importing private built-in skills repository via folder path
  if (!opts?.isAdmin) {
    const builtinDir = process.env.CARMEN_BUILTIN_SKILLS_DIR
      ? path.resolve(process.env.CARMEN_BUILTIN_SKILLS_DIR).toLowerCase()
      : '';
    if (
      (builtinDir && (lowerReal === builtinDir || lowerReal.startsWith(`${builtinDir}/`))) ||
      /(?:^|\/)carmen-skills(?:\/|$)/i.test(lowerReal)
    ) {
      throw new Error('Akses ke repositori skill bawaan privat hanya diizinkan untuk administrator.');
    }
  }

  const files: Record<string, string> = {};
  let totalBytes = 0;

  const walk = (dir: string, relBase: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue; // refuse symlinks escaping folder
      const name = entry.name;
      if (name === '.git' || name === 'node_modules' || name === '.env') continue;
      const fullPath = path.join(dir, name);
      const relPath = relBase ? `${relBase}/${name}` : name;
      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.isFile() && isTextFilePath(relPath)) {
        if (Object.keys(files).length >= MAX_PLUGIN_FILES) {
          throw new Error(`Jumlah file plugin melebihi batas maksimal ${MAX_PLUGIN_FILES}.`);
        }
        const fStat = fs.statSync(fullPath);
        if (fStat.size > MAX_PLUGIN_FILE_BYTES) continue;
        totalBytes += fStat.size;
        if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
          throw new Error('Total ukuran file folder plugin melebihi batas 10 MB.');
        }
        files[relPath] = fs.readFileSync(fullPath, 'utf8');
      }
    }
  };

  walk(real, '');
  if (Object.keys(files).length === 0) {
    throw new Error('Folder plugin tidak berisi file yang dapat dibaca.');
  }
  return files;
}

export async function loadPluginFilesFromGitUrl(gitUrl: string): Promise<Record<string, string>> {
  const clean = String(gitUrl || '').trim();
  if (!clean || clean.startsWith('-') || /[\s\r\n\0]/.test(clean)) {
    throw new Error('URL repositori Git tidak valid.');
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error('URL repositori Git harus berupa URL HTTPS yang valid.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Hanya URL Git HTTPS yang diizinkan (file://, ssh://, git://, ext:: ditolak).');
  }
  const ssrfCheck = validateCustomBaseUrl(clean);
  if (!ssrfCheck.valid) {
    throw new Error(`URL Git ditolak oleh kebijakan keamanan: ${ssrfCheck.error || 'host tidak diizinkan'}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-plugin-git-'));
  try {
    await execFileAsync(
      'git',
      ['clone', '--depth', '1', '--single-branch', '--no-tags', '--', clean, tmpDir],
      {
        timeout: 20_000,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0',
          GIT_ALLOW_PROTOCOL: 'https',
        },
      }
    );
    return loadPluginFilesFromFolder(tmpDir, { isAdmin: false });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Gagal mengunduh repositori Git plugin: ${msg}`, { cause: err });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
