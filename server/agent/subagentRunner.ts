import crypto from 'node:crypto';
import type { ProviderType } from '../../src/types';
import { asyncDb } from '../db';
import {
  cleanupSubagentWorktreeAsync,
  createSubagentWorktreeAsync,
  mergeSubagentWorktreeAsync,
  type SubagentWorktreeHandle,
} from '../git/worktreeManager';
import { getProviderAdapter, type ProviderAdapterConfig } from '../providers';
import type { AdapterMessage } from '../providers/types';
import { scrubSecrets } from '../security';
import { buildLanguageDirective, type ServerLocale } from '../i18n';
import { acquireSubagentFileLocks, releaseSubagentFileLocks } from './fileLockManager';
import {
  createRoleHandoffPacket,
  formatRoleContextForPrompt,
  getEngineeringRoleSpec,
  getToolDefinitionsForRoleInState,
  selectModelRouteForRole,
  type EngineeringRole,
  type RoleHandoffPacket,
} from './roles';
import { type RouteCandidate } from './router';
import { executeTool, type WebToolExecutionOptions } from './toolExecutor';
import { isParallelReadOnlyTool } from './toolRegistry';
import type { EngineeringWorkflowState } from './workflowTypes';

export type CanonicalSubagentRole =
  | 'explorer'
  | 'planner'
  | 'frontend'
  | 'backend'
  | 'database'
  | 'tester'
  | 'reviewer';

export const SUBAGENT_ROLE_MAP: Record<CanonicalSubagentRole, EngineeringRole> = {
  explorer: 'research_engineer',
  planner: 'product_architect',
  frontend: 'frontend_engineer',
  backend: 'backend_engineer',
  database: 'database_engineer',
  tester: 'qa_engineer',
  reviewer: 'code_reviewer',
};

interface CollectedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export function resolveEngineeringRoleForSubagent(roleInput: string): EngineeringRole {
  const clean = String(roleInput || '').trim().toLowerCase();
  if (clean in SUBAGENT_ROLE_MAP) {
    return SUBAGENT_ROLE_MAP[clean as CanonicalSubagentRole];
  }
  const directRoles: EngineeringRole[] = [
    'product_architect',
    'research_engineer',
    'frontend_engineer',
    'backend_engineer',
    'database_engineer',
    'qa_engineer',
    'code_reviewer',
    'security_engineer',
    'debugger',
    'performance_engineer',
    'integration_engineer',
    'devops_engineer',
  ];
  if (directRoles.includes(clean as EngineeringRole)) {
    return clean as EngineeringRole;
  }
  return 'backend_engineer';
}

function defaultStateForRole(role: EngineeringRole): EngineeringWorkflowState {
  if (role === 'research_engineer') return 'PROJECT_INSPECTION';
  if (role === 'product_architect') return 'ENGINEERING_PLANNING';
  if (role === 'code_reviewer') return 'REGRESSION_REVIEW';
  if (role === 'qa_engineer') return 'TEST_VERIFICATION';
  if (role === 'security_engineer') return 'SECURITY_REVIEW';
  return 'IMPLEMENTATION';
}

export interface SubagentEventPayload {
  subagentId: string;
  role: EngineeringRole;
  label: string;
  status: 'started' | 'tool' | 'completed' | 'failed';
  detail?: string;
  changedFiles?: string[];
  usedWorktree?: boolean;
}

export interface SubagentExecutionResult {
  ok: boolean;
  subagentId: string;
  role: EngineeringRole;
  summary: string;
  changedFiles: string[];
  verificationEvidence: string[];
  buildRan: boolean;
  buildOk: boolean;
  testRan: boolean;
  testOk: boolean;
  handoff: RoleHandoffPacket;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  usedWorktree: boolean;
  conflictFiles?: string[];
  error?: string;
}

export interface RunSubagentParams {
  projectId: string;
  workflowId?: string;
  role: EngineeringRole | CanonicalSubagentRole;
  prompt: string;
  state?: EngineeringWorkflowState;
  ownedFiles?: string[];
  enforceOwnedFiles?: boolean;
  useWorktree?: boolean;
  maxSteps?: number;
  adapterConfig: ProviderAdapterConfig;
  modelId: string;
  fallbackCandidates?: RouteCandidate[];
  adapterOverride?: ReturnType<typeof getProviderAdapter>;
  signal?: AbortSignal;
  activeSecrets?: string[];
  locale?: ServerLocale;
  emitSubagentEvent?: (event: SubagentEventPayload) => void;
  webOptions?: WebToolExecutionOptions;
}

function pathsOverlap(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return true;
  for (const pa of a) {
    const na = pa.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    for (const pb of b) {
      const nb = pb.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (na === nb || na.startsWith(`${nb}/`) || nb.startsWith(`${na}/`)) return true;
    }
  }
  return false;
}

/**
 * Runs a specialized subagent with a completely isolated context window:
 * - NEVER reads or writes the main chat `messages` table.
 * - NEVER touches `project_handoff` or `activeSessions.get(projectId)`.
 * - Filters LLM tool schemas to only what the role is permitted to call.
 * - Acquires runtime file locks (and optional confined Git worktree for parallel mutating isolation).
 * - Selects the best route via `selectModelRouteForRole` when alternate routes are available.
 */
export async function runSubagentTurn(params: RunSubagentParams): Promise<SubagentExecutionResult> {
  const subagentId = `sub_${crypto.randomUUID().slice(0, 10)}`;
  const workflowId = params.workflowId || `subagent_${params.projectId}`;
  const engRole = resolveEngineeringRoleForSubagent(params.role);
  const spec = getEngineeringRoleSpec(engRole);
  const state = params.state ?? defaultStateForRole(engRole);
  const ownedFiles = (params.ownedFiles ?? []).map((f) => String(f).trim()).filter(Boolean);
  const maxSteps = Math.max(1, Math.min(30, Math.floor(params.maxSteps ?? 12)));
  const activeSecrets = Array.from(new Set([...(params.activeSecrets ?? []), params.adapterConfig.apiKey].filter(Boolean)));

  const childAbort = new AbortController();
  const onParentAbort = () => childAbort.abort();
  if (params.signal?.aborted) {
    childAbort.abort();
  } else {
    params.signal?.addEventListener('abort', onParentAbort, { once: true });
  }

  let worktreeHandle: SubagentWorktreeHandle | null = null;
  let usedWorktree = false;
  let locksAcquired = false;

  const changedFiles = new Set<string>();
  const verificationEvidence: string[] = [];
  let buildRan = false;
  let buildOk = false;
  let testRan = false;
  let testOk = false;
  let tokensIn = 0;
  let tokensOut = 0;
  let estimatedCostUsd: number;
  let finalText = '';
  let lastError: string | undefined;

  const emit = (status: SubagentEventPayload['status'], detail?: string, extra?: Partial<SubagentEventPayload>) => {
    params.emitSubagentEvent?.({
      subagentId,
      role: engRole,
      label: spec.title,
      status,
      ...(detail ? { detail: scrubSecrets(detail, activeSecrets).slice(0, 240) } : {}),
      ...extra,
    });
  };

  try {
    if (spec.canMutateFiles && ownedFiles.length > 0 && !params.useWorktree) {
      const lockRes = acquireSubagentFileLocks(params.projectId, subagentId, ownedFiles);
      if (!lockRes.ok) {
        lastError = `FILE_LOCKED_BY_SUBAGENT: Konflik kunci pada "${lockRes.conflict?.lockedPath}" (dipegang oleh ${lockRes.conflict?.ownerId}).`;
        emit('failed', lastError);
        const handoff = createRoleHandoffPacket({
          workflowId,
          fromRole: engRole,
          toRole: 'product_architect',
          fromState: state,
          toState: 'RESULT_REPORTING',
          summary: lastError,
          ownedFiles,
          openRisks: [lastError],
          activeSecrets,
        });
        return {
          ok: false,
          subagentId,
          role: engRole,
          summary: '',
          changedFiles: [],
          verificationEvidence: [],
          buildRan: false,
          buildOk: false,
          testRan: false,
          testOk: false,
          handoff,
          tokensIn: 0,
          tokensOut: 0,
          estimatedCostUsd: 0,
          usedWorktree: false,
          error: lastError,
        };
      }
      locksAcquired = true;
    }

    if (params.useWorktree && spec.canMutateFiles) {
      const wt = await createSubagentWorktreeAsync(params.projectId, subagentId);
      if (wt.ok && wt.handle) {
        worktreeHandle = wt.handle;
        usedWorktree = true;
      }
    }

    emit('started', params.prompt.slice(0, 140), { usedWorktree });

    const projRow = await asyncDb.get<{ name: string; stack: string }>(
      'SELECT name, stack FROM projects WHERE id = ?',
      params.projectId
    );
    const fileRows = await asyncDb.all<{ path: string }>(
      'SELECT path FROM project_files WHERE project_id = ? ORDER BY path LIMIT 200',
      params.projectId
    );

    const routeChoices: RouteCandidate[] = [
      {
        adapterConfig: params.adapterConfig,
        modelId: params.modelId,
        supportsTools: true,
        priority: 100,
      },
      ...(params.fallbackCandidates ?? []),
    ];
    const selectedRoute =
      selectModelRouteForRole({ role: engRole, candidates: routeChoices }) ?? routeChoices[0];

    const adapter =
      params.adapterOverride ?? getProviderAdapter(selectedRoute.adapterConfig.provider);

    const roleTools = getToolDefinitionsForRoleInState(engRole, state).filter(
      (t) => t.name !== 'spawn_subagent' && t.name !== 'ask_user'
    );

    const roleContextBlock = formatRoleContextForPrompt({
      role: engRole,
      workflowObjective: params.prompt.slice(0, 220),
      stage: state,
      taskTitle: spec.title,
      taskDescription: params.prompt,
      ownedFiles,
      acceptanceCriteria: [],
      completedTaskSummaries: [],
    });

    const subLocale: ServerLocale = params.locale || 'id';
    const systemPrompt = [
      subLocale === 'en'
        ? `You are a specialized CARMEN subagent (${spec.title}) with an isolated context.`
        : `Kamu adalah subagent spesialis CARMEN (${spec.title}) dengan konteks terisolasi.`,
      `${subLocale === 'en' ? 'Project' : 'Proyek'}: ${projRow?.name || params.projectId} (stack: ${projRow?.stack || 'web'})`,
      `${subLocale === 'en' ? 'Current files' : 'File saat ini'} (${fileRows.length}): ${fileRows.slice(0, 60).map((f) => f.path).join(', ')}`,
      roleContextBlock,
      ownedFiles.length > 0
        ? `${subLocale === 'en' ? 'Focus exclusively on files' : 'Fokus eksklusif pada file'}: ${ownedFiles.join(', ')}`
        : '',
      subLocale === 'en'
        ? 'Return a concise final report with result, changed files, and real verification evidence.'
        : 'Berikan laporan akhir ringkas berisi hasil, file yang diubah, dan bukti verifikasi nyata.',
      buildLanguageDirective(subLocale),
    ]
      .filter(Boolean)
      .join('\n\n');

    const messages: AdapterMessage[] = [{ role: 'user', content: params.prompt }];
    let currentStateToolCalls = 0;
    let currentStateWebCalls = 0;

    for (let step = 0; step < maxSteps; step += 1) {
      if (childAbort.signal.aborted) {
        lastError = 'Subagent dibatalkan.';
        break;
      }

      let stepText = '';
      const toolCalls: CollectedToolCall[] = [];
      let streamErr: string | undefined;

      for await (const ev of adapter.chatStream({
        config: selectedRoute.adapterConfig,
        modelId: selectedRoute.modelId,
        systemPrompt,
        messages,
        tools: roleTools.length > 0 ? roleTools : undefined,
        signal: childAbort.signal,
      })) {
        if (ev.type === 'text_delta' && typeof ev.text === 'string') {
          stepText += ev.text;
        } else if (ev.type === 'tool_call') {
          toolCalls.push({
            id: ev.id,
            name: ev.name,
            arguments: ev.arguments || {},
          });
        } else if (ev.type === 'usage') {
          tokensIn += ev.tokensIn || 0;
          tokensOut += ev.tokensOut || 0;
        } else if (ev.type === 'error') {
          streamErr = ev.message;
        }
      }

      if (streamErr) {
        lastError = streamErr;
        break;
      }

      if (stepText.trim()) {
        finalText = stepText.trim();
      }

      if (toolCalls.length === 0) {
        break;
      }

      messages.push({
        role: 'assistant',
        content: stepText,
        toolCalls,
      });

      const runOneCall = async (tc: CollectedToolCall) => {
        currentStateToolCalls += 1;
        if (tc.name === 'web_search' || tc.name === 'web_fetch') currentStateWebCalls += 1;
        emit('tool', `${tc.name}(${String(tc.arguments?.path || tc.arguments?.query || tc.arguments?.action || '')})`);
        const out = await executeTool(
          params.projectId,
          tc.name,
          tc.arguments || {},
          activeSecrets,
          childAbort.signal,
          {
            role: engRole,
            state,
            ownedFiles,
            enforceOwnedFiles: Boolean(params.enforceOwnedFiles && ownedFiles.length > 0),
            currentStateToolCalls,
            currentStateWebCalls,
          },
          {
            ...(params.webOptions ?? {}),
            lockOwnerId: subagentId,
            interactiveMode: false,
          }
        );
        if (out.ok && out.mutated && out.target) {
          changedFiles.add(out.target);
        }
        if (tc.name === 'build_project') {
          buildRan = true;
          buildOk = out.ok;
          if (out.ok) verificationEvidence.push('build_project:success');
        } else if (tc.name === 'run_tests') {
          testRan = true;
          testOk = out.ok;
          if (out.ok) verificationEvidence.push(`run_tests:${out.target}`);
        } else if (tc.name === 'validate_project' && out.ok) {
          verificationEvidence.push('validate_project:success');
        } else if (tc.name === 'run_lint' && out.ok) {
          verificationEvidence.push(`run_lint:${out.target}`);
        } else if (tc.name === 'lsp_diagnostics' && out.ok) {
          verificationEvidence.push(`lsp_diagnostics:${out.target}`);
        }
        return { tc, out };
      };

      const allParallelSafe =
        toolCalls.length > 1 && toolCalls.every((tc) => isParallelReadOnlyTool(tc.name));
      const results = allParallelSafe
        ? await Promise.all(toolCalls.map((tc) => runOneCall(tc)))
        : [];
      if (!allParallelSafe) {
        for (const tc of toolCalls) {
          results.push(await runOneCall(tc));
        }
      }

      for (const { tc, out } of results) {
        messages.push({
          role: 'tool',
          toolCallId: tc.id,
          toolName: tc.name,
          content: out.result.slice(0, 8000),
        });
      }
    }

    let conflictFiles: string[] | undefined;
    if (worktreeHandle) {
      const merged = await mergeSubagentWorktreeAsync(worktreeHandle, `subagent(${engRole}): ${subagentId}`);
      for (const mf of merged.modifiedFiles) changedFiles.add(mf);
      if (!merged.ok) {
        lastError = merged.error || 'Konflik merge pada worktree subagent.';
        conflictFiles = merged.conflictFiles;
      }
    }

    const ok = !lastError && !childAbort.signal.aborted;
    const changedList = Array.from(changedFiles);
    const summary = scrubSecrets(
      finalText || (ok ? `Subagent ${spec.title} menyelesaikan tugas.` : lastError || 'Subagent gagal.'),
      activeSecrets
    ).slice(0, 2000);

    // Estimate cost crudely only when adapter reported token usage? Keep 0 when provider pricing is unknown (honest!)
    estimatedCostUsd = 0;

    const handoff = createRoleHandoffPacket({
      workflowId,
      fromRole: engRole,
      toRole: 'product_architect',
      fromState: state,
      toState: 'RESULT_REPORTING',
      summary,
      ownedFiles,
      producedArtifacts: changedList,
      openRisks: ok ? [] : [lastError || 'Tugas subagent belum selesai'],
      evidenceSummary: verificationEvidence.join(', ') || undefined,
      activeSecrets,
    });

    emit(ok ? 'completed' : 'failed', summary.slice(0, 180), {
      changedFiles: changedList,
      usedWorktree,
    });

    return {
      ok,
      subagentId,
      role: engRole,
      summary,
      changedFiles: changedList,
      verificationEvidence,
      buildRan,
      buildOk,
      testRan,
      testOk,
      handoff,
      tokensIn,
      tokensOut,
      estimatedCostUsd,
      usedWorktree,
      ...(conflictFiles?.length ? { conflictFiles } : {}),
      ...(lastError ? { error: scrubSecrets(lastError, activeSecrets) } : {}),
    };
  } finally {
    params.signal?.removeEventListener('abort', onParentAbort);
    if (locksAcquired) {
      releaseSubagentFileLocks(params.projectId, subagentId);
    }
    if (worktreeHandle) {
      await cleanupSubagentWorktreeAsync(worktreeHandle).catch(() => {});
    }
  }
}

/**
 * Executes a batch of subagents in parallel when safe (read-only tasks, disjoint `ownedFiles`,
 * or isolated worktrees), automatically serializing overlapping mutating tasks.
 */
export async function runParallelSubagentsAsync(
  tasks: RunSubagentParams[],
  maxConcurrency = 4
): Promise<SubagentExecutionResult[]> {
  const limit = Math.max(1, Math.min(4, Math.floor(maxConcurrency)));
  const remaining = tasks.slice();
  const results: SubagentExecutionResult[] = [];

  while (remaining.length > 0) {
    const batch: RunSubagentParams[] = [];
    const deferred: RunSubagentParams[] = [];
    const batchMutatingPaths: Array<{ files: string[]; useWorktree: boolean }> = [];

    for (const task of remaining) {
      if (batch.length >= limit) {
        deferred.push(task);
        continue;
      }
      const engRole = resolveEngineeringRoleForSubagent(task.role);
      const spec = getEngineeringRoleSpec(engRole);
      if (!spec.canMutateFiles) {
        batch.push(task);
        continue;
      }
      const owned = task.ownedFiles ?? [];
      const useWt = Boolean(task.useWorktree);
      const hasConflict =
        !useWt &&
        batchMutatingPaths.some((prev) => !prev.useWorktree && pathsOverlap(prev.files, owned));
      if (hasConflict) {
        deferred.push(task);
      } else {
        batch.push(task);
        batchMutatingPaths.push({ files: owned, useWorktree: useWt });
      }
    }

    const batchRes = await Promise.all(batch.map((t) => runSubagentTurn(t)));
    results.push(...batchRes);
    remaining.length = 0;
    remaining.push(...deferred);
  }

  return results;
}

export type { ProviderType };
