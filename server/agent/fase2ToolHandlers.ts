import { asyncDb } from '../db';
import {
  commitProjectChangesAsync,
  createOrSwitchGitBranchAsync,
  getProjectGitDiffAsync,
  getProjectGitLogAsync,
  getProjectGitStatusAsync,
  rollbackProjectToCommitAsync,
} from '../git/gitService';
import {
  listBackgroundProcesses,
  readBackgroundProcessLogs,
  startBackgroundProcessAsync,
  stopBackgroundProcessAsync,
} from '../runtime/backgroundProcessManager';
import {
  executeBrowserActionAsync,
  type InteractiveBrowserAction,
} from '../runtime/browserSessionManager';
import { runtimeManager } from '../runtime/runtimeAdapter';
import { normalizeProjectPath, scrubSecrets, sha256 } from '../security';
import { findConflictingSubagentFileLock } from './fileLockManager';
import { requestUserQuestion, type UserQuestionRequestEvent } from './interactionGate';
import { getLspDiagnosticsAsync, invalidateProjectLspCache, navigateLspSymbolAsync } from './lspService';
import { MAX_PROJECT_FILE_BYTES, type AgentErrorClass } from './orchestratorPolicy';
import {
  verifyAndUpdateChecklistItem,
  type RecordedToolOutcome,
  type RequirementChecklistItem,
  type RequirementStatus,
} from './requirementChecklist';

export interface ToolHandlerResult {
  ok: boolean;
  target: string;
  result: string;
  mutated: boolean;
  isVerificationCmd?: boolean;
  errorClass?: AgentErrorClass;
}

export interface Fase2ToolRuntimeDeps {
  lockOwnerId?: string;
  userId?: string;
  sessionId?: string;
  interactiveMode?: boolean;
  onUserQuestion?: (event: UserQuestionRequestEvent) => void;
  onTodoUpdate?: (items: TodoItemRecord[]) => void;
  checklistRef?: { items: RequirementChecklistItem[] };
  recordedTools?: RecordedToolOutcome[];
  onChecklistUpdate?: (items: RequirementChecklistItem[]) => void;
  spawnSubagentFn?: (args: Record<string, unknown>) => Promise<ToolHandlerResult>;
  checkProjectPathLockedAsync: (targetPath: string) => Promise<string | null>;
}

export interface TodoItemRecord {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'blocked';
}

/**
 * Converts a safe glob pattern (`*`, `**`, `?`, `{a,b}`) into a RegExp without ReDoS risks.
 */
export function compileSafeGlob(pattern: string): RegExp | null {
  const clean = String(pattern || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean.length > 200) return null;
  let re = '^';
  let i = 0;
  while (i < clean.length) {
    const ch = clean[i];
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        if (clean[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 3;
        } else {
          re += '.*';
          i += 2;
        }
      } else {
        re += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      re += '[^/]';
      i += 1;
    } else if (ch === '{') {
      const closeIdx = clean.indexOf('}', i + 1);
      if (closeIdx > i + 1 && closeIdx - i <= 80) {
        const alts = clean
          .slice(i + 1, closeIdx)
          .split(',')
          .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
        re += `(?:${alts.join('|')})`;
        i = closeIdx + 1;
      } else {
        re += '\\{';
        i += 1;
      }
    } else {
      re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      i += 1;
    }
  }
  re += '$';
  try {
    return new RegExp(re, 'i');
  } catch {
    return null;
  }
}

export function applyUnifiedDiffToText(
  original: string,
  diffText: string
): { ok: boolean; content?: string; error?: string; hunksApplied?: number } {
  const origEol = original.includes('\r\n') ? '\r\n' : '\n';
  const lines = original.replace(/\r\n/g, '\n').split('\n');
  const diffLines = diffText.replace(/\r\n/g, '\n').split('\n');

  let i = 0;
  let hunksApplied = 0;
  let lineOffset = 0;

  while (i < diffLines.length) {
    const line = diffLines[i];
    if (!line.startsWith('@@')) {
      i += 1;
      continue;
    }
    const hdr = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
    if (!hdr) {
      return { ok: false, error: `Header hunk unified diff tidak valid: "${line}".` };
    }
    const oldStart = Math.max(1, Number(hdr[1])) - 1;
    i += 1;

    const expected: string[] = [];
    const replacement: string[] = [];
    while (i < diffLines.length && !diffLines[i].startsWith('@@') && !diffLines[i].startsWith('diff --git')) {
      const dl = diffLines[i];
      if (dl.startsWith('\\')) {
        i += 1;
        continue;
      }
      if (dl.startsWith(' ')) {
        expected.push(dl.slice(1));
        replacement.push(dl.slice(1));
      } else if (dl.startsWith('-')) {
        expected.push(dl.slice(1));
      } else if (dl.startsWith('+')) {
        replacement.push(dl.slice(1));
      } else if (dl === '' && i === diffLines.length - 1) {
        // trailing newline
      } else {
        expected.push(dl);
        replacement.push(dl);
      }
      i += 1;
    }

    const hintIdx = oldStart + lineOffset;
    let matchIdx = -1;
    const matchesAt = (pos: number): boolean => {
      if (pos < 0 || pos + expected.length > lines.length) return false;
      for (let k = 0; k < expected.length; k += 1) {
        if (lines[pos + k] !== expected[k]) return false;
      }
      return true;
    };

    if (matchesAt(hintIdx)) {
      matchIdx = hintIdx;
    } else {
      // Search nearby window (+/- 40 lines) before failing
      for (let delta = 1; delta <= 40; delta += 1) {
        if (matchesAt(hintIdx - delta)) {
          matchIdx = hintIdx - delta;
          break;
        }
        if (matchesAt(hintIdx + delta)) {
          matchIdx = hintIdx + delta;
          break;
        }
      }
    }

    if (matchIdx === -1) {
      return {
        ok: false,
        error: `Hunk #${hunksApplied + 1} gagal dicocokkan pada sekitar baris ${oldStart + 1}. Pastikan konteks sesuai isi file saat ini.`,
      };
    }

    lines.splice(matchIdx, expected.length, ...replacement);
    lineOffset += replacement.length - expected.length;
    hunksApplied += 1;
  }

  if (hunksApplied === 0) {
    return { ok: false, error: 'Tidak ditemukan hunk "@@ ... @@" yang valid dalam unified_diff.' };
  }
  return { ok: true, content: lines.join(origEol), hunksApplied };
}

function isReadOnlySql(sql: string): boolean {
  const cleaned = sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\r\n]*/g, ' ')
    .trim();
  if (!cleaned) return false;
  // Block multi-statement SQL in read-only query tool
  const withoutTrailingSemi = cleaned.replace(/;\s*$/, '');
  if (withoutTrailingSemi.includes(';')) return false;
  if (!/^(?:SELECT|WITH|EXPLAIN|SHOW)\b/i.test(withoutTrailingSemi)) return false;
  if (/\b(?:INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT|REVOKE|COPY|VACUUM|REINDEX|LOCK|SET\s+ROLE|SET\s+LOCAL)\b/i.test(withoutTrailingSemi)) {
    return false;
  }
  return true;
}

export async function executeFase2ToolAsync(
  projectId: string,
  name: string,
  safeArgs: Record<string, unknown>,
  activeSecrets: string[],
  signal: AbortSignal | undefined,
  deps: Fase2ToolRuntimeDeps
): Promise<ToolHandlerResult | null> {
  if (name === 'glob_files') {
    const pattern = String(safeArgs.pattern || '').trim();
    const rawDir = String(safeArgs.dir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').trim();
    const normDir = rawDir ? normalizeProjectPath(rawDir) : '';
    if (rawDir && !normDir) {
      return { ok: false, target: rawDir, result: 'Path direktori tidak valid.', mutated: false, errorClass: 'validation' };
    }
    const regex = compileSafeGlob(pattern);
    if (!regex) {
      return { ok: false, target: pattern, result: 'Pola glob tidak valid.', mutated: false, errorClass: 'validation' };
    }
    const maxResults =
      typeof safeArgs.max_results === 'number'
        ? Math.max(1, Math.min(500, Math.floor(safeArgs.max_results)))
        : 200;
    const rows = await asyncDb.all<{ path: string }>(
      'SELECT path FROM project_files WHERE project_id = ? ORDER BY path',
      projectId
    );
    const matched: string[] = [];
    for (const r of rows) {
      if (normDir && r.path !== normDir && !r.path.startsWith(`${normDir}/`)) continue;
      const relPath = normDir && r.path.startsWith(`${normDir}/`) ? r.path.slice(normDir.length + 1) : r.path;
      if (regex.test(r.path) || regex.test(relPath)) {
        matched.push(r.path);
        if (matched.length >= maxResults) break;
      }
    }
    return {
      ok: true,
      target: pattern,
      result: matched.length > 0 ? matched.join('\n') : `Tidak ada file yang cocok dengan pola "${pattern}".`,
      mutated: false,
    };
  }

  if (name === 'apply_patch') {
    const norm = normalizeProjectPath(String(safeArgs.path || ''));
    if (!norm) {
      return { ok: false, target: String(safeArgs.path || ''), result: 'Path file tidak valid.', mutated: false, errorClass: 'validation' };
    }
    const matchedLock = await deps.checkProjectPathLockedAsync(norm);
    if (matchedLock) {
      return {
        ok: false,
        target: norm,
        result: `FILE_LOCKED: Path "${norm}" dilindungi oleh kunci pengguna ("${matchedLock}").`,
        mutated: false,
        errorClass: 'permission',
      };
    }
    const subagentLock = findConflictingSubagentFileLock(projectId, norm, deps.lockOwnerId);
    if (subagentLock) {
      return {
        ok: false,
        target: norm,
        result: `FILE_LOCKED_BY_SUBAGENT: Path "${norm}" sedang dikunci oleh subagent "${subagentLock.ownerId}".`,
        mutated: false,
        errorClass: 'permission',
      };
    }
    const existing = await asyncDb.get<{ id: string; content: string }>(
      'SELECT id, content FROM project_files WHERE project_id = ? AND path = ?',
      projectId,
      norm
    );
    if (!existing) {
      return { ok: false, target: norm, result: `File "${norm}" tidak ditemukan di proyek.`, mutated: false };
    }

    let nextContent = existing.content;
    let appliedCount = 0;

    if (typeof safeArgs.unified_diff === 'string' && safeArgs.unified_diff.trim()) {
      const res = applyUnifiedDiffToText(nextContent, safeArgs.unified_diff);
      if (!res.ok || res.content === undefined) {
        return { ok: false, target: norm, result: res.error || 'Gagal menerapkan unified_diff.', mutated: false };
      }
      nextContent = res.content;
      appliedCount = res.hunksApplied ?? 1;
    } else if (Array.isArray(safeArgs.edits) && safeArgs.edits.length > 0) {
      const eol = nextContent.includes('\r\n') ? '\r\n' : '\n';
      let working = nextContent.replace(/\r\n/g, '\n');
      for (let idx = 0; idx < safeArgs.edits.length; idx += 1) {
        const edit = safeArgs.edits[idx] as { search?: unknown; replace?: unknown; replace_all?: unknown };
        const rawSearch = typeof edit?.search === 'string' ? edit.search.replace(/\r\n/g, '\n') : '';
        const rawReplace = typeof edit?.replace === 'string' ? edit.replace.replace(/\r\n/g, '\n') : '';
        if (!rawSearch) {
          return {
            ok: false,
            target: norm,
            result: `Patch #${idx + 1} gagal: field "search" kosong (tidak ada perubahan diterapkan).`,
            mutated: false,
            errorClass: 'validation',
          };
        }
        const firstIdx = working.indexOf(rawSearch);
        if (firstIdx === -1) {
          return {
            ok: false,
            target: norm,
            result: `Patch #${idx + 1} gagal: teks target tidak ditemukan di "${norm}" (tidak ada perubahan diterapkan secara atomik).`,
            mutated: false,
          };
        }
        if (edit.replace_all === true) {
          working = working.split(rawSearch).join(rawReplace);
        } else {
          if (working.indexOf(rawSearch, firstIdx + 1) !== -1) {
            return {
              ok: false,
              target: norm,
              result: `Patch #${idx + 1} ambigu: teks target muncul lebih dari sekali di "${norm}". Tambahkan konteks lebih panjang atau set replace_all=true.`,
              mutated: false,
            };
          }
          working = `${working.slice(0, firstIdx)}${rawReplace}${working.slice(firstIdx + rawSearch.length)}`;
        }
        appliedCount += 1;
      }
      nextContent = eol === '\r\n' ? working.replace(/\n/g, '\r\n') : working;
    } else {
      return {
        ok: false,
        target: norm,
        result: 'apply_patch memerlukan array "edits" atau string "unified_diff".',
        mutated: false,
        errorClass: 'validation',
      };
    }

    const scrubbed = scrubSecrets(nextContent, activeSecrets);
    if (Buffer.byteLength(scrubbed, 'utf8') > MAX_PROJECT_FILE_BYTES) {
      return { ok: false, target: norm, result: `Ukuran hasil patch melebihi batas file proyek.`, mutated: false };
    }
    await asyncDb.run(
      `UPDATE project_files SET content = ?, hash = ?, updated_at = datetime('now') WHERE id = ?`,
      scrubbed,
      sha256(scrubbed),
      existing.id
    );
    await asyncDb.run(`UPDATE projects SET updated_at = datetime('now') WHERE id = ?`, projectId);
    invalidateProjectLspCache(projectId);
    return {
      ok: true,
      target: norm,
      result: `Patch atomik berhasil diterapkan pada "${norm}" (${appliedCount} hunk).`,
      mutated: true,
    };
  }

  if (name === 'lsp_diagnostics') {
    const targetPath = typeof safeArgs.path === 'string' && safeArgs.path.trim() ? safeArgs.path.trim() : undefined;
    const res = await getLspDiagnosticsAsync(projectId, targetPath);
    if (res.diagnostics.length === 0) {
      return {
        ok: true,
        target: targetPath || '/',
        result: `LSP diagnostics: 0 masalah ditemukan (${res.checkedFiles} file diperiksa).`,
        mutated: false,
        isVerificationCmd: true,
      };
    }
    const lines = res.diagnostics.map(
      (d) => `[${d.severity.toUpperCase()} ${d.code}] ${d.file}:${d.line}:${d.column} — ${d.message}`
    );
    if (res.truncated) lines.push('... (sebagian diagnostik dipotong)');
    const hasErrors = res.diagnostics.some((d) => d.severity === 'error');
    return {
      ok: !hasErrors,
      target: targetPath || '/',
      result: lines.join('\n'),
      mutated: false,
      isVerificationCmd: true,
    };
  }

  if (name === 'lsp_navigate') {
    const action = String(safeArgs.action || '').trim() as 'definition' | 'references' | 'hover' | 'symbols';
    const targetPath = String(safeArgs.path || '').trim();
    if (!['definition', 'references', 'hover', 'symbols'].includes(action)) {
      return {
        ok: false,
        target: targetPath || action,
        result: 'Argumen "action" lsp_navigate wajib: definition, references, hover, atau symbols.',
        mutated: false,
        errorClass: 'validation',
      };
    }
    const line = typeof safeArgs.line === 'number' ? safeArgs.line : undefined;
    const column = typeof safeArgs.column === 'number' ? safeArgs.column : undefined;
    const nav = await navigateLspSymbolAsync(projectId, { action, path: targetPath, line, column });
    if (nav.error) {
      return { ok: false, target: targetPath, result: nav.error, mutated: false };
    }
    if (action === 'symbols') {
      const lines = (nav.symbols || []).map(
        (s) => `${s.container ? `${s.container}.` : ''}${s.name} (${s.kind}) @ ${nav.file}:${s.line}:${s.column}`
      );
      return { ok: true, target: nav.file, result: lines.join('\n') || '(tidak ada simbol)', mutated: false };
    }
    if (action === 'hover') {
      if (!nav.hover) {
        return { ok: true, target: `${nav.file}:${line ?? 1}:${column ?? 1}`, result: 'Tidak ada info tipe pada posisi tersebut.', mutated: false };
      }
      return {
        ok: true,
        target: `${nav.file}:${line ?? 1}:${column ?? 1}`,
        result: `${nav.hover.kind}: ${nav.hover.displayParts}${nav.hover.documentation ? `\n${nav.hover.documentation}` : ''}`,
        mutated: false,
      };
    }
    const locs = (nav.locations || []).map(
      (l) => `${l.file}:${l.line}:${l.column}${l.snippet ? ` — ${l.snippet}` : ''}`
    );
    return {
      ok: true,
      target: `${nav.file}:${line ?? 1}:${column ?? 1}`,
      result: locs.length > 0 ? locs.join('\n') : `Tidak ditemukan ${action} pada posisi tersebut.`,
      mutated: false,
    };
  }

  if (name === 'run_lint') {
    const targetPath = typeof safeArgs.path === 'string' && safeArgs.path.trim() ? safeArgs.path.trim() : undefined;
    const lsp = await getLspDiagnosticsAsync(projectId, targetPath);
    const parts: string[] = [];
    let ok = !lsp.diagnostics.some((d) => d.severity === 'error');

    const pkgRow = await asyncDb.get<{ content: string }>(
      'SELECT content FROM project_files WHERE project_id = ? AND path = ?',
      projectId,
      'package.json'
    );
    let hasLintScript = false;
    let hasTypecheckScript = false;
    if (pkgRow?.content) {
      try {
        const parsed = JSON.parse(pkgRow.content) as { scripts?: Record<string, string> };
        hasLintScript = Boolean(parsed.scripts?.lint);
        hasTypecheckScript = Boolean(parsed.scripts?.typecheck);
      } catch {
        // Ignore invalid package.json
      }
    }

    if (hasLintScript) {
      const lintRes = await runtimeManager.runCommandAsync(projectId, 'npm run lint', { signal, caller: 'agent' });
      parts.push(`[npm run lint: ${lintRes.ok ? 'PASS' : 'FAIL'}]\n${scrubSecrets(lintRes.output, activeSecrets).slice(0, 3500)}`);
      if (!lintRes.ok) ok = false;
    }
    if (hasTypecheckScript) {
      const tcRes = await runtimeManager.runCommandAsync(projectId, 'npm run typecheck', { signal, caller: 'agent' });
      parts.push(`[npm run typecheck: ${tcRes.ok ? 'PASS' : 'FAIL'}]\n${scrubSecrets(tcRes.output, activeSecrets).slice(0, 3500)}`);
      if (!tcRes.ok) ok = false;
    }

    const lspLines = lsp.diagnostics.map(
      (d) => `[${d.severity.toUpperCase()} ${d.code}] ${d.file}:${d.line}:${d.column} — ${d.message}`
    );
    parts.push(
      lspLines.length > 0
        ? `[LSP Diagnostics: ${lsp.diagnostics.length} temuan]\n${lspLines.join('\n')}`
        : `[LSP Diagnostics: PASS (0 masalah dari ${lsp.checkedFiles} file)]`
    );

    return {
      ok,
      target: targetPath || 'lint',
      result: parts.join('\n\n'),
      mutated: false,
      isVerificationCmd: true,
    };
  }

  if (name === 'background_process') {
    const action = String(safeArgs.action || '').trim();
    if (action === 'list') {
      const list = listBackgroundProcesses(projectId);
      return {
        ok: true,
        target: 'list',
        result:
          list.length > 0
            ? list.map((p) => `${p.processId} [${p.status}] pid=${p.pid ?? '-'} cmd="${p.cmd}"`).join('\n')
            : 'Tidak ada proses latar yang sedang tercatat.',
        mutated: false,
      };
    }
    if (action === 'start') {
      const cmd = String(safeArgs.cmd || '').trim();
      const started = await startBackgroundProcessAsync({ projectId, cmd, activeSecrets });
      if (!started.ok || !started.process) {
        return {
          ok: false,
          target: cmd || 'start',
          result: started.error || 'Gagal menjalankan proses latar.',
          mutated: false,
          errorClass: 'permission',
        };
      }
      return {
        ok: true,
        target: started.process.processId,
        result: `Proses latar dimulai: id=${started.process.processId} pid=${started.process.pid ?? '-'} cmd="${started.process.cmd}"`,
        mutated: false,
      };
    }
    if (action === 'logs') {
      const processId = String(safeArgs.process_id || '').trim();
      const tail = typeof safeArgs.tail_lines === 'number' ? safeArgs.tail_lines : 80;
      const res = readBackgroundProcessLogs(projectId, processId, tail);
      return {
        ok: res.ok,
        target: processId,
        result: res.ok ? `[status=${res.status}, exitCode=${res.exitCode ?? '-'}]\n${res.logs}` : res.error || 'Gagal membaca log.',
        mutated: false,
      };
    }
    if (action === 'stop') {
      const processId = String(safeArgs.process_id || '').trim();
      const res = await stopBackgroundProcessAsync(projectId, processId);
      return {
        ok: res.ok,
        target: processId,
        result: res.ok ? `Proses latar "${processId}" dihentikan.` : res.error || 'Gagal menghentikan proses.',
        mutated: false,
      };
    }
    return {
      ok: false,
      target: action,
      result: 'Argumen "action" background_process wajib: start, list, logs, atau stop.',
      mutated: false,
      errorClass: 'validation',
    };
  }

  if (name === 'browser_action') {
    const action = String(safeArgs.action || '').trim() as InteractiveBrowserAction;
    if (!['navigate', 'click', 'type', 'select', 'wait', 'screenshot', 'console', 'network', 'close'].includes(action)) {
      return {
        ok: false,
        target: action,
        result: 'Argumen "action" browser_action tidak valid.',
        mutated: false,
        errorClass: 'validation',
      };
    }
    const res = await executeBrowserActionAsync(projectId, {
      action,
      routePath: typeof safeArgs.route_path === 'string' ? safeArgs.route_path : undefined,
      selector: typeof safeArgs.selector === 'string' ? safeArgs.selector : undefined,
      text: typeof safeArgs.text === 'string' ? safeArgs.text : undefined,
      value: typeof safeArgs.value === 'string' ? safeArgs.value : undefined,
      waitMs: typeof safeArgs.wait_ms === 'number' ? safeArgs.wait_ms : undefined,
      activeSecrets,
    });
    return {
      ok: res.ok,
      target: res.url || action,
      result: res.summary,
      mutated: false,
      isVerificationCmd: !res.blockedReason && action !== 'close',
      ...(res.blockedReason ? { errorClass: 'transient' as const } : {}),
    };
  }

  if (name === 'query_database') {
    const action = String(safeArgs.action || (safeArgs.sql ? 'query' : 'schema')).trim();
    if (action === 'schema') {
      const targetTable = typeof safeArgs.table === 'string' ? safeArgs.table.trim().replace(/[^a-zA-Z0-9_]/g, '') : '';
      try {
        const res = await asyncDb.queryTenant<{
          table_name: string;
          column_name: string;
          data_type: string;
          is_nullable: string;
        }>(
          projectId,
          targetTable
            ? `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position`
            : `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() ORDER BY table_name, ordinal_position`,
          targetTable ? [targetTable] : []
        );
        if (res.rows.length === 0) {
          return {
            ok: true,
            target: targetTable || 'schema',
            result: `Skema tenant kosong atau tabel "${targetTable || '*'}" belum ada.`,
            mutated: false,
          };
        }
        const grouped = new Map<string, string[]>();
        for (const r of res.rows) {
          const list = grouped.get(r.table_name) ?? [];
          list.push(`${r.column_name}: ${r.data_type}${r.is_nullable === 'NO' ? ' NOT NULL' : ''}`);
          grouped.set(r.table_name, list);
        }
        const lines = Array.from(grouped.entries()).map(([tbl, cols]) => `- ${tbl} (${cols.join(', ')})`);
        return { ok: true, target: targetTable || 'schema', result: lines.join('\n'), mutated: false };
      } catch (err) {
        return {
          ok: false,
          target: targetTable || 'schema',
          result: scrubSecrets(err instanceof Error ? err.message : String(err), activeSecrets),
          mutated: false,
        };
      }
    }

    const sql = String(safeArgs.sql || '').trim();
    if (!sql) {
      return { ok: false, target: 'query', result: 'Argumen "sql" wajib untuk action="query".', mutated: false, errorClass: 'validation' };
    }
    if (!isReadOnlySql(sql)) {
      return {
        ok: false,
        target: sql.slice(0, 60),
        result: 'QUERY_DATABASE_READONLY: Tool query_database hanya mengizinkan satu pernyataan SELECT/WITH/EXPLAIN/SHOW baca-saja di skema tenant proyek.',
        mutated: false,
        errorClass: 'permission',
      };
    }
    try {
      const res = await asyncDb.queryTenant<Record<string, unknown>>(projectId, sql);
      const preview = res.rows.slice(0, 50);
      return {
        ok: true,
        target: sql.slice(0, 60),
        result: `Baris: ${res.rowCount} (menampilkan ${preview.length})\n${scrubSecrets(JSON.stringify(preview, null, 2), activeSecrets).slice(0, 7500)}`,
        mutated: false,
      };
    } catch (err) {
      return {
        ok: false,
        target: sql.slice(0, 60),
        result: scrubSecrets(err instanceof Error ? err.message : String(err), activeSecrets),
        mutated: false,
      };
    }
  }

  if (name === 'git_action') {
    const action = String(safeArgs.action || '').trim();
    try {
      if (action === 'status') {
        const st = await getProjectGitStatusAsync(projectId);
        return {
          ok: true,
          target: 'status',
          result: JSON.stringify(st, null, 2).slice(0, 4000),
          mutated: false,
        };
      }
      if (action === 'diff') {
        const diff = await getProjectGitDiffAsync(
          projectId,
          typeof safeArgs.path === 'string' && safeArgs.path.trim() ? safeArgs.path.trim() : undefined
        );
        return {
          ok: true,
          target: typeof safeArgs.path === 'string' ? safeArgs.path : 'diff',
          result: (scrubSecrets(diff.diff, activeSecrets) || '(tidak ada perbedaan)').slice(0, 7800),
          mutated: false,
        };
      }
      if (action === 'log') {
        const limit = typeof safeArgs.limit === 'number' ? Math.max(1, Math.min(50, Math.floor(safeArgs.limit))) : 15;
        const log = await getProjectGitLogAsync(projectId, limit);
        const lines = log.map((c) => `${c.shortHash} ${c.date} — ${c.message} (${c.author})`);
        return { ok: true, target: 'log', result: lines.join('\n') || '(belum ada commit)', mutated: false };
      }
      if (action === 'branch_list') {
        const st = await getProjectGitStatusAsync(projectId);
        return {
          ok: true,
          target: 'branch_list',
          result: `Branch aktif: ${st.branch}\nDaftar: ${st.branches.join(', ') || st.branch}`,
          mutated: false,
        };
      }
      if (action === 'branch_create' || action === 'branch_switch') {
        const branchName = String(safeArgs.branch || '').trim();
        const res = await createOrSwitchGitBranchAsync({
          projectId,
          branchName,
          createNew: action === 'branch_create',
        });
        return {
          ok: true,
          target: res.branch,
          result: `Berhasil berpindah ke branch "${res.branch}" (${res.syncedFiles} file disinkronkan).`,
          mutated: action === 'branch_switch',
        };
      }
      if (action === 'commit') {
        const message = String(safeArgs.message || '').trim();
        const res = await commitProjectChangesAsync({ projectId, message });
        return {
          ok: res.committed,
          target: res.commitHash || res.branch,
          result: res.summary,
          mutated: false,
        };
      }
      if (action === 'rollback') {
        const commitHash = String(safeArgs.commit_hash || '').trim();
        const res = await rollbackProjectToCommitAsync({ projectId, commitHash });
        invalidateProjectLspCache(projectId);
        return {
          ok: true,
          target: res.commitHash,
          result: `Workspace berhasil dikembalikan ke commit ${res.commitHash} (${res.restoredFiles} file).`,
          mutated: true,
        };
      }
      return {
        ok: false,
        target: action,
        result: 'Argumen "action" git_action wajib: status, diff, log, branch_list, branch_create, branch_switch, commit, atau rollback.',
        mutated: false,
        errorClass: 'validation',
      };
    } catch (err) {
      return {
        ok: false,
        target: action,
        result: scrubSecrets(err instanceof Error ? err.message : String(err), activeSecrets),
        mutated: false,
      };
    }
  }

  if (name === 'todo_manage') {
    const action = String(safeArgs.action || 'read').trim();
    if (action === 'read') {
      const row = await asyncDb.get<{ items_json?: string }>(
        'SELECT items_json FROM project_todos WHERE project_id = ?',
        projectId
      );
      let items: TodoItemRecord[] = [];
      if (row?.items_json) {
        try {
          const parsed = JSON.parse(row.items_json);
          if (Array.isArray(parsed)) items = parsed as TodoItemRecord[];
        } catch {
          items = [];
        }
      }
      return {
        ok: true,
        target: 'todo',
        result: items.length > 0
          ? items.map((t) => `- [${t.status}] ${t.id}: ${t.content}`).join('\n')
          : '(daftar todo kosong)',
        mutated: false,
      };
    }
    if (action === 'write') {
      const rawItems = Array.isArray(safeArgs.items) ? safeArgs.items : [];
      const items: TodoItemRecord[] = rawItems
        .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
        .slice(0, 50)
        .map((x, idx) => ({
          id: typeof x.id === 'string' && x.id.trim() ? x.id.trim().slice(0, 40) : `todo_${idx + 1}`,
          content: scrubSecrets(String(x.content || '').trim().slice(0, 240), activeSecrets),
          status: (
            x.status === 'in_progress' || x.status === 'completed' || x.status === 'blocked'
              ? x.status
              : 'pending'
          ) as TodoItemRecord['status'],
        }))
        .filter((x) => x.content.length > 0);
      await asyncDb.run(
        `INSERT INTO project_todos (project_id, items_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (project_id) DO UPDATE SET items_json = EXCLUDED.items_json, updated_at = EXCLUDED.updated_at`,
        projectId,
        JSON.stringify(items),
        new Date().toISOString()
      );
      deps.onTodoUpdate?.(items);
      return {
        ok: true,
        target: 'todo',
        result: `Todo diperbarui (${items.length} item).`,
        mutated: false,
      };
    }
    return {
      ok: false,
      target: action,
      result: 'Argumen "action" todo_manage wajib: read atau write.',
      mutated: false,
      errorClass: 'validation',
    };
  }

  if (name === 'ask_user') {
    const question = String(safeArgs.question || '').trim();
    const options = Array.isArray(safeArgs.options)
      ? safeArgs.options.map((o) => String(o).trim()).filter(Boolean).slice(0, 8)
      : undefined;
    const context = typeof safeArgs.context === 'string' ? safeArgs.context.trim() : undefined;
    if (!deps.interactiveMode || !deps.userId) {
      return {
        ok: false,
        target: question.slice(0, 60),
        result: 'ASK_USER_UNAVAILABLE: Sesi saat ini tidak mendukung interaksi tanya-pengguna langsung. Lanjutkan dengan asumsi paling aman atau jelaskan opsi di jawaban akhir.',
        mutated: false,
      };
    }
    const resp = await requestUserQuestion({
      projectId,
      userId: deps.userId,
      sessionId: deps.sessionId,
      question,
      options,
      context,
      signal,
      onCreated: deps.onUserQuestion,
    });
    if (resp.status !== 'answered') {
      return {
        ok: false,
        target: question.slice(0, 60),
        result: `Pertanyaan pengguna ${resp.status === 'cancelled' ? 'dibatalkan' : 'kedaluwarsa (timeout)'}.`,
        mutated: false,
        errorClass: resp.status === 'cancelled' ? 'cancelled' : 'transient',
      };
    }
    return {
      ok: true,
      target: question.slice(0, 60),
      result: `Jawaban pengguna: ${resp.selectedOption ? `[${resp.selectedOption}] ` : ''}${resp.answer || ''}`,
      mutated: false,
    };
  }

  if (name === 'update_requirement_checklist') {
    if (!deps.checklistRef) {
      return {
        ok: false,
        target: String(safeArgs.id || ''),
        result: 'Checklist kebutuhan tidak aktif pada sesi ini.',
        mutated: false,
      };
    }
    const status = String(safeArgs.status || '').trim() as RequirementStatus;
    if (!['pending', 'in_progress', 'verified', 'blocked', 'unmet'].includes(status)) {
      return {
        ok: false,
        target: String(safeArgs.id || ''),
        result: 'Status checklist wajib: pending, in_progress, verified, blocked, atau unmet.',
        mutated: false,
        errorClass: 'validation',
      };
    }
    const upd = verifyAndUpdateChecklistItem(
      deps.checklistRef.items,
      {
        id: String(safeArgs.id || '').trim(),
        status,
        evidenceTool: typeof safeArgs.evidence_tool === 'string' ? safeArgs.evidence_tool.trim() : undefined,
        evidenceTarget: typeof safeArgs.evidence_target === 'string' ? safeArgs.evidence_target.trim() : undefined,
        evidenceSummary: typeof safeArgs.evidence_summary === 'string' ? safeArgs.evidence_summary.trim() : undefined,
        linkedFiles: Array.isArray(safeArgs.linked_files)
          ? safeArgs.linked_files.map((f) => String(f).trim()).filter(Boolean)
          : undefined,
      },
      deps.recordedTools ?? []
    );
    if (!upd.ok) {
      return { ok: false, target: String(safeArgs.id || ''), result: upd.error || 'Gagal memperbarui checklist.', mutated: false };
    }
    deps.checklistRef.items = upd.items;
    deps.onChecklistUpdate?.(upd.items);
    return {
      ok: true,
      target: String(safeArgs.id || ''),
      result: `Item checklist "${safeArgs.id}" diperbarui ke status "${status}".`,
      mutated: false,
    };
  }

  if (name === 'spawn_subagent') {
    if (!deps.spawnSubagentFn) {
      return {
        ok: false,
        target: String(safeArgs.role || 'subagent'),
        result: 'Delegasi subagent tidak tersedia pada konteks eksekusi ini.',
        mutated: false,
      };
    }
    return await deps.spawnSubagentFn(safeArgs);
  }

  return null;
}
