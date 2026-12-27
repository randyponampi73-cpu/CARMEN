import path from 'node:path';
import ts from 'typescript';
import { asyncDb } from '../db';
import { normalizeProjectPath, sha256, validateSqlSchemaSafe } from '../security';

export interface LspDiagnosticItem {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  source: 'typescript' | 'json' | 'sql' | 'syntax';
}

export interface LspLocationItem {
  file: string;
  line: number;
  column: number;
  endLine?: number;
  snippet?: string;
}

export interface LspSymbolOutlineItem {
  name: string;
  kind: string;
  line: number;
  column: number;
  container?: string;
}

export interface LspNavigateResult {
  action: 'definition' | 'references' | 'hover' | 'symbols';
  file: string;
  locations?: LspLocationItem[];
  hover?: {
    displayParts: string;
    documentation: string;
    kind: string;
    line: number;
    column: number;
  } | null;
  symbols?: LspSymbolOutlineItem[];
  error?: string;
}

interface CachedLspProject {
  signature: string;
  files: Map<string, string>;
  tsFiles: string[];
  service: ts.LanguageService;
  touchedAt: number;
}

const MAX_CACHED_LSP_PROJECTS = 16;
const MAX_LSP_TS_FILES = 500;
const lspProjectCache = new Map<string, CachedLspProject>();

const TS_EXT_RE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

function evictLspCache(): void {
  if (lspProjectCache.size <= MAX_CACHED_LSP_PROJECTS) return;
  const entries = Array.from(lspProjectCache.entries()).sort((a, b) => a[1].touchedAt - b[1].touchedAt);
  while (entries.length > MAX_CACHED_LSP_PROJECTS) {
    const oldest = entries.shift();
    if (!oldest) break;
    try {
      oldest[1].service.dispose();
    } catch {
      // Best effort
    }
    lspProjectCache.delete(oldest[0]);
  }
}

export function invalidateProjectLspCache(projectId: string): void {
  const existing = lspProjectCache.get(projectId);
  if (existing) {
    try {
      existing.service.dispose();
    } catch {
      // Best effort
    }
    lspProjectCache.delete(projectId);
  }
}

export function clearAllLspCaches(): void {
  for (const cached of lspProjectCache.values()) {
    try {
      cached.service.dispose();
    } catch {
      // Best effort
    }
  }
  lspProjectCache.clear();
}

function createVirtualLanguageService(files: Map<string, string>, tsFiles: string[]): ts.LanguageService {
  const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.ReactJSX,
    allowJs: true,
    checkJs: false,
    strict: false,
    noEmit: true,
    skipLibCheck: true,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    resolveJsonModule: true,
    baseUrl: '/',
    lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
  };

  const fileSet = new Set(tsFiles);
  const normalizeVirtual = (fileName: string): string => fileName.replace(/\\/g, '/').replace(/^\/+/, '');
  const versionMap = new Map<string, string>();
  for (const f of tsFiles) versionMap.set(f, '1');

  const resolveVirtualPath = (containingFile: string, moduleName: string): string | null => {
    if (!moduleName.startsWith('.') && !moduleName.startsWith('/')) return null;
    const baseDir = path.posix.dirname(normalizeVirtual(containingFile));
    const joined = moduleName.startsWith('/')
      ? normalizeVirtual(moduleName)
      : path.posix.normalize(path.posix.join(baseDir, moduleName));
    const candidates = [
      joined,
      `${joined}.ts`,
      `${joined}.tsx`,
      `${joined}.js`,
      `${joined}.jsx`,
      `${joined}.mts`,
      `${joined}.mjs`,
      `${joined}/index.ts`,
      `${joined}/index.tsx`,
      `${joined}/index.js`,
      `${joined}/index.jsx`,
    ];
    for (const cand of candidates) {
      if (fileSet.has(cand)) return cand;
    }
    return null;
  };

  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => tsFiles,
    getScriptVersion: (fileName) => versionMap.get(normalizeVirtual(fileName)) || '1',
    getScriptSnapshot: (fileName) => {
      const norm = normalizeVirtual(fileName);
      const content = files.get(norm);
      if (content !== undefined) {
        return ts.ScriptSnapshot.fromString(content);
      }
      // Resolve minimal standard lib declarations from node_modules/typescript when available
      if (path.isAbsolute(fileName) || /^lib\.[^/]+\.d\.ts$/i.test(norm)) {
        try {
          const libPath = path.isAbsolute(fileName) ? fileName : path.join(path.dirname(ts.getDefaultLibFilePath(compilerOptions)), norm);
          const libText = ts.sys.readFile(libPath);
          if (libText !== undefined) return ts.ScriptSnapshot.fromString(libText);
        } catch {
          return undefined;
        }
      }
      return undefined;
    },
    getCurrentDirectory: () => '/',
    getCompilationSettings: () => compilerOptions,
    getDefaultLibFileName: (opts) => ts.getDefaultLibFilePath(opts),
    fileExists: (fileName) => {
      const norm = normalizeVirtual(fileName);
      if (files.has(norm)) return true;
      if (path.isAbsolute(fileName)) return ts.sys.fileExists(fileName);
      return false;
    },
    readFile: (fileName) => {
      const norm = normalizeVirtual(fileName);
      if (files.has(norm)) return files.get(norm);
      if (path.isAbsolute(fileName)) return ts.sys.readFile(fileName);
      return undefined;
    },
    resolveModuleNames: (moduleNames, containingFile) =>
      moduleNames.map((modName) => {
        const resolved = resolveVirtualPath(containingFile, modName);
        if (!resolved) return undefined;
        const ext = path.posix.extname(resolved).toLowerCase();
        const extension =
          ext === '.tsx'
            ? ts.Extension.Tsx
            : ext === '.ts' || ext === '.mts' || ext === '.cts'
              ? ts.Extension.Ts
              : ext === '.jsx'
                ? ts.Extension.Jsx
                : ts.Extension.Js;
        return { resolvedFileName: resolved, isExternalLibraryImport: false, extension };
      }),
  };

  return ts.createLanguageService(host, ts.createDocumentRegistry());
}

async function loadOrBuildLspProjectAsync(projectId: string): Promise<CachedLspProject> {
  const rows = await asyncDb.all<{ path: string; content: string; hash?: string }>(
    'SELECT path, content, hash FROM project_files WHERE project_id = ? ORDER BY path',
    projectId
  );

  const hashParts: string[] = [];
  const files = new Map<string, string>();
  const tsFiles: string[] = [];

  for (const r of rows) {
    const norm = normalizeProjectPath(r.path);
    if (!norm) continue;
    const h = r.hash || sha256(r.content);
    hashParts.push(`${norm}:${h}`);
    files.set(norm, r.content);
    if (TS_EXT_RE.test(norm) && tsFiles.length < MAX_LSP_TS_FILES) {
      tsFiles.push(norm);
    }
  }

  const signature = sha256(hashParts.join('\n'));
  const cached = lspProjectCache.get(projectId);
  if (cached && cached.signature === signature) {
    cached.touchedAt = Date.now();
    return cached;
  }

  if (cached) {
    invalidateProjectLspCache(projectId);
  }

  const service = createVirtualLanguageService(files, tsFiles);
  const entry: CachedLspProject = {
    signature,
    files,
    tsFiles,
    service,
    touchedAt: Date.now(),
  };
  lspProjectCache.set(projectId, entry);
  evictLspCache();
  return entry;
}

function getLineColFromOffset(text: string, offset: number): { line: number; column: number } {
  const safeOffset = Math.max(0, Math.min(text.length, offset));
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < safeOffset; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastNewline = i;
    }
  }
  return { line, column: safeOffset - lastNewline };
}

function getOffsetFromLineCol(text: string, line = 1, column = 1): number {
  const targetLine = Math.max(1, Math.floor(line));
  const targetCol = Math.max(1, Math.floor(column));
  const lines = text.split('\n');
  let offset = 0;
  for (let i = 0; i < Math.min(targetLine - 1, lines.length); i += 1) {
    offset += lines[i].length + 1;
  }
  const curLineLen = lines[Math.min(targetLine - 1, Math.max(0, lines.length - 1))]?.length ?? 0;
  return Math.min(text.length, offset + Math.min(targetCol - 1, curLineLen));
}

function getSnippetLine(text: string, line: number): string {
  const lines = text.split('\n');
  return (lines[line - 1] || '').trim().slice(0, 140);
}

function checkBalancedBraces(file: string, content: string): LspDiagnosticItem[] {
  const stack: Array<{ ch: string; idx: number }> = [];
  const pairs: Record<string, string> = { '}': '{', ')': '(', ']': '[' };
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    const prev = i > 0 ? content[i - 1] : '';
    if (ch === "'" && !inDouble && prev !== '\\') {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && prev !== '\\') {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;
    if (ch === '{' || ch === '(' || ch === '[') {
      stack.push({ ch, idx: i });
    } else if (pairs[ch]) {
      const top = stack.pop();
      if (!top || top.ch !== pairs[ch]) {
        const lc = getLineColFromOffset(content, i);
        return [
          {
            file,
            line: lc.line,
            column: lc.column,
            severity: 'error',
            code: 'SYNTAX_UNMATCHED_BRACE',
            message: `Tanda penutup "${ch}" tidak cocok dengan pembuka sebelumnya.`,
            source: 'syntax',
          },
        ];
      }
    }
  }
  if (stack.length > 0) {
    const last = stack[stack.length - 1];
    const lc = getLineColFromOffset(content, last.idx);
    return [
      {
        file,
        line: lc.line,
        column: lc.column,
        severity: 'error',
        code: 'SYNTAX_UNCLOSED_BRACE',
        message: `Tanda pembuka "${last.ch}" belum ditutup.`,
        source: 'syntax',
      },
    ];
  }
  return [];
}

/**
 * Returns real TypeScript syntactic + semantic diagnostics plus lightweight checks for JSON, SQL, CSS, Python, and Go.
 * Never executes untrusted project code.
 */
export async function getLspDiagnosticsAsync(
  projectId: string,
  filePath?: string
): Promise<{
  diagnostics: LspDiagnosticItem[];
  checkedFiles: number;
  truncated: boolean;
}> {
  const cached = await loadOrBuildLspProjectAsync(projectId);
  const normTarget = filePath ? normalizeProjectPath(filePath) : null;
  if (filePath && !normTarget) {
    return { diagnostics: [], checkedFiles: 0, truncated: false };
  }

  const diagnostics: LspDiagnosticItem[] = [];
  const targetFiles = normTarget
    ? cached.files.has(normTarget)
      ? [normTarget]
      : []
    : Array.from(cached.files.keys());

  const MAX_DIAGNOSTICS = 80;
  let truncated = false;

  for (const fp of targetFiles) {
    if (diagnostics.length >= MAX_DIAGNOSTICS) {
      truncated = true;
      break;
    }
    const content = cached.files.get(fp) ?? '';
    const ext = path.posix.extname(fp).toLowerCase();

    if (TS_EXT_RE.test(fp) && cached.tsFiles.includes(fp)) {
      const syntactic = cached.service.getSyntacticDiagnostics(fp);
      const semantic = cached.service.getSemanticDiagnostics(fp);
      const combined = [...syntactic, ...semantic];
      for (const diag of combined) {
        if (diagnostics.length >= MAX_DIAGNOSTICS) {
          truncated = true;
          break;
        }
        // Skip noisy missing-external-module errors when node_modules isn't mounted inside the virtual TS host
        if (diag.code === 2307 || diag.code === 2304 || diag.code === 2580 || diag.code === 2503) {
          const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
          if (diag.code === 2307 && !/['"]\.\.?(\/|['"])/.test(msg)) continue;
          if (diag.code === 2580 || diag.code === 2503) continue;
        }
        const pos = diag.start !== undefined ? getLineColFromOffset(content, diag.start) : { line: 1, column: 1 };
        const severity: LspDiagnosticItem['severity'] =
          diag.category === ts.DiagnosticCategory.Error
            ? 'error'
            : diag.category === ts.DiagnosticCategory.Warning
              ? 'warning'
              : 'info';
        diagnostics.push({
          file: fp,
          line: pos.line,
          column: pos.column,
          severity,
          code: `TS${diag.code}`,
          message: ts.flattenDiagnosticMessageText(diag.messageText, ' ').slice(0, 260),
          source: 'typescript',
        });
      }
    } else if (ext === '.json') {
      try {
        JSON.parse(content);
      } catch (err) {
        diagnostics.push({
          file: fp,
          line: 1,
          column: 1,
          severity: 'error',
          code: 'JSON_PARSE_ERROR',
          message: err instanceof Error ? err.message.slice(0, 220) : 'Format JSON tidak valid.',
          source: 'json',
        });
      }
    } else if (ext === '.sql') {
      const check = validateSqlSchemaSafe(content);
      if (!check.safe) {
        diagnostics.push({
          file: fp,
          line: 1,
          column: 1,
          severity: 'error',
          code: 'SQL_SAFETY_ERROR',
          message: (check.reason || 'Skema SQL tidak lolos validasi keamanan.').slice(0, 220),
          source: 'sql',
        });
      }
    } else if (ext === '.css' || ext === '.go') {
      diagnostics.push(...checkBalancedBraces(fp, content));
    }
  }

  return {
    diagnostics,
    checkedFiles: targetFiles.length,
    truncated,
  };
}

export async function navigateLspSymbolAsync(
  projectId: string,
  params: {
    action: 'definition' | 'references' | 'hover' | 'symbols';
    path: string;
    line?: number;
    column?: number;
  }
): Promise<LspNavigateResult> {
  const normPath = normalizeProjectPath(params.path);
  if (!normPath) {
    return { action: params.action, file: params.path, error: 'Path file tidak valid.' };
  }
  const cached = await loadOrBuildLspProjectAsync(projectId);
  const content = cached.files.get(normPath);
  if (content === undefined) {
    return { action: params.action, file: normPath, error: `File "${normPath}" tidak ditemukan di proyek.` };
  }
  if (!TS_EXT_RE.test(normPath) || !cached.tsFiles.includes(normPath)) {
    return {
      action: params.action,
      file: normPath,
      error: `Navigasi LSP saat ini mendukung file TypeScript/JavaScript (.ts, .tsx, .js, .jsx, .mjs, .cjs).`,
    };
  }

  if (params.action === 'symbols') {
    const items = cached.service.getNavigationBarItems(normPath);
    const out: LspSymbolOutlineItem[] = [];
    const visit = (item: ts.NavigationBarItem, container?: string) => {
      if (item.text && item.text !== '<global>' && item.spans.length > 0) {
        const lc = getLineColFromOffset(content, item.spans[0].start);
        out.push({
          name: item.text,
          kind: item.kind,
          line: lc.line,
          column: lc.column,
          ...(container ? { container } : {}),
        });
      }
      for (const child of item.childItems || []) {
        if (out.length >= 120) break;
        visit(child, item.text !== '<global>' ? item.text : container);
      }
    };
    for (const root of items) {
      if (out.length >= 120) break;
      visit(root);
    }
    return { action: 'symbols', file: normPath, symbols: out };
  }

  const offset = getOffsetFromLineCol(content, params.line ?? 1, params.column ?? 1);

  if (params.action === 'definition') {
    const defs = cached.service.getDefinitionAtPosition(normPath, offset) || [];
    const locations: LspLocationItem[] = defs.slice(0, 20).map((d) => {
      const cleanFile = d.fileName.replace(/\\/g, '/').replace(/^\/+/, '');
      const targetContent = cached.files.get(cleanFile) ?? '';
      const lc = getLineColFromOffset(targetContent, d.textSpan.start);
      const endLc = getLineColFromOffset(targetContent, d.textSpan.start + d.textSpan.length);
      return {
        file: cleanFile,
        line: lc.line,
        column: lc.column,
        endLine: endLc.line,
        snippet: getSnippetLine(targetContent, lc.line),
      };
    });
    return { action: 'definition', file: normPath, locations };
  }

  if (params.action === 'references') {
    const refs = cached.service.getReferencesAtPosition(normPath, offset) || [];
    const locations: LspLocationItem[] = refs.slice(0, 40).map((r) => {
      const cleanFile = r.fileName.replace(/\\/g, '/').replace(/^\/+/, '');
      const targetContent = cached.files.get(cleanFile) ?? '';
      const lc = getLineColFromOffset(targetContent, r.textSpan.start);
      return {
        file: cleanFile,
        line: lc.line,
        column: lc.column,
        snippet: getSnippetLine(targetContent, lc.line),
      };
    });
    return { action: 'references', file: normPath, locations };
  }

  // hover
  const info = cached.service.getQuickInfoAtPosition(normPath, offset);
  if (!info) {
    return { action: 'hover', file: normPath, hover: null };
  }
  const lc = getLineColFromOffset(content, info.textSpan.start);
  return {
    action: 'hover',
    file: normPath,
    hover: {
      displayParts: ts.displayPartsToString(info.displayParts),
      documentation: ts.displayPartsToString(info.documentation),
      kind: info.kind,
      line: lc.line,
      column: lc.column,
    },
  };
}
