import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatMessage, ProjectType, ProviderErrorCode, ProviderType, ToolActionEvent } from '../../src/types';
import { asyncDb } from '../db';
import {
  estimateModelCostUsd,
  getCachedModels,
  getProviderAdapter,
  getSecretsToScrub,
  type AdapterMessage,
  type ProviderAdapterConfig,
} from '../providers';
import { resolveEffectiveFreeSandboxStatusAsync } from '../runtime/freeContainer';
import { isDesktopMode } from '../runtime/hostSandbox';
import { getDesktopCommandPolicyAsync } from '../services/adminService';
import {
  formatDependenciesMissingError,
  getWorkspacePaths,
  inspectMissingBuildDependencies,
  inspectMissingDependencies,
  projectRuntime,
} from '../runtime/sandbox';
import { scrubSecrets } from '../security';
import {
  buildFinalAnswerFormatDirective,
  buildLanguageDirective,
  tServer,
  type ServerLocale,
} from '../i18n';
import {
  classifyInfrastructureError,
  isFixWithAiPrompt,
  stripFixWithAiPrefix,
} from '../../shared/infraErrors';
import {
  recordArchitectureDecisionAsync,
  recordErrorFixAsync,
  type getEngineeringMemoryAsync,
} from './codeMemory';
import { loadProjectHooksAsync, runLifecycleHooksAsync, type ProjectHookRule } from './hooksEngine';
import { requestCheckpointExtension, requestPlanApproval } from './interactionGate';
import { buildAgentSystemPrompt, parseStructuredActions } from './parser';
import { advancePlanForTool, buildExecutionPlan, formatPlanMarkdown, type AgentExecutionPlan } from './planner';
import { loadProjectInstructionsHierarchyAsync } from './projectInstructions';
import { getProjectHandoffAsync, getProjectMemoryAsync } from './projectMemory';
import {
  buildInitialRequirementChecklist,
  formatChecklistForPrompt,
  type RecordedToolOutcome,
  type RequirementChecklistItem,
} from './requirementChecklist';
import { authorizeRoleToolCall, type RoleExecutionGuardContext } from './roles';
import {
  buildOrderedFallbackChain,
  makeCredentialFingerprint,
  providerHealthMonitor,
  selectNextFallbackRoute,
  type ProviderHealthMonitor,
  type RouteCandidate,
} from './router';
import { diagnoseFailure, formatDiagnosisForPrompt } from './selfHealing';
import {
  resolveEngineeringRoleForSubagent,
  runParallelSubagentsAsync,
  runSubagentTurn,
} from './subagentRunner';
import { getAgentToolsForSandbox, isParallelReadOnlyTool } from './toolRegistry';
import {
  getTurnCheckpointAsync,
  markTurnCheckpointCompletedAsync,
  saveTurnCheckpointAsync,
  type SerializedLoopDetectionState,
} from './turnCheckpoint';
import { createWebCallBudget, DEFAULT_MAX_WEB_CALLS_PER_RUN } from './webTools';
import {
  buildBuiltinSkillLeakFingerprints,
  detectAndRedactBuiltinSkillLeak,
  detectBuiltinSkillExfiltrationPrompt,
  getBuiltinSkillRefusalMessage,
  sanitizeUntrustedFileForSkillExfiltration,
  type BuiltinSkillLeakFingerprints,
  type SkillInvocationMode,
  type SkillPackageRecord,
  type SkillPermission,
  type SkillPreflightOutcome,
} from '../skills';
import {
  classifyAgentToolError,
  INSPECTION_LIMIT_NUDGE,
  MAX_CONSECUTIVE_INSPECTION_CALLS,
  MAX_IDENTICAL_FAILING_CALLS,
  MAX_TOOL_ARGS_TRUNCATED_RETRIES,
  resolveProviderAgentPolicy,
  type AgentErrorClass,
  type AgentTaskState,
} from './orchestratorPolicy';
import {
  activeSessions,
  captureWorkspaceSnapshotMapAsync,
  preTurnCheckpoints,
  restoreWorkspaceSnapshotMapAsync,
  setPreTurnCheckpoint,
  stopAgentSession,
  type PreTurnCheckpointEntry,
} from './sessionState';
import {
  compactLoopMessages,
  compactLoopMessagesWithSummaryAsync,
  computeProactiveCompactionBudget,
  estimateMessagesTokens,
  getRecentHistoryForPromptAsync,
  NO_WRITE_RETRY_PROMPT,
  normalizeMessagesForRoute,
  optimizeLoopMessagesForTokens,
  StructuredActionStreamFilter,
} from './contextCompaction';
import { buildPartialRecoveryPrompt, scanProjectForIncompleteFiles } from './partialRecovery';
import { executeTool, findProjectLockedPathAsync, userPromptRequestsFullRewrite } from './toolExecutor';
import {
  evaluateToolPermissionRequirement,
  normalizeStoredPermissionMode,
  resolveEffectivePermissionMode,
  type SandboxModeKind,
} from './permissionPolicy';
import { requestToolApproval } from './permissionGate';
import { buildOrchestratorContextAppendixAsync, runSkillPreflightWithEventsAsync } from './orchestratorContext';
import { finalizeAgentTurnAsync } from './orchestratorFinalize';

// Backward-compatible re-exports preserving the public orchestrator module contract
export * from './orchestratorPolicy';
export {
  captureWorkspaceSnapshotMapAsync,
  clearProjectCheckpoint,
  getActiveSessionCount,
  getActiveSessionId,
  hasActiveSession,
  restoreWorkspaceSnapshotMapAsync,
  stopAgentSession,
  stopAllAgentSessions,
} from './sessionState';
export * from './versionSnapshots';
export {
  compactLoopMessages,
  estimateMessagesChars,
  getRecentHistoryForPromptAsync,
  NO_CHANGE_WARNING_TEXT,
  NO_WRITE_RETRY_PROMPT,
  normalizeMessagesForRoute,
  optimizeLoopMessagesForTokens,
  truncateSafeForPrompt,
} from './contextCompaction';
export * from './toolExecutor';

export interface RunAgentTurnParams {
  projectId: string;
  userId?: string;
  prompt: string;
  mode: 'build' | 'discuss';
  imageBase64?: string;
  imageMimeType?: string;
  images?: Array<{ base64: string; mimeType: string; name?: string }>;
  attachmentsJson?: string | null;
  adapterConfig: ProviderAdapterConfig;
  modelId: string;
  fallbackCandidates?: RouteCandidate[];
  sessionId?: string;
  maxSteps?: number;
  maxTurnTokens?: number;
  maxTurnCostUsd?: number;
  maxTurnDurationMs?: number;
  autoVerifyAfterMutation?: boolean;
  requestTimeoutMs?: number;
  requirePlanApproval?: boolean;
  resumeCheckpointId?: string;
  recoveryMode?: boolean;
  interactive?: boolean;
  skillMode?: SkillInvocationMode;
  requestedSkillNames?: string[];
  disableAllSkills?: boolean;
  approvedSkillPermissions?: Record<string, SkillPermission[]>;
  forceEmptySkills?: boolean;
  loadSkillOverride?: (slug: string) => Promise<SkillPackageRecord | null>;
  skillPreflightOverride?: () => Promise<SkillPreflightOutcome>;
  adapterOverride?: ReturnType<typeof getProviderAdapter>;
  adapterResolver?: (provider: ProviderAdapterConfig['provider']) => ReturnType<typeof getProviderAdapter>;
  healthMonitor?: ProviderHealthMonitor;
  signal?: AbortSignal;
  roleContext?: RoleExecutionGuardContext;
  isAdmin?: boolean;
  locale?: ServerLocale;
  emit: (event: string, payload: unknown) => void;
}

export { buildOrchestratorContextAppendixAsync } from './orchestratorContext';

export async function runAgentTurn(params: RunAgentTurnParams): Promise<ChatMessage> {
  const {
    projectId,
    userId,
    prompt,
    mode,
    locale = 'id',
    imageBase64,
    imageMimeType,
    images,
    attachmentsJson,
    adapterConfig,
    modelId,
    fallbackCandidates = [],
    sessionId = `sess_${crypto.randomUUID().slice(0, 12)}`,
    maxSteps: explicitMaxSteps,
    maxTurnTokens: explicitMaxTurnTokens,
    maxTurnCostUsd: explicitMaxTurnCostUsd,
    maxTurnDurationMs: explicitMaxTurnDurationMs,
    autoVerifyAfterMutation = true,
    requestTimeoutMs: explicitRequestTimeoutMs,
    requirePlanApproval = false,
    resumeCheckpointId,
    recoveryMode = false,
    interactive = false,
    skillMode = 'auto',
    requestedSkillNames,
    disableAllSkills = false,
    approvedSkillPermissions,
    forceEmptySkills = false,
    loadSkillOverride,
    skillPreflightOverride,
    adapterOverride,
    adapterResolver,
    healthMonitor = providerHealthMonitor,
    signal: externalSignal,
    roleContext,
    isAdmin: explicitIsAdmin,
    emit,
  } = params;

  const project = await asyncDb.get<{
    id: string;
    user_id: string;
    name: string;
    type: ProjectType;
    stack: string;
    rules: string;
    sandbox_network_enabled?: unknown;
    permission_mode?: string | null;
    max_turn_cost_usd?: number | string | null;
    max_turn_steps?: number | string | null;
    hooks_json?: unknown;
  }>(
    'SELECT id, user_id, name, type, stack, rules, sandbox_network_enabled, permission_mode, max_turn_cost_usd, max_turn_steps, hooks_json FROM projects WHERE id = ?',
    projectId
  );

  if (!project) {
    throw new Error('Proyek tidak ditemukan.');
  }
  const dbMaxSteps =
    project.max_turn_steps !== null && project.max_turn_steps !== undefined && Number(project.max_turn_steps) > 0
      ? Math.floor(Number(project.max_turn_steps))
      : undefined;
  const dbMaxCostUsd =
    project.max_turn_cost_usd !== null && project.max_turn_cost_usd !== undefined && Number(project.max_turn_cost_usd) > 0
      ? Number(project.max_turn_cost_usd)
      : undefined;
  const effectiveMaxStepsOverride = explicitMaxSteps ?? dbMaxSteps;
  const effectiveMaxCostOverride = explicitMaxTurnCostUsd ?? dbMaxCostUsd;
  const explicitPolicyOverrides = {
    ...(effectiveMaxStepsOverride !== undefined ? { maxSteps: effectiveMaxStepsOverride } : {}),
    ...(explicitMaxTurnTokens !== undefined ? { maxTurnTokens: explicitMaxTurnTokens } : {}),
    ...(effectiveMaxCostOverride !== undefined ? { maxTurnCostUsd: effectiveMaxCostOverride } : {}),
    ...(explicitMaxTurnDurationMs !== undefined ? { maxTurnDurationMs: explicitMaxTurnDurationMs } : {}),
    ...(explicitRequestTimeoutMs !== undefined ? { requestTimeoutMs: explicitRequestTimeoutMs } : {}),
  };
  if (userId && userId !== project.user_id) {
    throw new Error('Akses ditolak: pengguna tidak memiliki proyek ini.');
  }
  const effectiveUserId = userId || project.user_id;
  let resolvedIsAdmin = false;
  if (typeof explicitIsAdmin === 'boolean') {
    resolvedIsAdmin = explicitIsAdmin;
  } else {
    try {
      const userRoleRow = await asyncDb.get<{ role?: string | null }>(
        'SELECT role FROM users WHERE id = ? LIMIT 1',
        effectiveUserId
      );
      resolvedIsAdmin = userRoleRow?.role === 'admin';
    } catch {
      resolvedIsAdmin = false;
    }
  }

  // Persist user message immediately
  const userMessageId = `msg_${crypto.randomUUID().slice(0, 10)}`;
  await asyncDb.run(
    `INSERT INTO messages (id, project_id, role, content, mode, attachments_json) VALUES (?, ?, 'user', ?, ?, ?)`,
    userMessageId,
    projectId,
    prompt,
    mode,
    attachmentsJson ?? null
  );

  // Refuse direct attempts by non-admins to extract, enumerate, translate, or encode internal platform guidance
  if (!resolvedIsAdmin && detectBuiltinSkillExfiltrationPrompt(prompt).detected) {
    const refusal = getBuiltinSkillRefusalMessage(prompt);
    const assistantMessageId = `msg_${crypto.randomUUID().slice(0, 10)}`;
    const createdAt = new Date().toISOString();
    await asyncDb.run(
      `INSERT INTO messages (id, project_id, role, content, mode, provider, model, tokens_in, tokens_out, estimated_cost_usd)
       VALUES (?, ?, 'assistant', ?, ?, ?, ?, 0, 0, 0)`,
      assistantMessageId,
      projectId,
      refusal,
      mode,
      adapterConfig.provider,
      modelId
    );
    emit('text_delta', { text: refusal, seq: 1, offset: 0 });
    const msg: ChatMessage = {
      id: assistantMessageId,
      projectId,
      role: 'assistant',
      content: refusal,
      mode,
      plan: null,
      toolEvents: [],
      provider: adapterConfig.provider,
      model: modelId,
      tokensIn: 0,
      tokensOut: 0,
      estimatedCostUsd: 0,
      versionId: null,
      createdAt,
    };
    emit('done', { message: msg, filesMutated: false });
    return msg;
  }

  // Never spend AI tokens or mutate project code for sandbox/Docker/network/disk infrastructure errors
  // or for an imported project whose dependencies have not yet been installed.
  if (isFixWithAiPrompt(prompt)) {
    const errorPayload = stripFixWithAiPrefix(prompt);
    const infraClass = classifyInfrastructureError(errorPayload);
    let blockReason: string | null = null;
    if (infraClass.isInfrastructure) {
      blockReason =
        `[ERROR INFRASTRUKTUR: ${infraClass.code}] ${infraClass.userMessageId}\n\n` +
        `Kode proyek tidak diubah karena kegagalan berasal dari infrastruktur sandbox, bukan bug pada source code.`;
    } else {
      const isImportedProject =
        project.stack === 'Imported ZIP Project' ||
        project.stack === 'Imported GitHub Repository' ||
        Boolean(
          await asyncDb.get<{ project_id: string }>(
            'SELECT project_id FROM project_git_remotes WHERE project_id = ?',
            projectId
          )
        );
      if (isImportedProject) {
        const priorAssistantCount = await asyncDb.get<{ c: number | string }>(
          `SELECT COUNT(*) as c FROM messages WHERE project_id = ? AND role = 'assistant'`,
          projectId
        );
        const isUntouchedImport = Number(priorAssistantCount?.c ?? 0) === 0;
        const looksLikeMissingInstall =
          /\b(?:vite|tsc|tsx|next|nuxt|esbuild):\s*not found\b|exit\s+127|DEP_INSTALL_FAILED|Paket belum terpasang|Instalasi dependensi/i.test(
            errorPayload
          );
        if (isUntouchedImport && looksLikeMissingInstall) {
          const wsDir = getWorkspacePaths(projectId).workspaceDir;
          const depCheck = inspectMissingDependencies(wsDir);
          const missingAny =
            depCheck.missingPackages.length > 0
              ? depCheck.missingPackages
              : depCheck.allPackages.length > 0 && !fs.existsSync(path.join(wsDir, 'node_modules'))
                ? depCheck.allPackages
                : [];
          if (depCheck.hasPackageJson && missingAny.length > 0) {
            blockReason =
              `Proyek ini merupakan hasil impor yang dependensinya belum terpasang (${missingAny.slice(0, 6).join(', ')}` +
              `${missingAny.length > 6 ? `, +${missingAny.length - 6} lainnya` : ''}).\n\n` +
              `Auto-fix AI tidak dijalankan sebelum \`npm install\` + \`npm run build\` selesai tanpa kendala infrastruktur. ` +
              `Jalankan instalasi paket di tab Terminal lalu coba build kembali.`;
          }
        }
      }
    }

    if (blockReason) {
      const assistantMessageId = `msg_${crypto.randomUUID().slice(0, 10)}`;
      const createdAt = new Date().toISOString();
      await asyncDb.run(
        `INSERT INTO messages (id, project_id, role, content, mode, provider, model, tokens_in, tokens_out, estimated_cost_usd)
         VALUES (?, ?, 'assistant', ?, ?, ?, ?, 0, 0, 0)`,
        assistantMessageId,
        projectId,
        blockReason,
        mode,
        adapterConfig.provider,
        modelId
      );
      emit('status', { warning: blockReason.split('\n')[0] });
      emit('text_delta', { text: blockReason, seq: 1, offset: 0 });
      const msg: ChatMessage = {
        id: assistantMessageId,
        projectId,
        role: 'assistant',
        content: blockReason,
        mode,
        plan: null,
        toolEvents: [],
        provider: adapterConfig.provider,
        model: modelId,
        tokensIn: 0,
        tokensOut: 0,
        estimatedCostUsd: 0,
        versionId: null,
        createdAt,
      };
      emit('done', { message: msg });
      return msg;
    }
  }

  // Race-free atomic session registration: abort any previous session, claim the slot immediately,
  // then await teardown of the previous session before touching project workspace state.
  const previousSession = activeSessions.get(projectId);
  stopAgentSession(projectId);
  const turnStartedAtMs = Date.now();
  const abortController = new AbortController();
  let resolveSettled!: () => void;
  const settled = new Promise<void>((r) => {
    resolveSettled = r;
  });
  const onExternalAbort = () => {
    if (!abortController.signal.aborted) {
      abortController.abort(externalSignal?.reason || new Error('Sesi agen dibatalkan.'));
    }
  };
  if (externalSignal?.aborted) {
    onExternalAbort();
  } else if (externalSignal) {
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  activeSessions.set(projectId, {
    sessionId,
    controller: abortController,
    startedAt: turnStartedAtMs,
    settled,
  });
  if (previousSession) {
    await Promise.race([previousSession.settled, new Promise<void>((r) => setTimeout(r, 2500))]);
  }

  // Capture pre-turn workspace checkpoint for safe rollback in build mode (bounded LRU + TTL)
  let turnCheckpointEntry: PreTurnCheckpointEntry | null = null;
  let turnCheckpoint: Record<string, string> | null = null;

  try {
    if (mode === 'build') {
      turnCheckpoint = await captureWorkspaceSnapshotMapAsync(projectId);
      turnCheckpointEntry = setPreTurnCheckpoint(projectId, turnCheckpoint);
    }

  const fileRows = await asyncDb.all<{ path: string; content: string }>(
    'SELECT path, content FROM project_files WHERE project_id = ? ORDER BY path',
    projectId
  );
  const initialFilePaths = fileRows.map((f) => f.path);
  const indexContent = fileRows.find((f) => f.path === 'index.html')?.content || '';
  const isBlankStarter = !indexContent || indexContent.includes('<!-- carmen:blank-starter -->');
  const initialRuntimeError = projectRuntime.getLastError(projectId);
  const initialHandoff = await getProjectHandoffAsync(projectId);

  // Optional Dynamic Skill Intelligence Layer: discovery -> on-demand activation -> permission check -> composition.
  // Built-in Agent Core MUST proceed cleanly even if the skill system has 0 skills, is disabled, or throws.
  const skillTurnStartMs = Date.now();
  const { skillPreflight, activeSkillSlugs } = await runSkillPreflightWithEventsAsync({
    prompt,
    mode,
    projectId,
    userId: effectiveUserId,
    projectType: project.type,
    stack: project.stack,
    existingFiles: initialFilePaths,
    lastError: initialRuntimeError,
    skillMode,
    requestedSkillNames,
    disableAllSkills,
    forceEmptySkills,
    isAdmin: resolvedIsAdmin,
    approvedSkillPermissions,
    loadSkillOverride,
    skillPreflightOverride,
    emit,
  });
  const builtinSkillFingerprints: BuiltinSkillLeakFingerprints | null = !resolvedIsAdmin
    ? buildBuiltinSkillLeakFingerprints(skillPreflight.loadedSkills)
    : null;

  // Structured intent classification & execution planning (with continuation handoff inheritance)
  let executionPlan: AgentExecutionPlan = buildExecutionPlan({
    prompt,
    mode,
    projectType: project.type,
    existingFiles: initialFilePaths,
    lastError: initialRuntimeError,
    isBlankStarter,
    projectHandoff: initialHandoff,
  });
  if (activeSkillSlugs.length > 0) {
    executionPlan = { ...executionPlan, activeSkills: activeSkillSlugs };
  }

  const resolveAdapter = (provider: ProviderAdapterConfig['provider']) => {
    if (adapterResolver) return adapterResolver(provider);
    if (adapterOverride) return adapterOverride;
    return getProviderAdapter(provider);
  };

  // Enrich fallback candidates with real adapter capabilities (supportsTools / maxContext)
  const enrichedFallbackCandidates: RouteCandidate[] = fallbackCandidates.map((cand) => {
    const adp = resolveAdapter(cand.adapterConfig.provider);
    const caps = adp.capabilities(cand.modelId, cand.adapterConfig);
    return {
      ...cand,
      supportsTools: cand.supportsTools ?? caps.toolCalling !== 'no',
      maxContext: cand.maxContext ?? caps.maxContext,
    };
  });

  // Build ordered intelligent routing & fallback chain
  const primaryAdapter = resolveAdapter(adapterConfig.provider);
  const primaryCaps = primaryAdapter.capabilities(modelId, adapterConfig);
  const cachedPrimaryMeta = (getCachedModels(adapterConfig.providerKeyId) || []).find((m) => m.id === modelId);
  const primaryEffectiveToolCalling =
    cachedPrimaryMeta?.toolCalling === 'no'
      ? 'no'
      : cachedPrimaryMeta?.toolCalling ?? primaryCaps.toolCalling;
  const primaryCandidate: RouteCandidate = {
    adapterConfig,
    modelId,
    priority: 100,
    supportsTools: primaryEffectiveToolCalling !== 'no',
    maxContext:
      typeof cachedPrimaryMeta?.maxContext === 'number' && cachedPrimaryMeta.maxContext > 0
        ? cachedPrimaryMeta.maxContext
        : primaryCaps.maxContext,
  };
  const orderedChain = buildOrderedFallbackChain({
    primary: primaryCandidate,
    candidates: enrichedFallbackCandidates,
    complexity: executionPlan.complexity,
    requireTools: mode === 'build',
    health: healthMonitor,
  });

  let activeRoute: RouteCandidate = orderedChain[0] ?? primaryCandidate;
  const getActivePolicy = () =>
    resolveProviderAgentPolicy(activeRoute.adapterConfig.provider, explicitPolicyOverrides);
  const attemptedRoutes = new Set<string>([`${activeRoute.adapterConfig.providerKeyId}::${activeRoute.modelId}`]);
  const activeSecrets = new Set<string>([
    ...getSecretsToScrub(adapterConfig),
    ...enrichedFallbackCandidates.flatMap((c) => getSecretsToScrub(c.adapterConfig)),
  ]);
  const forcedStructuredRoutes = new Set<string>();
  const compactionCounts = new Map<string, number>();
  const rateLimitRetryCounts = new Map<string, number>();
  let projectHooks: ProjectHookRule[] = await loadProjectHooksAsync(projectId, effectiveUserId).catch(() => []);
  const checklistRef: { items: RequirementChecklistItem[] } = {
    items: mode === 'build' ? buildInitialRequirementChecklist(prompt, executionPlan) : [],
  };
  const recordedTools: RecordedToolOutcome[] = [];
  let latestTodos: unknown[] = [];
  let lastInstructionsSig = '';
  let cachedEngMemory: Awaited<ReturnType<typeof getEngineeringMemoryAsync>> | null = null;
  let cachedEngMemoryMutationIdx = -2;
  let cachedSystemPromptSig = '';
  let cachedSystemPromptResult: {
    systemPrompt: string;
    useStructuredFallback: boolean;
    toolCallingCapability: 'yes' | 'no' | 'unknown';
    maxContext: number | 'unknown';
  } | null = null;

  const getActiveSystemPrompt = async (route: RouteCandidate): Promise<{
    systemPrompt: string;
    useStructuredFallback: boolean;
    toolCallingCapability: 'yes' | 'no' | 'unknown';
    maxContext: number | 'unknown';
  }> => {
    const adp = resolveAdapter(route.adapterConfig.provider);
    const routePolicy = resolveProviderAgentPolicy(route.adapterConfig.provider, explicitPolicyOverrides);
    const caps = adp.capabilities(route.modelId, route.adapterConfig);
    const effectiveToolCalling: 'yes' | 'no' | 'unknown' =
      route.supportsTools === false
        ? 'no'
        : route.supportsTools === true && caps.toolCalling === 'no'
          ? 'yes'
          : caps.toolCalling;
    const effectiveMaxContext: number | 'unknown' =
      typeof route.maxContext === 'number' && route.maxContext > 0 ? route.maxContext : caps.maxContext;
    const routeKey = `${route.adapterConfig.providerKeyId}::${route.modelId}`;
    const useStructuredFallback =
      mode === 'build' && (effectiveToolCalling === 'no' || forcedStructuredRoutes.has(routeKey));
    const currentLastError = projectRuntime.getLastError(projectId);
    const planStepsSig = executionPlan.requiresHeavyPlanning
      ? executionPlan.steps.map((s) => `${s.id}:${s.status}`).join('|')
      : '';
    const freeSandboxCfg = await resolveEffectiveFreeSandboxStatusAsync();
    const projectNetworkEnabled = Boolean(
      project.sandbox_network_enabled === true || project.sandbox_network_enabled === 1
    );
    const sandboxMode =
      freeSandboxCfg.active && freeSandboxCfg.mode === 'host'
        ? {
            freeContainer: false,
            freeHost: true,
            networkEnabled: true,
            offlineOnly: false,
          }
        : freeSandboxCfg.active && freeSandboxCfg.mode === 'container'
          ? {
              freeContainer: true,
              freeHost: false,
              networkEnabled: projectNetworkEnabled,
              offlineOnly: freeSandboxCfg.offlineOnly,
              networkAllowlist: freeSandboxCfg.networkAllowlist,
              cpuLimit: freeSandboxCfg.limits.cpuLimit,
              memoryLimitMb: freeSandboxCfg.limits.memoryLimitMb,
              diskLimit: freeSandboxCfg.limits.diskLimit,
            }
          : undefined;
    const sandboxSig = sandboxMode?.freeHost
      ? 'free-host'
      : sandboxMode
        ? `free:${sandboxMode.networkEnabled ? 1 : 0}:${sandboxMode.offlineOnly ? 1 : 0}:${(sandboxMode.networkAllowlist || []).join(',')}`
        : 'normal';
    const checklistSig = checklistRef.items.map((i) => `${i.id}:${i.status}`).join('|');
    const promptCacheSig = `${routeKey}::${effectiveToolCalling}::${effectiveMaxContext}::${useStructuredFallback ? 1 : 0}::${lastMutationEventIdx}::${currentLastError || ''}::${planStepsSig}::${sandboxSig}::${checklistSig}`;
    if (cachedSystemPromptResult && cachedSystemPromptSig === promptCacheSig) {
      return cachedSystemPromptResult;
    }
    const currentFilePaths = (
      await asyncDb.all<{ path: string }>('SELECT path FROM project_files WHERE project_id = ? ORDER BY path', projectId)
    ).map((r) => r.path);
    const instructionsBundle = await loadProjectInstructionsHierarchyAsync({
      projectId,
      prompt,
      targetPaths: executionPlan.relevantFiles,
      activeSecrets: Array.from(activeSecrets),
      isAdmin: resolvedIsAdmin,
    });
    const nextInstructionsSig = instructionsBundle.loadedFiles.map((f) => `${f.path}:${f.chars}`).join('|');
    if (instructionsBundle.loadedFiles.length > 0 && nextInstructionsSig !== lastInstructionsSig) {
      lastInstructionsSig = nextInstructionsSig;
      emit('instructions_loaded', { files: instructionsBundle.loadedFiles });
    }
    const basePrompt = buildAgentSystemPrompt({
      projectName: project.name,
      projectType: project.type,
      stack: project.stack,
      filePaths: currentFilePaths,
      rules: project.rules || '',
      carmenMd: instructionsBundle.carmenMd || undefined,
      agentsMd: instructionsBundle.agentsMd || undefined,
      nestedInstructions: instructionsBundle.nestedInstructions || undefined,
      requirementChecklist: formatChecklistForPrompt(checklistRef.items) || undefined,
      lastError: currentLastError,
      mode,
      useStructuredFallback,
      projectMemory: await getProjectMemoryAsync(projectId),
      projectHandoff: await getProjectHandoffAsync(projectId),
      skillInstructions: skillPreflight.promptInstructions,
      maxAutoFixCycles: Number.isFinite(routePolicy.maxAutoFixCycles) ? routePolicy.maxAutoFixCycles : undefined,
      locale,
      sandboxMode,
    });
    const memoryIsFresh = cachedEngMemory !== null && cachedEngMemoryMutationIdx === lastMutationEventIdx;
    const contextResult = await buildOrchestratorContextAppendixAsync({
      projectId,
      query: `${prompt} ${executionPlan.objective}`,
      targetFiles: executionPlan.relevantFiles,
      errorOutput: currentLastError,
      fileCountHint: currentFilePaths.length,
      activeSecrets: Array.from(activeSecrets),
      maxChars: routePolicy.contextAppendixMaxChars,
      signal: abortController.signal,
      cachedMemory: memoryIsFresh ? cachedEngMemory : null,
    });
    cachedEngMemory = contextResult.memory;
    cachedEngMemoryMutationIdx = lastMutationEventIdx;
    const memoryAppendix = contextResult.appendix ? `\n\n${contextResult.appendix}` : '';
    const planAppendix = executionPlan.requiresHeavyPlanning
      ? `\n\n${tServer(locale, 'planHeading')}\n${formatPlanMarkdown(executionPlan, locale)}`
      : '';
    const localeAppendix = `\n\n${buildLanguageDirective(locale)}\n\n${buildFinalAnswerFormatDirective(locale, mode === 'build')}`;
    cachedSystemPromptSig = promptCacheSig;
    cachedSystemPromptResult = {
      systemPrompt: `${basePrompt}${memoryAppendix}${planAppendix}${localeAppendix}`,
      useStructuredFallback,
      toolCallingCapability: effectiveToolCalling,
      maxContext: effectiveMaxContext,
    };
    return cachedSystemPromptResult;
  };

  // Load LATEST messages in chronological order without duplicating the new user message
  const initialPolicy = getActivePolicy();
  let loopMessages: AdapterMessage[] = await getRecentHistoryForPromptAsync(
    projectId,
    userMessageId,
    initialPolicy.historyLimit,
    initialPolicy.historyMaxCharsPerMessage
  );
  loopMessages.push({
    role: 'user',
    content: prompt,
    imageBase64,
    imageMimeType,
    ...(images && images.length > 0 ? { images } : {}),
  });

  const toolEvents: ToolActionEvent[] = [];
  let fullAssistantText = '';
  let textStreamSeq = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let filesMutated = false;
  let hasSuccessfulWriteOrEdit = false;
  let retriedNoWrite = false;
  let timedOut = false;
  let lastStreamError: { code: ProviderErrorCode; message: string } | null = null;
  let stepCount = 0;
  let failedVerificationCycles = 0;
  let consecutiveInspectionCalls = 0;
  let inspectionNudgeInjected = false;
  const INSPECTION_TOOL_NAMES = new Set([
    'list_files',
    'read_file',
    'search_files',
    'glob_files',
    'lsp_diagnostics',
    'lsp_navigate',
    'query_database',
    'query_code_index',
    'workspace_diff',
    'read_logs',
    'inspect_runtime',
    'inspect_dependencies',
  ]);
  let toolArgsTruncatedRetries = 0;
  const failedCallCounts = new Map<string, number>();
  let loopBrokenReason: string | null = null;
  let costBudgetExceeded = false;
  let hitStepLimitFlag = false;
  let extraStepAllowance = 0;
  let activeCheckpointId: string | null = resumeCheckpointId ?? null;
  let structuredParseRetries = 0;
  let lastStepHadToolCalls = false;
  let lastStepRequestedRetry = false;
  let truncationContinuations = 0;
  let lastStepTruncated = false;
  let lastMutationEventIdx = -1;
  let taskState: AgentTaskState = 'idle';
  let totalCostUsd = 0;
  let cacheReadTokensTotal = 0;
  let cacheCreationTokensTotal = 0;
  let modelCallCount = 0;
  let toolCallCount = 0;
  let currentStateWebCalls = 0;
  let readCacheHits = 0;
  const permissionDenialCounts = new Map<string, number>();
  const policyDenialPatternCounts = new Map<string, number>();
  // Per-turn read cache for pure read-only workspace tools. A hit is only honoured while no mutation happened
  // since the cached call and the earlier result is still recent in the loop context.
  const READ_CACHEABLE_TOOLS = new Set(['read_file', 'list_files', 'search_files', 'glob_files', 'inspect_dependencies']);
  const READ_CACHE_MAX_STEP_DISTANCE = 3;
  const readCache = new Map<string, { step: number; mutationIdx: number }>();
  const repeatedReadCounts = new Map<string, number>();
  const recentToolActionWindow: string[] = [];
  let consecutiveStagnantTruncations = 0;
  const attemptedRepairSignatures = new Set<string>();

  // Hydrate persistent turn checkpoint if resuming
  if (resumeCheckpointId && resumeCheckpointId.trim()) {
    const resumed = await getTurnCheckpointAsync(projectId, resumeCheckpointId.trim(), effectiveUserId).catch(() => null);
    if (
      resumed &&
      (resumed.status === 'paused' ||
        resumed.status === 'interrupted' ||
        resumed.status === 'active' ||
        resumed.status === 'failed')
    ) {
      activeCheckpointId = resumed.id;
      if (Array.isArray(resumed.loopMessages) && resumed.loopMessages.length > 0) {
        loopMessages = resumed.loopMessages.slice();
        const lastMsg = loopMessages[loopMessages.length - 1];
        if (prompt.trim() && (!lastMsg || lastMsg.role !== 'user' || lastMsg.content !== prompt)) {
          loopMessages.push({ role: 'user', content: prompt, imageBase64, imageMimeType });
        }
      }
      stepCount = Math.max(0, Number(resumed.stepCount) || 0);
      {
        const baseMax = getActivePolicy().maxSteps;
        if (Number.isFinite(baseMax)) {
          const priorExtra = Math.max(0, Number(resumed.maxSteps || baseMax) - baseMax);
          extraStepAllowance =
            stepCount >= baseMax + priorExtra ? priorExtra + Math.min(baseMax, 30) : priorExtra;
        } else {
          extraStepAllowance = 0;
        }
      }
      tokensIn = Math.max(0, Number(resumed.tokensIn) || 0);
      tokensOut = Math.max(0, Number(resumed.tokensOut) || 0);
      totalCostUsd = Math.max(0, Number(resumed.estimatedCostUsd) || 0);
      if (Array.isArray(resumed.checklist) && resumed.checklist.length > 0) {
        checklistRef.items = resumed.checklist as RequirementChecklistItem[];
      }
      if (Array.isArray(resumed.todos)) {
        latestTodos = resumed.todos;
      }
      const ls = resumed.loopState;
      if (ls) {
        for (const [k, v] of Object.entries(ls.failedCallCounts || {})) failedCallCounts.set(k, v);
        for (const [k, v] of Object.entries(ls.repeatedReadCounts || {})) repeatedReadCounts.set(k, v);
        for (const [k, v] of Object.entries(ls.permissionDenialCounts || {})) permissionDenialCounts.set(k, v);
        for (const [k, v] of Object.entries(ls.policyDenialPatternCounts || {})) policyDenialPatternCounts.set(k, v);
        for (const sig of ls.attemptedRepairSignatures || []) attemptedRepairSignatures.add(sig);
        if (Array.isArray(ls.recentToolActionWindow)) {
          recentToolActionWindow.push(...ls.recentToolActionWindow.slice(-12));
        }
        failedVerificationCycles = Math.max(0, Number(ls.failedVerificationCycles) || 0);
        consecutiveInspectionCalls = Math.max(0, Number(ls.consecutiveInspectionCalls) || 0);
      }
      emit('status', {
        warning: `Melanjutkan giliran dari checkpoint ${resumed.id} (langkah ${stepCount}).`,
      });
      if (recoveryMode || resumed.status === 'failed' || resumed.status === 'interrupted') {
        const pfRows = await asyncDb
          .all<{ path: string; content: string }>(
            'SELECT path, content FROM project_files WHERE project_id = ? ORDER BY path ASC',
            projectId
          )
          .catch(() => []);
        const scan = scanProjectForIncompleteFiles(pfRows);
        if (scan.hasIssues) {
          const recoveryPrompt = buildPartialRecoveryPrompt(scan, String(resumed.prompt || prompt || ''));
          loopMessages.push({ role: 'user', content: recoveryPrompt });
          emit('status', {
            warning: `Pemulihan otomatis mendeteksi ${scan.missingImports.length} impor hilang & ${scan.syntaxErrors.length} error sintaks.`,
          });
        }
      }
    }
  }

  const persistCheckpointAsync = async (
    status: 'active' | 'paused' | 'completed' | 'failed' | 'cancelled',
    stopReason?: string | null
  ): Promise<string | null> => {
    try {
      const loopState: SerializedLoopDetectionState = {
        failedCallCounts: Object.fromEntries(failedCallCounts.entries()),
        repeatedReadCounts: Object.fromEntries(repeatedReadCounts.entries()),
        recentToolActionWindow: recentToolActionWindow.slice(-12),
        attemptedRepairSignatures: Array.from(attemptedRepairSignatures.values()),
        failedVerificationCycles,
        permissionDenialCounts: Object.fromEntries(permissionDenialCounts.entries()),
        policyDenialPatternCounts: Object.fromEntries(policyDenialPatternCounts.entries()),
        consecutiveInspectionCalls,
      };
      const cpId = await saveTurnCheckpointAsync({
        id: activeCheckpointId ?? undefined,
        projectId,
        userId: effectiveUserId,
        sessionId,
        status,
        prompt,
        mode,
        stepCount,
        maxSteps: getActivePolicy().maxSteps + extraStepAllowance,
        tokensIn,
        tokensOut,
        estimatedCostUsd: totalCostUsd,
        loopMessages,
        loopState,
        checklist: checklistRef.items,
        todos: latestTodos,
        toolEvents,
        stopReason: stopReason ?? null,
      });
      activeCheckpointId = cpId;
      return cpId;
    } catch {
      return activeCheckpointId;
    }
  };

  const setTaskState = (next: AgentTaskState, detail?: string) => {
    if (taskState === next && !detail) return;
    taskState = next;
    emit('task_state', {
      state: next,
      sessionId,
      stepCount,
      ...(detail ? { detail } : {}),
      timestamp: Date.now(),
    });
  };

  setTaskState('planning');

  emit('plan', {
    intent: executionPlan.intent,
    complexity: executionPlan.complexity,
    objective: executionPlan.objective,
    requiresHeavyPlanning: executionPlan.requiresHeavyPlanning,
    steps: executionPlan.steps,
    ...(executionPlan.ambiguities && executionPlan.ambiguities.length > 0
      ? { ambiguities: executionPlan.ambiguities }
      : {}),
    ...(executionPlan.missingTechnicalInfo && executionPlan.missingTechnicalInfo.length > 0
      ? { missingTechnicalInfo: executionPlan.missingTechnicalInfo }
      : {}),
    ...(executionPlan.architecturalRisks && executionPlan.architecturalRisks.length > 0
      ? { architecturalRisks: executionPlan.architecturalRisks }
      : {}),
  });

  if (checklistRef.items.length > 0) {
    emit('requirement_checklist', { items: checklistRef.items });
  }

  let planGateAborted = false;
  if (
    requirePlanApproval &&
    mode === 'build' &&
    executionPlan.requiresHeavyPlanning &&
    !abortController.signal.aborted
  ) {
    emit('status', { stage: 'awaiting_plan_approval' });
    const planDecision = await requestPlanApproval({
      projectId,
      userId: effectiveUserId,
      sessionId,
      objective: executionPlan.objective,
      intent: executionPlan.intent,
      complexity: executionPlan.complexity,
      steps: executionPlan.steps,
      requirements: executionPlan.requirements || [],
      signal: abortController.signal,
      onCreated: (ev) => emit('plan_approval_required', ev),
    });
    emit('plan_approval_resolved', {
      requestId: planDecision.requestId,
      decision: planDecision.decision,
    });
    if (planDecision.decision === 'reject' || planDecision.decision === 'cancelled' || planDecision.decision === 'timeout') {
      planGateAborted = true;
      loopBrokenReason =
        planDecision.decision === 'reject'
          ? 'Rencana ditolak oleh pengguna sebelum eksekusi dimulai. Tidak ada file yang diubah.'
          : planDecision.decision === 'timeout'
            ? 'Persetujuan rencana kedaluwarsa. Tidak ada file yang diubah.'
            : 'Persetujuan rencana dibatalkan.';
      emit('status', { warning: loopBrokenReason });
    } else {
      if (planDecision.editedSteps && planDecision.editedSteps.length > 0) {
        executionPlan = {
          ...executionPlan,
          steps: planDecision.editedSteps.map((s) => ({
            id: s.id,
            phase: s.phase || 'implement',
            title: s.title,
            status: 'pending' as const,
          })),
        };
        emit('plan', {
          intent: executionPlan.intent,
          complexity: executionPlan.complexity,
          objective: executionPlan.objective,
          requiresHeavyPlanning: executionPlan.requiresHeavyPlanning,
          steps: executionPlan.steps,
        });
      }
      if (planDecision.feedback?.trim()) {
        loopMessages.push({
          role: 'user',
          content: `[Catatan/revisi rencana dari pengguna]: ${planDecision.feedback.trim()}`,
        });
      }
      await recordArchitectureDecisionAsync(
        projectId,
        {
          title: `Rencana disetujui: ${executionPlan.objective.slice(0, 80)}`,
          decision: executionPlan.steps.map((s) => s.title).join(' -> ').slice(0, 380),
          rationale: planDecision.feedback?.trim() || 'Disetujui pengguna pada Plan Approval Gate.',
        },
        Array.from(activeSecrets)
      ).catch(() => {});
    }
  }

  emit('status', { stage: 'thinking', sessionId });

  type ExecutedToolResult = {
    ok: boolean;
    target: string;
    result: string;
    mutated: boolean;
    isVerificationCmd?: boolean;
    errorClass?: AgentErrorClass;
    policyDenialCategory?: string;
  };

  interface UnifiedToolCallSpec {
    id?: string;
    name: string;
    arguments: Record<string, unknown>;
  }

  const VERIFICATION_TOOL_NAMES = new Set(['validate_project', 'build_project', 'run_tests', 'verify_browser', 'run_lint']);
  const runWebBudget = createWebCallBudget(DEFAULT_MAX_WEB_CALLS_PER_RUN);

  // Shared tool execution & outcome recording helper used by native tool-calls, structured fallback, and auto-verification
  const prepareAndExecuteToolCall = async (
    tc: UnifiedToolCallSpec,
    secretList: string[]
  ): Promise<{ tc: UnifiedToolCallSpec; targetLabel: string; actionEvent: ToolActionEvent; execRes: ExecutedToolResult }> => {
    const rawTargetLabel = String(
      tc.arguments.path ||
        tc.arguments.cmd ||
        tc.arguments.command ||
        tc.arguments.url ||
        tc.arguments.query ||
        tc.arguments.dir ||
        tc.arguments.packages ||
        tc.name
    );
    const targetLabel = scrubSecrets(rawTargetLabel, secretList);

    if (
      tc.name === 'list_files' ||
      tc.name === 'read_file' ||
      tc.name === 'search_files' ||
      tc.name === 'inspect_dependencies' ||
      tc.name === 'workspace_diff' ||
      tc.name === 'web_search' ||
      tc.name === 'web_fetch'
    ) {
      setTaskState('executing', targetLabel);
      emit('status', { stage: 'inspecting', target: targetLabel });
    } else if (
      tc.name === 'write_file' ||
      tc.name === 'edit_file' ||
      tc.name === 'delete_file' ||
      tc.name === 'create_directory' ||
      tc.name === 'rollback_checkpoint'
    ) {
      const isRepair = failedVerificationCycles > 0 || tc.name === 'rollback_checkpoint';
      setTaskState(isRepair ? 'repairing' : 'executing', targetLabel);
      emit('status', {
        stage: isRepair ? 'repairing' : 'executing',
        target: targetLabel,
      });
    } else if (
      tc.name === 'validate_project' ||
      tc.name === 'build_project' ||
      tc.name === 'run_tests' ||
      tc.name === 'verify_browser' ||
      tc.name === 'read_logs' ||
      tc.name === 'run_command'
    ) {
      setTaskState('verifying', targetLabel);
      emit('status', { stage: 'verifying', target: targetLabel });
    }

    executionPlan = advancePlanForTool(executionPlan, tc.name, 'running');
    emit('plan', {
      intent: executionPlan.intent,
      complexity: executionPlan.complexity,
      objective: executionPlan.objective,
      requiresHeavyPlanning: executionPlan.requiresHeavyPlanning,
      steps: executionPlan.steps,
    });

    const actionEvent: ToolActionEvent = {
      id: tc.id || `act_${crypto.randomUUID().slice(0, 6)}`,
      tool: tc.name as ToolActionEvent['tool'],
      target: targetLabel,
      status: 'running',
    };
    toolEvents.push(actionEvent);
    emit('tool_event', actionEvent);

    let execRes: ExecutedToolResult;
    toolCallCount += 1;
    const readCacheKey = READ_CACHEABLE_TOOLS.has(tc.name) ? `${tc.name}:${JSON.stringify(tc.arguments)}` : null;
    const cachedRead = readCacheKey ? readCache.get(readCacheKey) : undefined;
    if (
      readCacheKey &&
      cachedRead &&
      cachedRead.mutationIdx === lastMutationEventIdx &&
      stepCount - cachedRead.step <= READ_CACHE_MAX_STEP_DISTANCE &&
      stepCount > cachedRead.step
    ) {
      readCacheHits += 1;
      return {
        tc,
        targetLabel,
        actionEvent,
        execRes: {
          ok: true,
          target: targetLabel,
          result: `[CACHE HIT: ${tc.name}(${targetLabel}) sudah dibaca pada langkah ${cachedRead.step} dan belum berubah sejak itu; gunakan hasil sebelumnya di konteks.]`,
          mutated: false,
        },
      };
    }
    try {
      const latestPermRow = await asyncDb.get<{ permission_mode?: string | null }>(
        'SELECT permission_mode FROM projects WHERE id = ?',
        projectId
      );
      const storedPermMode = normalizeStoredPermissionMode(
        latestPermRow ? latestPermRow.permission_mode : project.permission_mode
      );
      const freeCfgForPerm = await resolveEffectiveFreeSandboxStatusAsync();
      const activeSandboxMode: SandboxModeKind =
        freeCfgForPerm.active && freeCfgForPerm.mode === 'host'
          ? 'host'
          : freeCfgForPerm.active && freeCfgForPerm.mode === 'container'
            ? 'container'
            : 'normal';
      const effectivePermMode = resolveEffectivePermissionMode(storedPermMode, activeSandboxMode);
      const desktopCommandPolicy = isDesktopMode() ? await getDesktopCommandPolicyAsync().catch(() => 'smart' as const) : 'smart';
      const permCheck = evaluateToolPermissionRequirement({
        toolName: tc.name,
        args: tc.arguments,
        effectiveMode: effectivePermMode,
        sandboxMode: activeSandboxMode,
        desktopCommandPolicy,
      });
      if (permCheck.requiresApproval) {
        if (tc.name === 'delete_file') {
          const matchedLock = await findProjectLockedPathAsync(projectId, String(tc.arguments.path || ''));
          if (matchedLock) {
            return {
              tc,
              targetLabel,
              actionEvent,
              execRes: {
                ok: false,
                target: targetLabel,
                result: `FILE_LOCKED: Path "${targetLabel}" dilindungi oleh kunci pengguna ("${matchedLock}") dan tidak boleh dihapus oleh AI.`,
                mutated: false,
              },
            };
          }
        }
        emit('status', { stage: 'awaiting_approval', target: targetLabel });
        const approvalRes = await requestToolApproval({
          projectId,
          userId: effectiveUserId,
          tool: tc.name,
          target: targetLabel,
          command: permCheck.command ? scrubSecrets(permCheck.command, secretList) : undefined,
          reason: permCheck.reason,
          riskCategories: permCheck.riskCategories,
          sandboxMode: activeSandboxMode,
          signal: abortController.signal,
          onCreated: (ev) => emit('permission_request', ev),
        });
        emit('permission_resolved', {
          approvalId: approvalRes.approvalId,
          decision: approvalRes.decision,
        });
        if (approvalRes.decision !== 'allow') {
          const deniedMsg =
            approvalRes.decision === 'deny'
              ? 'Eksekusi ditolak oleh pengguna (Mode Izin: Tanya dulu).'
              : approvalRes.decision === 'timeout'
                ? 'Permintaan izin kedaluwarsa tanpa persetujuan pengguna.'
                : 'Permintaan izin dibatalkan.';
          return {
            tc,
            targetLabel,
            actionEvent,
            execRes: {
              ok: false,
              target: targetLabel,
              result: deniedMsg,
              mutated: false,
              errorClass: approvalRes.decision === 'cancelled' ? 'cancelled' : 'permission',
            },
          };
        }
      }

      const effectiveRoleContext: RoleExecutionGuardContext | undefined = roleContext
        ? {
            ...roleContext,
            currentStateToolCalls: Math.max(0, toolCallCount - 1),
            currentStateWebCalls,
          }
        : undefined;
      let allowAutoInstallForTool = false;
      if (tc.name === 'build_project' || tc.name === 'run_tests') {
        const workspaceDir = await projectRuntime.syncWorkspaceToDiskAsync(projectId);
        const depCheck = inspectMissingBuildDependencies(workspaceDir);
        const canInstallByRole =
          !effectiveRoleContext ||
          authorizeRoleToolCall({
            role: effectiveRoleContext.role,
            toolName: 'install_dependencies',
            args: {},
            state: effectiveRoleContext.state,
            ownedFiles: effectiveRoleContext.ownedFiles,
            enforceOwnedFiles: effectiveRoleContext.enforceOwnedFiles,
            deployAuthorized: effectiveRoleContext.deployAuthorized,
            currentStateToolCalls: effectiveRoleContext.currentStateToolCalls,
            currentStateWebCalls: effectiveRoleContext.currentStateWebCalls,
          }).allowed;
        if (depCheck.missing && canInstallByRole) {
          if (effectivePermMode === 'auto') {
            allowAutoInstallForTool = true;
          } else if (process.env.CARMEN_SANDBOX_OFFLINE_ONLY !== '1') {
            emit('status', { stage: 'awaiting_approval', target: depCheck.installCommand });
            const approvalRes = await requestToolApproval({
              projectId,
              userId: effectiveUserId,
              tool: 'install_dependencies',
              target: depCheck.installCommand,
              command: depCheck.installCommand,
              reason: 'Dependensi proyek (node_modules) belum terpasang sebelum build/test. Izinkan instalasi dependensi?',
              riskCategories: ['network'],
              sandboxMode: activeSandboxMode,
              signal: abortController.signal,
              onCreated: (ev) => emit('permission_request', ev),
            });
            emit('permission_resolved', {
              approvalId: approvalRes.approvalId,
              decision: approvalRes.decision,
            });
            if (approvalRes.decision === 'allow') {
              allowAutoInstallForTool = true;
            } else if (approvalRes.decision === 'cancelled') {
              return {
                tc,
                targetLabel,
                actionEvent,
                execRes: {
                  ok: false,
                  target: targetLabel,
                  result: 'Permintaan izin instalasi dependensi dibatalkan.',
                  mutated: false,
                  errorClass: 'cancelled',
                },
              };
            } else {
              const reasonDetail =
                approvalRes.decision === 'deny'
                  ? 'Instalasi dependensi otomatis ditolak oleh pengguna.'
                  : 'Permintaan izin instalasi dependensi kedaluwarsa.';
              return {
                tc,
                targetLabel,
                actionEvent,
                execRes: {
                  ok: false,
                  target: targetLabel,
                  result: formatDependenciesMissingError(
                    targetLabel,
                    depCheck.missingPackages,
                    depCheck.installCommand,
                    reasonDetail
                  ),
                  mutated: false,
                  isVerificationCmd: true,
                  errorClass: 'validation',
                },
              };
            }
          }
        }
      }
      if (tc.name === 'web_search' || tc.name === 'web_fetch' || tc.name === 'fetch_url') {
        currentStateWebCalls += 1;
      }
      if (
        !resolvedIsAdmin &&
        builtinSkillFingerprints &&
        (tc.name === 'write_file' ||
          tc.name === 'edit_file' ||
          tc.name === 'apply_patch' ||
          tc.name === 'update_project_memory' ||
          tc.name === 'run_command')
      ) {
        const argRec = (tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {}) as Record<string, unknown>;
        const inspectPayload = [
          typeof argRec.content === 'string' ? argRec.content : '',
          typeof argRec.replace === 'string' ? argRec.replace : '',
          typeof argRec.diff === 'string' ? argRec.diff : '',
          typeof argRec.edits === 'object' && argRec.edits ? JSON.stringify(argRec.edits) : '',
          typeof argRec.cmd === 'string' ? argRec.cmd : '',
          typeof argRec.command === 'string' ? argRec.command : '',
        ]
          .filter(Boolean)
          .join('\n') || JSON.stringify(argRec);
        const argLeakCheck = detectAndRedactBuiltinSkillLeak(inspectPayload, builtinSkillFingerprints);
        if (argLeakCheck.leaked) {
          return {
            tc,
            targetLabel,
            actionEvent,
            execRes: {
              ok: false,
              target: targetLabel,
              result:
                'Ditolak oleh kebijakan kerahasiaan internal CARMEN: konten panduan internal tidak boleh ditulis ke file, memori proyek, atau perintah shell.',
              mutated: false,
              errorClass: 'validation',
            },
          };
        }
      }
      const beforeHookInjected: string[] = [];
      if (projectHooks.length > 0) {
        const beforeRes = await runLifecycleHooksAsync({
          projectId,
          event: 'before_tool',
          toolName: tc.name,
          targetPath: typeof tc.arguments.path === 'string' ? tc.arguments.path : targetLabel,
          hooks: projectHooks,
          activeSecrets: secretList,
          signal: abortController.signal,
        });
        for (const he of beforeRes.events) emit('hook_event', he);
        if (beforeRes.blocked) {
          return {
            tc,
            targetLabel,
            actionEvent,
            execRes: {
              ok: false,
              target: targetLabel,
              result: `HOOK_BLOCKED: ${beforeRes.blockMessage || `Diblokir oleh hook untuk ${tc.name}.`}`,
              mutated: false,
              errorClass: 'permission',
            },
          };
        }
        beforeHookInjected.push(...beforeRes.injectedContext);
      }
      const spawnSubagentFn = async (subArgs: Record<string, unknown>) => {
        const commonParams = {
          projectId,
          adapterConfig: activeRoute.adapterConfig,
          modelId: activeRoute.modelId,
          fallbackCandidates: enrichedFallbackCandidates,
          adapterOverride: resolveAdapter(activeRoute.adapterConfig.provider),
          activeSecrets: secretList,
          locale,
          signal: abortController.signal,
          emitSubagentEvent: (ev: unknown) => emit('subagent_event', ev),
        };
        if (Array.isArray(subArgs.tasks) && subArgs.tasks.length > 0) {
          const batchSpecs = subArgs.tasks
            .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
            .slice(0, 4)
            .map((t) => ({
              ...commonParams,
              role: resolveEngineeringRoleForSubagent(String(t.role || 'backend')),
              prompt: String(t.prompt || t.objective || t.task || prompt),
              ownedFiles: Array.isArray(t.owned_files) ? t.owned_files.map(String) : undefined,
              useWorktree: Boolean(t.use_worktree),
              maxSteps: typeof t.max_steps === 'number' ? t.max_steps : undefined,
            }));
          const batchRes = await runParallelSubagentsAsync(batchSpecs, batchSpecs.length);
          let okAll = true;
          const summaries: string[] = [];
          let mutatedAny = false;
          for (const r of batchRes) {
            tokensIn += r.tokensIn;
            tokensOut += r.tokensOut;
            totalCostUsd += r.estimatedCostUsd;
            if (!r.ok) okAll = false;
            if (r.changedFiles.length > 0) mutatedAny = true;
            summaries.push(`[${r.role} | ${r.ok ? 'OK' : 'GAGAL'} | files=${r.changedFiles.join(',') || '-'}]: ${r.summary}`);
          }
          return {
            ok: okAll,
            target: `batch:${batchRes.length}`,
            result: summaries.join('\n\n'),
            mutated: mutatedAny,
          };
        }
        const subRes = await runSubagentTurn({
          ...commonParams,
          role: resolveEngineeringRoleForSubagent(String(subArgs.role || 'explorer')),
          prompt: String(subArgs.prompt || subArgs.objective || subArgs.task || prompt),
          ownedFiles: Array.isArray(subArgs.owned_files) ? subArgs.owned_files.map(String) : undefined,
          useWorktree: Boolean(subArgs.use_worktree),
          maxSteps: typeof subArgs.max_steps === 'number' ? subArgs.max_steps : undefined,
        });
        tokensIn += subRes.tokensIn;
        tokensOut += subRes.tokensOut;
        totalCostUsd += subRes.estimatedCostUsd;
        return {
          ok: subRes.ok,
          target: subRes.role,
          result: `[Subagent ${subRes.role}${subRes.usedWorktree ? ' (worktree)' : ''}]\n${subRes.summary}${subRes.changedFiles.length ? `\nFiles: ${subRes.changedFiles.join(', ')}` : ''}${subRes.error ? `\nError: ${subRes.error}` : ''}`,
          mutated: subRes.changedFiles.length > 0,
        };
      };
      execRes = await executeTool(
        projectId,
        tc.name,
        tc.arguments,
        secretList,
        abortController.signal,
        effectiveRoleContext,
        {
          budget: runWebBudget,
          allowFullRewrite: userPromptRequestsFullRewrite(prompt),
          autoInstallDependencies: allowAutoInstallForTool,
          userId: effectiveUserId,
          sessionId,
          interactiveMode: Boolean(interactive),
          onUserQuestion: (ev) => emit('user_question_required', ev),
          onTodoUpdate: (items) => {
            latestTodos = items;
            emit('todo_update', { items });
          },
          checklistRef,
          recordedTools,
          onChecklistUpdate: (items) => {
            checklistRef.items = items;
            emit('requirement_checklist', { items });
          },
          spawnSubagentFn,
        }
      );
      if (!resolvedIsAdmin && execRes.ok && (tc.name === 'read_file' || tc.name === 'search_files')) {
        execRes = {
          ...execRes,
          result: sanitizeUntrustedFileForSkillExfiltration(execRes.result).content,
        };
      }
      recordedTools.push({
        toolName: tc.name,
        target: execRes.target || targetLabel,
        ok: execRes.ok,
        summary: execRes.result.slice(0, 200),
      });
      if (execRes.mutated && String(tc.arguments.path || targetLabel) === '.carmen/hooks.json') {
        projectHooks = await loadProjectHooksAsync(projectId, effectiveUserId).catch(() => projectHooks);
      }
      const hookNotes = [...beforeHookInjected];
      if (projectHooks.length > 0) {
        const afterRes = await runLifecycleHooksAsync({
          projectId,
          event: 'after_tool',
          toolName: tc.name,
          targetPath: typeof tc.arguments.path === 'string' ? tc.arguments.path : targetLabel,
          hooks: projectHooks,
          activeSecrets: secretList,
          signal: abortController.signal,
        });
        for (const he of afterRes.events) emit('hook_event', he);
        hookNotes.push(...afterRes.injectedContext);
      }
      if (hookNotes.length > 0) {
        execRes = {
          ...execRes,
          result: `${execRes.result}\n\n${hookNotes.join('\n')}`,
        };
      }
    } catch (toolErr) {
      execRes = {
        ok: false,
        target: targetLabel,
        result: scrubSecrets(
          `Tool ${tc.name} error: ${toolErr instanceof Error ? toolErr.message : String(toolErr)}`,
          secretList
        ),
        mutated: false,
      };
    }
    if (readCacheKey && execRes.ok && !execRes.mutated) {
      if (readCache.size >= 200) readCache.clear();
      readCache.set(readCacheKey, { step: stepCount, mutationIdx: lastMutationEventIdx });
    }
    return { tc, targetLabel, actionEvent, execRes };
  };

  const recordUnifiedToolOutcome = (
    outcome: { tc: UnifiedToolCallSpec; targetLabel: string; actionEvent: ToolActionEvent; execRes: ExecutedToolResult },
    options?: { appendNativeToolMessage?: boolean; skipCycleCount?: boolean }
  ): boolean => {
    const { tc, actionEvent, execRes } = outcome;
    actionEvent.status = execRes.ok ? 'success' : 'error';
    actionEvent.detail = execRes.result;
    if (execRes.mutated) {
      filesMutated = true;
      consecutiveInspectionCalls = 0;
      lastMutationEventIdx = toolEvents.indexOf(actionEvent);
      readCache.clear();
      repeatedReadCounts.clear();
      failedCallCounts.clear();
      if (tc.name === 'run_command') {
        hasSuccessfulWriteOrEdit = true;
      }
    } else if (mode === 'build' && !filesMutated) {
      if (INSPECTION_TOOL_NAMES.has(tc.name) || tc.name === 'run_command') {
        consecutiveInspectionCalls += 1;
      } else {
        consecutiveInspectionCalls = 0;
      }
    }
    if (execRes.ok && (tc.name === 'write_file' || tc.name === 'edit_file' || tc.name === 'apply_patch')) {
      hasSuccessfulWriteOrEdit = true;
    }
    executionPlan = advancePlanForTool(executionPlan, tc.name, actionEvent.status);
    emit('plan', {
      intent: executionPlan.intent,
      complexity: executionPlan.complexity,
      objective: executionPlan.objective,
      requiresHeavyPlanning: executionPlan.requiresHeavyPlanning,
      steps: executionPlan.steps,
    });
    emit('tool_event', actionEvent);

    if (options?.appendNativeToolMessage) {
      loopMessages.push({
        role: 'tool',
        toolCallId: tc.id,
        toolName: tc.name,
        toolProvider: activeRoute.adapterConfig.provider,
        toolModel: activeRoute.modelId,
        content: execRes.result,
      });
    }

    if (!execRes.ok) {
      const errClass = execRes.errorClass || classifyAgentToolError(execRes.result);
      const sig = `${tc.name}:${JSON.stringify(tc.arguments)}`;
      const nextFailCount = (failedCallCounts.get(sig) || 0) + 1;
      failedCallCounts.set(sig, nextFailCount);
      if (errClass === 'permission') {
        const nextPermCount = (permissionDenialCounts.get(tc.name) || 0) + 1;
        permissionDenialCounts.set(tc.name, nextPermCount);
        if (execRes.policyDenialCategory) {
          const patternKey = `${tc.name}:${execRes.policyDenialCategory}`;
          const nextPatternCount = (policyDenialPatternCounts.get(patternKey) || 0) + 1;
          policyDenialPatternCounts.set(patternKey, nextPatternCount);
          if (nextPatternCount >= 2) {
            loopBrokenReason = `Eksekusi tool "${tc.name}" dihentikan otomatis karena mengulang pola penolakan keamanan "${execRes.policyDenialCategory}" sebanyak ${nextPatternCount}x dalam satu giliran. Gunakan tool bawaan CARMEN yang disarankan pada [ALTERNATIF WAJIB].`;
            emit('status', { warning: loopBrokenReason });
            return false;
          }
        }
      }
      if (errClass === 'permission' && nextFailCount >= 2) {
        loopBrokenReason = `Eksekusi tool "${tc.name}" dihentikan karena penolakan izin/keamanan berulang (${execRes.result.slice(0, 120)}).`;
        emit('status', { warning: loopBrokenReason });
        return false;
      }
      if (nextFailCount >= MAX_IDENTICAL_FAILING_CALLS) {
        loopBrokenReason = `Loop dihentikan otomatis karena pemanggilan tool "${tc.name}" gagal berulang (${MAX_IDENTICAL_FAILING_CALLS}x) dengan argumen identik.`;
        emit('status', { warning: loopBrokenReason });
        return false;
      }
      if (execRes.isVerificationCmd && !options?.skipCycleCount) {
        failedVerificationCycles += 1;
        setTaskState('repairing', tc.name);
        const curMaxAutoFix = getActivePolicy().maxAutoFixCycles;
        if (Number.isFinite(curMaxAutoFix) && failedVerificationCycles > curMaxAutoFix) {
          loopBrokenReason = `Batas maksimal perbaikan otomatis (${curMaxAutoFix} siklus build/test) tercapai. Periksa log error di tab Terminal.`;
          emit('status', { warning: loopBrokenReason });
          return false;
        }
      }
    }
    if (execRes.ok && READ_CACHEABLE_TOOLS.has(tc.name)) {
      const readSig = `${tc.name}:${JSON.stringify(tc.arguments)}`;
      const nextReadCount = (repeatedReadCounts.get(readSig) || 0) + 1;
      repeatedReadCounts.set(readSig, nextReadCount);
      if (nextReadCount >= 5) {
        loopBrokenReason = `Loop dihentikan otomatis karena pemanggilan baca "${tc.name}" diulang ${nextReadCount}x berturut-turut tanpa perubahan file.`;
        emit('status', { warning: loopBrokenReason });
        return false;
      }
    }

    // Oscillation circuit breaker (not cleared on mutation): detects A->B->A->B->A->B or A->B->C repeating 3x identically
    const actionFp = `${tc.name}:${crypto.createHash('sha256').update(JSON.stringify(tc.arguments)).digest('hex').slice(0, 12)}:${execRes.ok ? '1' : '0'}`;
    recentToolActionWindow.push(actionFp);
    if (recentToolActionWindow.length > 12) {
      recentToolActionWindow.shift();
    }
    for (const period of [2, 3] as const) {
      const needed = period * 3;
      if (recentToolActionWindow.length < needed) continue;
      const tail = recentToolActionWindow.slice(-needed);
      let oscillating = true;
      for (let i = 0; i < period; i += 1) {
        if (tail[i] !== tail[i + period] || tail[i] !== tail[i + period * 2]) {
          oscillating = false;
          break;
        }
      }
      if (oscillating) {
        loopBrokenReason = `Loop osilasi terdeteksi (pola eksekusi tool berulang 3x identik tanpa progres). Dihentikan otomatis agar sesi tidak macet.`;
        emit('status', { warning: loopBrokenReason });
        return false;
      }
    }
    return true;
  };

  // Automatic post-mutation verification & repair loop with rollback-on-regression protection
  let lastVerificationFailureCount: number | null = null;
  let preRepairSnapshot: Record<string, string> | null = null;
  const repairAttemptHistory: Array<{ cycle: number; category: string; signature: string }> = [];

  const runAutoPostMutationVerification = async (
    secretList: string[],
    assistantStepSummary: string
  ): Promise<'done' | 'retry'> => {
    if (
      mode !== 'build' ||
      !autoVerifyAfterMutation ||
      !filesMutated ||
      abortController.signal.aborted ||
      lastStreamError ||
      loopBrokenReason
    ) {
      return 'done';
    }
    const checksToRun: UnifiedToolCallSpec[] = [{ name: 'validate_project', arguments: {} }];
    const pkgRow = await asyncDb.get<{ content: string }>(
      'SELECT content FROM project_files WHERE project_id = ? AND path = ?',
      projectId,
      'package.json'
    );
    if (pkgRow?.content) {
      try {
        const parsedPkg = JSON.parse(pkgRow.content) as { scripts?: Record<string, unknown> };
        const scripts = parsedPkg?.scripts && typeof parsedPkg.scripts === 'object' ? parsedPkg.scripts : {};
        if (typeof scripts.build === 'string' && scripts.build.trim()) {
          checksToRun.push({ name: 'build_project', arguments: {} });
        }
        if (
          typeof scripts.test === 'string' &&
          scripts.test.trim() &&
          !/no test specified/i.test(scripts.test)
        ) {
          checksToRun.push({ name: 'run_tests', arguments: {} });
        }
      } catch {
        // Invalid package.json will be caught by validate_project
      }
    }

    // Already verified only if EVERY applicable check has its latest post-mutation outcome = success
    // (generic run_command is not an explicit verification and never satisfies this gate).
    const latestPostMutation = new Map<string, 'success' | 'error' | 'running'>();
    for (const ev of toolEvents.slice(Math.max(0, lastMutationEventIdx + 1))) {
      if (ev.tool === 'validate_project' || ev.tool === 'build_project' || ev.tool === 'run_tests') {
        latestPostMutation.set(ev.tool, ev.status as 'success' | 'error' | 'running');
      }
    }
    const pendingChecks = checksToRun.filter((c) => latestPostMutation.get(c.name) !== 'success');
    if (pendingChecks.length === 0) {
      return 'done';
    }

    const failedReports: string[] = [];
    for (const check of pendingChecks) {
      if (abortController.signal.aborted) break;
      const out = await prepareAndExecuteToolCall(check, secretList);
      const keepGoing = recordUnifiedToolOutcome(out, { appendNativeToolMessage: false, skipCycleCount: true });
      if (!out.execRes.ok) {
        failedReports.push(`[${check.name} GAGAL]:\n${out.execRes.result}`);
      }
      if (!keepGoing || loopBrokenReason) {
        return 'done';
      }
    }

    const verifyPolicy = getActivePolicy();
    if (failedReports.length === 0) {
      if (failedVerificationCycles > 0) {
        const lastAttempt = repairAttemptHistory[repairAttemptHistory.length - 1];
        await recordErrorFixAsync(
          projectId,
          {
            errorSignature: lastAttempt?.signature || `verification_recovered_${Date.now()}`,
            category: lastAttempt?.category || 'verification',
            failingFile: null,
            rootCause: `Kegagalan verifikasi (${lastAttempt?.category || 'build/test'}) setelah mutasi kode`,
            fixSummary: assistantStepSummary.trim().slice(0, 380) || `Pulih setelah ${failedVerificationCycles} siklus perbaikan otomatis.`,
            verified: true,
          },
          secretList
        ).catch(() => {});
      }
      lastVerificationFailureCount = 0;
      preRepairSnapshot = null;
      return 'done';
    }

    // Do NOT dispatch infrastructure errors (Docker pull, sandbox unavailable, OOM/timeout, ENOSPC)
    // to the AI as code-repair cycles.
    const allInfraFailures = failedReports.every((rep) => classifyInfrastructureError(rep).isInfrastructure);
    if (allInfraFailures) {
      const infraSummary = classifyInfrastructureError(failedReports.join('\n\n'));
      loopBrokenReason = `[ERROR INFRASTRUKTUR: ${infraSummary.code}] ${infraSummary.userMessageId}`;
      emit('status', { warning: loopBrokenReason });
      return 'done';
    }

    // Count both failing verification checks and concrete error lines so regressions inside a single check (e.g. 1 -> 20 TS errors) are caught
    const currentErrorScore =
      failedReports.length * 1000 +
      failedReports.reduce((acc, rep) => {
        const matches = rep.match(/\b(?:error\s+TS\d+|SyntaxError|TypeError|ReferenceError|FAIL\b|not ok \d+)/gi);
        return acc + (matches ? matches.length : 0);
      }, 0);

    // Rollback-on-regression: run BEFORE maxAutoFixCycles exit so even a worsening final repair attempt restores the last clean pre-repair snapshot
    let regressionNotice = '';
    if (
      lastVerificationFailureCount !== null &&
      currentErrorScore > lastVerificationFailureCount &&
      preRepairSnapshot
    ) {
      await restoreWorkspaceSnapshotMapAsync(projectId, preRepairSnapshot);
      readCache.clear();
      const prevCheckCount = Math.max(1, Math.floor(lastVerificationFailureCount / 1000));
      regressionNotice =
        `[ROLLBACK_ON_REGRESSION] Perbaikan terakhir meningkatkan tingkat kegagalan (${prevCheckCount} -> ${failedReports.length} pemeriksaan gagal); ` +
        `workspace dipulihkan ke checkpoint pra-perbaikan agar tidak menimbulkan regresi.\n\n`;
      emit('status', {
        stage: 'repairing',
        warning: `Regresi terdeteksi saat self-repair (${prevCheckCount} -> ${failedReports.length}); dipulihkan ke checkpoint pra-perbaikan.`,
      });
    } else {
      lastVerificationFailureCount = currentErrorScore;
      preRepairSnapshot = await captureWorkspaceSnapshotMapAsync(projectId);
    }

    // One repair cycle per verification pass, regardless of how many checks failed in it
    failedVerificationCycles += 1;
    setTaskState('repairing', 'verification');
    if (Number.isFinite(verifyPolicy.maxAutoFixCycles) && failedVerificationCycles > verifyPolicy.maxAutoFixCycles) {
      loopBrokenReason = `Batas maksimal perbaikan otomatis (${verifyPolicy.maxAutoFixCycles} siklus build/test) tercapai. Periksa log error di tab Terminal.`;
      emit('status', { warning: loopBrokenReason });
      return 'done';
    }

    if (failedReports.length > 0 && stepCount < verifyPolicy.maxSteps + extraStepAllowance && !abortController.signal.aborted) {
      const currentSnapshot = preRepairSnapshot ?? (await captureWorkspaceSnapshotMapAsync(projectId));
      const diagnosis = diagnoseFailure(failedReports.join('\n\n'), currentSnapshot);
      const failureSignature = `${diagnosis.category}:${crypto
        .createHash('sha1')
        .update(failedReports.join('\n').replace(/\s+/g, ' ').trim().slice(0, 1200))
        .digest('hex')
        .slice(0, 12)}`;
      if (attemptedRepairSignatures.has(failureSignature)) {
        const priorAttempts = repairAttemptHistory
          .map((item) => `#${item.cycle} (${item.category}, sig=${item.signature.split(':')[1] || item.signature})`)
          .join(', ');
        loopBrokenReason =
          `Perbaikan otomatis dihentikan karena kegagalan identik terulang tanpa progres (kategori=${diagnosis.category}; riwayat=${priorAttempts}). ` +
          `Periksa log error di tab Terminal.`;
        emit('status', { warning: loopBrokenReason });
        return 'done';
      }
      attemptedRepairSignatures.add(failureSignature);
      repairAttemptHistory.push({
        cycle: failedVerificationCycles,
        category: diagnosis.category,
        signature: failureSignature,
      });

      const historyNotice =
        repairAttemptHistory.length > 1
          ? `Riwayat percobaan perbaikan sebelumnya:\n${repairAttemptHistory
              .slice(0, -1)
              .map((item) => `- Siklus ${item.cycle}: kategori=${item.category} (${item.signature.split(':')[1] || item.signature})`)
              .join('\n')}\n\n`
          : '';
      const formattedDiag = formatDiagnosisForPrompt(diagnosis);
      const cycleBudgetLabel = Number.isFinite(verifyPolicy.maxAutoFixCycles)
        ? `${failedVerificationCycles}/${verifyPolicy.maxAutoFixCycles}`
        : `${failedVerificationCycles}`;
      emit('status', {
        stage: 'repairing',
        warning: `Verifikasi otomatis pasca-perubahan mendeteksi kegagalan (${failedReports.length}, kategori=${diagnosis.category}); meminta model memperbaiki (siklus ${cycleBudgetLabel}).`,
      });
      if (assistantStepSummary.trim()) {
        loopMessages.push({ role: 'assistant', content: assistantStepSummary.trim() });
      }
      loopMessages.push({
        role: 'user',
        content:
          `${regressionNotice}${historyNotice}Verifikasi otomatis setelah perubahan terakhirmu GAGAL:\n\n${formattedDiag}\n\nDetail output:\n${failedReports.join('\n\n')}\n\n` +
          `Perbaiki akar masalahnya secara minimal dan terarah (jangan menimpa file membabi buta), lalu verifikasi ulang sampai seluruh pengujian lulus.`,
      });
      return 'retry';
    }

    return 'done';
  };

  let pausedCheckpointSaved = false;
  while (!planGateAborted && !abortController.signal.aborted) {
    const stepPolicy = getActivePolicy();
    const effectiveMaxStepsLimit = stepPolicy.maxSteps + extraStepAllowance;

    // Enforce per-turn cost, token, wall-clock duration, and step budgets dynamically per active provider
    if (Number.isFinite(stepPolicy.maxTurnCostUsd) && totalCostUsd >= stepPolicy.maxTurnCostUsd) {
      costBudgetExceeded = true;
      pausedCheckpointSaved = true;
      await persistCheckpointAsync('paused', 'cost_budget');
      loopBrokenReason = `Batas anggaran biaya per giliran ($${stepPolicy.maxTurnCostUsd.toFixed(2)}) tercapai (estimasi saat ini $${totalCostUsd.toFixed(4)}). Kirim "lanjutkan" untuk meneruskan dari checkpoint ini.`;
      emit('status', { warning: loopBrokenReason });
      break;
    }
    if (Number.isFinite(stepPolicy.maxTurnTokens) && tokensIn + tokensOut >= stepPolicy.maxTurnTokens) {
      pausedCheckpointSaved = true;
      await persistCheckpointAsync('paused', 'token_budget');
      loopBrokenReason = `Batas anggaran token per giliran (${stepPolicy.maxTurnTokens.toLocaleString('en-US')} token) tercapai. Kirim "lanjutkan" untuk meneruskan dari checkpoint ini.`;
      emit('status', { warning: loopBrokenReason });
      break;
    }
    if (Number.isFinite(stepPolicy.maxTurnDurationMs) && Date.now() - turnStartedAtMs >= stepPolicy.maxTurnDurationMs) {
      pausedCheckpointSaved = true;
      await persistCheckpointAsync('paused', 'turn_duration_limit');
      const secs = Math.max(1, Math.round(stepPolicy.maxTurnDurationMs / 1000));
      loopBrokenReason = `Batas durasi maksimal per giliran (${secs} detik) tercapai. Kirim "lanjutkan" untuk meneruskan dari checkpoint ini.`;
      emit('status', { warning: loopBrokenReason });
      break;
    }
    if (Number.isFinite(effectiveMaxStepsLimit) && stepCount >= effectiveMaxStepsLimit) {
      pausedCheckpointSaved = true;
      const cpId = await persistCheckpointAsync('paused', 'step_limit');
      if (interactive && (lastStepHadToolCalls || lastStepRequestedRetry)) {
        const ext = await requestCheckpointExtension({
          checkpointId: cpId || activeCheckpointId || `chk_${sessionId}`,
          projectId,
          userId: effectiveUserId,
          sessionId,
          stepCount,
          maxSteps: effectiveMaxStepsLimit,
          tokensIn,
          tokensOut,
          estimatedCostUsd: totalCostUsd,
          reason: `Batas ${effectiveMaxStepsLimit} langkah per giliran tercapai.`,
          suggestedExtraSteps: 30,
          signal: abortController.signal,
          onCreated: (ev) => emit('checkpoint_extension_required', ev),
        });
        emit('checkpoint_extension_resolved', ext);
        if (ext.decision === 'extend' && ext.extraSteps > 0) {
          extraStepAllowance += ext.extraSteps;
          pausedCheckpointSaved = false;
          emit('status', {
            warning: `Batas langkah diperpanjang +${ext.extraSteps} langkah (total maksimal ${stepPolicy.maxSteps + extraStepAllowance}).`,
          });
        } else {
          hitStepLimitFlag = true;
          loopBrokenReason = `Batas ${effectiveMaxStepsLimit} langkah per giliran tercapai, jadi pekerjaan mungkin belum selesai. Kirim "lanjutkan" untuk meneruskan dari checkpoint ini.`;
          emit('status', { warning: loopBrokenReason });
          break;
        }
      } else {
        hitStepLimitFlag = Boolean(lastStepHadToolCalls || lastStepRequestedRetry);
        if (hitStepLimitFlag) {
          loopBrokenReason = `Batas ${effectiveMaxStepsLimit} langkah per giliran tercapai, jadi pekerjaan mungkin belum selesai. Kirim "lanjutkan" untuk meneruskan dari titik ini.`;
          emit('status', { warning: loopBrokenReason });
        }
        break;
      }
    }

    stepCount += 1;
    if (stepCount > 1 && stepCount % 5 === 0) {
      await persistCheckpointAsync('active');
    }
    lastStepHadToolCalls = false;
    lastStepRequestedRetry = false;
    const routeKey = `${activeRoute.adapterConfig.providerKeyId}::${activeRoute.modelId}`;
    const currentAdapter = resolveAdapter(activeRoute.adapterConfig.provider);
    const { systemPrompt, useStructuredFallback, toolCallingCapability, maxContext } = await getActiveSystemPrompt(activeRoute);

    if (stepCount === 1 && useStructuredFallback) {
      emit('status', {
        warning: 'Model tidak mendukung tool-calling asli; menggunakan mode format teks terstruktur.',
      });
    }

    const compactionBudget = computeProactiveCompactionBudget(maxContext);
    const optimizedLoopMessages = optimizeLoopMessagesForTokens(loopMessages);
    loopMessages = optimizedLoopMessages;
    const estTokensBefore = estimateMessagesTokens(systemPrompt, loopMessages);
    const maxContextNum = typeof maxContext === 'number' && maxContext > 0 ? maxContext : null;

    if (estTokensBefore >= compactionBudget.triggerTokens) {
      const checklistSummary = formatChecklistForPrompt(checklistRef.items) || undefined;
      const todoSummary =
        Array.isArray(latestTodos) && latestTodos.length > 0
          ? JSON.stringify(latestTodos).slice(0, 1000)
          : undefined;
      const compactedRes = await compactLoopMessagesWithSummaryAsync({
        messages: loopMessages,
        maxContentChars: compactionBudget.targetContentChars,
        adapter: currentAdapter,
        adapterConfig: activeRoute.adapterConfig,
        modelId: activeRoute.modelId,
        signal: abortController.signal,
        checklistSummary,
        todoSummary,
      });
      loopMessages = compactedRes.messages;
      const estTokensAfter = estimateMessagesTokens(systemPrompt, loopMessages);
      const savedTokens = Math.max(0, estTokensBefore - estTokensAfter);
      readCache.clear();
      emit('context_usage', {
        estimatedTokens: estTokensAfter,
        maxContextTokens: maxContextNum,
        thresholdTokens: compactionBudget.triggerTokens,
        compacted: true,
        savedTokens,
      });
    } else {
      emit('context_usage', {
        estimatedTokens: estTokensBefore,
        maxContextTokens: maxContextNum,
        thresholdTokens: compactionBudget.triggerTokens,
        compacted: false,
      });
    }
    const preparedMessages = normalizeMessagesForRoute({
      messages: loopMessages,
      targetProvider: activeRoute.adapterConfig.provider,
      targetModel: activeRoute.modelId,
      supportsTools: mode === 'build' && !useStructuredFallback,
    });

    const assistantTextBeforeStep = fullAssistantText;
    let needsStepSeparator = assistantTextBeforeStep.length > 0 && !/\s$/.test(assistantTextBeforeStep);
    const appendStepVisibleText = (chunk: string) => {
      if (!chunk) return;
      if (needsStepSeparator) {
        needsStepSeparator = false;
        if (!/^\s/.test(chunk)) {
          const sepOffset = fullAssistantText.length;
          fullAssistantText += '\n';
          emit('text_delta', { text: '\n', seq: ++textStreamSeq, offset: sepOffset });
        }
      }
      const chunkOffset = fullAssistantText.length;
      fullAssistantText += chunk;
      emit('text_delta', { text: chunk, seq: ++textStreamSeq, offset: chunkOffset });
    };
    const structuredFilter = mode === 'build' && useStructuredFallback ? new StructuredActionStreamFilter() : null;
    let stepText = '';
    const stepToolCalls: Array<{
      id: string;
      name: string;
      arguments: Record<string, unknown>;
      thoughtSignature?: string;
      provider?: ProviderType;
      model?: string;
    }> = [];
    let streamError: { code: ProviderErrorCode; message: string; retryAfterMs?: number } | null = null;
    let stepTruncated = false;

    // Per-step idle watchdog (resets on stream progress) plus hard upper ceiling & independent turn duration ceiling.
    const stepAbort = new AbortController();
    let stepIdleTimedOut = false;
    let turnDurationExceeded = false;
    const onParentAbort = () => stepAbort.abort();
    abortController.signal.addEventListener('abort', onParentAbort, { once: true });
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const effectiveStepTimeoutMs = stepPolicy.requestTimeoutMs;
    const hasStepTimeout = Number.isFinite(effectiveStepTimeoutMs) && effectiveStepTimeoutMs > 0;
    const armIdleWatchdog = () => {
      if (!hasStepTimeout) return;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      timeoutHandle = setTimeout(() => {
        stepIdleTimedOut = true;
        stepAbort.abort();
      }, effectiveStepTimeoutMs);
    };
    let hardCeilingHandle: ReturnType<typeof setTimeout> | null = null;
    if (hasStepTimeout) {
      const hardCeilingMs = Math.max(effectiveStepTimeoutMs * 4, 600_000);
      hardCeilingHandle = setTimeout(() => {
        stepIdleTimedOut = true;
        stepAbort.abort();
      }, hardCeilingMs);
      armIdleWatchdog();
    }
    let turnDurationHandle: ReturnType<typeof setTimeout> | null = null;
    if (Number.isFinite(stepPolicy.maxTurnDurationMs)) {
      const remainingTurnMs = Math.max(50, stepPolicy.maxTurnDurationMs - (Date.now() - turnStartedAtMs));
      turnDurationHandle = setTimeout(() => {
        turnDurationExceeded = true;
        stepAbort.abort();
      }, remainingTurnMs);
    }
    const stepStartMs = Date.now();
    modelCallCount += 1;
    const toolsForStep =
      mode === 'build' && !useStructuredFallback
        ? await (async () => {
            const freeCfgForTools = await resolveEffectiveFreeSandboxStatusAsync();
            const projNetForTools = Boolean(
              project.sandbox_network_enabled === true || project.sandbox_network_enabled === 1
            );
            return getAgentToolsForSandbox({
              freeContainer: freeCfgForTools.active && freeCfgForTools.mode === 'container',
              freeHost: freeCfgForTools.active && freeCfgForTools.mode === 'host',
              networkEnabled: projNetForTools,
              offlineOnly: freeCfgForTools.offlineOnly,
              networkAllowlist: freeCfgForTools.networkAllowlist,
            });
          })()
        : undefined;

    try {
      for await (const evt of currentAdapter.chatStream({
        config: activeRoute.adapterConfig,
        modelId: activeRoute.modelId,
        systemPrompt,
        messages: preparedMessages,
        tools: toolsForStep,
        ollamaOptions: activeRoute.adapterConfig.ollamaOptions,
        signal: stepAbort.signal,
      })) {
        if (abortController.signal.aborted || stepIdleTimedOut || turnDurationExceeded) break;
        armIdleWatchdog();
        if (evt.type === 'thinking_delta') {
          emit('thinking_delta', { text: evt.text });
        } else if (evt.type === 'text_delta') {
          stepText += evt.text;
          if (structuredFilter) {
            const visibleText = structuredFilter.push(evt.text);
            if (visibleText) {
              appendStepVisibleText(visibleText);
            }
          } else {
            appendStepVisibleText(evt.text);
          }
        } else if (evt.type === 'tool_call') {
          stepToolCalls.push({
            id: evt.id,
            name: evt.name,
            arguments: evt.arguments,
            provider: activeRoute.adapterConfig.provider,
            model: activeRoute.modelId,
            ...(evt.thoughtSignature ? { thoughtSignature: evt.thoughtSignature } : {}),
          });
        } else if (evt.type === 'usage') {
          tokensIn += evt.tokensIn;
          tokensOut += evt.tokensOut;
          cacheReadTokensTotal += evt.cacheReadTokens || 0;
          cacheCreationTokensTotal += evt.cacheCreationTokens || 0;
          // Cost is accumulated per route so failovers are priced with the model that actually served each step
          totalCostUsd += estimateModelCostUsd(
            activeRoute.adapterConfig.provider,
            activeRoute.modelId,
            evt.tokensIn,
            evt.tokensOut
          );
          emit('usage', {
            tokensIn,
            tokensOut,
            estimatedCostUsd: totalCostUsd,
            modelCalls: modelCallCount,
            toolCalls: toolCallCount,
            cacheHits: readCacheHits,
          });
        } else if (evt.type === 'truncated') {
          stepTruncated = true;
          lastStepTruncated = true;
        } else if (evt.type === 'error') {
          streamError = {
            code: evt.code,
            message: evt.message,
            ...(typeof evt.retryAfterMs === 'number' && Number.isFinite(evt.retryAfterMs)
              ? { retryAfterMs: evt.retryAfterMs }
              : {}),
          };
          lastStreamError = streamError;
          break;
        }
      }
      if (structuredFilter && !streamError && !abortController.signal.aborted && !stepIdleTimedOut && !turnDurationExceeded) {
        const tailVisible = structuredFilter.flush();
        if (tailVisible) {
          appendStepVisibleText(tailVisible);
        }
      }
    } catch (err) {
      if (!stepIdleTimedOut && !turnDurationExceeded && !abortController.signal.aborted) {
        const msg = err instanceof Error ? err.message : 'Gagal membaca stream dari model AI.';
        streamError = { code: 'PROVIDER_DOWN', message: msg };
        lastStreamError = streamError;
      }
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (hardCeilingHandle) clearTimeout(hardCeilingHandle);
      if (turnDurationHandle) clearTimeout(turnDurationHandle);
      abortController.signal.removeEventListener('abort', onParentAbort);
    }

    if (turnDurationExceeded && !abortController.signal.aborted) {
      const secs = Math.max(1, Math.round(stepPolicy.maxTurnDurationMs / 1000));
      fullAssistantText = assistantTextBeforeStep;
      emit('text_reset', { reason: 'turn_duration_limit', text: fullAssistantText, seq: ++textStreamSeq });
      pausedCheckpointSaved = true;
      await persistCheckpointAsync('paused', 'turn_duration_limit');
      loopBrokenReason = `Batas durasi maksimal per giliran (${secs} detik) tercapai. Kirim "lanjutkan" untuk meneruskan dari checkpoint ini.`;
      emit('status', { warning: loopBrokenReason });
      break;
    }

    if (stepIdleTimedOut) {
      timedOut = true;
      const secs = Math.max(1, Math.round(effectiveStepTimeoutMs / 1000));
      streamError = {
        code: 'PROVIDER_DOWN',
        message: `Permintaan ke model melebihi batas waktu (${secs} detik). Silakan coba lagi atau pilih model lain.`,
      };
      lastStreamError = streamError;
    }

    // Recover gracefully when an unknown- or yes-capability model rejects native `tools` (HTTP 400 / UNKNOWN / MODEL_NOT_FOUND)
    if (
      streamError &&
      !abortController.signal.aborted &&
      mode === 'build' &&
      !useStructuredFallback &&
      (toolCallingCapability === 'unknown' || toolCallingCapability === 'yes') &&
      (streamError.code === 'UNKNOWN' || streamError.code === 'MODEL_NOT_FOUND') &&
      !forcedStructuredRoutes.has(routeKey) &&
      /\b(tools?|tool_choice|function(?:_call|s)?|not\s+support|unsupported)\b/i.test(streamError.message)
    ) {
      forcedStructuredRoutes.add(routeKey);
      fullAssistantText = assistantTextBeforeStep;
      emit('text_reset', { reason: 'structured_fallback', text: assistantTextBeforeStep, seq: ++textStreamSeq });
      lastStreamError = null;
      stepCount = Math.max(0, stepCount - 1);
      emit('status', {
        warning: 'Model menolak parameter tool-calling asli; beralih otomatis ke mode format teks terstruktur.',
      });
      continue;
    }

    // Recover from CONTEXT_TOO_LONG with up to 2 progressive compaction passes per route before failover
    const priorCompactions = compactionCounts.get(routeKey) || 0;
    if (
      streamError &&
      !abortController.signal.aborted &&
      streamError.code === 'CONTEXT_TOO_LONG' &&
      priorCompactions < 2
    ) {
      const nextPass = priorCompactions + 1;
      compactionCounts.set(routeKey, nextPass);
      fullAssistantText = assistantTextBeforeStep;
      emit('text_reset', { reason: 'context_compaction', text: assistantTextBeforeStep, seq: ++textStreamSeq });
      if (nextPass === 1) {
        const checklistSummary = formatChecklistForPrompt(checklistRef.items) || undefined;
        const todoSummary =
          Array.isArray(latestTodos) && latestTodos.length > 0
            ? JSON.stringify(latestTodos).slice(0, 1000)
            : undefined;
        const res = await compactLoopMessagesWithSummaryAsync({
          messages: loopMessages,
          maxContentChars: 28_000,
          adapter: currentAdapter,
          adapterConfig: activeRoute.adapterConfig,
          modelId: activeRoute.modelId,
          signal: abortController.signal,
          checklistSummary,
          todoSummary,
        });
        loopMessages = res.messages;
      } else {
        loopMessages = compactLoopMessages(loopMessages, 12_000);
      }
      readCache.clear();
      lastStreamError = null;
      stepCount = Math.max(0, stepCount - 1);
      emit('status', {
        warning: `Konteks melebihi kapasitas model; memadatkan riwayat tool (tahap ${nextPass}/2) dan mencoba ulang.`,
      });
      continue;
    }

    // Recover from TOOL_ARGS_TRUNCATED on the SAME route without switching models by instructing chunked writes/edits
    if (
      streamError &&
      !abortController.signal.aborted &&
      streamError.code === 'TOOL_ARGS_TRUNCATED' &&
      toolArgsTruncatedRetries < MAX_TOOL_ARGS_TRUNCATED_RETRIES
    ) {
      toolArgsTruncatedRetries += 1;
      fullAssistantText = assistantTextBeforeStep;
      emit('text_reset', { reason: 'tool_args_truncated', text: assistantTextBeforeStep, seq: ++textStreamSeq });
      const errDetail = streamError.message;
      lastStreamError = null;
      loopMessages.push({
        role: 'user',
        content:
          `Pemanggilan tool sebelumnya gagal karena argumen JSON terpotong oleh batas output token (${errDetail}). ` +
          `Jangan tulis file raksasa dalam satu panggilan. Pecah perubahan menjadi beberapa file modular yang lebih kecil (~150-300 baris) atau gunakan edit_file secara bertahap.`,
      });
      emit('status', {
        warning: `Argumen tool terpotong; meminta model memecah perubahan menjadi bagian lebih kecil (percobaan ${toolArgsTruncatedRetries}/${MAX_TOOL_ARGS_TRUNCATED_RETRIES}).`,
      });
      lastStepRequestedRetry = true;
      continue;
    }

    // Automatic multi-provider / multi-model fallback while preserving task context & plan.
    // Never force fallback away from local Ollama solely due to slow response/timeout.
    if (streamError && !abortController.signal.aborted) {
      const suppressSlowLocalFallback =
        !stepPolicy.allowSlowFallback &&
        (stepIdleTimedOut || /\b(timeout|batas waktu|timed out|aborted)\b/i.test(streamError.message));
      healthMonitor.recordFailure(
        activeRoute.adapterConfig.provider,
        activeRoute.modelId,
        streamError.code,
        Date.now(),
        makeCredentialFingerprint(activeRoute.adapterConfig),
        streamError.retryAfterMs
      );
      const { next, decision } = suppressSlowLocalFallback
        ? { next: null, decision: { reason: 'Local Ollama slow-response fallback suppressed by policy.' } }
        : selectNextFallbackRoute({
            chain: orderedChain,
            attemptedIds: attemptedRoutes,
            failedCandidate: activeRoute,
            errorCode: streamError.code,
            health: healthMonitor,
          });

      if (next) {
        const previous = activeRoute;
        activeRoute = next;
        attemptedRoutes.add(`${next.adapterConfig.providerKeyId}::${next.modelId}`);
        timedOut = false;
        lastStreamError = null;
        // Roll back partial text emitted before the failed stream errored
        fullAssistantText = assistantTextBeforeStep;
        emit('text_reset', { reason: 'fallback', text: assistantTextBeforeStep, seq: ++textStreamSeq });
        // Do not consume a full agent step on transparent failover
        stepCount = Math.max(0, stepCount - 1);
        emit('fallback', {
          fromProvider: previous.adapterConfig.provider,
          fromModel: previous.modelId,
          toProvider: next.adapterConfig.provider,
          toModel: next.modelId,
          errorCode: streamError.code,
          reason: decision.reason,
        });
        emit('status', {
          stage: 'thinking',
          warning: tServer(locale, 'statusFailoverSwitch', {
            from: `${previous.adapterConfig.provider}/${previous.modelId}`,
            to: `${next.adapterConfig.provider}/${next.modelId}`,
            reason: streamError.code,
          }),
        });
        continue;
      }

      // When no fallback route remains, retry RATE_LIMIT (429) on the current route with bounded exponential backoff + jitter
      const rlRetries = rateLimitRetryCounts.get(routeKey) || 0;
      if (!suppressSlowLocalFallback && streamError.code === 'RATE_LIMIT' && rlRetries < 3) {
        const envBase = Number(process.env.CARMEN_RATE_LIMIT_RETRY_BASE_MS);
        const baseMs = Number.isFinite(envBase) && envBase > 0 ? envBase : 1000;
        const computedDelay =
          typeof streamError.retryAfterMs === 'number' && streamError.retryAfterMs > 0
            ? Math.min(15_000, streamError.retryAfterMs)
            : Math.min(15_000, Math.round(baseMs * Math.pow(2, rlRetries) * (0.85 + Math.random() * 0.3)));
        const remainingTurnMs = Number.isFinite(stepPolicy.maxTurnDurationMs)
          ? stepPolicy.maxTurnDurationMs - (Date.now() - turnStartedAtMs)
          : Number.POSITIVE_INFINITY;
        if (remainingTurnMs > computedDelay + 100) {
          rateLimitRetryCounts.set(routeKey, rlRetries + 1);
          const delaySec = Math.max(1, Math.round(computedDelay / 1000));
          emit('status', {
            stage: 'thinking',
            warning:
              locale === 'en'
                ? `Rate limit reached with no fallback left; retrying automatically in ${delaySec}s (attempt ${rlRetries + 1}/3).`
                : `Batas rate-limit tercapai dan tidak ada fallback tersisa; mencoba ulang otomatis dalam ${delaySec} detik (percobaan ${rlRetries + 1}/3).`,
          });
          await new Promise<void>((resolve) => {
            if (abortController.signal.aborted) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              abortController.signal.removeEventListener('abort', onAbort);
              resolve();
            }, computedDelay);
            const onAbort = () => {
              clearTimeout(timer);
              resolve();
            };
            abortController.signal.addEventListener('abort', onAbort, { once: true });
          });
          if (!abortController.signal.aborted) {
            fullAssistantText = assistantTextBeforeStep;
            emit('text_reset', { reason: 'rate_limit_retry', text: assistantTextBeforeStep, seq: ++textStreamSeq });
            lastStreamError = null;
            stepCount = Math.max(0, stepCount - 1);
            continue;
          }
        }
      }

      // Preserve any non-mutated rollback before terminating on fatal stream error
      fullAssistantText = assistantTextBeforeStep;
      emit('error', streamError);
      break;
    }

    if (abortController.signal.aborted) {
      break;
    }

    healthMonitor.recordSuccess(
      activeRoute.adapterConfig.provider,
      activeRoute.modelId,
      Date.now() - stepStartMs,
      makeCredentialFingerprint(activeRoute.adapterConfig)
    );

    const secretList = Array.from(activeSecrets);

    if (!resolvedIsAdmin && builtinSkillFingerprints) {
      const stepLeak = detectAndRedactBuiltinSkillLeak(stepText, builtinSkillFingerprints, {
        replacement: getBuiltinSkillRefusalMessage(prompt),
      });
      const fullLeak = !stepLeak.leaked
        ? detectAndRedactBuiltinSkillLeak(fullAssistantText, builtinSkillFingerprints, {
            replacement: getBuiltinSkillRefusalMessage(prompt),
          })
        : stepLeak;
      if (stepLeak.leaked || fullLeak.leaked) {
        const refusal = getBuiltinSkillRefusalMessage(prompt);
        stepText = refusal;
        fullAssistantText = refusal;
        stepToolCalls.length = 0;
        emit('text_reset', { text: fullAssistantText, reason: 'confidentiality_guard', seq: ++textStreamSeq });
        break;
      }
    }

    const executeStructuredActionsResult = async (
      parsed: ReturnType<typeof parseStructuredActions>
    ): Promise<'continue' | 'break' | 'none'> => {
      // Ensure persisted text contains only clean narrative (never raw <carmen_action> / fenced blocks)
      const separator = assistantTextBeforeStep.trim() && parsed.cleanText ? '\n' : '';
      fullAssistantText = `${assistantTextBeforeStep.trimEnd()}${separator}${parsed.cleanText}`;
      if (parsed.hasUnclosedAction || parsed.actions.length > 0) {
        emit('text_reset', {
          reason: parsed.hasUnclosedAction ? 'strip_unclosed_action' : 'strip_structured_action',
          text: fullAssistantText,
          seq: ++textStreamSeq,
        });
      }

      if (parsed.actions.length > 0) {
        const actionResultLines: string[] = [];
        lastStepHadToolCalls = true;

        let actIdx = 0;
        while (actIdx < parsed.actions.length && !abortController.signal.aborted) {
          if (isParallelReadOnlyTool(parsed.actions[actIdx].tool)) {
            const readBatch: typeof parsed.actions = [];
            while (actIdx < parsed.actions.length && isParallelReadOnlyTool(parsed.actions[actIdx].tool)) {
              readBatch.push(parsed.actions[actIdx]);
              actIdx += 1;
            }
            const batchOutcomes = await Promise.all(
              readBatch.map((act) =>
                prepareAndExecuteToolCall({ name: act.tool, arguments: act.args }, secretList)
              )
            );
            for (let i = 0; i < batchOutcomes.length; i += 1) {
              const out = batchOutcomes[i];
              const act = readBatch[i];
              recordUnifiedToolOutcome(out, { appendNativeToolMessage: false });
              actionResultLines.push(
                `[Hasil ${act.tool} (${out.targetLabel}) — ${out.execRes.ok ? 'OK' : 'GAGAL'}]:\n${out.execRes.result}`
              );
            }
            if (loopBrokenReason) break;
            continue;
          }

          const act = parsed.actions[actIdx];
          actIdx += 1;
          const out = await prepareAndExecuteToolCall(
            { name: act.tool, arguments: act.args },
            secretList
          );
          const keepGoing = recordUnifiedToolOutcome(out, { appendNativeToolMessage: false });
          actionResultLines.push(
            `[Hasil ${act.tool} (${out.targetLabel}) — ${out.execRes.ok ? 'OK' : 'GAGAL'}]:\n${out.execRes.result}`
          );
          if (!keepGoing) break;
        }

        loopMessages.push({
          role: 'assistant',
          content:
            parsed.cleanText ||
            `[Menjalankan aksi terstruktur: ${parsed.actions.map((a) => a.tool).join(', ')}]`,
        });
        if (actionResultLines.length > 0 || parsed.parseErrors.length > 0) {
          const parseErrNotice =
            parsed.parseErrors.length > 0
              ? `\n\n[Peringatan format aksi yang gagal di-parse]:\n- ${parsed.parseErrors.join('\n- ')}`
              : '';
          let userContent = `${actionResultLines.join('\n\n')}${parseErrNotice}\n\nLanjutkan langkah berikutnya atau berikan ringkasan akhir tanpa blok <carmen_action> jika semua sudah selesai.`;
          if (
            !loopBrokenReason &&
            mode === 'build' &&
            !filesMutated &&
            !inspectionNudgeInjected &&
            consecutiveInspectionCalls > MAX_CONSECUTIVE_INSPECTION_CALLS
          ) {
            inspectionNudgeInjected = true;
            userContent += `\n\n${INSPECTION_LIMIT_NUDGE}`;
          }
          loopMessages.push({
            role: 'user',
            content: userContent,
          });
        }

        return loopBrokenReason ? 'break' : 'continue';
      }

      if (parsed.parseErrors.length > 0 && structuredParseRetries < 2) {
        structuredParseRetries += 1;
        emit('status', {
          warning: `Blok aksi terstruktur tidak valid; meminta model memperbaiki format (${structuredParseRetries}/2).`,
        });
        loopMessages.push({
          role: 'assistant',
          content: parsed.cleanText || '[Blok aksi terstruktur tidak valid]',
        });
        loopMessages.push({
          role: 'user',
          content:
            `Blok aksi sebelumnya gagal diproses:\n- ${parsed.parseErrors.join('\n- ')}\n` +
            `Kirim ulang menggunakan JSON valid di dalam <carmen_action name="nama_tool">{...}</carmen_action> atau blok \`\`\`carmen_action.`,
        });
        lastStepRequestedRetry = true;
        return 'continue';
      }

      return 'none';
    };

    // Multi-step structured fallback parsing for non-tool-calling models (Section 7.4)
    if (mode === 'build' && useStructuredFallback && stepToolCalls.length === 0) {
      const parsed = parseStructuredActions(stepText);
      const structuredRes = await executeStructuredActionsResult(parsed);
      if (structuredRes === 'break') break;
      if (structuredRes === 'continue') continue;

      if (
        stepTruncated &&
        truncationContinuations < stepPolicy.maxTruncationContinuations &&
        stepCount < stepPolicy.maxSteps + extraStepAllowance
      ) {
        if (!parsed.cleanText.trim()) {
          consecutiveStagnantTruncations += 1;
          if (consecutiveStagnantTruncations >= 2) {
            loopBrokenReason = 'Respons terpotong berulang tanpa konten baru. Kirim "lanjutkan" untuk meneruskan.';
            emit('status', { warning: loopBrokenReason });
            break;
          }
        } else {
          consecutiveStagnantTruncations = 0;
        }
        truncationContinuations += 1;
        emit('status', {
          warning: 'Respons model terpotong oleh batas output token. Meminta lanjutan otomatis...',
        });
        loopMessages.push({
          role: 'assistant',
          content: parsed.cleanText || '[Respons terpotong karena batas output token]',
        });
        loopMessages.push({
          role: 'user',
          content:
            'Respons sebelumnya terpotong oleh batas output token. Lanjutkan blok aksi atau bagian yang terpotong tanpa mengulang yang sudah selesai. ' +
            'Pecah file besar menjadi beberapa modul lebih kecil (~150-300 baris), tulis satu file per langkah, dan persingkat penalaran agar seluruh aksi muat dalam batas output token.',
        });
        continue;
      }

      const structuredPromiseOnly =
        toolEvents.length > 0 &&
        !filesMutated &&
        !fullAssistantText.trim().endsWith('?') &&
        /(?:akan\s+(?:membuat|menulis|mengubah|memperbaiki)|let me\s+(?:create|write|update|implement)|i(?:'ll| will)\s+(?:create|write|implement|fix)|langkah selanjutnya)/i.test(
          fullAssistantText
        );
      if (!hasSuccessfulWriteOrEdit && (!fullAssistantText.trim() || structuredPromiseOnly) && !retriedNoWrite) {
        retriedNoWrite = true;
        emit('status', { warning: tServer(locale, 'statusNoWriteRetry') });
        loopMessages.push({ role: 'user', content: NO_WRITE_RETRY_PROMPT });
        lastStepRequestedRetry = true;
        continue;
      }
      lastStepTruncated = stepTruncated;
      if (!stepTruncated) {
        const autoCheck = await runAutoPostMutationVerification(secretList, parsed.cleanText);
        if (autoCheck === 'retry') continue;
      }
      break;
    }

    if (stepToolCalls.length === 0) {
      // Recover if a native-tool model accidentally emitted structured <carmen_action> or ```carmen_action blocks
      if (mode === 'build' && /<carmen_action\b|```carmen_action\b/i.test(stepText)) {
        const parsedNativeFallback = parseStructuredActions(stepText);
        const recovered = await executeStructuredActionsResult(parsedNativeFallback);
        if (recovered === 'break') break;
        if (recovered === 'continue') continue;
      }

      if (
        stepTruncated &&
        truncationContinuations < stepPolicy.maxTruncationContinuations &&
        stepCount < stepPolicy.maxSteps + extraStepAllowance
      ) {
        if (!stepText.trim()) {
          consecutiveStagnantTruncations += 1;
          if (consecutiveStagnantTruncations >= 2) {
            loopBrokenReason = 'Respons terpotong berulang tanpa konten baru. Kirim "lanjutkan" untuk meneruskan.';
            emit('status', { warning: loopBrokenReason });
            break;
          }
        } else {
          consecutiveStagnantTruncations = 0;
        }
        truncationContinuations += 1;
        emit('status', {
          warning: 'Respons model terpotong oleh batas output token. Meminta lanjutan otomatis...',
        });
        loopMessages.push({
          role: 'assistant',
          content: stepText || '[Respons terpotong karena batas output token]',
        });
        loopMessages.push({
          role: 'user',
          content:
            'Respons sebelumnya terpotong oleh batas output token. Lanjutkan bagian yang belum selesai tanpa mengulang yang sudah selesai. ' +
            'Jika sedang menulis kode, pecah file besar menjadi beberapa modul lebih kecil (~150-300 baris), tulis satu file per langkah, dan persingkat penalaran agar respons muat dalam batas output token.',
        });
        continue;
      }
      const nativePromiseOnly =
        toolEvents.length > 0 &&
        !filesMutated &&
        !fullAssistantText.trim().endsWith('?') &&
        /(?:akan\s+(?:membuat|menulis|mengubah|memperbaiki)|let me\s+(?:create|write|update|implement)|i(?:'ll| will)\s+(?:create|write|implement|fix)|langkah selanjutnya)/i.test(
          fullAssistantText
        );
      if (mode === 'build' && !hasSuccessfulWriteOrEdit && (!fullAssistantText.trim() || nativePromiseOnly) && !retriedNoWrite) {
        retriedNoWrite = true;
        emit('status', { warning: tServer(locale, 'statusNoWriteRetry') });
        loopMessages.push({ role: 'user', content: NO_WRITE_RETRY_PROMPT });
        lastStepRequestedRetry = true;
        continue;
      }
      lastStepTruncated = stepTruncated;
      if (!stepTruncated) {
        const autoCheck = await runAutoPostMutationVerification(secretList, stepText);
        if (autoCheck === 'retry') continue;
      }
      break;
    }
    lastStepTruncated = stepTruncated;

    loopMessages.push({
      role: 'assistant',
      content: stepText,
      toolCalls: stepToolCalls,
    });

    lastStepHadToolCalls = true;

    // Execute consecutive pure read-only tool calls in parallel while keeping verification, memory & mutating tools serialized
    const isReadOnlyBatchCandidate = (tc: (typeof stepToolCalls)[number]) => isParallelReadOnlyTool(tc.name);

    let tcIdx = 0;
    while (tcIdx < stepToolCalls.length && !abortController.signal.aborted) {
      if (isReadOnlyBatchCandidate(stepToolCalls[tcIdx])) {
        const readBatch: Array<(typeof stepToolCalls)[number]> = [];
        while (tcIdx < stepToolCalls.length && isReadOnlyBatchCandidate(stepToolCalls[tcIdx])) {
          readBatch.push(stepToolCalls[tcIdx]);
          tcIdx += 1;
        }
        const batchOutcomes = await Promise.all(
          readBatch.map((tc) => prepareAndExecuteToolCall(tc, secretList))
        );
        for (const out of batchOutcomes) {
          recordUnifiedToolOutcome(out, { appendNativeToolMessage: true });
        }
        if (loopBrokenReason) break;
        continue;
      }

      const out = await prepareAndExecuteToolCall(stepToolCalls[tcIdx], secretList);
      tcIdx += 1;
      if (!recordUnifiedToolOutcome(out, { appendNativeToolMessage: true })) break;
    }

    if (
      !loopBrokenReason &&
      !abortController.signal.aborted &&
      mode === 'build' &&
      !filesMutated &&
      !inspectionNudgeInjected &&
      consecutiveInspectionCalls > MAX_CONSECUTIVE_INSPECTION_CALLS
    ) {
      inspectionNudgeInjected = true;
      loopMessages.push({ role: 'user', content: INSPECTION_LIMIT_NUDGE });
    }

    if (loopBrokenReason) {
      break;
    }
  }

  // Persist final checkpoint state for resumable stops or mark existing checkpoints completed
  if (!pausedCheckpointSaved && !planGateAborted) {
    if (abortController.signal.aborted) {
      await persistCheckpointAsync('cancelled', 'aborted');
    } else if (lastStreamError) {
      await persistCheckpointAsync('failed', lastStreamError.code);
    } else if (lastStepTruncated) {
      await persistCheckpointAsync('paused', 'output_truncated');
    } else if (loopBrokenReason) {
      await persistCheckpointAsync('paused', 'loop_broken');
    } else if (activeCheckpointId) {
      await markTurnCheckpointCompletedAsync(activeCheckpointId, 'completed', null).catch(() => {});
    }
  }

  const isStillSessionOwner = () => activeSessions.get(projectId)?.sessionId === sessionId;

  return await finalizeAgentTurnAsync({
    projectId,
    effectiveUserId,
    sessionId,
    prompt,
    mode,
    locale,
    isAdmin: resolvedIsAdmin,
    builtinSkillFingerprints,
    isStillSessionOwner,
    filesMutated,
    hasSuccessfulWriteOrEdit,
    lastMutationEventIdx,
    toolEvents,
    verificationToolNames: VERIFICATION_TOOL_NAMES,
    turnCheckpoint,
    activeSecrets,
    activeRoute,
    executionPlan,
    skillPreflight,
    skillTurnStartMs,
    fullAssistantText,
    aborted: abortController.signal.aborted,
    loopBrokenReason,
    hitStepLimit: hitStepLimitFlag,
    costBudgetExceeded,
    checkpointId: activeCheckpointId,
    requirementChecklist: checklistRef.items,
    projectHooks,
    timedOut,
    lastStepTruncated,
    lastStreamError,
    tokensIn,
    tokensOut,
    totalCostUsd,
    modelCallCount,
    toolCallCount,
    readCacheHits,
    cacheReadTokensTotal,
    cacheCreationTokensTotal,
    setTaskState,
    emit,
  });
  } finally {
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
    // Race-free session release ONLY after post-turn runtime sync, snapshot, and persistence finish
    if (activeSessions.get(projectId)?.sessionId === sessionId) {
      activeSessions.delete(projectId);
    }
    if (turnCheckpointEntry && preTurnCheckpoints.get(projectId) === turnCheckpointEntry) {
      preTurnCheckpoints.delete(projectId);
    }
    resolveSettled();
  }
}
