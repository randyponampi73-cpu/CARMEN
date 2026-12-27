import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderAdapter, ProviderAdapterConfig } from '../providers/types';
import { setupPostgresTestEnv } from '../testing/postgresTestEnv';

// Provision isolated PostgreSQL test DB BEFORE importing db/orchestrator modules
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-fase2-test-'));
const pgEnv = await setupPostgresTestEnv('fase2');
process.env.CARMEN_DATA_DIR = tempDir;

const { asyncDb, closeDatabaseAsync, initDatabaseAsync } = await import('../db');
await initDatabaseAsync();

const {
  requestPlanApproval,
  resolvePlanApproval,
  requestUserQuestion,
  resolveUserQuestion,
  requestCheckpointExtension,
  resolveCheckpointExtension,
  cancelPendingInteractionsForProject,
} = await import('./interactionGate');
const {
  saveTurnCheckpointAsync,
  getTurnCheckpointAsync,
  markInterruptedCheckpointsOnStartupAsync,
  createEmptyLoopDetectionState,
} = await import('./turnCheckpoint');
const {
  acquireSubagentFileLocks,
  releaseSubagentFileLocks,
  findConflictingSubagentFileLock,
  clearSubagentFileLocksForProject,
} = await import('./fileLockManager');
const {
  createSubagentWorktreeAsync,
  mergeSubagentWorktreeAsync,
  cleanupSubagentWorktreeAsync,
} = await import('../git/worktreeManager');
const { commitProjectChangesAsync } = await import('../git/gitService');
const { runSubagentTurn, runParallelSubagentsAsync } = await import('./subagentRunner');
const { buildCompactRepoMap } = await import('./architectureMap');
const { refreshProjectCodeIndexAsync } = await import('./codeMemory');
const { getLspDiagnosticsAsync, navigateLspSymbolAsync, clearAllLspCaches } = await import('./lspService');
const { compactLoopMessagesWithSummaryAsync } = await import('./contextCompaction');
const { executeTool } = await import('./toolExecutor');
const { closeAllBrowserSessionsAsync } = await import('../runtime/browserSessionManager');
const { stopAllBackgroundProcesses } = await import('../runtime/backgroundProcessManager');
const { loadProjectInstructionsHierarchyAsync } = await import('./projectInstructions');
const { validateHookRules, loadProjectHooksAsync, runLifecycleHooksAsync } = await import('./hooksEngine');
const { dispatchSlashCommandAsync, loadProjectSlashCommandsAsync } = await import('./slashCommands');
const { tryRepairToolArgumentsJson } = await import('./toolCallRepair');
const { parseStructuredActions } = await import('./parser');
const { ProviderHealthMonitor } = await import('./router');
const {
  buildInitialRequirementChecklist,
  verifyAndUpdateChecklistItem,
  evaluateChecklistCompliance,
} = await import('./requirementChecklist');
const { runAgentTurn } = await import('./orchestrator');
const { COPY, formatActionVerb } = await import('../../src/i18n');

const mockGeminiConfig: ProviderAdapterConfig = {
  providerKeyId: 'k_f2_gemini',
  provider: 'gemini',
  label: 'Test Gemini',
  apiKey: 'dummy',
  tierDeclared: 'free',
};

const mockOpenAiConfig: ProviderAdapterConfig = {
  providerKeyId: 'k_f2_openai',
  provider: 'openai',
  label: 'Test OpenAI',
  apiKey: 'dummy',
  tierDeclared: 'paid',
};

function makeMockAdapter(chatStream: ProviderAdapter['chatStream']): ProviderAdapter {
  return {
    id: 'gemini',
    async listModels() {
      return [];
    },
    async testConnection() {
      return { ok: true, message: 'ok' };
    },
    capabilities() {
      return {
        toolCalling: 'yes',
        vision: 'yes',
        thinking: 'unknown',
        streaming: true,
        structuredOutput: 'unknown',
        maxContext: 128_000,
        maxOutput: 8192,
      };
    },
    chatStream,
  };
}

async function seedProject(label: string, extra?: { maxTurnCostUsd?: number | null; maxTurnSteps?: number | null; rules?: string }) {
  const userId = `u_${crypto.randomBytes(6).toString('hex')}`;
  const projectId = `p_${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();

  await asyncDb.run(
    `INSERT INTO users (id, email, name, password_hash, locale, theme, created_at)
     VALUES (?, ?, 'Fase2 Tester', 'hash', 'id', 'dark', ?)`,
    userId,
    `${userId}@example.com`,
    now
  );

  await asyncDb.run(
    `INSERT INTO projects (id, user_id, name, type, stack, rules, apk_config_json, max_turn_cost_usd, max_turn_steps, created_at, updated_at)
     VALUES (?, ?, ?, 'web', 'React/TypeScript', ?, '{}', ?, ?, ?, ?)`,
    projectId,
    userId,
    label,
    extra?.rules ?? '',
    extra?.maxTurnCostUsd ?? null,
    extra?.maxTurnSteps ?? null,
    now,
    now
  );

  return { userId, projectId, now };
}

async function seedFile(projectId: string, filePath: string, content: string) {
  await asyncDb.run(
    `INSERT INTO project_files (id, project_id, path, content, hash, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    crypto.randomUUID(),
    projectId,
    filePath,
    content,
    crypto.createHash('sha1').update(content).digest('hex'),
    new Date().toISOString()
  );
}

test.after(async () => {
  stopAllBackgroundProcesses();
  await closeAllBrowserSessionsAsync().catch(() => {});
  clearAllLspCaches();
  await closeDatabaseAsync();
  await pgEnv.drop();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Pillar 1: Interactive Gates (Plan Approval, Ask User, Checkpoint Extension)
// ---------------------------------------------------------------------------
test('Pillar 1: interaction gates enforce owner isolation and resolve approve/revise/reject/answer/extend', async () => {
  const { userId, projectId } = await seedProject('Gates Test');

  const planPromise = requestPlanApproval({
    projectId,
    userId,
    objective: 'Build dashboard',
    intent: 'new_app',
    complexity: 'medium',
    steps: [{ id: 's1', phase: 'implement', title: 'Draft UI', status: 'pending' }],
    requirements: ['Dashboard page'],
    timeoutMs: 5000,
    onCreated: (ev) => {
      const forbidden = resolvePlanApproval({
        requestId: ev.requestId,
        projectId,
        userId: 'other_user',
        decision: 'approve',
      });
      assert.equal(forbidden.ok, false);
      assert.equal(forbidden.code, 'PLAN_REQUEST_FORBIDDEN');

      const ok = resolvePlanApproval({
        requestId: ev.requestId,
        projectId,
        userId,
        decision: 'revise',
        feedback: 'Add dark chart',
        editedSteps: [{ id: 's1', phase: 'implement', title: 'Build dark chart UI' }],
      });
      assert.equal(ok.ok, true);
    },
  });
  const planRes = await planPromise;
  assert.equal(planRes.decision, 'revise');
  assert.equal(planRes.feedback, 'Add dark chart');
  assert.equal(planRes.editedSteps?.[0]?.title, 'Build dark chart UI');

  const qPromise = requestUserQuestion({
    projectId,
    userId,
    question: 'Pick database engine',
    options: ['PostgreSQL', 'SQLite'],
    timeoutMs: 5000,
    onCreated: (ev) => {
      const ok = resolveUserQuestion({
        questionId: ev.questionId,
        projectId,
        userId,
        answer: 'PostgreSQL',
        selectedOption: 'PostgreSQL',
      });
      assert.equal(ok.ok, true);
    },
  });
  const qRes = await qPromise;
  assert.equal(qRes.status, 'answered');
  assert.equal(qRes.selectedOption, 'PostgreSQL');

  const cpPromise = requestCheckpointExtension({
    checkpointId: 'chk_test_ext',
    projectId,
    userId,
    stepCount: 20,
    maxSteps: 20,
    tokensIn: 1000,
    tokensOut: 500,
    estimatedCostUsd: 0.05,
    reason: 'step limit',
    suggestedExtraSteps: 30,
    timeoutMs: 5000,
    onCreated: (ev) => {
      const ok = resolveCheckpointExtension({
        checkpointId: ev.checkpointId,
        projectId,
        userId,
        decision: 'extend',
        extraSteps: 25,
      });
      assert.equal(ok.ok, true);
      assert.equal(ok.extraSteps, 25);
    },
  });
  const cpRes = await cpPromise;
  assert.equal(cpRes.decision, 'extend');
  assert.equal(cpRes.extraSteps, 25);

  cancelPendingInteractionsForProject(projectId);
});

test('Pillar 1: orchestrator honors requirePlanApproval reject and approve', async () => {
  const { userId, projectId } = await seedProject('Plan Gate Orch');
  await seedFile(projectId, 'index.html', '<html><body>hi</body></html>');

  let modelCalls = 0;
  const mockAdapter = makeMockAdapter(async function* () {
    modelCalls += 1;
    yield { type: 'text_delta', text: 'Plan approved and executed.' };
    yield { type: 'usage', tokensIn: 10, tokensOut: 5 };
  });

  // Reject -> 0 model calls
  await runAgentTurn({
    projectId,
    userId,
    prompt: 'Buat fitur auth lengkap',
    mode: 'build',
    requirePlanApproval: true,
    adapterConfig: mockGeminiConfig,
    modelId: 'gemini-2.5-flash',
    adapterOverride: mockAdapter,
    emit: (ev, payload) => {
      if (ev === 'plan_approval_required') {
        const req = payload as { requestId: string };
        resolvePlanApproval({ requestId: req.requestId, projectId, userId, decision: 'reject' });
      }
    },
  });
  assert.equal(modelCalls, 0);

  // Approve -> executes turn
  await runAgentTurn({
    projectId,
    userId,
    prompt: 'Buat fitur auth lengkap',
    mode: 'build',
    requirePlanApproval: true,
    adapterConfig: mockGeminiConfig,
    modelId: 'gemini-2.5-flash',
    adapterOverride: mockAdapter,
    emit: (ev, payload) => {
      if (ev === 'plan_approval_required') {
        const req = payload as { requestId: string };
        resolvePlanApproval({ requestId: req.requestId, projectId, userId, decision: 'approve' });
      }
    },
  });
  assert.equal(modelCalls, 1);
});

// ---------------------------------------------------------------------------
// Pillar 2: Isolated Subagents, File Locks & Git Worktrees
// ---------------------------------------------------------------------------
test('Pillar 2: fileLockManager prevents overlapping ownership and allows disjoint locks', () => {
  const pid = `lock_${crypto.randomBytes(4).toString('hex')}`;
  try {
    const a = acquireSubagentFileLocks(pid, 'sub_a', ['src/ui']);
    assert.equal(a.ok, true);
    const conflict = acquireSubagentFileLocks(pid, 'sub_b', ['src/ui/Button.tsx']);
    assert.equal(conflict.ok, false);
    assert.equal(conflict.conflict?.ownerId, 'sub_a');
    assert.ok(findConflictingSubagentFileLock(pid, 'src/ui/Card.tsx', 'sub_b'));
    assert.equal(findConflictingSubagentFileLock(pid, 'src/ui/Card.tsx', 'sub_a'), null);
    const disjoint = acquireSubagentFileLocks(pid, 'sub_b', ['server/routes']);
    assert.equal(disjoint.ok, true);
    releaseSubagentFileLocks(pid, 'sub_a');
    const nowAllowed = acquireSubagentFileLocks(pid, 'sub_b', ['src/ui/Button.tsx']);
    assert.equal(nowAllowed.ok, true);
  } finally {
    clearSubagentFileLocksForProject(pid);
  }
});

test('Pillar 2: isolated subagent enforces ownedFiles and runs parallel disjoint tasks', async () => {
  const { projectId } = await seedProject('Subagent Isolation');
  await seedFile(projectId, 'src/a.ts', 'export const a = 1;\n');
  await seedFile(projectId, 'src/b.ts', 'export const b = 2;\n');

  let deniedCaptured = false;
  let step = 0;
  const mockSubAdapter = makeMockAdapter(async function* (req) {
    step += 1;
    const serialized = JSON.stringify(req.messages);
    if (serialized.includes('Write ONLY src/a.ts') && !serialized.includes('tool_call_out_done') && req.messages.length === 1) {
      yield {
        type: 'tool_call',
        id: 'tc_deny',
        name: 'write_file',
        arguments: { path: 'src/b.ts', content: 'nope' },
      };
      yield { type: 'usage', tokensIn: 10, tokensOut: 10 };
      return;
    }
    if (serialized.includes('OWNED_FILES') || serialized.includes('di luar') || serialized.includes('owned')) {
      deniedCaptured = true;
    }
    yield { type: 'text_delta', text: `Subagent finished step ${step}.` };
    yield { type: 'usage', tokensIn: 5, tokensOut: 5 };
  });

  const single = await runSubagentTurn({
    projectId,
    role: 'frontend',
    prompt: 'Write ONLY src/a.ts',
    ownedFiles: ['src/a.ts'],
    enforceOwnedFiles: true,
    maxSteps: 3,
    adapterConfig: mockGeminiConfig,
    modelId: 'gemini-2.5-flash',
    adapterOverride: mockSubAdapter,
  });
  assert.equal(single.ok, true);
  assert.equal(deniedCaptured, true);
  const bRow = await asyncDb.get<{ content: string }>(
    'SELECT content FROM project_files WHERE project_id = ? AND path = ?',
    projectId,
    'src/b.ts'
  );
  assert.equal(bRow?.content, 'export const b = 2;\n');

  const parallelAdapter = makeMockAdapter(async function* () {
    yield { type: 'text_delta', text: 'parallel ok' };
    yield { type: 'usage', tokensIn: 5, tokensOut: 5 };
  });
  const results = await runParallelSubagentsAsync(
    [
      {
        projectId,
        role: 'frontend',
        prompt: 'Check src/a.ts',
        ownedFiles: ['src/a.ts'],
        adapterConfig: mockGeminiConfig,
        modelId: 'gemini-2.5-flash',
        adapterOverride: parallelAdapter,
      },
      {
        projectId,
        role: 'backend',
        prompt: 'Check src/b.ts',
        ownedFiles: ['src/b.ts'],
        adapterConfig: mockGeminiConfig,
        modelId: 'gemini-2.5-flash',
        adapterOverride: parallelAdapter,
      },
    ],
    2
  );
  assert.equal(results.length, 2);
  assert.ok(results.every((r) => r.ok));
});

test('Pillar 2: worktreeManager creates, merges, and cleans up isolated git worktree', async () => {
  const { projectId } = await seedProject('Worktree Test');
  await seedFile(projectId, 'README.md', '# Hello\n');
  const initialCommit = await commitProjectChangesAsync({ projectId, message: 'initial commit' });
  assert.equal(initialCommit.committed, true);

  const created = await createSubagentWorktreeAsync(projectId, 'sub_wt_1');
  assert.equal(created.ok, true);
  assert.ok(created.handle);
  const handle = created.handle!;
  try {
    fs.writeFileSync(path.join(handle.worktreeDir, 'feature.txt'), 'from worktree\n', 'utf8');
    const merged = await mergeSubagentWorktreeAsync(handle, 'add feature from worktree');
    assert.equal(merged.ok, true);
    assert.equal(merged.merged, true);
    assert.ok(fs.existsSync(path.join(handle.repoDir, 'feature.txt')));
  } finally {
    await cleanupSubagentWorktreeAsync(handle);
    assert.equal(fs.existsSync(handle.worktreeDir), false);
  }
});

// ---------------------------------------------------------------------------
// Pillar 3: Huge-Repo Map, Real TS LSP, Compaction, Checkpoints & Cost Budget
// ---------------------------------------------------------------------------
test('Pillar 3: compact repo map handles 320+ files within char budget', async () => {
  const { projectId } = await seedProject('Huge Repo Map');
  for (let i = 0; i < 320; i += 1) {
    await seedFile(
      projectId,
      `src/mod_${Math.floor(i / 20)}/file_${i}.ts`,
      `export function fn${i}(x: number): number { return x + ${i}; }\n`
    );
  }
  await seedFile(projectId, 'src/main.ts', `import { fn0 } from './mod_0/file_0';\nexport const start = () => fn0(1);\n`);
  const idx = await refreshProjectCodeIndexAsync(projectId);
  assert.ok(Object.keys(idx.files).length >= 321);
  const repoMap = buildCompactRepoMap(idx.files, idx.astGraph, 2200);
  assert.ok(repoMap.length > 0);
  assert.ok(repoMap.length <= 2400);
  assert.ok(repoMap.includes('src/main.ts'));
});

test('Pillar 3: lspService returns real TypeScript diagnostics and go-to-definition', async () => {
  const { projectId } = await seedProject('LSP Real TS');
  await seedFile(
    projectId,
    'src/math.ts',
    `export function addNums(a: number, b: number): number {\n  return a + b;\n}\n`
  );
  await seedFile(
    projectId,
    'src/broken.ts',
    `import { addNums } from './math';\nexport const result: string = addNums(1, 2);\n`
  );

  const diag = await getLspDiagnosticsAsync(projectId, 'src/broken.ts');
  assert.equal(diag.checkedFiles, 1);
  assert.ok(diag.diagnostics.some((d) => d.code === 'TS2322'), `Expected TS2322, got ${JSON.stringify(diag.diagnostics)}`);

  const nav = await navigateLspSymbolAsync(projectId, {
    action: 'definition',
    path: 'src/broken.ts',
    line: 2,
    column: 32,
  });
  assert.ok(nav.locations && nav.locations.length > 0);
  assert.equal(nav.locations[0].file, 'src/math.ts');
});

test('Pillar 3: LLM-assisted compaction falls back cleanly, checkpoints persist across restart, and orchestrator resumes checkpoint', async () => {
  const longMessages = Array.from({ length: 10 }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `Msg ${i}: ${'x'.repeat(2000)}`,
  }));

  const summaryAdapter = {
    async *chatStream() {
      yield { type: 'text_delta', text: 'Ringkasan padat: file src/a.ts selesai dan teruji.' };
    },
  };
  const llmComp = await compactLoopMessagesWithSummaryAsync({
    messages: longMessages,
    maxContentChars: 6000,
    adapter: summaryAdapter,
    adapterConfig: mockGeminiConfig,
    modelId: 'gemini-2.5-flash',
  });
  assert.equal(llmComp.usedLlmSummary, true);
  assert.ok(llmComp.messages.some((m) => m.content.includes('Ringkasan Konteks Terpadatkan')));

  const failingAdapter = {
    chatStream(): AsyncIterable<{ type: string; text?: string }> {
      return {
        [Symbol.asyncIterator]() {
          return {
            async next() {
              throw new Error('llm down');
            },
          };
        },
      };
    },
  };
  const detComp = await compactLoopMessagesWithSummaryAsync({
    messages: longMessages,
    maxContentChars: 6000,
    adapter: failingAdapter,
    adapterConfig: mockGeminiConfig,
    modelId: 'gemini-2.5-flash',
  });
  assert.equal(detComp.usedLlmSummary, false);
  assert.ok(detComp.messages.length < longMessages.length);

  // Checkpoint persistence + startup interruption transition + orchestrator resume
  const { userId, projectId } = await seedProject('Checkpoint Test');
  await seedFile(projectId, 'index.html', '<html><body>resume</body></html>');
  const loopState = createEmptyLoopDetectionState();
  loopState.failedCallCounts['write_file:x'] = 2;
  const cpId = await saveTurnCheckpointAsync({
    projectId,
    userId,
    sessionId: 'sess_cp_1',
    status: 'active',
    prompt: 'Long refactor task',
    mode: 'build',
    stepCount: 7,
    maxSteps: 30,
    tokensIn: 500,
    tokensOut: 250,
    estimatedCostUsd: 0.02,
    loopMessages: [
      { role: 'user', content: 'Long refactor task' },
      { role: 'assistant', content: 'Previous checkpoint marker alpha-42.' },
    ],
    loopState,
  });
  const interruptedCount = await markInterruptedCheckpointsOnStartupAsync();
  assert.ok(interruptedCount >= 1);
  const loaded = await getTurnCheckpointAsync(projectId, cpId, userId);
  assert.equal(loaded?.status, 'interrupted');
  assert.equal(loaded?.stepCount, 7);
  assert.equal(loaded?.loopState.failedCallCounts['write_file:x'], 2);

  let sawCheckpointHistory = false;
  let resumeStatusWarning = '';
  const resumeAdapter = makeMockAdapter(async function* (req) {
    sawCheckpointHistory = req.messages.some((m) => m.content.includes('alpha-42'));
    yield { type: 'text_delta', text: 'Resumed and completed cleanly.' };
    yield { type: 'usage', tokensIn: 10, tokensOut: 10 };
  });
  await runAgentTurn({
    projectId,
    userId,
    prompt: 'lanjutkan',
    mode: 'build',
    resumeCheckpointId: cpId,
    adapterConfig: mockGeminiConfig,
    modelId: 'gemini-2.5-flash',
    adapterOverride: resumeAdapter,
    emit: (ev, payload) => {
      if (ev === 'status') {
        const p = payload as { warning?: string };
        if (p.warning?.includes(cpId)) resumeStatusWarning = p.warning;
      }
    },
  });
  assert.equal(sawCheckpointHistory, true);
  assert.ok(resumeStatusWarning.includes(cpId));
  const afterResume = await getTurnCheckpointAsync(projectId, cpId, userId);
  assert.equal(afterResume?.status, 'completed');
});

test('Pillar 3: maxTurnCostUsd stops turn and persists paused checkpoint', async () => {
  const { userId, projectId } = await seedProject('Cost Budget Test', { maxTurnCostUsd: 0.0001 });
  await seedFile(projectId, 'index.html', '<html><body>budget</body></html>');

  let calls = 0;
  const costlyAdapter = makeMockAdapter(async function* () {
    calls += 1;
    yield { type: 'usage', tokensIn: 100_000, tokensOut: 100_000 };
    yield {
      type: 'tool_call',
      id: `tc_${calls}`,
      name: 'read_file',
      arguments: { path: 'index.html' },
    };
  });

  let donePayload: Record<string, unknown> | null = null;
  await runAgentTurn({
    projectId,
    userId,
    prompt: 'Baca file terus',
    mode: 'build',
    adapterConfig: mockOpenAiConfig,
    modelId: 'gpt-4o',
    adapterOverride: costlyAdapter,
    emit: (ev, payload) => {
      if (ev === 'done') donePayload = payload as Record<string, unknown>;
    },
  });
  assert.equal(calls, 1);
  assert.equal((donePayload as { stopReason?: string } | null)?.stopReason, 'cost_budget');
  const cpId = (donePayload as { checkpointId?: string } | null)?.checkpointId;
  assert.ok(cpId);
  const cp = await getTurnCheckpointAsync(projectId, String(cpId), userId);
  assert.equal(cp?.status, 'paused');
  assert.equal(cp?.stopReason, 'cost_budget');
});

// ---------------------------------------------------------------------------
// Pillar 4: Full Tool Suite (glob, apply_patch, run_lint, bg_process, browser_action, query_database, git_action, todo)
// ---------------------------------------------------------------------------
test('Pillar 4: glob_files, apply_patch, query_database, todo_manage, background_process, run_lint, and real Chromium browser_action', async () => {
  const { projectId } = await seedProject('Tools Suite Test');
  await seedFile(projectId, 'src/hello.ts', 'export const greet = "halo";\n');
  await seedFile(
    projectId,
    'index.html',
    '<!doctype html><html><head><title>CARMEN Live Test</title></head><body><h1>Live</h1><button id="btn" onclick="console.log(\'clicked-ok\'); document.getElementById(\'out\').textContent=\'DONE\'">Click</button><div id="out"></div></body></html>'
  );

  // glob_files
  const globRes = await executeTool(projectId, 'glob_files', { pattern: 'src/**/*.ts' }, []);
  assert.equal(globRes.ok, true);
  assert.ok(globRes.result.includes('src/hello.ts'));

  // apply_patch (using unified_diff)
  const patchRes = await executeTool(
    projectId,
    'apply_patch',
    {
      path: 'src/hello.ts',
      unified_diff: '@@ -1,1 +1,1 @@\n-export const greet = "halo";\n+export const greet = "hello world";\n',
    },
    []
  );
  assert.equal(patchRes.ok, true, patchRes.result);
  const patchedRow = await asyncDb.get<{ content: string }>(
    'SELECT content FROM project_files WHERE project_id = ? AND path = ?',
    projectId,
    'src/hello.ts'
  );
  assert.ok(patchedRow?.content.includes('hello world'));

  // run_lint
  const lintRes = await executeTool(projectId, 'run_lint', { path: 'src/hello.ts' }, []);
  assert.equal(lintRes.ok, true);

  // todo_manage
  const todoWrite = await executeTool(
    projectId,
    'todo_manage',
    {
      action: 'write',
      items: [{ id: 't1', content: 'Write tests', status: 'in_progress' }],
    },
    []
  );
  assert.equal(todoWrite.ok, true);
  const todoRead = await executeTool(projectId, 'todo_manage', { action: 'read' }, []);
  assert.equal(todoRead.ok, true);
  assert.ok(todoRead.result.includes('Write tests'));

  // query_database: block DML/DDL, allow SELECT
  const badSql = await executeTool(projectId, 'query_database', { action: 'query', sql: 'DROP TABLE users;' }, []);
  assert.equal(badSql.ok, false);
  assert.ok(badSql.result.includes('QUERY_DATABASE_READONLY'));
  const goodSql = await executeTool(projectId, 'query_database', { action: 'query', sql: 'SELECT 1 AS ok_val' }, []);
  assert.equal(goodSql.ok, true);
  assert.ok(goodSql.result.includes('ok_val'));

  // background_process start/logs/stop (using a clean script file per no-chaining/no-quotes policy)
  await seedFile(projectId, 'bg.mjs', 'console.log("bg-alive"); setInterval(() => {}, 1000);\n');
  const bgStart = await executeTool(
    projectId,
    'background_process',
    { action: 'start', cmd: 'node bg.mjs' },
    []
  );
  assert.equal(bgStart.ok, true, bgStart.result);
  const procId = bgStart.target;
  await new Promise((r) => setTimeout(r, 300));
  const bgLogs = await executeTool(projectId, 'background_process', { action: 'logs', process_id: procId }, []);
  assert.equal(bgLogs.ok, true, bgLogs.result);
  assert.ok(bgLogs.result.includes('bg-alive'), bgLogs.result);
  const bgStop = await executeTool(projectId, 'background_process', { action: 'stop', process_id: procId }, []);
  assert.equal(bgStop.ok, true, bgStop.result);

  // git_action status
  const gitRes = await executeTool(projectId, 'git_action', { action: 'status' }, []);
  assert.equal(gitRes.ok, true);

  // Real Headless Chromium browser_action end-to-end against project preview
  const nav = await executeTool(projectId, 'browser_action', { action: 'navigate', route_path: '/' }, []);
  assert.equal(nav.ok, true, nav.result);
  assert.ok(nav.result.includes('CARMEN Live Test'), nav.result);

  const click = await executeTool(projectId, 'browser_action', { action: 'click', selector: '#btn' }, []);
  assert.equal(click.ok, true, click.result);

  const consoleRes = await executeTool(projectId, 'browser_action', { action: 'console' }, []);
  assert.equal(consoleRes.ok, true, consoleRes.result);
  assert.ok(consoleRes.result.includes('clicked-ok'), consoleRes.result);

  const closeRes = await executeTool(projectId, 'browser_action', { action: 'close' }, []);
  assert.equal(closeRes.ok, true, closeRes.result);
});

// ---------------------------------------------------------------------------
// Pillar 5: Instructions Hierarchy, Hooks Engine & Slash Commands
// ---------------------------------------------------------------------------
test('Pillar 5: AGENTS.md + CARMEN.md hierarchy, lifecycle hooks, and slash commands enforce confidentiality', async () => {
  const { projectId } = await seedProject('Instructions & Hooks');
  const fakeSecret = 'sk-super-secret-token-99999';
  await seedFile(projectId, 'AGENTS.md', `Always use strict TS. Token: ${fakeSecret}`);
  await seedFile(projectId, 'CARMEN.md', 'Root CARMEN instruction.');
  await seedFile(projectId, 'server/AGENTS.md', 'Validate every request body.');
  await seedFile(
    projectId,
    '.carmen/commands/deploy-check.md',
    '---\ndescription: Check deploy readiness\nmode: discuss\n---\nInspect build scripts and env vars.'
  );

  const bundle = await loadProjectInstructionsHierarchyAsync({
    projectId,
    prompt: 'Fix server/routes/auth.ts',
    activeSecrets: [fakeSecret],
    isAdmin: false,
  });
  assert.ok(bundle.agentsMd.includes('Always use strict TS.'));
  assert.ok(!bundle.agentsMd.includes(fakeSecret));
  assert.ok(bundle.carmenMd.includes('Root CARMEN instruction.'));
  assert.ok(bundle.nestedInstructions.includes('Validate every request body.'));

  const rules = validateHookRules([
    { id: 'deny_del', event: 'before_tool', enabled: true, matcher: { tool: 'delete_file' }, action: 'block', message: 'No deletes allowed' },
    { id: 'note_write', event: 'after_tool', enabled: true, matcher: { tool: 'write_file' }, action: 'inject_context', message: 'Run lint after edit' },
  ]);
  await asyncDb.run('UPDATE projects SET hooks_json = ? WHERE id = ?', JSON.stringify(rules), projectId);
  const loadedHooks = await loadProjectHooksAsync(projectId);
  assert.equal(loadedHooks.length, 2);

  const beforeBlocked = await runLifecycleHooksAsync({
    projectId,
    event: 'before_tool',
    toolName: 'delete_file',
    hooks: loadedHooks,
  });
  assert.equal(beforeBlocked.blocked, true);
  assert.ok(beforeBlocked.blockMessage?.includes('No deletes allowed'));

  const afterInjected = await runLifecycleHooksAsync({
    projectId,
    event: 'after_tool',
    toolName: 'write_file',
    hooks: loadedHooks,
  });
  assert.equal(afterInjected.blocked, false);
  assert.ok(afterInjected.injectedContext.some((c) => c.includes('Run lint after edit')));

  const helpRes = await dispatchSlashCommandAsync({ projectId, rawPrompt: '/help', locale: 'en', isAdmin: false });
  assert.equal(helpRes.kind, 'instant');
  if (helpRes.kind === 'instant') {
    assert.ok(helpRes.text.includes('/plan'));
    assert.ok(!helpRes.text.toLowerCase().includes('coarena'));
  }

  const clearRes = await dispatchSlashCommandAsync({ projectId, rawPrompt: '/clear', locale: 'id', isAdmin: false });
  assert.equal(clearRes.kind, 'instant');
  if (clearRes.kind === 'instant') assert.equal(clearRes.clearLocal, true);

  const planSlash = await dispatchSlashCommandAsync({ projectId, rawPrompt: '/plan build auth', locale: 'en', isAdmin: false });
  assert.equal(planSlash.kind, 'rewrite');
  if (planSlash.kind === 'rewrite') assert.equal(planSlash.requirePlanApproval, true);

  const customList = await loadProjectSlashCommandsAsync(projectId, [fakeSecret], false);
  assert.ok(customList.commands.some((c) => c.name === 'deploy-check'));
  const customRun = await dispatchSlashCommandAsync({ projectId, rawPrompt: '/deploy-check', locale: 'en', isAdmin: false });
  assert.equal(customRun.kind, 'rewrite');
  if (customRun.kind === 'rewrite') {
    assert.equal(customRun.mode, 'discuss');
    assert.ok(customRun.prompt.includes('Inspect build scripts'));
  }
});

// ---------------------------------------------------------------------------
// Pillar 6: Model Resilience, Tool JSON Repair, Parser & Honest Capabilities
// ---------------------------------------------------------------------------
test('Pillar 6: toolCallRepair, structured parser, retryAfterMs health monitor, and 429 retry without fallback', async () => {
  const repairedTrailing = tryRepairToolArgumentsJson('{"path":"a.ts","line":1,}');
  assert.equal(repairedTrailing.ok, true);
  assert.equal(repairedTrailing.repaired, true);
  assert.equal(repairedTrailing.value.path, 'a.ts');

  const repairedFence = tryRepairToolArgumentsJson('```json\n{"cmd":"npm test"}\n```');
  assert.equal(repairedFence.ok, true);
  assert.equal(repairedFence.value.cmd, 'npm test');

  const parsed = parseStructuredActions(
    'Halo\n```carmen_action\n{"tool":"glob_files","args":{"pattern":"*.ts"}}\n```\n<carmen_action name="write_file">{"path":"x.ts"'
  );
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.actions[0].tool, 'glob_files');
  assert.equal(parsed.hasUnclosedAction, true);
  assert.ok(!parsed.cleanText.includes('<carmen_action'));

  const monitor = new ProviderHealthMonitor();
  const t0 = Date.now();
  monitor.recordFailure('openai', 'gpt-4o', 'RATE_LIMIT', t0, 'fp1', 90_000);
  assert.equal(monitor.isInCooldown('openai', 'gpt-4o', t0 + 70_000, 'fp1'), true);
  assert.equal(monitor.isInCooldown('openai', 'gpt-4o', t0 + 95_000, 'fp1'), false);

  const prevBase = process.env.CARMEN_RATE_LIMIT_RETRY_BASE_MS;
  process.env.CARMEN_RATE_LIMIT_RETRY_BASE_MS = '10';
  try {
    const { userId, projectId } = await seedProject('429 Retry Solo');
    let attempts = 0;
    const flakyAdapter = makeMockAdapter(async function* () {
      attempts += 1;
      if (attempts < 3) {
        yield { type: 'error', code: 'RATE_LIMIT', message: '429 rate limit', retryAfterMs: 15 };
        return;
      }
      yield { type: 'text_delta', text: 'Recovered after 429!' };
      yield { type: 'usage', tokensIn: 10, tokensOut: 10 };
    });
    const msg = await runAgentTurn({
      projectId,
      userId,
      prompt: 'halo',
      mode: 'discuss',
      adapterConfig: mockGeminiConfig,
      modelId: 'gemini-2.5-flash',
      adapterOverride: flakyAdapter,
      fallbackCandidates: [],
      emit: () => {},
    });
    assert.equal(attempts, 3);
    assert.ok(msg.content.includes('Recovered after 429!'));
  } finally {
    if (prevBase === undefined) delete process.env.CARMEN_RATE_LIMIT_RETRY_BASE_MS;
    else process.env.CARMEN_RATE_LIMIT_RETRY_BASE_MS = prevBase;
  }
});

// ---------------------------------------------------------------------------
// Pillar 7: Requirement Compliance Checklist & i18n Key Parity
// ---------------------------------------------------------------------------
test('Pillar 7: requirement checklist enforces real tool evidence and flags unmet mandatory items', () => {
  const items = buildInitialRequirementChecklist('Buat halaman login dan wajib tambahkan validasi email');
  assert.ok(items.length >= 1);
  const firstId = items[0].id;

  const rejected = verifyAndUpdateChecklistItem(
    items,
    { id: firstId, status: 'verified', evidenceTool: 'run_tests', evidenceTarget: 'auth.test.ts' },
    []
  );
  assert.equal(rejected.ok, false);
  assert.ok(rejected.error?.includes('CHECKLIST_EVIDENCE_INVALID'));

  const beforeReport = evaluateChecklistCompliance(items, ['src/login.tsx'], true);
  assert.equal(beforeReport.complete, false);
  assert.ok(beforeReport.unmetMandatory.length >= 1);

  const recorded = [{ toolName: 'run_tests', target: 'auth.test.ts', ok: true, summary: 'pass' }];
  let updated = items;
  for (const item of items.filter((i) => i.kind === 'mandatory')) {
    const res = verifyAndUpdateChecklistItem(
      updated,
      { id: item.id, status: 'verified', evidenceTool: 'run_tests', evidenceTarget: 'auth.test.ts', linkedFiles: ['src/login.tsx'] },
      recorded
    );
    assert.equal(res.ok, true);
    updated = res.items;
  }
  const afterReport = evaluateChecklistCompliance(updated, ['src/login.tsx'], true);
  assert.equal(afterReport.complete, true);
  assert.equal(afterReport.unmetMandatory.length, 0);
});

test('i18n parity: COPY.id and COPY.en keys match identically and all 13 Fase 2 tools have labels', () => {
  const idKeys = Object.keys(COPY.id).sort();
  const enKeys = Object.keys(COPY.en).sort();
  assert.deepEqual(idKeys, enKeys);

  const fase2Tools = [
    'glob_files',
    'apply_patch',
    'run_lint',
    'background_process',
    'browser_action',
    'query_database',
    'git_action',
    'lsp_diagnostics',
    'lsp_navigate',
    'todo_manage',
    'ask_user',
    'update_requirement_checklist',
    'spawn_subagent',
  ] as const;

  for (const tool of fase2Tools) {
    const idLabel = formatActionVerb(tool, 'id');
    const enLabel = formatActionVerb(tool, 'en');
    assert.notEqual(idLabel, tool, `Missing ID label for ${tool}`);
    assert.notEqual(enLabel, tool, `Missing EN label for ${tool}`);
  }
});
