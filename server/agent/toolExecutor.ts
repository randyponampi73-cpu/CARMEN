import fs from 'node:fs';
import { asyncDb } from '../db';
import { backendRuntimeManager } from '../runtime/backendRuntime';
import { formatBrowserVerificationReportForAgent, verifyProjectInBrowserAsync } from '../runtime/browserVerifier';
import { inspectPreviewEntryHealth } from '../runtime/preview';
import {
  detectProjectRuntimeAdapter,
  probeApkBuildCapability,
  probeBinaryToolchain,
} from '../runtime/projectRuntimeAdapters';
import { isDesktopNativeHostRunnerEnabled } from '../runtime/isolation';
import { runtimeManager } from '../runtime/runtimeAdapter';
import { provisionProjectServicesAsync } from '../runtime/serviceProvisioner';
import {
  ensureProjectDependenciesInstalled,
  formatDependenciesMissingError,
  getWorkspacePaths,
  inspectMissingBuildDependencies,
  isMissingDependenciesRuntimeFailure,
  projectRuntime,
} from '../runtime/sandbox';
import { normalizeProjectPath, scrubSecrets, sha256, validateSqlSchemaSafe, validateTenantWorkspacePath } from '../security';
import {
  extractSqlTablesFromContent,
  getEngineeringMemoryAsync,
  queryCodeIndex,
  refreshProjectCodeIndexAsync,
  type CodeIndexQueryKind,
} from './codeMemory';
import { setProjectMemoryAsync } from './projectMemory';
import { authorizeRoleToolCall, type RoleExecutionGuardContext } from './roles';
import { validateToolArguments } from './toolRegistry';
import {
  formatWebFetchToolOutput,
  formatWebSearchToolOutput,
  webFetch,
  webSearch,
  WebToolError,
  type SearchProvider,
  type WebCallBudget,
  type WebNetworkOptions,
} from './webTools';
import { callApprovedMcpToolAsync, type McpExecutionDeps } from '../mcp/manager';
import {
  formatByteLimitLabel,
  formatFileSlice,
  MAX_PROJECT_FILES,
  MAX_PROJECT_FILE_BYTES,
  type AgentErrorClass,
} from './orchestratorPolicy';
import {
  captureWorkspaceSnapshotMapAsync,
  getPreTurnCheckpoint,
  restoreWorkspaceSnapshotMapAsync,
} from './sessionState';
import { hydrateVersionSnapshotAsync } from './versionSnapshots';

export const DEFAULT_WRITE_FILE_OVERWRITE_LINE_LIMIT = 300;

export function getWriteFileOverwriteLineLimit(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.CARMEN_WRITE_FILE_OVERWRITE_LINE_LIMIT || DEFAULT_WRITE_FILE_OVERWRITE_LINE_LIMIT);
  return Number.isFinite(raw) && raw >= 50 && raw <= 2000 ? Math.floor(raw) : DEFAULT_WRITE_FILE_OVERWRITE_LINE_LIMIT;
}

export function userPromptRequestsFullRewrite(prompt: string): boolean {
  const text = String(prompt || '');
  return /\b(?:tulis\s+ulang\s+(?:total|semua|seluruh|penuh|dari\s+awal)|rewrite\s+(?:the\s+)?(?:entire|whole|full)\s+file|replace\s+(?:the\s+)?(?:entire|whole)\s+file|from\s+scratch|bangun\s+ulang\s+penuh)\b/i.test(
    text
  );
}

export interface WriteFileGuardEvaluation {
  action: 'allow' | 'warn' | 'reject';
  existingLines: number;
  nextLines: number;
  lineLimit: number;
  message?: string;
}

/**
 * Evaluates whether a `write_file` call is attempting to blindly overwrite an existing large
 * file (>~300 lines) instead of applying surgical patches via `edit_file`.
 * Supports progressive rollout via `CARMEN_WRITE_FILE_GUARD_MODE=warn|enforce` (default `enforce`),
 * always logging a warning before rejecting and bypassing when `allowFullRewrite` is true.
 */
export function evaluateWriteFileOverwriteGuard(params: {
  path: string;
  existingContent: string | null;
  nextContent: string;
  allowFullRewrite?: boolean;
  lineLimit?: number;
  mode?: 'warn' | 'enforce';
}): WriteFileGuardEvaluation {
  const lineLimit = params.lineLimit ?? getWriteFileOverwriteLineLimit();
  const nextLines = params.nextContent ? params.nextContent.split(/\r?\n/).length : 0;
  if (params.existingContent === null) {
    return { action: 'allow', existingLines: 0, nextLines, lineLimit };
  }
  const existingLines = params.existingContent ? params.existingContent.split(/\r?\n/).length : 0;
  if (params.allowFullRewrite || Math.max(existingLines, nextLines) <= lineLimit) {
    return { action: 'allow', existingLines, nextLines, lineLimit };
  }
  const envMode = (process.env.CARMEN_WRITE_FILE_GUARD_MODE || '').trim().toLowerCase();
  const effectiveMode: 'warn' | 'enforce' =
    params.mode ?? (envMode === 'warn' ? 'warn' : 'enforce');
  const message =
    `WRITE_FILE_OVERWRITE_GUARD: File "${params.path}" sudah ada (${existingLines} baris) dan penulisan ulang penuh (${nextLines} baris) melebihi batas ~${lineLimit} baris. ` +
    `Gunakan \`edit_file\` untuk patch minimal yang terarah, atau pecah kode baru menjadi modul terpisah (<= ~250 baris) kecuali pengguna jelas meminta tulis ulang total.`;
  return {
    action: effectiveMode === 'warn' ? 'warn' : 'reject',
    existingLines,
    nextLines,
    lineLimit,
    message,
  };
}

import {
  compileSafeGlob,
  executeFase2ToolAsync,
  type Fase2ToolRuntimeDeps,
  type TodoItemRecord,
} from './fase2ToolHandlers';
import { findConflictingSubagentFileLock } from './fileLockManager';
import type { UserQuestionRequestEvent } from './interactionGate';
import { invalidateProjectLspCache } from './lspService';
import type { RecordedToolOutcome, RequirementChecklistItem } from './requirementChecklist';

export type { TodoItemRecord };

export interface WebToolExecutionOptions {
  budget?: WebCallBudget;
  provider?: SearchProvider;
  network?: Pick<WebNetworkOptions, 'lookupFn' | 'transportFn' | 'timeoutMs' | 'maxRedirects'>;
  mcpDeps?: McpExecutionDeps;
  allowFullRewrite?: boolean;
  writeGuardMode?: 'warn' | 'enforce';
  autoInstallDependencies?: boolean;
  lockOwnerId?: string;
  userId?: string;
  sessionId?: string;
  interactiveMode?: boolean;
  onUserQuestion?: (event: UserQuestionRequestEvent) => void;
  onTodoUpdate?: (items: TodoItemRecord[]) => void;
  checklistRef?: { items: RequirementChecklistItem[] };
  recordedTools?: RecordedToolOutcome[];
  onChecklistUpdate?: (items: RequirementChecklistItem[]) => void;
  spawnSubagentFn?: Fase2ToolRuntimeDeps['spawnSubagentFn'];
}

const VERIFICATION_SEGMENT_PATTERNS: RegExp[] = [
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|test|lint|typecheck|type-check|check|tsc|vitest|jest|eslint|biome|playwright|verify)(?:[:\s-]|$)/i,
  /^(?:npm|pnpm|yarn)\s+t(?:\s|$)/i,
  /^(?:npx|bunx|pnpm\s+exec|yarn)\s+(?:--no-install\s+|-y\s+)?(?:tsc|vitest|jest|eslint|biome|playwright|svelte-check|vue-tsc|vite\s+build|next\s+build|astro\s+build|nuxt\s+build|tsx\s+--test)(?:\s|$)/i,
  /^(?:node|tsx)\s+.*--test(?:\s|$)/i,
  /^(?:tsc|eslint|vitest|jest|biome|pytest|mypy|ruff|flake8|svelte-check|vue-tsc)(?:\s|$)/i,
  /^(?:vite|next|astro|nuxt|webpack|rollup|esbuild)\s+build(?:\s|$)/i,
  /^(?:cargo\s+(?:test|build|check|clippy)|go\s+(?:test|build|vet)|make\s+(?:test|build|check|lint))(?:\s|$)/i,
];

export function isBuildOrTestVerificationCommand(cmd: string): boolean {
  const trimmed = String(cmd || '').trim();
  if (!trimmed) return false;
  return trimmed
    .split(/\s*(?:&&|\|\||;|\r?\n)\s*/)
    .some((seg) => {
      const s = seg.trim();
      return s.length > 0 && VERIFICATION_SEGMENT_PATTERNS.some((re) => re.test(s));
    });
}

export async function findProjectLockedPathAsync(projectId: string, rawTargetPath: string): Promise<string | null> {
  const targetPath = normalizeProjectPath(rawTargetPath);
  if (!targetPath) return null;
  const row = await asyncDb.get<{ locked_paths_json?: unknown }>(
    'SELECT locked_paths_json FROM projects WHERE id = ?',
    projectId
  );
  const raw = row?.locked_paths_json;
  let locked: string[] = [];
  if (Array.isArray(raw)) {
    locked = raw.filter((v): v is string => typeof v === 'string');
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        locked = parsed.filter((v): v is string => typeof v === 'string');
      }
    } catch {
      locked = [];
    }
  }
  for (const lp of locked) {
    const clean = lp.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
    if (!clean) continue;
    if (targetPath === clean || targetPath.startsWith(`${clean}/`)) {
      return clean;
    }
  }
  return null;
}

export type SandboxPolicyDenialCategory =
  | 'network_tool'
  | 'inline_eval'
  | 'sensitive_path'
  | 'subshell'
  | 'file_redirect'
  | 'unsupported_pipe'
  | 'shell_operator'
  | 'disallowed_binary'
  | 'sandbox_unavailable'
  | 'generic_policy';

export function classifySandboxPolicyDenialPattern(cmd: string, output: string): SandboxPolicyDenialCategory {
  const c = String(cmd || '').trim();
  const o = String(output || '');
  if (/SANDBOX_ISOLATION_UNAVAILABLE/i.test(o)) return 'sandbox_unavailable';
  if (/(?:^|[\s;|&])(curl|wget|fetch|nc|netcat|ssh|scp|sftp)\b/i.test(c)) return 'network_tool';
  if (
    /^node\s+(?:.*\s)?(?:-(?:e|p|r)\b|--(?:eval|print|require|import|loader|experimental-loader|inspect|env-file)\b)/i.test(c) ||
    /(?:^|[\s;|&])node\s+.*\s-(?:e|p|r)\b/i.test(c) ||
    /(?:^|[\s;|&])python3?\s+.*(?:-c|--command)\b/i.test(c) ||
    /(?:^|[\s;|&])php\s+.*-[rBERF]\b/i.test(c)
  ) {
    return 'inline_eval';
  }
  if (
    /\/etc\/|\/etc\b|\/proc\/|\/proc\b|\/sys\/|\/sys\b|\/var\/run\/|docker\.sock|carmen\.db|\.\.\//i.test(c) ||
    /(?:^|[\s/'"])\.env(?!\.example\b)(?:\.[a-z0-9_-]+)?(?=$|[\s'"])/i.test(c)
  ) {
    return 'sensitive_path';
  }
  if (c.includes('$(') || c.includes('`')) return 'subshell';
  if (/(?:^|[\s])(?:1?>|>>|<)\s*\S/.test(c.replace(/\b2>\s*\/dev\/null\b/g, '').replace(/\b2>&1\b/g, ''))) {
    return 'file_redirect';
  }
  if (/[^|]\|[^|]/.test(c)) return 'unsupported_pipe';
  if (/[;&]|(\|\|)/.test(c)) return 'shell_operator';
  if (/tidak termasuk (?:dalam )?(?:daftar )?binar/i.test(o)) return 'disallowed_binary';
  return 'generic_policy';
}

export function buildSandboxPolicyAlternativeHint(
  cmd: string,
  output: string
): { category: SandboxPolicyDenialCategory; hint: string } {
  const category = classifySandboxPolicyDenialPattern(cmd, output);
  const hints: Record<SandboxPolicyDenialCategory, string> = {
    network_tool:
      '[ALTERNATIF WAJIB] `curl`/`wget`/tool jaringan diblokir keras di sandbox (`exitCode=126`). Gunakan `verify_browser` / `browser_action` untuk menguji aplikasi lokal, `web_fetch` / `web_search` untuk membaca dokumen web eksternal, atau `write_file` + `run_tests` (`npm test` / `node <file>.mjs`) untuk menguji handler API secara lokal.',
    inline_eval:
      '[ALTERNATIF WAJIB] Eksekusi inline (`node -e`, `python3 -c`, `php -r`) diblokir keras di sandbox (`exitCode=126`). Tulis skrip sementara dengan `write_file` (mis. `scripts/check.mjs`) lalu jalankan `run_command("node scripts/check.mjs")` atau gunakan `run_tests`.',
    sensitive_path:
      '[ALTERNATIF WAJIB] Akses ke `.env`, `/etc`, `/proc`, `/sys`, `docker.sock`, atau traversal `../` diblokir keras (`exitCode=126`). Simpan rahasia proyek melalui tabel `env_vars`, gunakan `.env.example` hanya untuk template, dan baca file proyek dengan `read_file`, `list_files`, `search_files`, atau `glob_files`.',
    subshell:
      '[ALTERNATIF WAJIB] Subshell (`$(...)` atau backtick) diblokir keras di sandbox (`exitCode=126`). Jalankan satu perintah sederhana per panggilan `run_command`, atau tulis skrip dengan `write_file` lalu jalankan `node <file>.mjs`.',
    file_redirect:
      '[ALTERNATIF WAJIB] Redirection tulis/baca file (`>`, `>>`, `<`) diblokir keras di sandbox (`exitCode=126`). Gunakan `write_file`, `edit_file`, atau `apply_patch` untuk membuat/mengubah file proyek, dan `read_file` untuk membacanya.',
    unsupported_pipe:
      '[ALTERNATIF WAJIB] Pipe umum (`|`) diblokir keras di sandbox (`exitCode=126`; hanya `| head -n <N>` / `| tail -n <N>` yang dinormalisasi otomatis). Gunakan `search_files` / `glob_files` / `read_file` dengan rentang baris (`start_line`/`end_line`) untuk menyaring output.',
    shell_operator:
      '[ALTERNATIF WAJIB] Kombinasi operator shell tidak valid atau melebihi batas 5 segmen (`exitCode=126`). Pecah menjadi panggilan `run_command` terpisah satu per satu, atau gunakan tool file bawaan (`list_files`, `read_file`, `search_files`, `write_file`, `edit_file`).',
    disallowed_binary:
      '[ALTERNATIF WAJIB] Binari ini tidak diizinkan di sandbox (`exitCode=126`). Gunakan tool bawaan CARMEN (`list_files`, `read_file`, `search_files`, `glob_files`, `write_file`, `edit_file`, `apply_patch`, `run_tests`, `build_project`, `verify_browser`) atau perintah `node`/`npm`/`npx`/`python3`/`go` yang diizinkan.',
    sandbox_unavailable:
      '[ALTERNATIF WAJIB] Isolasi OS sandbox tidak tersedia di host ini (fail-closed). Jangan mengulang perintah; laporkan kondisi infrastruktur sandbox kepada pengguna.',
    generic_policy:
      '[ALTERNATIF WAJIB] Perintah ditolak oleh kebijakan keamanan sandbox (`exitCode=126`). Gunakan tool bawaan CARMEN (`read_file`, `write_file`, `edit_file`, `list_files`, `search_files`, `run_tests`, `build_project`, `verify_browser`) alih-alih mengulang perintah shell yang sama.',
  };
  return { category, hint: hints[category] };
}

export async function executeTool(
  projectId: string,
  name: string,
  args: Record<string, unknown>,
  activeSecrets: string[],
  signal?: AbortSignal,
  roleContext?: RoleExecutionGuardContext,
  webOptions?: WebToolExecutionOptions
): Promise<{
  ok: boolean;
  target: string;
  result: string;
  mutated: boolean;
  isVerificationCmd?: boolean;
  errorClass?: AgentErrorClass;
  policyDenialCategory?: SandboxPolicyDenialCategory;
}> {
  if (signal?.aborted) {
    return { ok: false, target: name, result: 'Eksekusi tool dibatalkan oleh pengguna.', mutated: false, errorClass: 'cancelled' };
  }
  const validation = validateToolArguments(name, args);
  if (!validation.valid) {
    const rawTarget = String((args && typeof args === 'object' ? args.path || args.cmd || args.url || args.query : '') || name);
    return {
      ok: false,
      target: scrubSecrets(rawTarget, activeSecrets),
      result: validation.error || `Argumen tool "${name}" tidak valid.`,
      mutated: false,
      errorClass: 'validation',
    };
  }
  const safeArgs = validation.normalizedArgs;

  if (roleContext) {
    const authz = authorizeRoleToolCall({
      role: roleContext.role,
      toolName: name,
      args: safeArgs,
      state: roleContext.state,
      ownedFiles: roleContext.ownedFiles,
      enforceOwnedFiles: roleContext.enforceOwnedFiles,
      deployAuthorized: roleContext.deployAuthorized,
      currentStateToolCalls: roleContext.currentStateToolCalls,
      currentStateWebCalls: roleContext.currentStateWebCalls,
    });
    if (!authz.allowed) {
      const rawTarget = String((safeArgs.path || safeArgs.cmd || safeArgs.url || safeArgs.query || name) ?? name);
      return {
        ok: false,
        target: scrubSecrets(rawTarget, activeSecrets),
        result: `[ROLE_DENIED:${authz.code}] ${authz.reason}`,
        mutated: false,
        errorClass: 'permission',
      };
    }
  }

  if (name === 'list_files') {
    const rawDir = String(safeArgs.dir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
    const normDir = rawDir ? normalizeProjectPath(rawDir) : '';
    if (rawDir && !normDir) {
      return { ok: false, target: rawDir, result: 'Path direktori tidak valid.', mutated: false };
    }
    if (normDir && (normDir === '.carmen_attachments' || normDir.startsWith('.carmen_attachments/'))) {
      const { workspaceDir } = getWorkspacePaths(projectId);
      const check = validateTenantWorkspacePath(workspaceDir, normDir);
      if (!check.valid || !check.resolvedPath || !fs.existsSync(check.resolvedPath)) {
        return { ok: true, target: normDir, result: '(kosong)', mutated: false };
      }
      try {
        const entries = fs.readdirSync(check.resolvedPath).sort().slice(0, 100).map((f) => `${normDir}/${f}`);
        return { ok: true, target: normDir, result: entries.join('\n') || '(kosong)', mutated: false };
      } catch {
        return { ok: true, target: normDir, result: '(kosong)', mutated: false };
      }
    }
    const rows = await asyncDb.all<{ path: string }>(
      'SELECT path FROM project_files WHERE project_id = ? ORDER BY path',
      projectId
    );
    const filtered = normDir
      ? rows.filter((r) => r.path === normDir || r.path.startsWith(`${normDir}/`))
      : rows;
    const LIST_CAP = 500;
    const shown = filtered.slice(0, LIST_CAP).map((f) => f.path);
    if (filtered.length > LIST_CAP) {
      shown.push(`... (+${filtered.length - LIST_CAP} file lainnya; gunakan parameter dir untuk mempersempit)`);
    }
    return {
      ok: true,
      target: normDir || '/',
      result: shown.join('\n') || '(kosong)',
      mutated: false,
    };
  }

  if (name === 'search_files') {
    const query = String(safeArgs.query || '').trim();
    const rawDir = String(safeArgs.dir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
    const normDir = rawDir ? normalizeProjectPath(rawDir) : '';
    if (rawDir && !normDir) {
      return { ok: false, target: rawDir, result: 'Path direktori pencarian tidak valid.', mutated: false };
    }
    if (!query || query.length > 200) {
      return { ok: false, target: query || '(kosong)', result: 'Query pencarian harus 1–200 karakter.', mutated: false };
    }
    const useRegex = safeArgs.regex === true;
    const caseSensitive = safeArgs.case_sensitive === true;
    const filesOnly = safeArgs.files_only === true;
    const contextLines =
      typeof safeArgs.context_lines === 'number' && Number.isFinite(safeArgs.context_lines)
        ? Math.max(0, Math.min(5, Math.floor(safeArgs.context_lines)))
        : 0;
    const maxResults =
      typeof safeArgs.max_results === 'number' && Number.isFinite(safeArgs.max_results)
        ? Math.max(1, Math.min(200, Math.floor(safeArgs.max_results)))
        : 50;
    const includeGlob = typeof safeArgs.include_glob === 'string' && safeArgs.include_glob.trim()
      ? compileSafeGlob(safeArgs.include_glob.trim())
      : null;
    if (typeof safeArgs.include_glob === 'string' && safeArgs.include_glob.trim() && !includeGlob) {
      return { ok: false, target: query, result: 'Pola include_glob tidak valid.', mutated: false, errorClass: 'validation' };
    }

    let matcher: RegExp | null = null;
    if (useRegex) {
      try {
        matcher = new RegExp(query, caseSensitive ? '' : 'i');
      } catch (err) {
        return {
          ok: false,
          target: query,
          result: `Regex pencarian tidak valid: ${err instanceof Error ? err.message : String(err)}`,
          mutated: false,
          errorClass: 'validation',
        };
      }
    }

    // Use SQL LIKE prefilter for literal queries on large repos so we avoid loading unrelated files into memory
    const rows = !useRegex
      ? await asyncDb.all<{ path: string; content: string }>(
          caseSensitive
            ? 'SELECT path, content FROM project_files WHERE project_id = ? AND content LIKE ? ORDER BY path'
            : 'SELECT path, content FROM project_files WHERE project_id = ? AND LOWER(content) LIKE ? ORDER BY path',
          projectId,
          `%${(caseSensitive ? query : query.toLowerCase()).replace(/[\\%_]/g, '\\$&')}%`
        ).catch(async () =>
          await asyncDb.all<{ path: string; content: string }>(
            'SELECT path, content FROM project_files WHERE project_id = ? ORDER BY path',
            projectId
          )
        )
      : await asyncDb.all<{ path: string; content: string }>(
          'SELECT path, content FROM project_files WHERE project_id = ? ORDER BY path',
          projectId
        );

    const needle = caseSensitive ? query : query.toLowerCase();
    const matches: string[] = [];
    const matchedFiles = new Set<string>();
    for (const row of rows) {
      if (normDir && row.path !== normDir && !row.path.startsWith(`${normDir}/`)) continue;
      if (includeGlob && !includeGlob.test(row.path)) continue;
      const lines = row.content.split('\n');
      let fileMatched = false;
      for (let idx = 0; idx < lines.length; idx += 1) {
        const lineText = lines[idx];
        const hit = matcher
          ? matcher.test(lineText)
          : (caseSensitive ? lineText : lineText.toLowerCase()).includes(needle);
        if (!hit) continue;
        fileMatched = true;
        if (filesOnly) {
          matchedFiles.add(row.path);
          break;
        }
        if (contextLines > 0) {
          const from = Math.max(0, idx - contextLines);
          const to = Math.min(lines.length - 1, idx + contextLines);
          for (let c = from; c <= to; c += 1) {
            const sep = c === idx ? ':' : '-';
            matches.push(`${row.path}${sep}${c + 1}${sep} ${lines[c].trim().slice(0, 160)}`);
          }
          matches.push('--');
        } else {
          matches.push(`${row.path}:${idx + 1}: ${lineText.trim().slice(0, 160)}`);
        }
        if (matches.length >= maxResults) break;
      }
      if (filesOnly && fileMatched && matchedFiles.size >= maxResults) break;
      if (!filesOnly && matches.length >= maxResults) break;
    }
    const output = filesOnly
      ? Array.from(matchedFiles).join('\n')
      : matches.join('\n');
    return {
      ok: true,
      target: query,
      result: output || `Tidak ditemukan kecocokan untuk "${query}".`,
      mutated: false,
    };
  }

  const checkProjectPathLockedAsync = async (targetPath: string): Promise<string | null> => {
    const userLock = await findProjectLockedPathAsync(projectId, targetPath);
    if (userLock) return userLock;
    const subLock = findConflictingSubagentFileLock(projectId, targetPath, webOptions?.lockOwnerId);
    if (subLock) return `subagent:${subLock.ownerId} (${subLock.lockedPath})`;
    return null;
  };

  if (name === 'create_directory') {
    const norm = normalizeProjectPath(String(safeArgs.path || '').replace(/\/+$/, ''));
    if (!norm) {
      return { ok: false, target: String(safeArgs.path || ''), result: 'Path direktori tidak valid.', mutated: false };
    }
    const matchedLock = await checkProjectPathLockedAsync(norm);
    if (matchedLock) {
      return {
        ok: false,
        target: norm,
        result: `FILE_LOCKED: Path "${norm}" dilindungi oleh kunci pengguna ("${matchedLock}") dan tidak boleh dimodifikasi oleh AI.`,
        mutated: false,
      };
    }
    const keepPath = `${norm}/.gitkeep`;
    const existing = await asyncDb.get<{ id: string }>(
      'SELECT id FROM project_files WHERE project_id = ? AND path = ?',
      projectId,
      keepPath
    );
    if (!existing) {
      const countRow = await asyncDb.get<{ c: number | string }>(
        'SELECT COUNT(*) as c FROM project_files WHERE project_id = ?',
        projectId
      );
      if (Number(countRow?.c ?? 0) >= MAX_PROJECT_FILES) {
        return { ok: false, target: norm, result: `Batas maksimal ${MAX_PROJECT_FILES} file per proyek tercapai.`, mutated: false };
      }
      await asyncDb.run(
        `INSERT INTO project_files (id, project_id, path, content, hash) VALUES (?, ?, ?, '', ?)`,
        crypto.randomUUID(),
        projectId,
        keepPath,
        sha256('')
      );
    }
    await projectRuntime.syncWorkspaceToDiskAsync(projectId);
    return { ok: true, target: norm, result: `Direktori ${norm} berhasil dibuat.`, mutated: true };
  }

  if (name === 'update_project_memory') {
    const res = await setProjectMemoryAsync(projectId, String(safeArgs.content ?? ''), activeSecrets);
    return { ok: res.ok, target: 'catatan proyek', result: res.result, mutated: false };
  }

  if (name === 'read_file') {
    const norm = normalizeProjectPath(String(safeArgs.path || ''));
    if (!norm) return { ok: false, target: String(safeArgs.path || ''), result: 'Path file tidak valid.', mutated: false };
    if (norm.startsWith('.carmen_attachments/')) {
      const { workspaceDir } = getWorkspacePaths(projectId);
      const check = validateTenantWorkspacePath(workspaceDir, norm);
      if (!check.valid || !check.resolvedPath) {
        return { ok: false, target: norm, result: check.reason || 'Akses lampiran ditolak.', mutated: false };
      }
      const targetFile =
        norm.toLowerCase().endsWith('.pdf') && fs.existsSync(`${check.resolvedPath}.extracted.txt`)
          ? `${check.resolvedPath}.extracted.txt`
          : check.resolvedPath;
      if (!fs.existsSync(targetFile) || !fs.statSync(targetFile).isFile()) {
        return { ok: false, target: norm, result: `Lampiran ${norm} tidak ditemukan.`, mutated: false };
      }
      const stat = fs.statSync(targetFile);
      if (stat.size > 5 * 1024 * 1024) {
        return { ok: false, target: norm, result: `Lampiran ${norm} melebihi batas pembacaan 5 MB.`, mutated: false };
      }
      const rawBuf = fs.readFileSync(targetFile);
      const text = rawBuf.toString('utf8', 0, Math.min(rawBuf.length, 256 * 1024));
      return {
        ok: true,
        target: norm,
        result: formatFileSlice(text, safeArgs.start_line, safeArgs.end_line),
        mutated: false,
      };
    }
    const row = await asyncDb.get<{ content: string }>(
      'SELECT content FROM project_files WHERE project_id = ? AND path = ?',
      projectId,
      norm
    );
    if (!row) return { ok: false, target: norm, result: `File ${norm} tidak ditemukan.`, mutated: false };
    return {
      ok: true,
      target: norm,
      result: formatFileSlice(row.content, safeArgs.start_line, safeArgs.end_line),
      mutated: false,
    };
  }

  if (name === 'write_file') {
    const norm = normalizeProjectPath(String(safeArgs.path || ''));
    if (!norm) return { ok: false, target: String(safeArgs.path || ''), result: 'Path file tidak valid.', mutated: false };
    const matchedLock = await checkProjectPathLockedAsync(norm);
    if (matchedLock) {
      return {
        ok: false,
        target: norm,
        result: `FILE_LOCKED: Path "${norm}" dilindungi oleh kunci pengguna ("${matchedLock}") dan tidak boleh ditulis oleh AI.`,
        mutated: false,
      };
    }
    if (safeArgs.content === undefined || safeArgs.content === null) {
      return { ok: false, target: norm, result: 'Argumen content wajib diisi untuk write_file.', mutated: false };
    }
    const rawContent = String(safeArgs.content);
    if (Buffer.byteLength(rawContent, 'utf8') > MAX_PROJECT_FILE_BYTES) {
      return {
        ok: false,
        target: norm,
        result: `Ukuran file melebihi batas maksimal ${formatByteLimitLabel(MAX_PROJECT_FILE_BYTES)}.`,
        mutated: false,
      };
    }
    const content = scrubSecrets(rawContent, activeSecrets);
    const wasRedacted = content !== rawContent;
    const existing = await asyncDb.get<{ id: string; content: string }>(
      'SELECT id, content FROM project_files WHERE project_id = ? AND path = ?',
      projectId,
      norm
    );
    const guard = evaluateWriteFileOverwriteGuard({
      path: norm,
      existingContent: existing ? existing.content : null,
      nextContent: content,
      allowFullRewrite: webOptions?.allowFullRewrite,
      mode: webOptions?.writeGuardMode,
    });
    if (guard.action === 'warn' || guard.action === 'reject') {
      projectRuntime.appendLog(
        projectId,
        'dev',
        'warn',
        `[write_file_guard] ${guard.message || `Overwrite file besar "${norm}" terdeteksi.`}`
      );
      if (guard.action === 'reject') {
        return {
          ok: false,
          target: norm,
          result: guard.message || `Gunakan edit_file untuk mengubah file "${norm}".`,
          mutated: false,
          errorClass: 'validation',
        };
      }
    }
    if (existing) {
      await asyncDb.run(
        `UPDATE project_files SET content = ?, hash = ?, updated_at = datetime('now') WHERE id = ?`,
        content,
        sha256(content),
        existing.id
      );
    } else {
      const countRow = await asyncDb.get<{ c: number | string }>(
        'SELECT COUNT(*) as c FROM project_files WHERE project_id = ?',
        projectId
      );
      if (Number(countRow?.c ?? 0) >= MAX_PROJECT_FILES) {
        return { ok: false, target: norm, result: `Batas maksimal ${MAX_PROJECT_FILES} file per proyek tercapai.`, mutated: false };
      }
      await asyncDb.run(
        `INSERT INTO project_files (id, project_id, path, content, hash) VALUES (?, ?, ?, ?, ?)`,
        crypto.randomUUID(),
        projectId,
        norm,
        content,
        sha256(content)
      );
    }
    await asyncDb.run(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`, projectId);
    invalidateProjectLspCache(projectId);
    if (norm === 'schema.sql') {
      const sync = await projectRuntime.syncSchemaAsync(projectId);
      if (!sync.ok) {
        return { ok: false, target: norm, result: `File ${norm} ditulis, tetapi schema SQL gagal: ${sync.error}`, mutated: true };
      }
    }
    const redactionNote = wasRedacted
      ? ' Peringatan: pola rahasia/API key terdeteksi dan otomatis disamarkan menjadi [REDACTED_KEY].'
      : '';
    const guardWarnNote = guard.action === 'warn' && guard.message ? ` ${guard.message}` : '';
    return {
      ok: true,
      target: norm,
      result: `File ${norm} berhasil ditulis (${content.length} karakter).${redactionNote}${guardWarnNote}`,
      mutated: true,
    };
  }

  if (name === 'edit_file') {
    const norm = normalizeProjectPath(String(safeArgs.path || ''));
    if (!norm) return { ok: false, target: String(safeArgs.path || ''), result: 'Path file tidak valid.', mutated: false };
    const matchedLock = await checkProjectPathLockedAsync(norm);
    if (matchedLock) {
      return {
        ok: false,
        target: norm,
        result: `FILE_LOCKED: Path "${norm}" dilindungi oleh kunci pengguna ("${matchedLock}") dan tidak boleh diedit oleh AI.`,
        mutated: false,
      };
    }
    const row = await asyncDb.get<{ id: string; content: string }>(
      'SELECT id, content FROM project_files WHERE project_id = ? AND path = ?',
      projectId,
      norm
    );
    if (!row) return { ok: false, target: norm, result: `File ${norm} tidak ditemukan.`, mutated: false };
    const rawSearch = String(safeArgs.search || safeArgs.find || '');
    const rawReplace = String(safeArgs.replace ?? '');
    const replace = scrubSecrets(rawReplace, activeSecrets);
    const wasRedacted = replace !== rawReplace;

    let search = rawSearch;
    let effectiveReplace = replace;
    if (search && !row.content.includes(search) && row.content.includes('\r\n') && !search.includes('\r\n')) {
      const crlfSearch = search.replace(/\n/g, '\r\n');
      if (row.content.includes(crlfSearch)) {
        search = crlfSearch;
        effectiveReplace = replace.replace(/\r?\n/g, '\r\n');
      }
    }

    const firstIdx = search ? row.content.indexOf(search) : -1;
    if (firstIdx === -1) {
      return { ok: false, target: norm, result: `Teks target tidak ditemukan di ${norm}.`, mutated: false };
    }
    const replaceAll = safeArgs.replace_all === true;
    let nextContent: string;
    if (replaceAll) {
      nextContent = row.content.split(search).join(effectiveReplace);
    } else {
      const secondIdx = row.content.indexOf(search, firstIdx + search.length);
      if (secondIdx !== -1) {
        return {
          ok: false,
          target: norm,
          result: `Teks target ditemukan lebih dari satu kali di ${norm} sehingga ambigu. Sertakan baris konteks di sekitarnya agar unik atau set replace_all=true.`,
          mutated: false,
        };
      }
      nextContent =
        row.content.slice(0, firstIdx) + effectiveReplace + row.content.slice(firstIdx + search.length);
    }
    if (Buffer.byteLength(nextContent, 'utf8') > MAX_PROJECT_FILE_BYTES) {
      return {
        ok: false,
        target: norm,
        result: `Ukuran file hasil edit melebihi batas maksimal ${formatByteLimitLabel(MAX_PROJECT_FILE_BYTES)}.`,
        mutated: false,
      };
    }
    await asyncDb.run(
      `UPDATE project_files SET content = ?, hash = ?, updated_at = datetime('now') WHERE id = ?`,
      nextContent,
      sha256(nextContent),
      row.id
    );
    await asyncDb.run(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`, projectId);
    invalidateProjectLspCache(projectId);
    if (norm === 'schema.sql') {
      const sync = await projectRuntime.syncSchemaAsync(projectId);
      if (!sync.ok) {
        return { ok: false, target: norm, result: `File ${norm} diperbarui, tetapi schema SQL gagal: ${sync.error}`, mutated: true };
      }
    }
    const redactionNote = wasRedacted
      ? ' Peringatan: pola rahasia/API key terdeteksi dan otomatis disamarkan menjadi [REDACTED_KEY].'
      : '';
    return { ok: true, target: norm, result: `File ${norm} berhasil diperbarui.${redactionNote}`, mutated: true };
  }

  if (name === 'delete_file') {
    const norm = normalizeProjectPath(String(safeArgs.path || ''));
    if (!norm) return { ok: false, target: String(safeArgs.path || ''), result: 'Path file tidak valid.', mutated: false };
    const matchedLock = await checkProjectPathLockedAsync(norm);
    if (matchedLock) {
      return {
        ok: false,
        target: norm,
        result: `FILE_LOCKED: Path "${norm}" dilindungi oleh kunci pengguna ("${matchedLock}") dan tidak boleh dihapus oleh AI.`,
        mutated: false,
      };
    }
    const info = await asyncDb.run('DELETE FROM project_files WHERE project_id = ? AND path = ?', projectId, norm);
    if (!info.changes) {
      return { ok: false, target: norm, result: `File ${norm} tidak ditemukan.`, mutated: false };
    }
    await asyncDb.run(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`, projectId);
    invalidateProjectLspCache(projectId);
    if (norm === 'schema.sql') {
      await projectRuntime.syncSchemaAsync(projectId);
    }
    await projectRuntime.syncWorkspaceToDiskAsync(projectId);
    return { ok: true, target: norm, result: `File ${norm} dihapus.`, mutated: true };
  }

  const formatSandboxIsolationNotice = (cmdLabel: string, rawOutput: string, driver?: string): string => {
    const activeCaps = runtimeManager.getActiveAdapter().getCapabilities();
    const isRemoteAdapter = activeCaps.id === 'remote-runner' && activeCaps.available;
    if (isDesktopNativeHostRunnerEnabled() && !rawOutput.includes('SANDBOX_ISOLATION_UNAVAILABLE')) {
      return rawOutput;
    }
    if (
      driver === 'restricted-host' ||
      rawOutput.includes('SANDBOX_ISOLATION_UNAVAILABLE') ||
      (!isRemoteAdapter && !projectRuntime.getIsolationCapabilities().osLevelIsolation)
    ) {
      return (
        `[SANDBOX_ISOLATION_UNAVAILABLE] Perintah "${cmdLabel}" tidak dapat dieksekusi karena isolasi sandbox tingkat OS (Docker/Podman atau Linux namespaces) tidak aktif di host ini. ` +
        `Aktifkan profil seccomp user-namespace (docker/seccomp-unshare.json) atau driver sandbox container agar build/test dapat berjalan.\n` +
        rawOutput
      );
    }
    return rawOutput;
  };

  if (name === 'run_command') {
    const cmd = String(safeArgs.cmd || safeArgs.command || '').trim();
    if (!cmd) return { ok: false, target: '(kosong)', result: 'Perintah tidak boleh kosong.', mutated: false };
    const res = await runtimeManager.runCommandAsync(projectId, cmd, { signal, caller: 'agent' });
    const syncedNote =
      res.syncedFiles && res.syncedFiles.length > 0
        ? `\n[File disinkronkan ke proyek: ${res.syncedFiles.join(', ')}]`
        : '';
    const deletedNote =
      res.deletedFiles && res.deletedFiles.length > 0
        ? `\n[File dihapus dari proyek: ${res.deletedFiles.join(', ')}]`
        : '';
    const warningsNote =
      res.syncWarnings && res.syncWarnings.length > 0
        ? `\n${res.syncWarnings.join('\n')}`
        : '';
    const scrubbed = scrubSecrets(res.output, activeSecrets);
    const formatted = res.ok
      ? scrubbed
      : formatSandboxIsolationNotice(cmd, scrubbed, res.isolationDriver);
    const statusLabel = res.timedOut ? 'timeout' : res.killed ? 'stopped' : res.ok ? 'ok' : 'failed';
    const statusNote =
      !res.ok || res.timedOut || res.killed
        ? `\n[status=${statusLabel}, exitCode=${res.exitCode}]`
        : '';
    let resultText = `${formatted.slice(0, 7800)}${syncedNote}${deletedNote}${warningsNote}${statusNote}`;
    let errorClass: AgentErrorClass | undefined = !res.ok
      ? res.timedOut
        ? 'transient'
        : res.killed
          ? 'cancelled'
          : undefined
      : undefined;
    let policyDenialCategory: SandboxPolicyDenialCategory | undefined;
    const isPolicyDenial =
      !res.ok &&
      res.exitCode === 126 &&
      /kebijakan|ditolak|diblokir|tidak diizinkan|tidak termasuk|terlarang|SANDBOX_ISOLATION_UNAVAILABLE/i.test(formatted);
    if (isPolicyDenial) {
      errorClass = 'permission';
      const alt = buildSandboxPolicyAlternativeHint(cmd, formatted);
      policyDenialCategory = alt.category;
      if (alt.category !== 'sandbox_unavailable') {
        resultText = `${resultText}\n${alt.hint}`;
      }
    }
    if (!res.ok && !isPolicyDenial && isBuildOrTestVerificationCommand(cmd)) {
      const workspaceDir = await projectRuntime.syncWorkspaceToDiskAsync(projectId);
      if (isMissingDependenciesRuntimeFailure(scrubbed, workspaceDir)) {
        const depInfo = inspectMissingBuildDependencies(workspaceDir);
        resultText = formatDependenciesMissingError(cmd, depInfo.missingPackages, depInfo.installCommand, resultText.slice(0, 1200));
        errorClass = 'validation';
      }
    }
    return {
      ok: res.ok,
      target: cmd,
      result: resultText,
      mutated: Boolean(
        (res.syncedFiles && res.syncedFiles.length > 0) ||
          (res.deletedFiles && res.deletedFiles.length > 0)
      ),
      isVerificationCmd: res.exitCode !== 126 && isBuildOrTestVerificationCommand(cmd),
      ...(errorClass ? { errorClass } : {}),
      ...(policyDenialCategory ? { policyDenialCategory } : {}),
    };
  }

  if (name === 'install_dependencies') {
    const rawPkgs = String(safeArgs.packages || '').trim();
    const pkgTokens = rawPkgs
      ? rawPkgs.split(/\s+/).filter((p) => /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+(@[a-z0-9._^~-]+)?$/i.test(p))
      : [];
    if (rawPkgs && pkgTokens.length === 0) {
      return { ok: false, target: rawPkgs, result: 'Format nama paket tidak valid.', mutated: false };
    }
    const pm =
      safeArgs.package_manager === 'pnpm' || safeArgs.package_manager === 'yarn'
        ? safeArgs.package_manager
        : 'npm';
    const action = safeArgs.action === 'uninstall' ? 'uninstall' : 'install';
    const isDev = safeArgs.dev === true;
    let cmd: string;
    if (action === 'uninstall') {
      if (pkgTokens.length === 0) {
        return { ok: false, target: action, result: 'Sebutkan nama paket yang ingin dihapus.', mutated: false, errorClass: 'validation' };
      }
      cmd = pm === 'yarn' ? `yarn remove ${pkgTokens.join(' ')}` : `${pm} remove ${pkgTokens.join(' ')}`;
    } else if (pkgTokens.length > 0) {
      const devFlag = isDev ? (pm === 'yarn' ? ' -D' : ' --save-dev') : '';
      cmd = pm === 'yarn' ? `yarn add${devFlag} ${pkgTokens.join(' ')}` : `${pm} ${pm === 'pnpm' ? 'add' : 'install'}${devFlag} ${pkgTokens.join(' ')}`;
    } else {
      cmd = `${pm} install`;
    }
    const res = await runtimeManager.runCommandAsync(projectId, cmd, { signal, caller: 'install' });
    const syncedNote =
      res.syncedFiles && res.syncedFiles.length > 0
        ? `\n[File disinkronkan ke proyek: ${res.syncedFiles.join(', ')}]`
        : '';
    const formatted = formatSandboxIsolationNotice(cmd, scrubSecrets(res.output, activeSecrets), res.isolationDriver);
    return {
      ok: res.ok,
      target: cmd,
      result: `${formatted.slice(0, 7800)}${syncedNote}`,
      mutated: Boolean(res.syncedFiles && res.syncedFiles.length > 0),
      isVerificationCmd: true,
    };
  }

  if (name === 'run_tests' || name === 'build_project') {
    const projectRow = await asyncDb.get<{ stack: string }>('SELECT stack FROM projects WHERE id = ?', projectId);
    const projectPaths = (await asyncDb.all<{ path: string }>('SELECT path FROM project_files WHERE project_id = ?', projectId)).map(
      (r) => r.path
    );
    const runtimeAdapter = detectProjectRuntimeAdapter(projectPaths, projectRow?.stack || '');
    const adapterCmds = runtimeAdapter.getCommands(projectPaths);
    const isNodeAdapter =
      runtimeAdapter.id === 'node-web' ||
      runtimeAdapter.id === 'node-api-worker' ||
      runtimeAdapter.id === 'cli-library' ||
      runtimeAdapter.id === 'mobile-expo';

    let targetCmd = name === 'run_tests' ? 'npm test' : 'npm run build';
    if (!isNodeAdapter) {
      targetCmd = (name === 'run_tests' ? adapterCmds.test : adapterCmds.build) || targetCmd;
    } else if (name === 'run_tests') {
      const rawScript = typeof safeArgs.script === 'string' ? safeArgs.script.trim() : '';
      const rawTarget = typeof safeArgs.target === 'string' ? safeArgs.target.trim() : '';
      if (rawScript && /^[a-zA-Z0-9:_-]{1,64}$/.test(rawScript)) {
        targetCmd = `npm run ${rawScript}`;
      }
      if (rawTarget) {
        const normTarget = normalizeProjectPath(rawTarget);
        if (!normTarget || /[;&|`$<>'"]/.test(rawTarget)) {
          return {
            ok: false,
            target: rawTarget,
            result: 'Target file tes tidak valid.',
            mutated: false,
            errorClass: 'validation',
          };
        }
        targetCmd = rawScript ? `npm run ${rawScript} -- ${normTarget}` : `npx tsx --test ${normTarget}`;
      }
    }
    const workspaceDir = await projectRuntime.syncWorkspaceToDiskAsync(projectId);
    const depCheck = isNodeAdapter
      ? inspectMissingBuildDependencies(workspaceDir)
      : { missing: false, missingPackages: [], installCommand: '' };
    let installedDeps = false;
    if (depCheck.missing) {
      const roleAllowsInstall =
        !roleContext ||
        authorizeRoleToolCall({
          role: roleContext.role,
          toolName: 'install_dependencies',
          args: {},
          state: roleContext.state,
          ownedFiles: roleContext.ownedFiles,
          enforceOwnedFiles: roleContext.enforceOwnedFiles,
          deployAuthorized: roleContext.deployAuthorized,
          currentStateToolCalls: roleContext.currentStateToolCalls,
          currentStateWebCalls: roleContext.currentStateWebCalls,
        }).allowed;
      if (webOptions?.autoInstallDependencies === true && roleAllowsInstall) {
        const installRes = await ensureProjectDependenciesInstalled(projectId, {
          includeHostProvided: true,
          includeDevDependencies: true,
          forceRetry: true,
          runner: (id, installCmd) =>
            runtimeManager.runCommandAsync(id, installCmd, {
              signal,
              caller: 'install',
              timeoutMs: 120_000,
            }),
        });
        if (!installRes.ok) {
          const isTransient = /timeout|econn|enotfound|etimedout|eai_again/i.test(installRes.error || '');
          return {
            ok: false,
            target: targetCmd,
            result: formatDependenciesMissingError(
              targetCmd,
              depCheck.missingPackages,
              depCheck.installCommand,
              installRes.error
            ),
            mutated: false,
            isVerificationCmd: true,
            errorClass: isTransient ? 'transient' : 'fatal',
          };
        }
        installedDeps = Boolean(installRes.installed);
      } else {
        return {
          ok: false,
          target: targetCmd,
          result: formatDependenciesMissingError(targetCmd, depCheck.missingPackages, depCheck.installCommand),
          mutated: false,
          isVerificationCmd: true,
          errorClass: 'validation',
        };
      }
    }
    const res = await runtimeManager.runCommandAsync(projectId, targetCmd, { signal, caller: 'agent' });
    const scrubbed = scrubSecrets(res.output, activeSecrets);
    const formatted = formatSandboxIsolationNotice(targetCmd, scrubbed, res.isolationDriver);
    if (!res.ok) {
      if (isMissingDependenciesRuntimeFailure(scrubbed, workspaceDir)) {
        const postDep = inspectMissingBuildDependencies(workspaceDir);
        return {
          ok: false,
          target: targetCmd,
          result: formatDependenciesMissingError(
            targetCmd,
            postDep.missingPackages,
            postDep.installCommand,
            scrubbed.slice(0, 1200)
          ),
          mutated: installedDeps,
          isVerificationCmd: true,
          errorClass: 'validation',
        };
      }
      const isPolicyDenial =
        res.exitCode === 126 &&
        /kebijakan|ditolak|diblokir|tidak diizinkan|tidak termasuk|terlarang|SANDBOX_ISOLATION_UNAVAILABLE/i.test(formatted);
      const errorClass: AgentErrorClass = res.timedOut
        ? 'transient'
        : res.killed
          ? 'cancelled'
          : isPolicyDenial
            ? 'permission'
            : 'fatal';
      let resultText = formatted.slice(0, 8000);
      let policyDenialCategory: SandboxPolicyDenialCategory | undefined;
      if (isPolicyDenial) {
        const alt = buildSandboxPolicyAlternativeHint(targetCmd, formatted);
        policyDenialCategory = alt.category;
        if (alt.category !== 'sandbox_unavailable') {
          resultText = `${resultText}\n${alt.hint}`;
        }
      }
      return {
        ok: false,
        target: targetCmd,
        result: resultText,
        mutated: installedDeps,
        isVerificationCmd: true,
        errorClass,
        ...(policyDenialCategory ? { policyDenialCategory } : {}),
      };
    }
    return {
      ok: true,
      target: targetCmd,
      result: formatted.slice(0, 8000),
      mutated: installedDeps,
      isVerificationCmd: true,
    };
  }

  if (name === 'validate_project') {
    const projectRow = await asyncDb.get<{ stack: string }>('SELECT stack FROM projects WHERE id = ?', projectId);
    const files = await asyncDb.all<{ path: string; content: string }>(
      'SELECT path, content FROM project_files WHERE project_id = ? ORDER BY path',
      projectId
    );
    const issues: string[] = [];
    const checks: string[] = [];
    const adapter = detectProjectRuntimeAdapter(files.map((f) => f.path), projectRow?.stack || '');

    if (adapter.id !== 'node-web') {
      const adapterVal = adapter.validateFiles(files);
      checks.push(`Adapter runtime: ${adapter.displayName}`);
      checks.push(...adapterVal.checks);
      issues.push(...adapterVal.issues);
    } else {
      const indexFile =
        files.find((f) => f.path === 'index.html') ||
        files.find((f) =>
          /^(?:client|frontend|web|public|apps\/[^/]+|packages\/[^/]+)\/index\.html$/i.test(f.path)
        );
      const hasBackendEntry = files.some((f) =>
        /^(?:server|api|backend)\/(?:index|app|server|main)\.[tj]s$/i.test(f.path)
      );
      if (!indexFile && !hasBackendEntry) {
        issues.push('Entry point index.html (atau client/index.html / server entrypoint) tidak ditemukan.');
      } else if (indexFile && indexFile.content.includes('<!-- carmen:blank-starter -->')) {
        issues.push(`${indexFile.path} masih berupa template kosong.`);
      } else if (indexFile) {
        checks.push(`${indexFile.path} OK (${indexFile.content.length} byte)`);
      } else {
        checks.push('Backend-only entrypoint terdeteksi');
      }
    }

    const pkgFile = files.find((f) => f.path === 'package.json');
    if (pkgFile) {
      try {
        const parsedPkg = JSON.parse(pkgFile.content) as { name?: string; scripts?: Record<string, string> };
        checks.push(`package.json valid (scripts: ${Object.keys(parsedPkg.scripts || {}).join(', ') || 'none'})`);
      } catch (err) {
        issues.push(`package.json tidak valid: ${err instanceof Error ? err.message : 'JSON parse error'}`);
      }
    }

    const schemaFile = files.find((f) => f.path === 'schema.sql');
    if (schemaFile) {
      const sync = await projectRuntime.syncSchemaAsync(projectId);
      if (!sync.ok) {
        issues.push(`schema.sql error: ${sync.error || 'gagal sinkronisasi PostgreSQL'}`);
      } else {
        checks.push('schema.sql sinkron dengan PostgreSQL');
      }
    }

    // Check for accidental plaintext secret patterns in generated project files
    const secretPattern = /\b(sk-ant-[a-zA-Z0-9_-]{16,}|sk-or-v1-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z_-]{25,}|gsk_[a-zA-Z0-9]{20,}|coa_[a-f0-9]{24,})\b/;
    for (const f of files) {
      if (secretPattern.test(f.content)) {
        issues.push(`Terdeteksi potensi API key plaintext di ${f.path} — segera hapus.`);
      }
    }

    const lastErr = projectRuntime.getLastError(projectId);
    if (lastErr) {
      issues.push(`Error runtime/preview terakhir: ${lastErr}`);
    }

    const ok = issues.length === 0;
    const summary = [
      ok ? 'VALIDASI PROYEK LULUS.' : `VALIDASI PROYEK MENEMUKAN ${issues.length} MASALAH:`,
      ...issues.map((i) => `- [ERROR] ${i}`),
      ...checks.map((c) => `- [OK] ${c}`),
    ].join('\n');

    return {
      ok,
      target: 'project',
      result: summary,
      mutated: false,
      isVerificationCmd: true,
    };
  }

  if (name === 'inspect_dependencies') {
    const pkgRow = await asyncDb.get<{ content: string }>(
      'SELECT content FROM project_files WHERE project_id = ? AND path = ?',
      projectId,
      'package.json'
    );
    if (!pkgRow) {
      return {
        ok: true,
        target: 'package.json',
        result: 'Proyek ini belum memiliki package.json (aplikasi web statis / vanilla).',
        mutated: false,
      };
    }
    try {
      const parsed = JSON.parse(pkgRow.content) as {
        name?: string;
        version?: string;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const scripts = parsed.scripts || {};
      const deps = Object.entries(parsed.dependencies || {}).map(([k, v]) => `${k}@${v}`);
      const devDeps = Object.entries(parsed.devDependencies || {}).map(([k, v]) => `${k}@${v}`);
      const riskyHooks: string[] = [];
      for (const hook of ['preinstall', 'install', 'postinstall', 'prepare']) {
        const val = scripts[hook];
        if (val && /(curl|wget|bash|sh\s+-c|powershell|nc\s|rm\s+-rf)/i.test(val)) {
          riskyHooks.push(`${hook}: ${val}`);
        }
      }
      const report = [
        `Paket: ${parsed.name || '(tanpa nama)'}@${parsed.version || '0.0.0'}`,
        `Scripts: ${Object.keys(scripts).join(', ') || '(tidak ada)'}`,
        `Dependencies (${deps.length}): ${deps.join(', ') || '(kosong)'}`,
        `DevDependencies (${devDeps.length}): ${devDeps.join(', ') || '(kosong)'}`,
        riskyHooks.length > 0
          ? `PERINGATAN KEAMANAN lifecycle script: ${riskyHooks.join('; ')}`
          : 'Audit lifecycle script: aman.',
      ].join('\n');
      return { ok: riskyHooks.length === 0, target: 'package.json', result: report, mutated: false };
    } catch (err) {
      return {
        ok: false,
        target: 'package.json',
        result: `package.json tidak valid: ${err instanceof Error ? err.message : 'JSON parse error'}`,
        mutated: false,
      };
    }
  }

  if (name === 'workspace_diff') {
    const current = await captureWorkspaceSnapshotMapAsync(projectId);
    const latestVer = await asyncDb.get<{ label: string; snapshot_json: unknown }>(
      'SELECT label, snapshot_json FROM project_versions WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      projectId
    );
    const base: Record<string, string> = latestVer
      ? (await hydrateVersionSnapshotAsync(projectId, latestVer.snapshot_json)) || {}
      : {};
    const allPaths = Array.from(new Set([...Object.keys(base), ...Object.keys(current)])).sort();
    const lines: string[] = [];
    for (const p of allPaths) {
      if (!(p in base)) lines.push(`A  ${p} (+${current[p].length} chars)`);
      else if (!(p in current)) lines.push(`D  ${p}`);
      else if (base[p] !== current[p]) {
        const delta = current[p].length - base[p].length;
        lines.push(`M  ${p} (${delta >= 0 ? '+' : ''}${delta} chars)`);
      }
    }
    return {
      ok: true,
      target: latestVer?.label || 'baseline',
      result: lines.length > 0 ? lines.join('\n') : 'Tidak ada perubahan dibandingkan snapshot terakhir.',
      mutated: false,
    };
  }

  if (name === 'rollback_checkpoint') {
    const checkpoint = getPreTurnCheckpoint(projectId);
    if (!checkpoint) {
      return {
        ok: false,
        target: 'checkpoint',
        result: 'Tidak ada checkpoint pra-giliran yang tersedia untuk dipulihkan.',
        mutated: false,
      };
    }
    await restoreWorkspaceSnapshotMapAsync(projectId, checkpoint);
    return {
      ok: true,
      target: 'checkpoint',
      result: `Workspace dipulihkan ke checkpoint pra-giliran (${Object.keys(checkpoint).length} file).`,
      mutated: true,
    };
  }

  if (name === 'read_logs') {
    const logs = (await projectRuntime.getLogsAsync(projectId)).slice(-30);
    const out = logs.map((l) => `[${l.timestamp}] [${l.process}:${l.level}] ${l.message}`).join('\n');
    return { ok: true, target: 'terminal', result: out || '(tidak ada log)', mutated: false };
  }

  if (name === 'query_code_index') {
    const query = typeof safeArgs.query === 'string' ? safeArgs.query.trim() : '';
    const rawKind = typeof safeArgs.kind === 'string' ? safeArgs.kind.trim().toLowerCase() : 'all';
    const allowedKinds = new Set<CodeIndexQueryKind>([
      'all', 'symbol', 'route', 'table', 'dependency', 'call', 'type', 'package', 'impact',
    ]);
    const kind: CodeIndexQueryKind = allowedKinds.has(rawKind as CodeIndexQueryKind)
      ? (rawKind as CodeIndexQueryKind)
      : 'all';
    let codeIndex;
    try {
      codeIndex = await refreshProjectCodeIndexAsync(projectId, activeSecrets, { signal, timeoutMs: 8000 });
    } catch {
      // Fallback safely to previously persisted index if incremental refresh failed or timed out
      codeIndex = (await getEngineeringMemoryAsync(projectId)).codeIndex;
    }
    const hits = queryCodeIndex(codeIndex, query, kind);
    const summary =
      hits.length > 0
        ? hits.map((h) => `[${h.kind}] ${h.file} -> ${h.detail}`).join('\n')
        : `Tidak ada kecocokan untuk "${query}" (${kind}) pada ${codeIndex.fileCount} file terindeks.`;
    return { ok: true, target: query || kind, result: summary, mutated: false };
  }

  if (name === 'inspect_runtime') {
    await projectRuntime.ensureReadyAsync(projectId);
    const projectRow = await asyncDb.get<{ stack: string; sandbox_network_enabled: boolean | number; permission_mode: string | null }>(
      'SELECT stack, sandbox_network_enabled, permission_mode FROM projects WHERE id = ?',
      projectId
    );
    const projectPaths = (await asyncDb.all<{ path: string }>('SELECT path FROM project_files WHERE project_id = ?', projectId)).map(
      (r) => r.path
    );
    const adapter = detectProjectRuntimeAdapter(projectPaths, projectRow?.stack || '');
    const toolchains = adapter.requiredBinaries.map((bin) => probeBinaryToolchain(bin));
    const serviceAlloc = await provisionProjectServicesAsync({
      projectId,
      adapterId: adapter.id,
      preferredPort: adapter.defaultPort || 4100,
      optionalServices: adapter.optionalServices,
      sandboxNetworkEnabled: Boolean(projectRow?.sandbox_network_enabled),
      permissionMode: projectRow?.permission_mode || null,
    });
    const entryHealth = await inspectPreviewEntryHealth(projectId).catch((err) => ({
      ok: false,
      installing: false,
      error: err instanceof Error ? err.message : 'Preview health check failed',
    }));
    const hasBackend = await backendRuntimeManager.hasRunnableBackend(projectId);
    const curBackend = backendRuntimeManager.getStatus(projectId);
    const backendStatus =
      hasBackend && curBackend.status === 'running'
        ? await backendRuntimeManager.checkHealth(projectId)
        : curBackend;
    const tables = await projectRuntime.inspectDatabaseAsync(projectId).catch(() => []);
    const lastError = projectRuntime.getLastError(projectId);
    const previewDetail = entryHealth.ok
      ? 'OK'
      : `ERROR (${entryHealth.error || (entryHealth.installing ? 'installing dependencies' : 'unhealthy')})`;
    const toolchainSummary = toolchains
      .map((t) => `${t.binary}=${t.available ? (t.version || 'ok') : 'MISSING'}`)
      .join(', ');
    const reportLines = [
      `Runtime adapter: ${adapter.displayName} (${adapter.id})`,
      `Toolchain: ${toolchainSummary}`,
      `Layanan sandbox: port=${serviceAlloc.host}:${serviceAlloc.port}, schema=${serviceAlloc.postgresSchema}, redis=${serviceAlloc.redisStatus}, net=${serviceAlloc.networkPolicy}, mem=${serviceAlloc.resourceBudget.sandboxMemoryPerProcessMb}MB, cpu=${serviceAlloc.resourceBudget.sandboxCpuPerProcess}`,
      `Preview entry: ${previewDetail}`,
      `Backend kustom: ${hasBackend ? `${backendStatus.status} (healthy=${backendStatus.healthy}, entry=${backendStatus.entryPoint || 'n/a'})` : adapter.supportsHttpHealthPreview ? `adapter HTTP (${adapter.id})` : 'tidak ada'}`,
      `Tabel PostgreSQL aktif (${tables.length}): ${tables.length > 0 ? tables.map((t) => `${t.name}(${t.rows.length})`).join(', ') : '(kosong)'}`,
      `Error runtime terakhir: ${lastError ? scrubSecrets(lastError, activeSecrets) : 'tidak ada'}`,
    ];
    if (adapter.category === 'mobile') {
      const apk = probeApkBuildCapability();
      reportLines.push(`Build APK: ${apk.available ? 'tersedia' : 'tidak tersedia'} (${apk.reason})`);
    }
    return { ok: Boolean(entryHealth.ok && !lastError), target: 'runtime', result: reportLines.join('\n'), mutated: false };
  }

  if (name === 'verify_browser') {
    const routePath = typeof safeArgs.route_path === 'string' ? safeArgs.route_path.trim() : '/';
    const captureScreenshot = safeArgs.capture_screenshot === true;
    const report = await verifyProjectInBrowserAsync(projectId, {
      routePath,
      captureScreenshot,
      activeSecrets,
      signal,
    });
    const formatted = formatBrowserVerificationReportForAgent(report);
    return {
      ok: report.status === 'PASS',
      target: report.routePath || '/',
      result: formatted,
      mutated: false,
      isVerificationCmd: report.status !== 'BLOCKED',
      ...(report.status === 'BLOCKED' ? { errorClass: 'transient' as const } : {}),
    };
  }

  if (name === 'check_migrations') {
    const schemaRow = await asyncDb.get<{ content: string }>(
      'SELECT content FROM project_files WHERE project_id = ? AND path = ?',
      projectId,
      'schema.sql'
    );
    if (!schemaRow?.content?.trim()) {
      return {
        ok: true,
        target: 'schema.sql',
        result: 'Tidak ada file schema.sql pada proyek ini.',
        mutated: false,
      };
    }
    const safety = validateSqlSchemaSafe(schemaRow.content);
    if (!safety.safe) {
      return {
        ok: false,
        target: 'schema.sql',
        result: `schema.sql ditolak oleh kebijakan keamanan: ${safety.reason}`,
        mutated: false,
        errorClass: 'permission',
      };
    }
    const destructiveMatch = schemaRow.content.match(/\b(DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE\s+TABLE)\b/i);
    const declaredTables = extractSqlTablesFromContent(schemaRow.content);
    const liveTables = await projectRuntime.inspectDatabaseAsync(projectId).catch(() => []);
    const liveNames = new Set(liveTables.map((t) => t.name.toLowerCase()));
    const pendingTables = declaredTables.filter((t) => !liveNames.has(t.name.toLowerCase())).map((t) => t.name);

    const migrationFiles = await asyncDb
      .all<{ path: string }>(
        `SELECT path FROM project_files WHERE project_id = ? AND path LIKE 'migrations/%.sql' ORDER BY path`,
        projectId
      )
      .catch(() => []);

    const colDiffLines: string[] = [];
    if (liveTables.length > 0 && declaredTables.length > 0) {
      const colRows = await asyncDb
        .queryTenant<{ table_name: string; column_name: string }>(
          projectId,
          `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()`
        )
        .then((r) => r.rows)
        .catch(() => []);
      if (colRows.length > 0) {
        const liveColsByTable = new Map<string, Set<string>>();
        for (const cr of colRows) {
          const tbl = cr.table_name.toLowerCase();
          const set = liveColsByTable.get(tbl) ?? new Set<string>();
          set.add(cr.column_name.toLowerCase());
          liveColsByTable.set(tbl, set);
        }
        for (const t of declaredTables) {
          const liveSet = liveColsByTable.get(t.name.toLowerCase());
          if (!liveSet) continue;
          const missingCols = t.columns.filter((c) => {
            const colName = c.trim().split(/\s+/)[0]?.replace(/["`]/g, '').toLowerCase();
            return colName && !liveSet.has(colName);
          });
          if (missingCols.length > 0) {
            colDiffLines.push(`Kolom belum ada di ${t.name}: ${missingCols.join(', ')}`);
          }
        }
      }
    }

    const lines = [
      `Keamanan schema.sql: AMAN`,
      `DDL destruktif: ${destructiveMatch ? `TERDETEKSI (${destructiveMatch[1]}) — gunakan migrasi aditif tanpa DROP destruktif` : 'tidak ada (aditif aman)'}`,
      `Tabel dideklarasikan (${declaredTables.length}): ${declaredTables.map((t) => `${t.name}[${t.columns.length} kolom]`).join(', ') || '(tidak ada)'}`,
      `Tabel aktif di PostgreSQL (${liveTables.length}): ${liveTables.map((t) => `${t.name}(${t.rows.length} baris)`).join(', ') || '(belum tersinkron)'}`,
      ...(pendingTables.length > 0 ? [`Tabel belum tersinkron: ${pendingTables.join(', ')} (jalankan db:sync)`] : ['Sinkronisasi tabel: sesuai']),
      ...colDiffLines,
      ...(migrationFiles.length > 0
        ? [`File migrasi terdeteksi (${migrationFiles.length}): ${migrationFiles.map((m) => m.path).join(', ')}`]
        : []),
    ];
    return {
      ok: !destructiveMatch,
      target: 'schema.sql',
      result: lines.join('\n'),
      mutated: false,
    };
  }

  if (name === 'web_search') {
    const query = String(safeArgs.query || '').trim();
    const safeTarget = scrubSecrets(query, activeSecrets);
    const maxResults = typeof safeArgs.max_results === 'number' ? safeArgs.max_results : undefined;

    if (webOptions?.budget) {
      const slot = webOptions.budget.tryConsume('web_search');
      if (!slot.ok) {
        return {
          ok: false,
          target: safeTarget,
          result: slot.error,
          mutated: false,
          errorClass: 'permission',
        };
      }
    }

    try {
      const results = await webSearch(query, {
        maxResults,
        provider: webOptions?.provider,
        signal,
        activeSecrets,
        lookupFn: webOptions?.network?.lookupFn,
        transportFn: webOptions?.network?.transportFn,
        timeoutMs: webOptions?.network?.timeoutMs,
        maxRedirects: webOptions?.network?.maxRedirects,
      });
      return {
        ok: true,
        target: safeTarget,
        result: formatWebSearchToolOutput(query, results, activeSecrets),
        mutated: false,
      };
    } catch (err) {
      const message = scrubSecrets(err instanceof Error ? err.message : String(err), activeSecrets);
      const errorClass: AgentErrorClass = err instanceof WebToolError ? err.errorClass : 'transient';
      return {
        ok: false,
        target: safeTarget,
        result: message,
        mutated: false,
        errorClass,
      };
    }
  }

  if (name === 'web_fetch') {
    const rawUrl = String(safeArgs.url || '').trim();
    const safeTarget = scrubSecrets(rawUrl, activeSecrets);
    const maxChars = typeof safeArgs.max_chars === 'number' ? safeArgs.max_chars : undefined;

    if (webOptions?.budget) {
      const slot = webOptions.budget.tryConsume('web_fetch');
      if (!slot.ok) {
        return {
          ok: false,
          target: safeTarget,
          result: slot.error,
          mutated: false,
          errorClass: 'permission',
        };
      }
    }

    try {
      const fetched = await webFetch(rawUrl, {
        maxChars,
        signal,
        activeSecrets,
        lookupFn: webOptions?.network?.lookupFn,
        transportFn: webOptions?.network?.transportFn,
        timeoutMs: webOptions?.network?.timeoutMs,
        maxRedirects: webOptions?.network?.maxRedirects,
      });
      return {
        ok: true,
        target: scrubSecrets(fetched.finalUrl, activeSecrets),
        result: formatWebFetchToolOutput(fetched, activeSecrets),
        mutated: false,
      };
    } catch (err) {
      const message = scrubSecrets(err instanceof Error ? err.message : String(err), activeSecrets);
      const errorClass: AgentErrorClass = err instanceof WebToolError ? err.errorClass : 'transient';
      return {
        ok: false,
        target: safeTarget,
        result: message,
        mutated: false,
        errorClass,
      };
    }
  }

  const fase2Result = await executeFase2ToolAsync(projectId, name, safeArgs, activeSecrets, signal, {
    lockOwnerId: webOptions?.lockOwnerId,
    userId: webOptions?.userId,
    sessionId: webOptions?.sessionId,
    interactiveMode: webOptions?.interactiveMode,
    onUserQuestion: webOptions?.onUserQuestion,
    onTodoUpdate: webOptions?.onTodoUpdate,
    checklistRef: webOptions?.checklistRef,
    recordedTools: webOptions?.recordedTools,
    onChecklistUpdate: webOptions?.onChecklistUpdate,
    spawnSubagentFn: webOptions?.spawnSubagentFn,
    checkProjectPathLockedAsync,
  });
  if (fase2Result) return fase2Result;

  if (name.startsWith('mcp__')) {
    const mcpRes = await callApprovedMcpToolAsync({
      projectId,
      fullToolName: name,
      args: safeArgs,
      activeSecrets,
      signal,
      deps: webOptions?.mcpDeps,
    });
    return {
      ok: mcpRes.ok,
      target: name,
      result: mcpRes.result,
      mutated: false,
      ...(mcpRes.errorClass ? { errorClass: mcpRes.errorClass } : {}),
    };
  }

  return { ok: false, target: name, result: `Tool tidak dikenal: ${name}`, mutated: false };
}
