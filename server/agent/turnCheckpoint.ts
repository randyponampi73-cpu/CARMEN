import crypto from 'node:crypto';
import type { ToolActionEvent } from '../../src/types';
import { asyncDb } from '../db';
import type { AdapterMessage } from '../providers/types';

export type TurnCheckpointStatus =
  | 'active'
  | 'paused'
  | 'interrupted'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface SerializedLoopDetectionState {
  failedCallCounts: Record<string, number>;
  repeatedReadCounts: Record<string, number>;
  recentToolActionWindow: string[];
  attemptedRepairSignatures: string[];
  failedVerificationCycles: number;
  permissionDenialCounts: Record<string, number>;
  policyDenialPatternCounts?: Record<string, number>;
  consecutiveInspectionCalls: number;
}

export interface TurnCheckpointRecord {
  id: string;
  projectId: string;
  userId: string;
  sessionId: string;
  status: TurnCheckpointStatus;
  prompt: string;
  mode: 'build' | 'discuss';
  stepCount: number;
  maxSteps: number;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  loopMessages: AdapterMessage[];
  loopState: SerializedLoopDetectionState;
  checklist: unknown[];
  todos: unknown[];
  toolEvents: ToolActionEvent[];
  stopReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TurnCheckpointSummary {
  id: string;
  projectId: string;
  sessionId: string;
  status: TurnCheckpointStatus;
  promptPreview: string;
  mode: 'build' | 'discuss';
  stepCount: number;
  maxSteps: number;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  stopReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export function createEmptyLoopDetectionState(): SerializedLoopDetectionState {
  return {
    failedCallCounts: {},
    repeatedReadCounts: {},
    recentToolActionWindow: [],
    attemptedRepairSignatures: [],
    failedVerificationCycles: 0,
    permissionDenialCounts: {},
    consecutiveInspectionCalls: 0,
  };
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw !== 'string') return raw as T;
  if (!raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

const MAX_CHECKPOINT_MESSAGES_JSON_CHARS = 300_000;

function trimLoopMessagesForCheckpoint(messages: AdapterMessage[]): AdapterMessage[] {
  const serialized = JSON.stringify(messages);
  if (serialized.length <= MAX_CHECKPOINT_MESSAGES_JSON_CHARS) {
    return messages;
  }
  if (messages.length <= 2) {
    return messages.map((m) => ({
      ...m,
      content: typeof m.content === 'string' && m.content.length > 32_000
        ? `${m.content.slice(0, 32_000)}\n[...dipotong pada checkpoint...]`
        : m.content,
    }));
  }
  const head = messages.slice(0, 1);
  const tail: AdapterMessage[] = [];
  let runningChars = JSON.stringify(head).length;
  for (let i = messages.length - 1; i >= 1; i -= 1) {
    const candidate = messages[i];
    const size = JSON.stringify(candidate).length;
    if (runningChars + size > MAX_CHECKPOINT_MESSAGES_JSON_CHARS - 2000 && tail.length > 0) {
      break;
    }
    tail.unshift(candidate);
    runningChars += size;
  }
  return [
    ...head,
    {
      role: 'user',
      content: `[Ringkasan checkpoint: ${messages.length - 1 - tail.length} pesan tengah dipadatkan agar ukuran checkpoint tetap terbatas.]`,
    },
    ...tail,
  ];
}

export async function saveTurnCheckpointAsync(params: {
  id?: string;
  projectId: string;
  userId: string;
  sessionId: string;
  status: TurnCheckpointStatus;
  prompt: string;
  mode: 'build' | 'discuss';
  stepCount: number;
  maxSteps: number;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  loopMessages: AdapterMessage[];
  loopState: SerializedLoopDetectionState;
  checklist?: unknown[];
  todos?: unknown[];
  toolEvents?: ToolActionEvent[];
  stopReason?: string | null;
}): Promise<string> {
  const id = params.id?.trim() || `chk_${crypto.randomUUID().slice(0, 12)}`;
  const trimmedMessages = trimLoopMessagesForCheckpoint(params.loopMessages);
  const nowIso = new Date().toISOString();
  const safeCost = Number.isFinite(params.estimatedCostUsd) ? Math.max(0, params.estimatedCostUsd) : 0;

  await asyncDb.run(
    `INSERT INTO agent_turn_checkpoints (
      id, project_id, user_id, session_id, status, prompt, mode,
      step_count, max_steps, tokens_in, tokens_out, estimated_cost_usd,
      loop_messages_json, loop_state_json, checklist_json, todo_json, tool_events_json,
      stop_reason, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      status = EXCLUDED.status,
      step_count = EXCLUDED.step_count,
      max_steps = EXCLUDED.max_steps,
      tokens_in = EXCLUDED.tokens_in,
      tokens_out = EXCLUDED.tokens_out,
      estimated_cost_usd = EXCLUDED.estimated_cost_usd,
      loop_messages_json = EXCLUDED.loop_messages_json,
      loop_state_json = EXCLUDED.loop_state_json,
      checklist_json = EXCLUDED.checklist_json,
      todo_json = EXCLUDED.todo_json,
      tool_events_json = EXCLUDED.tool_events_json,
      stop_reason = EXCLUDED.stop_reason,
      updated_at = EXCLUDED.updated_at`,
    id,
    params.projectId,
    params.userId,
    params.sessionId,
    params.status,
    params.prompt.slice(0, 20_000),
    params.mode,
    Math.max(0, Math.floor(params.stepCount)),
    Number.isFinite(params.maxSteps) ? Math.max(1, Math.floor(params.maxSteps)) : 500,
    Math.max(0, Math.floor(params.tokensIn)),
    Math.max(0, Math.floor(params.tokensOut)),
    safeCost,
    JSON.stringify(trimmedMessages),
    JSON.stringify(params.loopState),
    JSON.stringify(params.checklist ?? []),
    JSON.stringify(params.todos ?? []),
    JSON.stringify((params.toolEvents ?? []).slice(-120)),
    params.stopReason ?? null,
    nowIso,
    nowIso
  );

  return id;
}

interface RawCheckpointRow {
  id: string;
  project_id: string;
  user_id: string;
  session_id: string;
  status: string;
  prompt: string;
  mode: string;
  step_count: number;
  max_steps: number;
  tokens_in: number;
  tokens_out: number;
  estimated_cost_usd: number;
  loop_messages_json: string;
  loop_state_json: string;
  checklist_json: string;
  todo_json: string;
  tool_events_json: string;
  stop_reason: string | null;
  created_at: string | Date;
  updated_at: string | Date;
}

function normalizeIso(v: string | Date | undefined): string {
  if (!v) return new Date().toISOString();
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

function rowToCheckpoint(row: RawCheckpointRow): TurnCheckpointRecord {
  const rawLoopState = safeParseJson<Partial<SerializedLoopDetectionState>>(row.loop_state_json, {});
  return {
    id: row.id,
    projectId: row.project_id,
    userId: row.user_id,
    sessionId: row.session_id,
    status: (row.status as TurnCheckpointStatus) || 'interrupted',
    prompt: row.prompt,
    mode: row.mode === 'discuss' ? 'discuss' : 'build',
    stepCount: Number(row.step_count || 0),
    maxSteps: Number(row.max_steps || 100),
    tokensIn: Number(row.tokens_in || 0),
    tokensOut: Number(row.tokens_out || 0),
    estimatedCostUsd: Number(row.estimated_cost_usd || 0),
    loopMessages: safeParseJson<AdapterMessage[]>(row.loop_messages_json, []),
    loopState: {
      failedCallCounts:
        rawLoopState.failedCallCounts && typeof rawLoopState.failedCallCounts === 'object'
          ? rawLoopState.failedCallCounts
          : {},
      repeatedReadCounts:
        rawLoopState.repeatedReadCounts && typeof rawLoopState.repeatedReadCounts === 'object'
          ? rawLoopState.repeatedReadCounts
          : {},
      recentToolActionWindow: Array.isArray(rawLoopState.recentToolActionWindow)
        ? rawLoopState.recentToolActionWindow.map(String)
        : [],
      attemptedRepairSignatures: Array.isArray(rawLoopState.attemptedRepairSignatures)
        ? rawLoopState.attemptedRepairSignatures.map(String)
        : [],
      failedVerificationCycles: Number(rawLoopState.failedVerificationCycles || 0),
      permissionDenialCounts:
        rawLoopState.permissionDenialCounts && typeof rawLoopState.permissionDenialCounts === 'object'
          ? rawLoopState.permissionDenialCounts
          : {},
      consecutiveInspectionCalls: Number(rawLoopState.consecutiveInspectionCalls || 0),
    },
    checklist: safeParseJson<unknown[]>(row.checklist_json, []),
    todos: safeParseJson<unknown[]>(row.todo_json, []),
    toolEvents: safeParseJson<ToolActionEvent[]>(row.tool_events_json, []),
    stopReason: row.stop_reason ?? null,
    createdAt: normalizeIso(row.created_at),
    updatedAt: normalizeIso(row.updated_at),
  };
}

export async function getTurnCheckpointAsync(
  projectId: string,
  checkpointId: string,
  userId?: string
): Promise<TurnCheckpointRecord | null> {
  const row = userId
    ? await asyncDb.get<RawCheckpointRow>(
        `SELECT * FROM agent_turn_checkpoints WHERE id = ? AND project_id = ? AND user_id = ?`,
        checkpointId,
        projectId,
        userId
      )
    : await asyncDb.get<RawCheckpointRow>(
        `SELECT * FROM agent_turn_checkpoints WHERE id = ? AND project_id = ?`,
        checkpointId,
        projectId
      );
  if (!row) return null;
  return rowToCheckpoint(row);
}

export async function listResumableTurnCheckpointsAsync(
  projectId: string,
  userId: string,
  limit = 10
): Promise<TurnCheckpointSummary[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const rows = await asyncDb.all<RawCheckpointRow>(
    `SELECT id, project_id, user_id, session_id, status, prompt, mode,
            step_count, max_steps, tokens_in, tokens_out, estimated_cost_usd,
            '[]' AS loop_messages_json, '{}' AS loop_state_json,
            '[]' AS checklist_json, '[]' AS todo_json, '[]' AS tool_events_json,
            stop_reason, created_at, updated_at
       FROM agent_turn_checkpoints
      WHERE project_id = ? AND user_id = ?
        AND (status IN ('paused', 'interrupted', 'active') OR (status = 'failed' AND step_count > 0))
      ORDER BY updated_at DESC
      LIMIT ?`,
    projectId,
    userId,
    safeLimit
  );
  return rows.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    sessionId: row.session_id,
    status: (row.status as TurnCheckpointStatus) || 'interrupted',
    promptPreview: String(row.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 140),
    mode: row.mode === 'discuss' ? 'discuss' : 'build',
    stepCount: Number(row.step_count || 0),
    maxSteps: Number(row.max_steps || 100),
    tokensIn: Number(row.tokens_in || 0),
    tokensOut: Number(row.tokens_out || 0),
    estimatedCostUsd: Number(row.estimated_cost_usd || 0),
    stopReason: row.stop_reason ?? null,
    createdAt: normalizeIso(row.created_at),
    updatedAt: normalizeIso(row.updated_at),
  }));
}

export async function markTurnCheckpointCompletedAsync(
  checkpointId: string,
  status: 'completed' | 'failed' | 'cancelled' | 'paused' = 'completed',
  stopReason: string | null = null
): Promise<void> {
  await asyncDb.run(
    `UPDATE agent_turn_checkpoints SET status = ?, stop_reason = ?, updated_at = ? WHERE id = ?`,
    status,
    stopReason,
    new Date().toISOString(),
    checkpointId
  );
}

/**
 * On server startup, transition any stale 'active' checkpoints left behind by a prior crash/restart
 * into 'interrupted' so users can explicitly resume them with preserved loop-detection state.
 */
export async function markInterruptedCheckpointsOnStartupAsync(): Promise<number> {
  try {
    const res = await asyncDb.run(
      `UPDATE agent_turn_checkpoints
          SET status = 'interrupted', stop_reason = COALESCE(stop_reason, 'server_restart'), updated_at = ?
        WHERE status = 'active'`,
      new Date().toISOString()
    );
    return Number((res as { changes?: number; rowCount?: number })?.changes ?? (res as { rowCount?: number })?.rowCount ?? 0);
  } catch {
    return 0;
  }
}
