import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { COPY } from '../i18n';
import { api, getAuthHeaders, loadLocalOnlyKeys, notifyUnauthorized, type WorkspacePayload } from '../lib/api';
import { streamBrowserLocalChat } from '../lib/browserLocalOllama';
import { createStreamChunkCoalescer } from '../lib/streamThrottle';
import type {
  AgentPlanSummary,
  AgentTaskState,
  ChatAttachmentPayload,
  ChatAttachmentSummary,
  ChecklistComplianceReport,
  CheckpointExtensionRequestEvent,
  EditablePlanStep,
  FallbackEvent,
  HookEventPayload,
  Locale,
  PermissionRequestEvent,
  PlanApprovalRequestEvent,
  ProviderModel,
  RequirementChecklistItem,
  SkillPermission,
  SkillTurnTraceItem,
  SlashCommandMeta,
  SubagentEventPayload,
  TodoItemRecord,
  ToolActionEvent,
  UserQuestionRequestEvent,
  VerificationGateSummary,
} from '../types';

export interface AttachedChatImage {
  base64: string;
  mimeType: string;
  previewUrl: string;
  label?: string;
}

export interface ContextUsageState {
  estimatedTokens: number;
  maxContext: number | null;
  percent: number | null;
  compacted?: boolean;
  savedTokens?: number;
}

export interface UseWorkspaceChatParams {
  projectId: string;
  locale: Locale;
  models: ProviderModel[];
  selectedModelKey: string;
  data: WorkspacePayload | null;
  setData: Dispatch<SetStateAction<WorkspacePayload | null>>;
  loading: boolean;
  isMountedRef: MutableRefObject<boolean>;
  previewTokenIssuedAtRef: MutableRefObject<number>;
  initialPromptToRun?: { prompt: string; imageBase64?: string; imageMimeType?: string } | null;
  onConsumedInitialPrompt?: () => void;
  loadWorkspace: () => Promise<void>;
  handleRefreshPreview: () => Promise<void>;
  onFatalStreamError?: () => void;
  onDatabaseSynced?: () => void;
}

/**
 * Encapsulates workspace AI chat SSE streaming, browser-direct Ollama/LM Studio fallback,
 * tool action tracking, skill trace, verification gate updates, debounced file/preview sync,
 * cancellation, and auto-execution of initial Home prompts.
 */
export function useWorkspaceChat({
  projectId,
  locale,
  models,
  selectedModelKey,
  data,
  setData,
  loading,
  isMountedRef,
  previewTokenIssuedAtRef,
  initialPromptToRun,
  onConsumedInitialPrompt,
  loadWorkspace,
  handleRefreshPreview,
  onFatalStreamError,
  onDatabaseSynced,
}: UseWorkspaceChatParams) {
  const t = COPY[locale];

  const [chatInput, setChatInput] = useState('');
  const [mode, setMode] = useState<'build' | 'discuss'>('build');
  const [streaming, setStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingActions, setStreamingActions] = useState<ToolActionEvent[]>([]);
  const [streamingPlan, setStreamingPlan] = useState<AgentPlanSummary | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<FallbackEvent | null>(null);
  const [streamWarning, setStreamWarning] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [lastPrompt, setLastPrompt] = useState<{
    prompt: string;
    imageBase64?: string;
    imageMimeType?: string;
  } | null>(null);
  const [attachedImage, setAttachedImage] = useState<AttachedChatImage | null>(null);
  const [skillModeOption, setSkillModeOption] = useState<'auto' | 'manual' | 'builtin'>('auto');
  const [streamingSkillTrace, setStreamingSkillTrace] = useState<SkillTurnTraceItem[]>([]);
  const [lastTurnSkillTrace, setLastTurnSkillTrace] = useState<SkillTurnTraceItem[]>([]);
  const [builtinOnlyTurnNotice, setBuiltinOnlyTurnNotice] = useState(false);
  const [streamingTaskState, setStreamingTaskState] = useState<AgentTaskState>('idle');
  const [streamingStageTarget, setStreamingStageTarget] = useState<string | null>(null);
  const [lastVerificationGate, setLastVerificationGate] = useState<VerificationGateSummary | null>(null);
  const [streamingUsage, setStreamingUsage] = useState<{
    tokensIn: number;
    tokensOut: number;
    estimatedCostUsd?: number;
  } | null>(null);
  const [contextUsage, setContextUsage] = useState<ContextUsageState | null>(null);
  const [compactingContext, setCompactingContext] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState<PermissionRequestEvent[]>([]);
  const [resolvingApprovalIds, setResolvingApprovalIds] = useState<Record<string, boolean>>({});
  const [requirePlanApproval, setRequirePlanApproval] = useState(false);
  const [pendingPlanApprovals, setPendingPlanApprovals] = useState<PlanApprovalRequestEvent[]>([]);
  const [pendingQuestions, setPendingQuestions] = useState<UserQuestionRequestEvent[]>([]);
  const [pendingCheckpointExtensions, setPendingCheckpointExtensions] = useState<CheckpointExtensionRequestEvent[]>([]);
  const [resolvingInteractionIds, setResolvingInteractionIds] = useState<Record<string, boolean>>({});
  const [requirementChecklist, setRequirementChecklist] = useState<RequirementChecklistItem[]>([]);
  const [checklistCompliance, setChecklistCompliance] = useState<ChecklistComplianceReport | null>(null);
  const [activeTodos, setActiveTodos] = useState<TodoItemRecord[]>([]);
  const [subagentEvents, setSubagentEvents] = useState<SubagentEventPayload[]>([]);
  const [hookEvents, setHookEvents] = useState<HookEventPayload[]>([]);
  const [loadedInstructions, setLoadedInstructions] = useState<string[]>([]);
  const [canContinueTurn, setCanContinueTurn] = useState(false);
  const [resumableCheckpointId, setResumableCheckpointId] = useState<string | null>(null);
  const [slashCommands, setSlashCommands] = useState<SlashCommandMeta[]>([]);

  const autoRanRef = useRef(false);
  const chatAbortRef = useRef<AbortController | null>(null);
  const activeStreamIdRef = useRef(0);
  const userStoppedRef = useRef(false);
  const fileSyncTimerRef = useRef<number | null>(null);
  const previewReloadTimerRef = useRef<number | null>(null);
  const pendingApprovalCountRef = useRef(0);
  const pendingCountsRef = useRef({
    approvals: 0,
    planApprovals: 0,
    questions: 0,
    checkpoints: 0,
  });

  const getTotalPendingInteractions = () => {
    const c = pendingCountsRef.current;
    return c.approvals + c.planApprovals + c.questions + c.checkpoints;
  };

  const refreshCommands = useCallback(() => {
    if (!projectId) return;
    void api
      .getProjectCommands(projectId)
      .then((res) => {
        if (!isMountedRef.current) return;
        setSlashCommands(Array.isArray(res.commands) ? res.commands : []);
      })
      .catch(() => {});
  }, [projectId, isMountedRef]);

  useEffect(() => {
    refreshCommands();
    if (!projectId) return;
    void api
      .getChatCheckpoints(projectId, 1)
      .then((res) => {
        if (!isMountedRef.current) return;
        const latest = Array.isArray(res.checkpoints) ? res.checkpoints[0] : undefined;
        if (latest && (latest.status === 'paused' || latest.status === 'interrupted')) {
          setResumableCheckpointId(latest.id);
        } else {
          setResumableCheckpointId(null);
        }
      })
      .catch(() => {});
  }, [projectId, isMountedRef, refreshCommands]);

  const clearDebounceTimers = useCallback(() => {
    if (fileSyncTimerRef.current !== null) {
      window.clearTimeout(fileSyncTimerRef.current);
      fileSyncTimerRef.current = null;
    }
    if (previewReloadTimerRef.current !== null) {
      window.clearTimeout(previewReloadTimerRef.current);
      previewReloadTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      chatAbortRef.current?.abort();
      clearDebounceTimers();
    };
  }, [clearDebounceTimers]);

  const handleSendPrompt = useCallback(
    async (
      promptText: string,
      img?: { base64?: string; mimeType?: string },
      opts?: {
        resumeCheckpointId?: string;
        recoveryMode?: boolean;
        attachments?: ChatAttachmentPayload[];
        attachmentSummaries?: ChatAttachmentSummary[];
      }
    ) => {
      const activeModel =
        models.find((m) => `${m.providerKeyId}::${m.id}` === selectedModelKey) ?? models[0] ?? null;

      if (!activeModel) {
        setStreamError(
          locale === 'id'
            ? 'Belum ada provider/model yang aktif. Tambahkan API key di Pengaturan > Provider.'
            : 'No active provider/model. Add an API key in Settings > Providers.'
        );
        return;
      }

      const myStreamId = activeStreamIdRef.current + 1;
      activeStreamIdRef.current = myStreamId;
      let usedBrowserDirectFallback = false;
      const instantReplyBox: { value: { id: string; text: string; clearLocal: boolean } | null } = { value: null };

      const streamCoalescer = createStreamChunkCoalescer((nextText) => {
        if (isMountedRef.current && activeStreamIdRef.current === myStreamId) {
          setStreamingText(nextText);
        }
      }, 48);

      setLastPrompt({ prompt: promptText, imageBase64: img?.base64, imageMimeType: img?.mimeType });
      setStreaming(true);
      setStreamingText('');
      setStreamingActions([]);
      setStreamingPlan(null);
      setFallbackNotice(null);
      setStreamWarning(null);
      setStreamError(null);
      setStreamingUsage(null);
      setStreamingSkillTrace([]);
      setLastTurnSkillTrace([]);
      setBuiltinOnlyTurnNotice(false);
      setStreamingTaskState('planning');
      setStreamingStageTarget(null);
      setLastVerificationGate(null);
      pendingApprovalCountRef.current = 0;
      pendingCountsRef.current = { approvals: 0, planApprovals: 0, questions: 0, checkpoints: 0 };
      setPendingApprovals([]);
      setPendingPlanApprovals([]);
      setPendingQuestions([]);
      setPendingCheckpointExtensions([]);
      setResolvingApprovalIds({});
      setResolvingInteractionIds({});
      setRequirementChecklist([]);
      setChecklistCompliance(null);
      setActiveTodos([]);
      setSubagentEvents([]);
      setHookEvents([]);
      setLoadedInstructions([]);
      setCanContinueTurn(false);
      if (!opts?.resumeCheckpointId) {
        setResumableCheckpointId(null);
      }

      // Optimistically append user message
      setData((prev) =>
        prev
          ? {
              ...prev,
              messages: [
                ...prev.messages,
                {
                  id: `temp_${Date.now()}`,
                  projectId,
                  role: 'user',
                  content: promptText,
                  mode,
                  toolEvents: [],
                  ...(opts?.attachmentSummaries && opts.attachmentSummaries.length > 0
                    ? { attachments: opts.attachmentSummaries }
                    : {}),
                  createdAt: new Date().toISOString(),
                },
              ],
            }
          : prev
      );

      chatAbortRef.current?.abort();
      clearDebounceTimers();
      const abortController = new AbortController();
      chatAbortRef.current = abortController;
      userStoppedRef.current = false;

      let timedOut = false;
      let hadFatalError = false;
      let idleTimeoutId: number | null = null;
      let pendingFilesMutated = false;
      const isUnrestrictedLocalOllama = activeModel.provider === 'ollama';

      const resetIdleTimeout = () => {
        if (idleTimeoutId !== null) window.clearTimeout(idleTimeoutId);
        if (isUnrestrictedLocalOllama || getTotalPendingInteractions() > 0) return;
        idleTimeoutId = window.setTimeout(() => {
          if (getTotalPendingInteractions() > 0) return;
          timedOut = true;
          abortController.abort();
        }, 210_000);
      };

      const scheduleFilesSync = () => {
        if (fileSyncTimerRef.current !== null) return;
        fileSyncTimerRef.current = window.setTimeout(() => {
          fileSyncTimerRef.current = null;
          void api
            .getWorkspace(projectId)
            .then((ws) => {
              if (!isMountedRef.current) return;
              previewTokenIssuedAtRef.current = Date.now();
              setData((prev) =>
                prev
                  ? {
                      ...prev,
                      files: ws.files,
                      ...(ws.previewToken ? { previewToken: ws.previewToken } : {}),
                      ...(ws.previewOrigin ? { previewOrigin: ws.previewOrigin } : {}),
                    }
                  : ws
              );
            })
            .catch(() => {});
        }, 800);
      };

      const schedulePreviewReload = () => {
        if (previewReloadTimerRef.current !== null) {
          window.clearTimeout(previewReloadTimerRef.current);
        }
        previewReloadTimerRef.current = window.setTimeout(() => {
          previewReloadTimerRef.current = null;
          if (!isMountedRef.current) return;
          void handleRefreshPreview();
        }, 1500);
      };

      resetIdleTimeout();

      try {
        const localKey = loadLocalOnlyKeys().find((k) => k.id === activeModel.providerKeyId);
        const ollamaOptionsForTurn =
          activeModel.provider === 'ollama' ? localKey?.ollamaOptions : undefined;
        const res = await fetch(`/api/projects/${projectId}/chat`, {
          method: 'POST',
          credentials: 'include',
          signal: abortController.signal,
          headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
          body: JSON.stringify({
            prompt: promptText,
            mode,
            locale,
            requirePlanApproval: mode === 'build' ? requirePlanApproval : false,
            ...(opts?.resumeCheckpointId ? { resumeCheckpointId: opts.resumeCheckpointId } : {}),
            ...(opts?.recoveryMode ? { recoveryMode: true } : {}),
            ...(opts?.attachments && opts.attachments.length > 0 ? { attachments: opts.attachments } : {}),
            providerKeyId: activeModel.providerKeyId,
            modelId: activeModel.id,
            imageBase64: img?.base64,
            imageMimeType: img?.mimeType,
            skillMode: skillModeOption === 'manual' ? 'manual' : 'auto',
            disableAllSkills: skillModeOption === 'builtin',
            ...(ollamaOptionsForTurn ? { ollamaOptions: ollamaOptionsForTurn } : {}),
            ...(localKey
              ? {
                  localProviderConfig: {
                    provider: localKey.provider,
                    label: localKey.label,
                    apiKey: localKey.apiKey,
                    tierDeclared: localKey.tierDeclared,
                    baseUrl: localKey.baseUrl,
                    authHeader: localKey.authHeader,
                    chatPath: localKey.chatPath,
                    customModels: localKey.customModels,
                    ...(localKey.extraHeaders ? { extraHeaders: localKey.extraHeaders } : {}),
                    supportsTools: localKey.supportsTools,
                    supportsVision: localKey.supportsVision,
                    ...(typeof localKey.streamConnectTimeoutMs === 'number'
                      ? { streamConnectTimeoutMs: localKey.streamConnectTimeoutMs }
                      : {}),
                    ...(typeof localKey.contextWindow === 'number'
                      ? { contextWindow: localKey.contextWindow }
                      : {}),
                    ...(localKey.ollamaOptions ? { ollamaOptions: localKey.ollamaOptions } : {}),
                  },
                }
              : {}),
          }),
        });

        resetIdleTimeout();

        if (!res.ok || !res.body) {
          const errText = await res.text();
          let msg = errText;
          let errCode = '';
          try {
            const parsedErr = JSON.parse(errText) as { error?: string; code?: string };
            msg = parsedErr.error || msg;
            errCode = parsedErr.code || '';
          } catch {
            // Keep raw text
          }
          // When CARMEN is hosted remotely and local providers are disabled on the server,
          // seamlessly fall back to Browser-Direct Ollama/LM Studio streaming from the user's machine.
          const isLocalDisabled =
            localKey &&
            (localKey.provider === 'ollama' || localKey.provider === 'lmstudio') &&
            (errCode === 'LOCAL_PROVIDER_DISABLED' ||
              /dinonaktifkan|disabled|enable_local_providers/i.test(msg));
          if (isLocalDisabled) {
            usedBrowserDirectFallback = true;
            const localBase =
              (localKey.baseUrl || '').trim() ||
              (localKey.provider === 'ollama' ? 'http://localhost:11434' : 'http://localhost:1234');
            setStreamWarning(
              locale === 'id'
                ? 'Mode Browser-Direct: streaming langsung dari Ollama/LM Studio lokal Anda (tanpa batas CARMEN; chat tanpa tool workspace server).'
                : 'Browser-Direct mode: streaming directly from your local Ollama/LM Studio (unrestricted local generation; plain chat without server workspace tools).'
            );
            setStreamingTaskState('executing');
            const priorMsgs = (data?.messages || []).map((m) => ({
              role: (m.role === 'assistant' ? 'assistant' : 'user') as 'assistant' | 'user',
              content: m.content,
            }));
            let directAcc = '';
            let directIn = 0;
            let directOut = 0;
            for await (const chunk of streamBrowserLocalChat({
              baseUrl: localBase,
              model: activeModel.id,
              messages: [
                ...priorMsgs,
                {
                  role: 'user',
                  content: promptText,
                  ...(img?.base64 ? { images: [img.base64] } : {}),
                },
              ],
              options: localKey.ollamaOptions,
              signal: abortController.signal,
            })) {
              resetIdleTimeout();
              if (chunk.thinking) {
                setStreamingTaskState('planning');
              }
              if (chunk.text) {
                setStreamingTaskState('executing');
                directAcc += chunk.text;
                streamCoalescer.push(chunk.text);
              }
              if (chunk.tokensIn || chunk.tokensOut) {
                directIn = chunk.tokensIn || directIn;
                directOut = chunk.tokensOut || directOut;
                setStreamingUsage({ tokensIn: directIn, tokensOut: directOut, estimatedCostUsd: 0 });
              }
            }
            streamCoalescer.flushNow();
            if (isMountedRef.current && directAcc.trim()) {
              setData((prev) =>
                prev
                  ? {
                      ...prev,
                      messages: [
                        ...prev.messages,
                        {
                          id: `local_${Date.now()}`,
                          projectId,
                          role: 'assistant',
                          content: directAcc,
                          mode,
                          toolEvents: [],
                          provider: localKey.provider,
                          model: activeModel.id,
                          tokensIn: directIn || null,
                          tokensOut: directOut || null,
                          estimatedCostUsd: 0,
                          createdAt: new Date().toISOString(),
                        },
                      ],
                    }
                  : prev
              );
            }
            return;
          }
          if (res.status === 401) {
            notifyUnauthorized(msg || t.sessionMissing);
          }
          hadFatalError = true;
          onFatalStreamError?.();
          setStreamError(msg || (locale === 'id' ? 'Permintaan AI gagal.' : 'AI request failed.'));
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = '';
        let dataLines: string[] = [];
        let streamDone = false;

        const dispatchSsePayload = (eventName: string, payloadStr: string) => {
          if (!payloadStr) return;
          try {
            const payload = JSON.parse(payloadStr);
            if (eventName === 'thinking_delta' && payload.text) {
              setStreamingTaskState('planning');
            } else if (eventName === 'text_delta' && payload.text) {
              streamCoalescer.push(payload.text, {
                seq: typeof payload.seq === 'number' ? payload.seq : undefined,
                offset: typeof payload.offset === 'number' ? payload.offset : undefined,
              });
            } else if (eventName === 'text_reset') {
              streamCoalescer.reset(typeof payload.text === 'string' ? payload.text : '', {
                seq: typeof payload.seq === 'number' ? payload.seq : undefined,
              });
            } else if (eventName === 'plan' && payload.steps) {
              setStreamingPlan(payload as AgentPlanSummary);
            } else if (eventName === 'usage') {
              setStreamingUsage({
                tokensIn: Number(payload.tokensIn) || 0,
                tokensOut: Number(payload.tokensOut) || 0,
                estimatedCostUsd:
                  typeof payload.estimatedCostUsd === 'number' ? payload.estimatedCostUsd : undefined,
              });
            } else if (eventName === 'context_usage') {
              const estTokens = Number(payload.estimatedTokens) || 0;
              const maxCtxRaw = Number(payload.maxContextTokens ?? payload.maxContext);
              const maxCtx = Number.isFinite(maxCtxRaw) && maxCtxRaw > 0 ? maxCtxRaw : null;
              const percent = maxCtx ? Math.min(100, Math.round((estTokens / maxCtx) * 100)) : null;
              setContextUsage({
                estimatedTokens: estTokens,
                maxContext: maxCtx,
                percent,
                compacted: Boolean(payload.compacted),
                savedTokens: typeof payload.savedTokens === 'number' ? payload.savedTokens : undefined,
              });
            } else if (eventName === 'fallback' && payload.toModel) {
              setFallbackNotice(payload as FallbackEvent);
            } else if (eventName === 'tool_event') {
              const act = payload as ToolActionEvent;
              setStreamingActions((prev) => {
                const idx = prev.findIndex((x) => x.id === act.id);
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = act;
                  return next;
                }
                return [...prev, act];
              });
              if (
                (act.tool === 'write_file' ||
                  act.tool === 'edit_file' ||
                  act.tool === 'delete_file' ||
                  act.tool === 'rollback_checkpoint') &&
                act.status === 'success'
              ) {
                pendingFilesMutated = true;
                scheduleFilesSync();
                schedulePreviewReload();
              }
              if (
                act.status === 'success' &&
                ((act.tool === 'run_command' &&
                  /db:sync|schema\.sql|sqlite/i.test(String(act.target || ''))) ||
                  ((act.tool === 'write_file' || act.tool === 'edit_file') &&
                    /schema\.sql/i.test(String(act.target || ''))))
              ) {
                onDatabaseSynced?.();
              }
            } else if (eventName === 'skill_discovery') {
              if (payload.disabled || payload.selectedCount === 0) {
                setBuiltinOnlyTurnNotice(true);
              }
            } else if (eventName === 'skill_selected' && payload.skillName) {
              const nextItem: SkillTurnTraceItem = {
                skillName: String(payload.skillName),
                reason: String(payload.reason || ''),
                confidence: typeof payload.confidence === 'number' ? payload.confidence : undefined,
                explicit: Boolean(payload.explicit),
                status: 'running',
              };
              setStreamingSkillTrace((prev) => {
                const exists = prev.some((x) => x.skillName === nextItem.skillName);
                return exists
                  ? prev.map((x) => (x.skillName === nextItem.skillName ? nextItem : x))
                  : [...prev, nextItem];
              });
            } else if (eventName === 'skill_permission_required' && payload.skillName) {
              const deniedItem: SkillTurnTraceItem = {
                skillName: String(payload.skillName),
                reason: String(payload.reason || ''),
                status: 'denied',
                missingPermissions: Array.isArray(payload.missingPermissions)
                  ? (payload.missingPermissions as SkillPermission[])
                  : [],
              };
              setStreamingSkillTrace((prev) => {
                const exists = prev.some((x) => x.skillName === deniedItem.skillName);
                return exists
                  ? prev.map((x) => (x.skillName === deniedItem.skillName ? deniedItem : x))
                  : [...prev, deniedItem];
              });
              setLastTurnSkillTrace((prev) => {
                const exists = prev.some((x) => x.skillName === deniedItem.skillName);
                return exists
                  ? prev.map((x) => (x.skillName === deniedItem.skillName ? deniedItem : x))
                  : [...prev, deniedItem];
              });
            } else if (eventName === 'skill_execution' && payload.skillName) {
              const status: SkillTurnTraceItem['status'] =
                payload.status === 'success'
                  ? 'success'
                  : payload.status === 'denied'
                    ? 'denied'
                    : payload.status === 'fallback' || payload.fallbackUsed
                      ? 'fallback'
                      : 'running';
              const execItem: SkillTurnTraceItem = {
                skillName: String(payload.skillName),
                reason: String(payload.reason || ''),
                status,
                fallbackUsed: Boolean(payload.fallbackUsed),
              };
              setStreamingSkillTrace((prev) => {
                const exists = prev.some((x) => x.skillName === execItem.skillName);
                return exists
                  ? prev.map((x) => (x.skillName === execItem.skillName ? { ...x, ...execItem } : x))
                  : [...prev, execItem];
              });
              setLastTurnSkillTrace((prev) => {
                const exists = prev.some((x) => x.skillName === execItem.skillName);
                return exists
                  ? prev.map((x) => (x.skillName === execItem.skillName ? { ...x, ...execItem } : x))
                  : [...prev, execItem];
              });
            } else if (eventName === 'task_state' && payload.state) {
              setStreamingTaskState(payload.state as AgentTaskState);
              if (typeof payload.detail === 'string' && payload.detail.trim()) {
                setStreamingStageTarget(payload.detail.trim());
              }
            } else if (eventName === 'verification_gate' && payload.status) {
              setLastVerificationGate({
                status: payload.status as VerificationGateSummary['status'],
                passedChecks: Array.isArray(payload.passedChecks) ? payload.passedChecks.map(String) : [],
                failedChecks: Array.isArray(payload.failedChecks) ? payload.failedChecks.map(String) : [],
                stages:
                  payload.stages && typeof payload.stages === 'object'
                    ? {
                        codeWritten: Boolean(payload.stages.codeWritten),
                        compiled: Boolean(payload.stages.compiled),
                        testsPassed: Boolean(payload.stages.testsPassed),
                        previewRunning: Boolean(payload.stages.previewRunning),
                        runtimeVerified: Boolean(payload.stages.runtimeVerified),
                        deployed: Boolean(payload.stages.deployed),
                      }
                    : undefined,
              });
            } else if (eventName === 'status') {
              if (payload.warning) {
                setStreamWarning(payload.warning);
              }
              if (typeof payload.stage === 'string' && payload.stage) {
                const stageMap: Record<string, AgentTaskState> = {
                  thinking: 'planning',
                  inspecting: 'planning',
                  planning: 'planning',
                  coding: 'executing',
                  executing: 'executing',
                  verifying: 'verifying',
                  repairing: 'repairing',
                  completed: 'completed',
                  failed: 'failed',
                  cancelled: 'cancelled',
                };
                const mappedStage = stageMap[payload.stage.toLowerCase()];
                if (mappedStage) {
                  setStreamingTaskState(mappedStage);
                }
              }
              if (typeof payload.target === 'string' && payload.target.trim()) {
                setStreamingStageTarget(payload.target.trim());
              }
            } else if (eventName === 'permission_request' && payload.approvalId) {
              const reqEv = payload as PermissionRequestEvent;
              setPendingApprovals((prev) => {
                if (prev.some((p) => p.approvalId === reqEv.approvalId)) return prev;
                const next = [...prev, reqEv];
                pendingApprovalCountRef.current = next.length;
                pendingCountsRef.current.approvals = next.length;
                return next;
              });
              pendingApprovalCountRef.current = Math.max(1, pendingApprovalCountRef.current);
              pendingCountsRef.current.approvals = Math.max(1, pendingCountsRef.current.approvals);
              if (idleTimeoutId !== null) {
                window.clearTimeout(idleTimeoutId);
                idleTimeoutId = null;
              }
            } else if (eventName === 'permission_resolved' && payload.approvalId) {
              const resolvedId = String(payload.approvalId);
              setPendingApprovals((prev) => {
                const next = prev.filter((p) => p.approvalId !== resolvedId);
                pendingApprovalCountRef.current = next.length;
                pendingCountsRef.current.approvals = next.length;
                return next;
              });
              setResolvingApprovalIds((prev) => {
                if (!(resolvedId in prev)) return prev;
                const next = { ...prev };
                delete next[resolvedId];
                return next;
              });
              resetIdleTimeout();
            } else if (eventName === 'plan_approval_required' && payload.requestId) {
              const reqEv = payload as PlanApprovalRequestEvent;
              setPendingPlanApprovals((prev) => {
                if (prev.some((p) => p.requestId === reqEv.requestId)) return prev;
                const next = [...prev, reqEv];
                pendingCountsRef.current.planApprovals = next.length;
                return next;
              });
              pendingCountsRef.current.planApprovals = Math.max(1, pendingCountsRef.current.planApprovals);
              if (idleTimeoutId !== null) {
                window.clearTimeout(idleTimeoutId);
                idleTimeoutId = null;
              }
            } else if (eventName === 'plan_approval_resolved' && payload.requestId) {
              const resolvedId = String(payload.requestId);
              setPendingPlanApprovals((prev) => {
                const next = prev.filter((p) => p.requestId !== resolvedId);
                pendingCountsRef.current.planApprovals = next.length;
                return next;
              });
              setResolvingInteractionIds((prev) => {
                if (!(resolvedId in prev)) return prev;
                const next = { ...prev };
                delete next[resolvedId];
                return next;
              });
              resetIdleTimeout();
            } else if (eventName === 'user_question_required' && payload.questionId) {
              const qEv = payload as UserQuestionRequestEvent;
              setPendingQuestions((prev) => {
                if (prev.some((p) => p.questionId === qEv.questionId)) return prev;
                const next = [...prev, qEv];
                pendingCountsRef.current.questions = next.length;
                return next;
              });
              pendingCountsRef.current.questions = Math.max(1, pendingCountsRef.current.questions);
              if (idleTimeoutId !== null) {
                window.clearTimeout(idleTimeoutId);
                idleTimeoutId = null;
              }
            } else if (eventName === 'user_question_resolved' && payload.questionId) {
              const resolvedId = String(payload.questionId);
              setPendingQuestions((prev) => {
                const next = prev.filter((p) => p.questionId !== resolvedId);
                pendingCountsRef.current.questions = next.length;
                return next;
              });
              setResolvingInteractionIds((prev) => {
                if (!(resolvedId in prev)) return prev;
                const next = { ...prev };
                delete next[resolvedId];
                return next;
              });
              resetIdleTimeout();
            } else if (eventName === 'checkpoint_extension_required' && payload.checkpointId) {
              const cpEv = payload as CheckpointExtensionRequestEvent;
              setPendingCheckpointExtensions((prev) => {
                if (prev.some((p) => p.checkpointId === cpEv.checkpointId)) return prev;
                const next = [...prev, cpEv];
                pendingCountsRef.current.checkpoints = next.length;
                return next;
              });
              pendingCountsRef.current.checkpoints = Math.max(1, pendingCountsRef.current.checkpoints);
              if (idleTimeoutId !== null) {
                window.clearTimeout(idleTimeoutId);
                idleTimeoutId = null;
              }
            } else if (eventName === 'checkpoint_extension_resolved' && payload.checkpointId) {
              const resolvedId = String(payload.checkpointId);
              setPendingCheckpointExtensions((prev) => {
                const next = prev.filter((p) => p.checkpointId !== resolvedId);
                pendingCountsRef.current.checkpoints = next.length;
                return next;
              });
              setResolvingInteractionIds((prev) => {
                if (!(resolvedId in prev)) return prev;
                const next = { ...prev };
                delete next[resolvedId];
                return next;
              });
              resetIdleTimeout();
            } else if (eventName === 'requirement_checklist') {
              if (Array.isArray(payload.items)) {
                setRequirementChecklist(payload.items as RequirementChecklistItem[]);
              }
              if (payload.compliance && typeof payload.compliance === 'object') {
                setChecklistCompliance(payload.compliance as ChecklistComplianceReport);
              }
            } else if (eventName === 'todo_update') {
              const rawItems = Array.isArray(payload.items)
                ? payload.items
                : Array.isArray(payload.todos)
                  ? payload.todos
                  : [];
              setActiveTodos(rawItems as TodoItemRecord[]);
            } else if (eventName === 'subagent_event' && payload.subagentId) {
              const subEv = payload as SubagentEventPayload;
              setSubagentEvents((prev) => {
                const idx = prev.findIndex((x) => x.subagentId === subEv.subagentId);
                if (idx >= 0) {
                  const next = [...prev];
                  next[idx] = { ...next[idx], ...subEv };
                  return next;
                }
                return [...prev, subEv].slice(-12);
              });
            } else if (eventName === 'hook_event' && payload.hookId) {
              const hkEv = payload as HookEventPayload;
              setHookEvents((prev) => [...prev, hkEv].slice(-20));
            } else if (eventName === 'instructions_loaded') {
              const rawList = Array.isArray(payload.sources)
                ? payload.sources
                : Array.isArray(payload.files)
                  ? payload.files
                  : [];
              setLoadedInstructions(rawList.map(String).filter(Boolean));
            } else if (eventName === 'error' && payload.message) {
              streamCoalescer.flushNow();
              hadFatalError = true;
              setStreamError(payload.message);
              onFatalStreamError?.();
            } else if (eventName === 'done') {
              streamCoalescer.flushNow();
              if (payload.filesMutated) {
                pendingFilesMutated = true;
              }
              const nextCanContinue = Boolean(payload.canContinue);
              setCanContinueTurn(nextCanContinue);
              setResumableCheckpointId(
                payload.checkpointId && nextCanContinue ? String(payload.checkpointId) : null
              );
              if (payload.instantCommand) {
                instantReplyBox.value = {
                  id: String(payload.messageId || `inst_${Date.now()}`),
                  text: String(payload.text || ''),
                  clearLocal: Boolean(payload.clearLocal),
                };
              }
            }
          } catch {
            // Ignore incomplete SSE chunks
          }
        };

        try {
          while (true) {
            const { value, done } = await reader.read();
            let lines: string[];
            if (done) {
              streamDone = true;
              buffer += decoder.decode();
              if (!buffer.trim()) break;
              lines = buffer.split('\n');
              buffer = '';
            } else {
              resetIdleTimeout();
              buffer += decoder.decode(value, { stream: true });
              lines = buffer.split('\n');
              buffer = lines.pop() ?? '';
            }

            for (const rawLine of lines) {
              const line = rawLine.trimEnd();
              if (line === '') {
                if (dataLines.length > 0) {
                  dispatchSsePayload(currentEvent, dataLines.join('\n'));
                  dataLines = [];
                }
                currentEvent = '';
              } else if (line.startsWith('event:')) {
                currentEvent = line.slice(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.push(line.slice(5).trimStart());
              }
            }
            if (done) {
              if (dataLines.length > 0) {
                dispatchSsePayload(currentEvent, dataLines.join('\n'));
                dataLines = [];
              }
              break;
            }
          }
        } finally {
          if (!streamDone) {
            await reader.cancel().catch(() => {});
          }
          reader.releaseLock();
        }
      } catch (err) {
        if (!isMountedRef.current || activeStreamIdRef.current !== myStreamId) return;
        if (timedOut) {
          hadFatalError = true;
          setStreamError(
            locale === 'id'
              ? 'Tidak ada respons dari model AI selama 210 detik. Coba lagi atau ganti model.'
              : 'No response from AI model for 210 seconds. Try again or switch models.'
          );
          onFatalStreamError?.();
        } else if (userStoppedRef.current || (err instanceof DOMException && err.name === 'AbortError')) {
          // User explicitly clicked Stop
        } else {
          hadFatalError = true;
          setStreamError(
            err instanceof Error
              ? err.message
              : locale === 'id'
                ? 'Koneksi terputus saat streaming.'
                : 'Connection dropped while streaming.'
          );
          onFatalStreamError?.();
        }
      } finally {
        streamCoalescer.cancel();
        if (idleTimeoutId !== null) window.clearTimeout(idleTimeoutId);
        if (chatAbortRef.current === abortController) {
          chatAbortRef.current = null;
        }
        if (isMountedRef.current && activeStreamIdRef.current === myStreamId) {
          clearDebounceTimers();
          if (instantReplyBox.value) {
            const reply = instantReplyBox.value;
            const syntheticMsg = {
              id: reply.id,
              projectId,
              role: 'assistant' as const,
              content: reply.text,
              mode,
              toolEvents: [],
              tokensIn: 0,
              tokensOut: 0,
              estimatedCostUsd: 0,
              createdAt: new Date().toISOString(),
            };
            setData((prev) =>
              prev
                ? {
                    ...prev,
                    messages: reply.clearLocal
                      ? reply.text.trim()
                        ? [syntheticMsg]
                        : []
                      : [...prev.messages, syntheticMsg],
                  }
                : prev
            );
          } else if (!usedBrowserDirectFallback) {
            await loadWorkspace();
            if (hadFatalError) {
              onFatalStreamError?.();
            }
            if (pendingFilesMutated) {
              refreshCommands();
            }
          }
          if (isMountedRef.current && activeStreamIdRef.current === myStreamId) {
            if (pendingFilesMutated) {
              void handleRefreshPreview();
            }
            setStreaming(false);
            setStreamingText('');
            setStreamingActions([]);
            setStreamingPlan(null);
            setStreamingUsage(null);
            setStreamingTaskState('idle');
            setStreamingStageTarget(null);
            pendingApprovalCountRef.current = 0;
            pendingCountsRef.current = { approvals: 0, planApprovals: 0, questions: 0, checkpoints: 0 };
            setPendingApprovals([]);
            setPendingPlanApprovals([]);
            setPendingQuestions([]);
            setPendingCheckpointExtensions([]);
            setResolvingApprovalIds({});
            setResolvingInteractionIds({});
          }
        }
      }
    },
    [
      models,
      selectedModelKey,
      projectId,
      mode,
      requirePlanApproval,
      skillModeOption,
      locale,
      t.sessionMissing,
      data?.messages,
      setData,
      isMountedRef,
      previewTokenIssuedAtRef,
      clearDebounceTimers,
      handleRefreshPreview,
      loadWorkspace,
      refreshCommands,
      onFatalStreamError,
      onDatabaseSynced,
    ]
  );

  const handleRespondApproval = useCallback(
    (approvalId: string, decision: 'allow' | 'deny') => {
      setResolvingApprovalIds((prev) => ({ ...prev, [approvalId]: true }));
      void api
        .respondChatApproval(projectId, approvalId, decision)
        .then(() => {
          if (!isMountedRef.current) return;
          setPendingApprovals((prev) => {
            const next = prev.filter((p) => p.approvalId !== approvalId);
            pendingApprovalCountRef.current = next.length;
            pendingCountsRef.current.approvals = next.length;
            return next;
          });
        })
        .catch((err) => {
          if (!isMountedRef.current) return;
          setStreamError(
            err instanceof Error
              ? err.message
              : locale === 'id'
                ? 'Gagal mengirim keputusan izin.'
                : 'Failed to submit permission decision.'
          );
        })
        .finally(() => {
          if (!isMountedRef.current) return;
          setResolvingApprovalIds((prev) => {
            if (!(approvalId in prev)) return prev;
            const next = { ...prev };
            delete next[approvalId];
            return next;
          });
        });
    },
    [projectId, isMountedRef, locale]
  );

  const handlePlanDecision = useCallback(
    (
      requestId: string,
      decision: 'approve' | 'revise' | 'reject',
      feedback?: string,
      editedSteps?: EditablePlanStep[]
    ) => {
      setResolvingInteractionIds((prev) => ({ ...prev, [requestId]: true }));
      void api
        .respondPlanDecision(projectId, { requestId, decision, feedback, editedSteps })
        .then(() => {
          if (!isMountedRef.current) return;
          setPendingPlanApprovals((prev) => {
            const next = prev.filter((p) => p.requestId !== requestId);
            pendingCountsRef.current.planApprovals = next.length;
            return next;
          });
        })
        .catch((err) => {
          if (!isMountedRef.current) return;
          setStreamError(
            err instanceof Error
              ? err.message
              : locale === 'id'
                ? 'Gagal mengirim keputusan rencana.'
                : 'Failed to submit plan decision.'
          );
        })
        .finally(() => {
          if (!isMountedRef.current) return;
          setResolvingInteractionIds((prev) => {
            if (!(requestId in prev)) return prev;
            const next = { ...prev };
            delete next[requestId];
            return next;
          });
        });
    },
    [projectId, isMountedRef, locale]
  );

  const handleAnswerQuestion = useCallback(
    (questionId: string, answer: string, selectedOption?: string) => {
      setResolvingInteractionIds((prev) => ({ ...prev, [questionId]: true }));
      void api
        .respondUserQuestion(projectId, { questionId, answer, selectedOption })
        .then(() => {
          if (!isMountedRef.current) return;
          setPendingQuestions((prev) => {
            const next = prev.filter((p) => p.questionId !== questionId);
            pendingCountsRef.current.questions = next.length;
            return next;
          });
        })
        .catch((err) => {
          if (!isMountedRef.current) return;
          setStreamError(
            err instanceof Error
              ? err.message
              : locale === 'id'
                ? 'Gagal mengirim jawaban.'
                : 'Failed to submit answer.'
          );
        })
        .finally(() => {
          if (!isMountedRef.current) return;
          setResolvingInteractionIds((prev) => {
            if (!(questionId in prev)) return prev;
            const next = { ...prev };
            delete next[questionId];
            return next;
          });
        });
    },
    [projectId, isMountedRef, locale]
  );

  const handleCheckpointDecision = useCallback(
    (checkpointId: string, decision: 'extend' | 'stop', extraSteps?: number) => {
      setResolvingInteractionIds((prev) => ({ ...prev, [checkpointId]: true }));
      void api
        .respondCheckpointDecision(projectId, { checkpointId, decision, extraSteps })
        .then(() => {
          if (!isMountedRef.current) return;
          setPendingCheckpointExtensions((prev) => {
            const next = prev.filter((p) => p.checkpointId !== checkpointId);
            pendingCountsRef.current.checkpoints = next.length;
            return next;
          });
        })
        .catch((err) => {
          if (!isMountedRef.current) return;
          setStreamError(
            err instanceof Error
              ? err.message
              : locale === 'id'
                ? 'Gagal mengirim keputusan checkpoint.'
                : 'Failed to submit checkpoint decision.'
          );
        })
        .finally(() => {
          if (!isMountedRef.current) return;
          setResolvingInteractionIds((prev) => {
            if (!(checkpointId in prev)) return prev;
            const next = { ...prev };
            delete next[checkpointId];
            return next;
          });
        });
    },
    [projectId, isMountedRef, locale]
  );

  const handleContinueFromCheckpoint = useCallback(() => {
    void handleSendPrompt(
      locale === 'id' ? 'lanjutkan' : 'continue',
      undefined,
      resumableCheckpointId
        ? { resumeCheckpointId: resumableCheckpointId, recoveryMode: true }
        : { recoveryMode: true }
    );
  }, [handleSendPrompt, locale, resumableCheckpointId]);

  const handleCompactContext = useCallback(async () => {
    if (compactingContext || streaming || !projectId) return;
    setCompactingContext(true);
    try {
      const res = await api.compactChatContext(projectId);
      if (!isMountedRef.current) return;
      if (res.compacted) {
        const activeM =
          models.find((m) => `${m.providerKeyId}::${m.id}` === selectedModelKey) ?? models[0] ?? null;
        const maxCtx = activeM && typeof activeM.maxContext === 'number' && activeM.maxContext > 0
          ? activeM.maxContext
          : null;
        setContextUsage({
          estimatedTokens: res.afterTokens,
          maxContext: maxCtx,
          percent: maxCtx ? Math.min(100, Math.round((res.afterTokens / maxCtx) * 100)) : null,
          compacted: true,
          savedTokens: Math.max(0, res.beforeTokens - res.afterTokens),
        });
        setStreamWarning(
          `${t.compactContextDone} (${res.beforeTokens.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US')} → ${res.afterTokens.toLocaleString(locale === 'id' ? 'id-ID' : 'en-US')} tok).`
        );
      } else {
        setStreamWarning(t.compactContextNoop);
      }
      await loadWorkspace();
    } catch (err) {
      if (!isMountedRef.current) return;
      setStreamError(
        err instanceof Error
          ? err.message
          : locale === 'id'
            ? 'Gagal meringkas konteks.'
            : 'Failed to compact context.'
      );
    } finally {
      if (isMountedRef.current) {
        setCompactingContext(false);
      }
    }
  }, [
    compactingContext,
    streaming,
    projectId,
    isMountedRef,
    models,
    selectedModelKey,
    locale,
    t.compactContextDone,
    t.compactContextNoop,
    loadWorkspace,
  ]);

  const handleStopStream = useCallback(() => {
    userStoppedRef.current = true;
    const hadActiveClientStream = Boolean(chatAbortRef.current);
    pendingApprovalCountRef.current = 0;
    pendingCountsRef.current = { approvals: 0, planApprovals: 0, questions: 0, checkpoints: 0 };
    setPendingApprovals([]);
    setPendingPlanApprovals([]);
    setPendingQuestions([]);
    setPendingCheckpointExtensions([]);
    setResolvingApprovalIds({});
    setResolvingInteractionIds({});
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    void api
      .stopChat(projectId)
      .catch(() => {})
      .finally(() => {
        if (!isMountedRef.current) return;
        if (!hadActiveClientStream) {
          void loadWorkspace();
          setStreaming(false);
        }
      });
  }, [projectId, isMountedRef, loadWorkspace]);

  // Recover pending interactive gates after reload/reconnect while an agent turn is still running
  useEffect(() => {
    if (streaming || !data?.agentActive) return;
    let cancelled = false;
    const syncInteractions = () => {
      void api
        .getPendingChatInteractions(projectId)
        .then((res) => {
          if (cancelled || !isMountedRef.current) return;
          const approvals = Array.isArray(res.approvals) ? res.approvals : [];
          const planApprovals = Array.isArray(res.planApprovals) ? res.planApprovals : [];
          const questions = Array.isArray(res.questions) ? res.questions : [];
          const checkpoints = Array.isArray(res.checkpointExtensions) ? res.checkpointExtensions : [];
          pendingApprovalCountRef.current = approvals.length;
          pendingCountsRef.current = {
            approvals: approvals.length,
            planApprovals: planApprovals.length,
            questions: questions.length,
            checkpoints: checkpoints.length,
          };
          setPendingApprovals(approvals);
          setPendingPlanApprovals(planApprovals);
          setPendingQuestions(questions);
          setPendingCheckpointExtensions(checkpoints);
        })
        .catch(() => {});
    };
    syncInteractions();
    const timer = window.setInterval(syncInteractions, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [data?.agentActive, streaming, projectId, isMountedRef]);

  // Auto-run prompt if navigated directly from Home prompt box
  useEffect(() => {
    if (!loading && data && initialPromptToRun && !autoRanRef.current) {
      autoRanRef.current = true;
      onConsumedInitialPrompt?.();
      void handleSendPrompt(initialPromptToRun.prompt, {
        base64: initialPromptToRun.imageBase64,
        mimeType: initialPromptToRun.imageMimeType,
      });
    }
  }, [loading, data, initialPromptToRun, onConsumedInitialPrompt, handleSendPrompt]);

  const showLiveGates = streaming || Boolean(data?.agentActive);

  return {
    chatInput,
    setChatInput,
    mode,
    setMode,
    requirePlanApproval,
    setRequirePlanApproval,
    streaming,
    streamingText,
    streamingActions,
    streamingPlan,
    fallbackNotice,
    streamWarning,
    streamError,
    setStreamError,
    lastPrompt,
    attachedImage,
    setAttachedImage,
    skillModeOption,
    setSkillModeOption,
    streamingSkillTrace,
    lastTurnSkillTrace,
    builtinOnlyTurnNotice,
    streamingTaskState,
    streamingStageTarget,
    lastVerificationGate,
    streamingUsage,
    contextUsage,
    compactingContext,
    handleCompactContext,
    pendingApprovals: showLiveGates ? pendingApprovals : [],
    pendingPlanApprovals: showLiveGates ? pendingPlanApprovals : [],
    pendingQuestions: showLiveGates ? pendingQuestions : [],
    pendingCheckpointExtensions: showLiveGates ? pendingCheckpointExtensions : [],
    resolvingApprovalIds,
    resolvingInteractionIds,
    requirementChecklist,
    checklistCompliance,
    activeTodos,
    subagentEvents,
    hookEvents,
    loadedInstructions,
    canContinueTurn,
    resumableCheckpointId,
    slashCommands,
    handleRespondApproval,
    handlePlanDecision,
    handleAnswerQuestion,
    handleCheckpointDecision,
    handleContinueFromCheckpoint,
    handleSendPrompt,
    handleStopStream,
  };
}
