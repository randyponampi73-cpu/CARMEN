import { resolveModuleSpecifier } from './astGraph';
import { parseFileAst } from './astIndexer';

export interface MissingLocalImportIssue {
  sourceFile: string;
  specifier: string;
  reason: string;
}

export interface PartialSyntaxErrorIssue {
  filePath: string;
  message: string;
}

export interface PartialProjectScanResult {
  missingImports: MissingLocalImportIssue[];
  syntaxErrors: PartialSyntaxErrorIssue[];
  hasIssues: boolean;
}

const JS_TS_FILE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i;

/**
 * Fast in-process AST scan detecting unresolved relative local imports and syntax/truncation
 * errors after a timed-out or interrupted build turn.
 */
export function scanProjectForIncompleteFiles(
  files: Array<{ path: string; content: string }>
): PartialProjectScanResult {
  const allFileSet = new Set(files.map((f) => f.path));
  const missingImports: MissingLocalImportIssue[] = [];
  const syntaxErrors: PartialSyntaxErrorIssue[] = [];
  const seenMissing = new Set<string>();

  for (const file of files) {
    if (!JS_TS_FILE_RE.test(file.path)) continue;
    if (file.path.startsWith('node_modules/') || file.path.startsWith('dist/')) continue;
    if (!file.content || !file.content.trim()) continue;

    try {
      const ast = parseFileAst(file.path, file.content);
      if (ast.syntaxErrors && ast.syntaxErrors.length > 0) {
        for (const err of ast.syntaxErrors.slice(0, 3)) {
          syntaxErrors.push({
            filePath: file.path,
            message: String(err.message || 'Syntax error / file terpotong'),
          });
        }
      }
      for (const imp of ast.imports || []) {
        const spec = String(imp.specifier || '').trim();
        if (!spec.startsWith('.')) continue;
        // Skip CSS / static assets unless exact path missing? Resolve JS/TS/CSS cleanly.
        const resolved = resolveModuleSpecifier(file.path, spec, allFileSet);
        if (resolved.kind === 'unresolved') {
          const key = `${file.path}::${spec}`;
          if (!seenMissing.has(key)) {
            seenMissing.add(key);
            missingImports.push({
              sourceFile: file.path,
              specifier: spec,
              reason: resolved.reason || `Target relatif "${spec}" belum ada`,
            });
          }
        }
      }
    } catch {
      // Skip unparseable edge cases gracefully
    }
  }

  return {
    missingImports: missingImports.slice(0, 20),
    syntaxErrors: syntaxErrors.slice(0, 12),
    hasIssues: missingImports.length > 0 || syntaxErrors.length > 0,
  };
}

export function buildPartialRecoveryPrompt(
  scan: PartialProjectScanResult,
  originalPrompt: string
): string {
  const lines: string[] = [
    '[Pemulihan Otomatis Setelah Timeout/Terputus]',
    'Sesi sebelumnya terhenti sebelum selesai. Jangan ulangi file yang sudah lengkap dan valid.',
  ];
  if (scan.missingImports.length > 0) {
    lines.push('Impor lokal yang masih hilang dan WAJIB dibuat/diselesaikan terlebih dahulu:');
    for (const m of scan.missingImports.slice(0, 15)) {
      lines.push(`- ${m.sourceFile} mengimpor "${m.specifier}" (belum ditemukan)`);
    }
  }
  if (scan.syntaxErrors.length > 0) {
    lines.push('File dengan error sintaks / kemungkinan terpotong yang harus diperbaiki:');
    for (const s of scan.syntaxErrors.slice(0, 8)) {
      lines.push(`- ${s.filePath}: ${s.message}`);
    }
  }
  if (originalPrompt.trim()) {
    lines.push(`Tujuan awal pengguna: ${originalPrompt.trim().slice(0, 500)}`);
  }
  lines.push('Lanjutkan menyelesaikan file yang kurang, lalu verifikasi dengan build/test.');
  return lines.join('\n');
}
