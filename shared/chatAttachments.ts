/**
 * Shared chat multimodal attachment constants and validators (used by both frontend and backend).
 * Strictly enforces a 5 MB per-file cap and safe extension/MIME allowlists.
 */

export const MAX_CHAT_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB per file
export const MAX_CHAT_ATTACHMENTS_PER_MESSAGE = 5;

export const ALLOWED_CHAT_IMAGE_MIMES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
] as const;

export const ALLOWED_CHAT_IMAGE_MIME_SET = new Set<string>(ALLOWED_CHAT_IMAGE_MIMES);

export const ALLOWED_CHAT_FILE_EXTS = [
  '.pdf',
  '.txt',
  '.md',
  '.markdown',
  '.json',
  '.csv',
  '.tsv',
  '.sql',
  '.yaml',
  '.yml',
  '.xml',
  '.toml',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.rb',
  '.php',
  '.graphql',
  '.prisma',
  '.svg',
] as const;

export const ALLOWED_CHAT_FILE_EXT_SET = new Set<string>(ALLOWED_CHAT_FILE_EXTS);

export const ALLOWED_CHAT_IMAGE_EXT_SET = new Set<string>([
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
]);

export const BLOCKED_CHAT_FILE_EXT_SET = new Set<string>([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.scr',
  '.vbs',
  '.vbe',
  '.wsf',
  '.wsh',
  '.hta',
  '.jar',
  '.app',
  '.dmg',
  '.pkg',
  '.deb',
  '.rpm',
  '.elf',
  '.so',
  '.dylib',
  '.bin',
  '.lnk',
  '.pif',
  '.cpl',
  '.reg',
  '.iso',
  '.apk',
  '.ipa',
  '.sys',
  '.drv',
  '.ocx',
  '.cab',
  '.sh',
  '.ps1',
  '.psm1',
  '.psd1',
]);

export interface ChatAttachmentValidationResult {
  ok: boolean;
  kind?: 'image' | 'file';
  error?: string;
}

export function getFileExtensionLower(name: string): string {
  const clean = String(name || '').trim().toLowerCase();
  const idx = clean.lastIndexOf('.');
  return idx >= 0 ? clean.slice(idx) : '';
}

export function sanitizeAttachmentFilename(name: string): string {
  const base = String(name || 'attachment')
    .replace(/[/\\]+/g, '_')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '');
  return (base || 'attachment').slice(0, 96);
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function validateChatAttachmentMeta(
  name: string,
  mimeType: string,
  sizeBytes: number
): ChatAttachmentValidationResult {
  const cleanName = String(name || '').trim();
  const cleanMime = String(mimeType || '').trim().toLowerCase();
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return { ok: false, error: `File "${cleanName || 'lampiran'}" kosong atau ukurannya tidak valid.` };
  }
  if (sizeBytes > MAX_CHAT_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: `File "${cleanName || 'lampiran'}" melebihi batas maksimal 5 MB (${formatAttachmentSize(sizeBytes)}).`,
    };
  }
  const ext = getFileExtensionLower(cleanName);
  if (ext && BLOCKED_CHAT_FILE_EXT_SET.has(ext)) {
    return {
      ok: false,
      error: `Tipe file "${cleanName}" (${ext}) diblokir demi keamanan.`,
    };
  }
  if (ALLOWED_CHAT_IMAGE_MIME_SET.has(cleanMime)) {
    if (ext && !ALLOWED_CHAT_IMAGE_EXT_SET.has(ext)) {
      return {
        ok: false,
        error: `Ekstensi gambar "${cleanName}" tidak cocok dengan tipe MIME ${cleanMime}.`,
      };
    }
    return { ok: true, kind: 'image' };
  }
  if (ext && ALLOWED_CHAT_FILE_EXT_SET.has(ext)) {
    return { ok: true, kind: 'file' };
  }
  if (cleanMime === 'application/pdf') {
    if (ext && ext !== '.pdf') {
      return {
        ok: false,
        error: `Ekstensi file "${cleanName}" tidak cocok dengan tipe MIME application/pdf.`,
      };
    }
    return { ok: true, kind: 'file' };
  }
  if (cleanMime.startsWith('text/') && !ext) {
    return { ok: true, kind: 'file' };
  }
  return {
    ok: false,
    error: `Format file "${cleanName || cleanMime}" tidak didukung. Gunakan gambar (PNG/JPG/WebP/GIF) atau dokumen/kode (PDF, TXT, MD, JSON, CSV, SQL, YAML, JS/TS/HTML/CSS/PY, dll.).`,
  };
}
