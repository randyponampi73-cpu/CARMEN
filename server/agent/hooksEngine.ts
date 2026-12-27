import { asyncDb } from '../db';
import { runtimeManager } from '../runtime/runtimeAdapter';
import { scrubSecrets } from '../security';

export type HookEventKind = 'before_tool' | 'after_tool' | 'on_finish';
export type HookActionKind = 'block' | 'inject_context' | 'command';

export interface ProjectHookRule {
  id: string;
  name?: string;
  event: HookEventKind;
  enabled: boolean;
  matcher?: {
    tool?: string;
    pathPattern?: string;
  };
  action: HookActionKind;
  message?: string;
  command?: string;
  timeoutMs?: number;
}

export interface HookExecutionResult {
  blocked: boolean;
  blockMessage?: string;
  injectedContext: string[];
  events: Array<{
    hookId: string;
    event: HookEventKind;
    action: HookActionKind;
    outcome: 'allowed' | 'blocked' | 'injected' | 'ok' | 'warn';
    detail?: string;
  }>;
}

const MAX_HOOK_RULES = 20;
const DEFAULT_HOOK_TIMEOUT_MS = 10_000;
const MAX_HOOK_TIMEOUT_MS = 15_000;

export function validateHookRules(raw: unknown): ProjectHookRule[] {
  if (!Array.isArray(raw)) return [];
  const rules: ProjectHookRule[] = [];
  for (let i = 0; i < raw.length && rules.length < MAX_HOOK_RULES; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const event = obj.event;
    if (event !== 'before_tool' && event !== 'after_tool' && event !== 'on_finish') continue;
    const action = obj.action;
    if (action !== 'block' && action !== 'inject_context' && action !== 'command') continue;

    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim().slice(0, 64) : `hook_${i + 1}`;
    const enabled = obj.enabled !== false;
    const matcherRaw = obj.matcher && typeof obj.matcher === 'object' ? (obj.matcher as Record<string, unknown>) : undefined;
    const matcher = matcherRaw
      ? {
          ...(typeof matcherRaw.tool === 'string' && matcherRaw.tool.trim()
            ? { tool: matcherRaw.tool.trim().slice(0, 80) }
            : {}),
          ...(typeof matcherRaw.pathPattern === 'string' && matcherRaw.pathPattern.trim()
            ? { pathPattern: matcherRaw.pathPattern.trim().slice(0, 120) }
            : {}),
        }
      : undefined;
    const timeoutMs =
      typeof obj.timeoutMs === 'number' && Number.isFinite(obj.timeoutMs)
        ? Math.max(500, Math.min(MAX_HOOK_TIMEOUT_MS, Math.floor(obj.timeoutMs)))
        : DEFAULT_HOOK_TIMEOUT_MS;

    if (action === 'command' && (typeof obj.command !== 'string' || !obj.command.trim())) continue;
    if ((action === 'block' || action === 'inject_context') && typeof obj.message === 'string' && !obj.message.trim()) continue;

    rules.push({
      id,
      ...(typeof obj.name === 'string' && obj.name.trim() ? { name: obj.name.trim().slice(0, 80) } : {}),
      event,
      enabled,
      ...(matcher && (matcher.tool || matcher.pathPattern) ? { matcher } : {}),
      action,
      ...(typeof obj.message === 'string' && obj.message.trim() ? { message: obj.message.trim().slice(0, 600) } : {}),
      ...(typeof obj.command === 'string' && obj.command.trim() ? { command: obj.command.trim().slice(0, 300) } : {}),
      timeoutMs,
    });
  }
  return rules;
}

export async function loadProjectHooksAsync(projectId: string, userId?: string): Promise<ProjectHookRule[]> {
  const combined: ProjectHookRule[] = [];

  // 1) DB-stored hooks (projects.hooks_json)
  const projRow = await asyncDb.get<{ hooks_json?: unknown }>(
    'SELECT hooks_json FROM projects WHERE id = ?',
    projectId
  );
  if (projRow?.hooks_json) {
    try {
      const parsed = typeof projRow.hooks_json === 'string' ? JSON.parse(projRow.hooks_json) : projRow.hooks_json;
      combined.push(...validateHookRules(parsed));
    } catch {
      // Ignore malformed DB hooks
    }
  }

  // 2) File-based hooks (.carmen/hooks.json)
  const fileRow = await asyncDb.get<{ content?: string }>(
    'SELECT content FROM project_files WHERE project_id = ? AND path = ?',
    projectId,
    '.carmen/hooks.json'
  );
  if (fileRow?.content) {
    try {
      const parsed = JSON.parse(fileRow.content);
      const arr = Array.isArray(parsed) ? parsed : Array.isArray((parsed as { hooks?: unknown }).hooks) ? (parsed as { hooks: unknown[] }).hooks : [];
      combined.push(...validateHookRules(arr));
    } catch {
      // Ignore malformed .carmen/hooks.json
    }
  }

  // 3) Active approved plugin hooks (when userId is known)
  if (userId) {
    try {
      const { getActivePluginComponentsForProjectAsync } = await import('../plugins/manager');
      const active = await getActivePluginComponentsForProjectAsync(userId, projectId);
      if (active.hooks.length > 0) {
        combined.push(...validateHookRules(active.hooks));
      }
    } catch {
      // Ignore if plugins table unavailable during isolated unit tests
    }
  }

  return combined.slice(0, MAX_HOOK_RULES);
}

function matchesHook(rule: ProjectHookRule, event: HookEventKind, toolName?: string, targetPath?: string): boolean {
  if (!rule.enabled || rule.event !== event) return false;
  if (rule.matcher?.tool && toolName) {
    const pattern = rule.matcher.tool.trim();
    if (pattern !== '*' && pattern.toLowerCase() !== toolName.toLowerCase()) {
      const parts = pattern.split('|').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (!parts.includes(toolName.toLowerCase())) return false;
    }
  }
  if (rule.matcher?.pathPattern && targetPath) {
    const raw = rule.matcher.pathPattern.trim();
    if (!raw) return true;
    // Simple substring/wildcard matching to avoid ReDoS
    const escaped = raw.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    try {
      if (!new RegExp(escaped, 'i').test(targetPath)) return false;
    } catch {
      if (!targetPath.toLowerCase().includes(raw.toLowerCase())) return false;
    }
  } else if (rule.matcher?.pathPattern && !targetPath) {
    return false;
  }
  return true;
}

/**
 * Executes lifecycle hooks (`before_tool`, `after_tool`, `on_finish`).
 * - `block`: denies tool immediately on `before_tool`.
 * - `inject_context`: appends guidance text back to the agent loop.
 * - `command`: runs inside the project sandbox; exit code `2` on `before_tool` blocks the tool (Claude Code convention).
 */
export async function runLifecycleHooksAsync(params: {
  projectId: string;
  event: HookEventKind;
  toolName?: string;
  targetPath?: string;
  hooks?: ProjectHookRule[];
  activeSecrets?: string[];
  signal?: AbortSignal;
}): Promise<HookExecutionResult> {
  const rules = params.hooks ?? (await loadProjectHooksAsync(params.projectId));
  const activeSecrets = params.activeSecrets ?? [];
  const injectedContext: string[] = [];
  const events: HookExecutionResult['events'] = [];

  for (const rule of rules) {
    if (!matchesHook(rule, params.event, params.toolName, params.targetPath)) continue;

    if (rule.action === 'block') {
      const msg = scrubSecrets(
        rule.message || `Hook "${rule.id}" memblokir eksekusi ${params.toolName || params.event}.`,
        activeSecrets
      );
      events.push({ hookId: rule.id, event: params.event, action: 'block', outcome: 'blocked', detail: msg });
      if (params.event === 'before_tool') {
        return { blocked: true, blockMessage: msg, injectedContext, events };
      }
      injectedContext.push(`[Hook ${rule.id}]: ${msg}`);
      continue;
    }

    if (rule.action === 'inject_context') {
      const msg = scrubSecrets(rule.message || '', activeSecrets);
      if (msg) {
        injectedContext.push(`[Hook ${rule.id}]: ${msg}`);
        events.push({ hookId: rule.id, event: params.event, action: 'inject_context', outcome: 'injected', detail: msg.slice(0, 180) });
      }
      continue;
    }

    // command hook inside project sandbox
    if (rule.action === 'command' && rule.command) {
      try {
        const res = await runtimeManager.runCommandAsync(params.projectId, rule.command, {
          signal: params.signal,
          caller: 'agent',
          timeoutMs: rule.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS,
        });
        const detail = scrubSecrets((res.stderr || res.stdout || res.output || '').trim().slice(0, 400), activeSecrets);
        if (params.event === 'before_tool' && res.exitCode === 2) {
          const blockMsg = detail || `Hook perintah "${rule.id}" menolak tool (exit code 2).`;
          events.push({ hookId: rule.id, event: params.event, action: 'command', outcome: 'blocked', detail: blockMsg });
          return { blocked: true, blockMessage: blockMsg, injectedContext, events };
        }
        if (res.ok) {
          events.push({ hookId: rule.id, event: params.event, action: 'command', outcome: 'ok', detail: detail.slice(0, 180) });
          if (detail && params.event !== 'on_finish') {
            injectedContext.push(`[Hook ${rule.id}]: ${detail.slice(0, 260)}`);
          }
        } else {
          events.push({ hookId: rule.id, event: params.event, action: 'command', outcome: 'warn', detail: `exit=${res.exitCode}: ${detail.slice(0, 180)}` });
        }
      } catch (err) {
        const msg = scrubSecrets(err instanceof Error ? err.message : String(err), activeSecrets).slice(0, 180);
        events.push({ hookId: rule.id, event: params.event, action: 'command', outcome: 'warn', detail: msg });
      }
    }
  }

  return { blocked: false, injectedContext, events };
}
