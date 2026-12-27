import crypto from 'node:crypto';

export type PlanDecision = 'approve' | 'revise' | 'reject' | 'timeout' | 'cancelled';
export type CheckpointExtensionDecision = 'extend' | 'stop' | 'timeout' | 'cancelled';

export interface EditablePlanStep {
  id: string;
  title: string;
  phase?: 'inspect' | 'design' | 'implement' | 'verify' | 'repair';
}

export interface PlanApprovalRequestEvent {
  requestId: string;
  projectId: string;
  sessionId?: string;
  objective: string;
  intent: string;
  complexity: string;
  steps: Array<{
    id: string;
    phase: string;
    title: string;
    status: string;
  }>;
  requirements: string[];
  createdAt: string;
}

export interface PlanApprovalResult {
  decision: PlanDecision;
  requestId: string;
  feedback?: string;
  editedSteps?: EditablePlanStep[];
}

export interface UserQuestionRequestEvent {
  questionId: string;
  projectId: string;
  sessionId?: string;
  question: string;
  options?: string[];
  context?: string;
  createdAt: string;
}

export interface UserQuestionResult {
  status: 'answered' | 'timeout' | 'cancelled';
  questionId: string;
  answer?: string;
  selectedOption?: string;
}

export interface CheckpointExtensionRequestEvent {
  checkpointId: string;
  projectId: string;
  sessionId?: string;
  stepCount: number;
  maxSteps: number;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  reason: string;
  suggestedExtraSteps: number;
  createdAt: string;
}

export interface CheckpointExtensionResult {
  decision: CheckpointExtensionDecision;
  checkpointId: string;
  extraSteps: number;
}

interface PendingEntry<TEvent, TResult> {
  id: string;
  projectId: string;
  userId: string;
  event: TEvent;
  resolve: (result: TResult) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  onAbort?: () => void;
  settled: boolean;
}

const pendingPlanApprovals = new Map<string, PendingEntry<PlanApprovalRequestEvent, PlanApprovalResult>>();
const pendingUserQuestions = new Map<string, PendingEntry<UserQuestionRequestEvent, UserQuestionResult>>();
const pendingCheckpointExtensions = new Map<
  string,
  PendingEntry<CheckpointExtensionRequestEvent, CheckpointExtensionResult>
>();

function resolveInteractionTimeoutMs(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return Math.max(50, Math.min(30 * 60_000, Math.floor(override)));
  }
  const envMs = Number(process.env.CARMEN_PERMISSION_APPROVAL_TIMEOUT_MS);
  if (Number.isFinite(envMs) && envMs > 0) {
    return Math.max(50, Math.min(30 * 60_000, Math.floor(envMs)));
  }
  return 300_000;
}

function finalizeEntry<TEvent, TResult>(
  map: Map<string, PendingEntry<TEvent, TResult>>,
  entry: PendingEntry<TEvent, TResult>,
  result: TResult
): void {
  if (entry.settled) return;
  entry.settled = true;
  map.delete(entry.id);
  clearTimeout(entry.timer);
  if (entry.signal && entry.onAbort) {
    entry.signal.removeEventListener('abort', entry.onAbort);
  }
  entry.resolve(result);
}

export function requestPlanApproval(params: {
  projectId: string;
  userId: string;
  sessionId?: string;
  objective: string;
  intent: string;
  complexity: string;
  steps: Array<{ id: string; phase: string; title: string; status: string }>;
  requirements: string[];
  signal?: AbortSignal;
  timeoutMs?: number;
  onCreated?: (event: PlanApprovalRequestEvent) => void;
}): Promise<PlanApprovalResult> {
  const requestId = `pln_${crypto.randomUUID().slice(0, 12)}`;
  if (params.signal?.aborted) {
    return Promise.resolve({ decision: 'cancelled', requestId });
  }
  const event: PlanApprovalRequestEvent = {
    requestId,
    projectId: params.projectId,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    objective: params.objective,
    intent: params.intent,
    complexity: params.complexity,
    steps: params.steps,
    requirements: params.requirements,
    createdAt: new Date().toISOString(),
  };

  return new Promise<PlanApprovalResult>((resolve) => {
    const timer = setTimeout(() => {
      finalizeEntry(pendingPlanApprovals, entry, { decision: 'timeout', requestId });
    }, resolveInteractionTimeoutMs(params.timeoutMs));

    const entry: PendingEntry<PlanApprovalRequestEvent, PlanApprovalResult> = {
      id: requestId,
      projectId: params.projectId,
      userId: params.userId,
      event,
      resolve,
      timer,
      signal: params.signal,
      settled: false,
    };

    if (params.signal) {
      entry.onAbort = () => finalizeEntry(pendingPlanApprovals, entry, { decision: 'cancelled', requestId });
      params.signal.addEventListener('abort', entry.onAbort, { once: true });
    }

    pendingPlanApprovals.set(requestId, entry);
    params.onCreated?.(event);
  });
}

export function resolvePlanApproval(params: {
  requestId: string;
  projectId: string;
  userId: string;
  decision: 'approve' | 'revise' | 'reject';
  feedback?: string;
  editedSteps?: EditablePlanStep[];
}): { ok: boolean; error?: string; code?: string } {
  const entry = pendingPlanApprovals.get(params.requestId);
  if (!entry) {
    return {
      ok: false,
      code: 'PLAN_REQUEST_NOT_FOUND',
      error: 'Permintaan persetujuan rencana tidak ditemukan, sudah dijawab, atau kedaluwarsa.',
    };
  }
  if (entry.projectId !== params.projectId || entry.userId !== params.userId) {
    return {
      ok: false,
      code: 'PLAN_REQUEST_FORBIDDEN',
      error: 'Akses ditolak untuk permintaan persetujuan rencana ini.',
    };
  }
  finalizeEntry(pendingPlanApprovals, entry, {
    decision: params.decision,
    requestId: params.requestId,
    ...(typeof params.feedback === 'string' && params.feedback.trim()
      ? { feedback: params.feedback.trim().slice(0, 4000) }
      : {}),
    ...(Array.isArray(params.editedSteps) && params.editedSteps.length > 0
      ? { editedSteps: params.editedSteps.slice(0, 25) }
      : {}),
  });
  return { ok: true };
}

export function requestUserQuestion(params: {
  projectId: string;
  userId: string;
  sessionId?: string;
  question: string;
  options?: string[];
  context?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onCreated?: (event: UserQuestionRequestEvent) => void;
}): Promise<UserQuestionResult> {
  const questionId = `ask_${crypto.randomUUID().slice(0, 12)}`;
  if (params.signal?.aborted) {
    return Promise.resolve({ status: 'cancelled', questionId });
  }
  const event: UserQuestionRequestEvent = {
    questionId,
    projectId: params.projectId,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    question: params.question.trim().slice(0, 2000),
    ...(Array.isArray(params.options) && params.options.length > 0
      ? { options: params.options.map((o) => String(o).trim().slice(0, 200)).filter(Boolean).slice(0, 8) }
      : {}),
    ...(typeof params.context === 'string' && params.context.trim()
      ? { context: params.context.trim().slice(0, 2000) }
      : {}),
    createdAt: new Date().toISOString(),
  };

  return new Promise<UserQuestionResult>((resolve) => {
    const timer = setTimeout(() => {
      finalizeEntry(pendingUserQuestions, entry, { status: 'timeout', questionId });
    }, resolveInteractionTimeoutMs(params.timeoutMs));

    const entry: PendingEntry<UserQuestionRequestEvent, UserQuestionResult> = {
      id: questionId,
      projectId: params.projectId,
      userId: params.userId,
      event,
      resolve,
      timer,
      signal: params.signal,
      settled: false,
    };

    if (params.signal) {
      entry.onAbort = () => finalizeEntry(pendingUserQuestions, entry, { status: 'cancelled', questionId });
      params.signal.addEventListener('abort', entry.onAbort, { once: true });
    }

    pendingUserQuestions.set(questionId, entry);
    params.onCreated?.(event);
  });
}

export function resolveUserQuestion(params: {
  questionId: string;
  projectId: string;
  userId: string;
  answer: string;
  selectedOption?: string;
}): { ok: boolean; error?: string; code?: string } {
  const entry = pendingUserQuestions.get(params.questionId);
  if (!entry) {
    return {
      ok: false,
      code: 'QUESTION_NOT_FOUND',
      error: 'Pertanyaan agen tidak ditemukan, sudah dijawab, atau kedaluwarsa.',
    };
  }
  if (entry.projectId !== params.projectId || entry.userId !== params.userId) {
    return {
      ok: false,
      code: 'QUESTION_FORBIDDEN',
      error: 'Akses ditolak untuk pertanyaan agen ini.',
    };
  }
  finalizeEntry(pendingUserQuestions, entry, {
    status: 'answered',
    questionId: params.questionId,
    answer: params.answer.trim().slice(0, 8000),
    ...(typeof params.selectedOption === 'string' && params.selectedOption.trim()
      ? { selectedOption: params.selectedOption.trim().slice(0, 200) }
      : {}),
  });
  return { ok: true };
}

export function requestCheckpointExtension(params: {
  checkpointId: string;
  projectId: string;
  userId: string;
  sessionId?: string;
  stepCount: number;
  maxSteps: number;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  reason: string;
  suggestedExtraSteps?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  onCreated?: (event: CheckpointExtensionRequestEvent) => void;
}): Promise<CheckpointExtensionResult> {
  const checkpointId = params.checkpointId;
  if (params.signal?.aborted) {
    return Promise.resolve({ decision: 'cancelled', checkpointId, extraSteps: 0 });
  }
  const suggestedExtraSteps = Math.max(5, Math.min(100, Math.floor(params.suggestedExtraSteps ?? 30)));
  const event: CheckpointExtensionRequestEvent = {
    checkpointId,
    projectId: params.projectId,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    stepCount: params.stepCount,
    maxSteps: params.maxSteps,
    tokensIn: params.tokensIn,
    tokensOut: params.tokensOut,
    estimatedCostUsd: params.estimatedCostUsd,
    reason: params.reason.slice(0, 500),
    suggestedExtraSteps,
    createdAt: new Date().toISOString(),
  };

  return new Promise<CheckpointExtensionResult>((resolve) => {
    const timer = setTimeout(() => {
      finalizeEntry(pendingCheckpointExtensions, entry, {
        decision: 'timeout',
        checkpointId,
        extraSteps: 0,
      });
    }, resolveInteractionTimeoutMs(params.timeoutMs));

    const entry: PendingEntry<CheckpointExtensionRequestEvent, CheckpointExtensionResult> = {
      id: checkpointId,
      projectId: params.projectId,
      userId: params.userId,
      event,
      resolve,
      timer,
      signal: params.signal,
      settled: false,
    };

    if (params.signal) {
      entry.onAbort = () =>
        finalizeEntry(pendingCheckpointExtensions, entry, {
          decision: 'cancelled',
          checkpointId,
          extraSteps: 0,
        });
      params.signal.addEventListener('abort', entry.onAbort, { once: true });
    }

    pendingCheckpointExtensions.set(checkpointId, entry);
    params.onCreated?.(event);
  });
}

export function resolveCheckpointExtension(params: {
  checkpointId: string;
  projectId: string;
  userId: string;
  decision: 'extend' | 'stop';
  extraSteps?: number;
}): { ok: boolean; error?: string; code?: string; extraSteps?: number } {
  const entry = pendingCheckpointExtensions.get(params.checkpointId);
  if (!entry) {
    return {
      ok: false,
      code: 'CHECKPOINT_REQUEST_NOT_FOUND',
      error: 'Permintaan perpanjangan checkpoint tidak ditemukan, sudah dijawab, atau kedaluwarsa.',
    };
  }
  if (entry.projectId !== params.projectId || entry.userId !== params.userId) {
    return {
      ok: false,
      code: 'CHECKPOINT_REQUEST_FORBIDDEN',
      error: 'Akses ditolak untuk permintaan checkpoint ini.',
    };
  }
  const extraSteps =
    params.decision === 'extend'
      ? Math.max(5, Math.min(100, Math.floor(params.extraSteps ?? entry.event.suggestedExtraSteps)))
      : 0;
  finalizeEntry(pendingCheckpointExtensions, entry, {
    decision: params.decision,
    checkpointId: params.checkpointId,
    extraSteps,
  });
  return { ok: true, extraSteps };
}

export function listPendingInteractionsForProject(projectId: string, userId: string): {
  planApprovals: PlanApprovalRequestEvent[];
  questions: UserQuestionRequestEvent[];
  checkpointExtensions: CheckpointExtensionRequestEvent[];
} {
  const planApprovals: PlanApprovalRequestEvent[] = [];
  for (const e of pendingPlanApprovals.values()) {
    if (!e.settled && e.projectId === projectId && e.userId === userId) planApprovals.push(e.event);
  }
  const questions: UserQuestionRequestEvent[] = [];
  for (const e of pendingUserQuestions.values()) {
    if (!e.settled && e.projectId === projectId && e.userId === userId) questions.push(e.event);
  }
  const checkpointExtensions: CheckpointExtensionRequestEvent[] = [];
  for (const e of pendingCheckpointExtensions.values()) {
    if (!e.settled && e.projectId === projectId && e.userId === userId) checkpointExtensions.push(e.event);
  }
  return { planApprovals, questions, checkpointExtensions };
}

export function cancelPendingInteractionsForProject(projectId: string): number {
  let count = 0;
  for (const entry of Array.from(pendingPlanApprovals.values())) {
    if (!entry.settled && entry.projectId === projectId) {
      finalizeEntry(pendingPlanApprovals, entry, { decision: 'cancelled', requestId: entry.id });
      count += 1;
    }
  }
  for (const entry of Array.from(pendingUserQuestions.values())) {
    if (!entry.settled && entry.projectId === projectId) {
      finalizeEntry(pendingUserQuestions, entry, { status: 'cancelled', questionId: entry.id });
      count += 1;
    }
  }
  for (const entry of Array.from(pendingCheckpointExtensions.values())) {
    if (!entry.settled && entry.projectId === projectId) {
      finalizeEntry(pendingCheckpointExtensions, entry, {
        decision: 'cancelled',
        checkpointId: entry.id,
        extraSteps: 0,
      });
      count += 1;
    }
  }
  return count;
}
