import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderType } from '../../src/types';
import { evaluateHiddenAcceptance } from './evaluators';
import { FASE8_BENCHMARK_TASKS, exportManualComparisonBundle } from './tasks';
import type {
  BenchmarkRunReport,
  BenchmarkTaskRunRecord,
  BenchmarkTier,
} from './types';

interface CliOptions {
  exportBundle: boolean;
  provider?: ProviderType;
  model?: string;
  baseUrl?: string;
  tasks?: string[];
  maxCostUsd: number;
  maxDurationMs?: number;
  outDir: string;
  proxyOriginFetch: boolean;
  resumeJsonPath?: string;
}

const SUPPORTED_PROVIDERS = new Set<ProviderType>([
  'gemini',
  'openai',
  'anthropic',
  'openrouter',
  'groq',
  'coarena',
  'ollama',
  'lmstudio',
  'custom',
]);

const PROVIDER_ENV_KEYS: Record<string, string> = {
  gemini: 'GEMINI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  groq: 'GROQ_API_KEY',
  coarena: 'COARENA_API_KEY',
};

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    exportBundle: false,
    maxCostUsd: 1.5,
    outDir: path.resolve(process.cwd(), 'benchmarks/fase8/results'),
    proxyOriginFetch: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--export-bundle') {
      opts.exportBundle = true;
    } else if (arg === '--proxy-origin-fetch') {
      opts.proxyOriginFetch = true;
    } else if (arg === '--resume-json' && argv[i + 1]) {
      opts.resumeJsonPath = path.resolve(process.cwd(), argv[++i]);
    } else if (arg.startsWith('--resume-json=')) {
      opts.resumeJsonPath = path.resolve(process.cwd(), arg.slice('--resume-json='.length));
    } else if (arg === '--provider' && argv[i + 1]) {
      const p = argv[++i].trim().toLowerCase() as ProviderType;
      if (!SUPPORTED_PROVIDERS.has(p)) {
        throw new Error(`Provider tidak didukung: ${p}`);
      }
      opts.provider = p;
    } else if (arg.startsWith('--provider=')) {
      const p = arg.slice('--provider='.length).trim().toLowerCase() as ProviderType;
      if (!SUPPORTED_PROVIDERS.has(p)) {
        throw new Error(`Provider tidak didukung: ${p}`);
      }
      opts.provider = p;
    } else if (arg === '--model' && argv[i + 1]) {
      opts.model = argv[++i].trim();
    } else if (arg.startsWith('--model=')) {
      opts.model = arg.slice('--model='.length).trim();
    } else if (arg === '--base-url' && argv[i + 1]) {
      opts.baseUrl = argv[++i].trim();
    } else if (arg.startsWith('--base-url=')) {
      opts.baseUrl = arg.slice('--base-url='.length).trim();
    } else if (arg === '--tasks' && argv[i + 1]) {
      opts.tasks = argv[++i].split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    } else if (arg.startsWith('--tasks=')) {
      opts.tasks = arg.slice('--tasks='.length).split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
    } else if (arg === '--max-cost' && argv[i + 1]) {
      const v = Number(argv[++i]);
      if (Number.isFinite(v) && v > 0) opts.maxCostUsd = v;
    } else if (arg.startsWith('--max-cost=')) {
      const v = Number(arg.slice('--max-cost='.length));
      if (Number.isFinite(v) && v > 0) opts.maxCostUsd = v;
    } else if (arg === '--max-duration-ms' && argv[i + 1]) {
      const v = Number(argv[++i]);
      if (Number.isFinite(v) && v > 0) opts.maxDurationMs = Math.floor(v);
    } else if (arg.startsWith('--max-duration-ms=')) {
      const v = Number(arg.slice('--max-duration-ms='.length));
      if (Number.isFinite(v) && v > 0) opts.maxDurationMs = Math.floor(v);
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(process.cwd(), argv[++i]);
    } else if (arg.startsWith('--out=')) {
      opts.outDir = path.resolve(process.cwd(), arg.slice('--out='.length));
    }
  }
  return opts;
}

function redactSecret(text: string, apiKey: string): string {
  if (!text) return text;
  let safe = text;
  if (apiKey && apiKey.length >= 6) {
    safe = safe.split(apiKey).join('[REDACTED_API_KEY]');
  }
  return safe;
}

function writeFilesToDir(rootDir: string, files: Array<{ path: string; content: string }>): void {
  for (const file of files) {
    const dest = path.resolve(rootDir, file.path);
    if (!dest.startsWith(path.resolve(rootDir) + path.sep)) {
      continue;
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, file.content, 'utf8');
  }
}

function renderMarkdownReport(report: BenchmarkRunReport): string {
  const lines: string[] = [
    '# Fase 8 — Laporan Hasil Benchmark Model Asli',
    '',
    `- **Run ID:** \`${report.runId}\``,
    `- **Model Nyata:** \`${report.usedRealLlm}\` (\`${report.provider}\` / \`${report.modelId}\`)`,
    `- **Waktu Mulai:** ${report.startedAt}`,
    `- **Waktu Selesai:** ${report.finishedAt}`,
    `- **Batas Biaya per Tugas:** $${report.maxCostUsdPerTask.toFixed(2)}`,
    `- **Simulasi Restart Checkpoint (XL1):** ${report.simulatedRestartEnabled ? 'Ya' : 'Tidak'}`,
    '',
    '## Ringkasan',
    '',
    `- **Lulus Tes Tersembunyi:** ${report.summary.passedTasks}/${report.summary.totalTasks} (${(report.summary.passRate * 100).toFixed(1)}%)`,
    `- **Total Cek Lulus:** ${report.summary.totalChecksPassed}/${report.summary.totalChecks}`,
    `- **Total Intervensi:** ${report.summary.totalInterventions}`,
    `- **Total Waktu Dinding:** ${(report.summary.totalElapsedMs / 1000).toFixed(1)} detik`,
    `- **Total Token (In / Out):** ${report.summary.totalTokensIn.toLocaleString('en-US')} / ${report.summary.totalTokensOut.toLocaleString('en-US')}`,
    `- **Estimasi Biaya Total:** $${report.summary.totalEstimatedCostUsd.toFixed(4)}`,
    '',
    '## Hasil per Tier',
    '',
    '| Tier | Tugas Lulus | Cek Lulus |',
    '|---|---:|---:|',
  ];

  for (const tier of ['small', 'medium', 'heavy', 'very_large'] as BenchmarkTier[]) {
    const t = report.summary.byTier[tier];
    lines.push(`| ${tier} | ${t.passed}/${t.total} | ${t.checksPassed}/${t.checksTotal} |`);
  }

  lines.push(
    '',
    '## Rincian per Tugas',
    '',
    '| ID | Tier | Status | Cek | Intervensi | Waktu (s) | Token In/Out | Est. Biaya ($) | Langkah | Restart Resume |',
    '|---|---|---|---|---:|---:|---:|---:|---:|---|'
  );

  for (const r of report.results) {
    lines.push(
      `| ${r.taskId} | ${r.tier} | ${r.status} | ${r.checksPassed}/${r.checksTotal} | ${r.interventions} | ${(r.elapsedMs / 1000).toFixed(1)} | ${r.tokensIn}/${r.tokensOut} | ${r.estimatedCostUsd.toFixed(4)} | ${r.stepsCount} | ${r.checkpointResumed ? 'Ya' : 'Tidak'} |`
    );
  }

  lines.push(
    '',
    '## Perbandingan Alat Eksternal (Prompt Identik)',
    '',
    '| Alat | Status | Catatan |',
    '|---|---|---|',
    `| CARMEN (${report.provider}/${report.modelId}) | ${report.summary.passedTasks}/${report.summary.totalTasks} lulus | Hasil nyata dari run ini |`,
    '| Antigravity | BELUM_DIJALANKAN_MANUAL | CLI tidak tersedia di VM; jalankan manual dengan `benchmarks/fase8/manual_comparison/PROMPTS_FOR_MANUAL_COMPARISON.md` |',
    '| Claude Code | BELUM_DIJALANKAN_MANUAL | CLI tidak tersedia di VM; jalankan manual dengan bundle prompt identik |',
    '| Codex | BELUM_DIJALANKAN_MANUAL | CLI tidak tersedia di VM; jalankan manual dengan bundle prompt identik |',
    '| OpenCode | BELUM_DIJALANKAN_MANUAL | CLI tidak tersedia di VM; jalankan manual dengan bundle prompt identik |',
    '',
    '> Catatan metodologi: Laporan ini hanya menyajikan angka mentah dari eksekusi di atas. Belum ada klaim perbandingan terhadap alat eksternal sampai seluruh alat dijalankan dengan prompt yang sama.',
    ''
  );

  return lines.join('\n');
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));

  if (opts.exportBundle) {
    const outDir = path.resolve(process.cwd(), 'benchmarks/fase8/manual_comparison');
    const { jsonPath, markdownPath } = exportManualComparisonBundle(outDir);
    console.log(JSON.stringify({ ok: true, jsonPath, markdownPath, tasks: FASE8_BENCHMARK_TASKS.length }));
    return;
  }

  if (!opts.provider || !opts.model) {
    console.error(
      'ERROR: Wajib menyertakan --provider <gemini|openai|anthropic|openrouter|groq|custom> dan --model <modelId> (atau --export-bundle).'
    );
    process.exitCode = 1;
    return;
  }

  const provider = opts.provider;
  const modelId = opts.model;
  const envKeyName = PROVIDER_ENV_KEYS[provider];
  const apiKey = (
    process.env.BENCH_API_KEY ||
    (envKeyName ? process.env[envKeyName] : '') ||
    ''
  ).trim();

  if (!apiKey && provider !== 'ollama' && provider !== 'lmstudio') {
    console.error(
      `ERROR: API key untuk provider "${provider}" tidak ditemukan di environment (BENCH_API_KEY atau ${envKeyName || 'BENCH_API_KEY'}). Runner ini TIDAK memakai mock fallback.`
    );
    process.exitCode = 1;
    return;
  }

  const selectedTasks = opts.tasks?.length
    ? FASE8_BENCHMARK_TASKS.filter((t) => opts.tasks!.includes(t.id))
    : FASE8_BENCHMARK_TASKS;

  if (selectedTasks.length === 0) {
    console.error('ERROR: Tidak ada tugas benchmark yang cocok dengan filter --tasks.');
    process.exitCode = 1;
    return;
  }

  const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-fase8-data-'));
  const evalRootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-fase8-eval-'));

  const { setupPostgresTestEnv } = await import('../../server/testing/postgresTestEnv');
  const pgEnv = await setupPostgresTestEnv('fase8_bench');

  process.env.CARMEN_DATA_DIR = tempDataDir;
  process.env.CARMEN_MASTER_KEY = crypto.randomBytes(32).toString('hex');

  const { asyncDb, closeDatabaseAsync, initDatabaseAsync } = await import('../../server/db');
  const { runAgentTurn } = await import('../../server/agent/orchestrator');
  const {
    listResumableTurnCheckpointsAsync,
    markInterruptedCheckpointsOnStartupAsync,
  } = await import('../../server/agent/turnCheckpoint');
  const { getWorkspacePaths } = await import('../../server/runtime/sandbox');
  const { estimateModelCostUsd } = await import('../../server/providers');
  const { scrubSecrets, sha256 } = await import('../../server/security');

  await initDatabaseAsync();

  const startedAt = new Date().toISOString();
  const runId = `fase8-${startedAt.replace(/[:.]/g, '-')}`;
  const safeScrub = (raw: string): string => redactSecret(scrubSecrets(raw), apiKey);

  const jsonPath = opts.resumeJsonPath ?? path.join(opts.outDir, `run-${runId}.json`);
  const mdPath = path.join(opts.outDir, `REPORT-${runId}.md`);
  const latestPath = path.join(opts.outDir, 'LATEST_REPORT.md');

  const resultsByTaskId = new Map<string, BenchmarkTaskRunRecord>();
  let effectiveStartedAt = startedAt;
  let effectiveRunId = runId;

  if (opts.resumeJsonPath && fs.existsSync(opts.resumeJsonPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(opts.resumeJsonPath, 'utf8')) as Partial<BenchmarkRunReport>;
      if (typeof existing.startedAt === 'string' && existing.startedAt) {
        effectiveStartedAt = existing.startedAt;
      }
      if (typeof existing.runId === 'string' && existing.runId) {
        effectiveRunId = existing.runId;
      }
      if (Array.isArray(existing.results)) {
        for (const rec of existing.results) {
          if (rec && typeof rec.taskId === 'string') {
            resultsByTaskId.set(rec.taskId, rec);
          }
        }
      }
      console.log(`Loaded ${resultsByTaskId.size} existing task result(s) from ${opts.resumeJsonPath}`);
    } catch (loadErr) {
      console.warn(`Warning: failed to load --resume-json (${loadErr instanceof Error ? loadErr.message : String(loadErr)})`);
    }
  }

  const writeSnapshot = (): void => {
    const taskOrder = new Map(FASE8_BENCHMARK_TASKS.map((t, idx) => [t.id, idx]));
    const orderedResults = Array.from(resultsByTaskId.values()).sort(
      (a, b) => (taskOrder.get(a.taskId) ?? 999) - (taskOrder.get(b.taskId) ?? 999)
    );
    const byTier: BenchmarkRunReport['summary']['byTier'] = {
      small: { total: 0, passed: 0, checksPassed: 0, checksTotal: 0 },
      medium: { total: 0, passed: 0, checksPassed: 0, checksTotal: 0 },
      heavy: { total: 0, passed: 0, checksPassed: 0, checksTotal: 0 },
      very_large: { total: 0, passed: 0, checksPassed: 0, checksTotal: 0 },
    };

    for (const r of orderedResults) {
      byTier[r.tier].total += 1;
      if (r.acceptancePassed) byTier[r.tier].passed += 1;
      byTier[r.tier].checksPassed += r.checksPassed;
      byTier[r.tier].checksTotal += r.checksTotal;
    }

    const passedTasks = orderedResults.filter((r) => r.acceptancePassed).length;
    const totalChecksPassed = orderedResults.reduce((acc, r) => acc + r.checksPassed, 0);
    const totalChecks = orderedResults.reduce((acc, r) => acc + r.checksTotal, 0);

    const report: BenchmarkRunReport = {
      runId: effectiveRunId,
      startedAt: effectiveStartedAt,
      finishedAt: new Date().toISOString(),
      usedRealLlm: true,
      provider,
      modelId,
      maxCostUsdPerTask: opts.maxCostUsd,
      simulatedRestartEnabled: orderedResults.some((r) => r.checkpointResumed) || selectedTasks.some((t) => t.requiresMidRunRestart),
      summary: {
        totalTasks: orderedResults.length,
        passedTasks,
        failedTasks: orderedResults.filter((r) => r.status === 'failed').length,
        errorOrTimeoutTasks: orderedResults.filter((r) => r.status === 'error' || r.status === 'timeout').length,
        passRate: orderedResults.length > 0 ? passedTasks / orderedResults.length : 0,
        totalChecksPassed,
        totalChecks,
        totalInterventions: orderedResults.reduce((acc, r) => acc + r.interventions, 0),
        totalElapsedMs: orderedResults.reduce((acc, r) => acc + r.elapsedMs, 0),
        totalTokensIn: orderedResults.reduce((acc, r) => acc + r.tokensIn, 0),
        totalTokensOut: orderedResults.reduce((acc, r) => acc + r.tokensOut, 0),
        totalEstimatedCostUsd:
          Math.round(orderedResults.reduce((acc, r) => acc + r.estimatedCostUsd, 0) * 1_000_000) / 1_000_000,
        byTier,
      },
      results: orderedResults,
      externalComparisons: {
        antigravity: 'BELUM_DIJALANKAN_MANUAL',
        claudeCode: 'BELUM_DIJALANKAN_MANUAL',
        codex: 'BELUM_DIJALANKAN_MANUAL',
        openCode: 'BELUM_DIJALANKAN_MANUAL',
      },
    };

    fs.mkdirSync(path.dirname(jsonPath), { recursive: true });
    fs.mkdirSync(opts.outDir, { recursive: true });

    const jsonText = safeScrub(JSON.stringify(report, null, 2) + '\n');
    const mdText = safeScrub(renderMarkdownReport(report));

    const tmpJson = `${jsonPath}.tmp`;
    fs.writeFileSync(tmpJson, jsonText, 'utf8');
    fs.renameSync(tmpJson, jsonPath);

    const tmpLatest = `${latestPath}.tmp`;
    fs.writeFileSync(tmpLatest, mdText, 'utf8');
    fs.renameSync(tmpLatest, latestPath);

    fs.writeFileSync(mdPath, mdText, 'utf8');
  };

  let adapterOverride: import('../../server/providers/types').ProviderAdapter | undefined;
  if (opts.proxyOriginFetch && provider === 'custom' && opts.baseUrl) {
    const { OpenAICompatibleAdapter } = await import('../../server/providers/openaiCompatible');
    const allowedOrigin = new URL(opts.baseUrl).origin;
    const proxyOriginFetch: import('../../server/providers/openaiCompatible').OutboundFetchFn = async (
      url,
      init,
      fetchOpts
    ) => {
      if (new URL(url).origin !== allowedOrigin) {
        throw new Error(`Blocked unexpected origin: ${new URL(url).origin}`);
      }
      const ctrl = new AbortController();
      const connectTimeoutMs = Math.max(fetchOpts.timeoutMs, 60_000);
      const timer = setTimeout(() => {
        ctrl.abort(new Error('connect timeout'));
      }, connectTimeoutMs);
      const onExtAbort = () => ctrl.abort(init.signal?.reason);
      if (init.signal) {
        if (init.signal.aborted) {
          clearTimeout(timer);
          throw init.signal.reason ?? new Error('Aborted');
        }
        init.signal.addEventListener('abort', onExtAbort, { once: true });
      }
      try {
        const res = await fetch(url, { ...init, redirect: 'error', signal: ctrl.signal });
        clearTimeout(timer);
        return res;
      } catch (err) {
        clearTimeout(timer);
        throw err;
      } finally {
        if (init.signal) {
          init.signal.removeEventListener('abort', onExtAbort);
        }
      }
    };
    adapterOverride = new OpenAICompatibleAdapter('custom', proxyOriginFetch);
    console.log(`Using origin-pinned proxy fetch for ${allowedOrigin}`);
  }

  try {
    const adapterConfig = {
      providerKeyId: `bench_${provider}`,
      provider,
      label: `Benchmark ${provider}`,
      apiKey,
      ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}),
      supportsTools: 'yes' as const,
      tierDeclared: 'unknown' as const,
    };

    for (const task of selectedTasks) {
      const suffix = crypto.randomBytes(5).toString('hex');
      const userId = `usr_f8_${suffix}`;
      const projectId = `prj_f8_${task.id.toLowerCase()}_${suffix}`;
      const now = new Date().toISOString();

      await asyncDb.run(
        `INSERT INTO users (id, email, password_hash, name, locale, theme, created_at)
         VALUES (?, ?, 'hash', 'Fase8 Benchmark', 'id', 'dark', ?)`,
        userId,
        `${userId}@example.com`,
        now
      );
      await asyncDb.run(
        `INSERT INTO projects (id, user_id, name, type, stack, rules, apk_config_json, permission_mode, max_turn_cost_usd, max_turn_steps, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, '', '{}', 'auto', ?, ?, ?, ?)`,
        projectId,
        userId,
        `Fase8 ${task.id}: ${task.title}`,
        task.projectType === 'web' ? 'web' : 'api',
        task.stack,
        opts.maxCostUsd,
        task.defaultMaxSteps,
        now,
        now
      );

      const seedFiles = task.buildSeedFiles();
      for (const f of seedFiles) {
        await asyncDb.run(
          `INSERT INTO project_files (id, project_id, path, content, hash)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(project_id, path) DO UPDATE SET content = excluded.content, hash = excluded.hash, updated_at = NOW()`,
          crypto.randomUUID(),
          projectId,
          f.path,
          f.content,
          sha256(f.content)
        );
      }

      const { workspaceDir } = getWorkspacePaths(projectId);
      fs.mkdirSync(workspaceDir, { recursive: true });
      writeFilesToDir(workspaceDir, seedFiles);

      const taskStartMs = Date.now();
      let tokensIn = 0;
      let tokensOut = 0;
      let estimatedCostUsd = 0;
      let stepsCount = 0;
      let interventions = 0;
      let checkpointResumed = false;
      let stopReason: string | null = null;
      let errorMsg: string | null = null;
      let status: BenchmarkTaskRunRecord['status'] = 'failed';

      try {
        if (task.requiresMidRunRestart) {
          // Pass 1: hit step_limit intentionally at 3 steps to persist a real resumable paused checkpoint
          const firstMsg = await runAgentTurn({
            projectId,
            userId,
            prompt: task.prompt,
            mode: 'build',
            adapterConfig,
            modelId,
            adapterOverride,
            interactive: false,
            maxSteps: 3,
            requestTimeoutMs: 120_000,
            maxTurnDurationMs: opts.maxDurationMs ?? task.defaultMaxDurationMs,
            maxTurnCostUsd: opts.maxCostUsd,
            emit: (event, payload) => {
              if (event === 'status' && payload && typeof payload === 'object') {
                const reason = (payload as { stopReason?: string }).stopReason;
                if (reason) stopReason = reason;
              }
            },
          });
          tokensIn += firstMsg.tokensIn ?? 0;
          tokensOut += firstMsg.tokensOut ?? 0;
          stepsCount += firstMsg.toolEvents.length;
          estimatedCostUsd +=
            firstMsg.estimatedCostUsd ??
            estimateModelCostUsd(provider, modelId, firstMsg.tokensIn ?? 0, firstMsg.tokensOut ?? 0);

          // Simulate server restart & resume from persisted PostgreSQL checkpoint
          await markInterruptedCheckpointsOnStartupAsync();
          const resumable = await listResumableTurnCheckpointsAsync(projectId, userId, 5);
          if (resumable.length > 0) {
            checkpointResumed = true;
            interventions += 1;
            const cp = resumable[0];
            console.log(`[${task.id}] Simulated restart: resuming checkpoint ${cp.id} (status=${cp.status}, step=${cp.stepCount})`);
            const resumedMsg = await runAgentTurn({
              projectId,
              userId,
              prompt: 'Lanjutkan tugas yang terputus akibat restart server hingga selesai dan seluruh tes lulus.',
              mode: 'build',
              adapterConfig,
              modelId,
              adapterOverride,
              interactive: false,
              resumeCheckpointId: cp.id,
              maxSteps: task.defaultMaxSteps,
              requestTimeoutMs: 120_000,
              maxTurnDurationMs: opts.maxDurationMs ?? task.defaultMaxDurationMs,
              maxTurnCostUsd: opts.maxCostUsd,
              emit: (event, payload) => {
                if (event === 'approval_required' || event === 'question_required') {
                  interventions += 1;
                }
                if (event === 'status' && payload && typeof payload === 'object') {
                  const reason = (payload as { stopReason?: string }).stopReason;
                  if (reason) stopReason = reason;
                }
              },
            });
            tokensIn += resumedMsg.tokensIn ?? 0;
            tokensOut += resumedMsg.tokensOut ?? 0;
            stepsCount += resumedMsg.toolEvents.length;
            estimatedCostUsd +=
              resumedMsg.estimatedCostUsd ??
              estimateModelCostUsd(provider, modelId, resumedMsg.tokensIn ?? 0, resumedMsg.tokensOut ?? 0);
            stopReason = cp.stopReason ?? stopReason;
          } else {
            stopReason = 'no_resumable_checkpoint';
            console.warn(`[${task.id}] Warning: no resumable checkpoint found after maxSteps:3 pass.`);
          }
        } else {
          const msg = await runAgentTurn({
            projectId,
            userId,
            prompt: task.prompt,
            mode: 'build',
            adapterConfig,
            modelId,
            adapterOverride,
            interactive: false,
            maxSteps: task.defaultMaxSteps,
            requestTimeoutMs: 120_000,
            maxTurnDurationMs: opts.maxDurationMs ?? task.defaultMaxDurationMs,
            maxTurnCostUsd: opts.maxCostUsd,
            emit: (event, payload) => {
              if (event === 'approval_required' || event === 'question_required') {
                interventions += 1;
              }
              if (event === 'status' && payload && typeof payload === 'object') {
                const reason = (payload as { stopReason?: string }).stopReason;
                if (reason) stopReason = reason;
              }
            },
          });
          tokensIn = msg.tokensIn ?? 0;
          tokensOut = msg.tokensOut ?? 0;
          stepsCount = msg.toolEvents.length;
          estimatedCostUsd =
            msg.estimatedCostUsd ?? estimateModelCostUsd(provider, modelId, tokensIn, tokensOut);
        }
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message : String(err);
        errorMsg = safeScrub(rawMsg);
        status = /timeout|aborted/i.test(rawMsg) ? 'timeout' : 'error';
      }

      const elapsedMs = Date.now() - taskStartMs;

      // Export final project_files from PostgreSQL into an isolated hidden eval directory
      const finalRows = await asyncDb.all<{ path: string; content: string }>(
        'SELECT path, content FROM project_files WHERE project_id = ?',
        projectId
      );
      const evalDir = path.join(evalRootDir, `${task.id}_${suffix}`);
      fs.mkdirSync(evalDir, { recursive: true });
      writeFilesToDir(evalDir, finalRows);

      const evaluation = evaluateHiddenAcceptance(task.id, evalDir);
      if (status !== 'timeout' && status !== 'error') {
        status = evaluation.passed ? 'passed' : 'failed';
      } else if (evaluation.passed) {
        status = 'passed';
      }

      resultsByTaskId.set(task.id, {
        taskId: task.id,
        tier: task.tier,
        title: task.title,
        status,
        usedRealLlm: true,
        provider,
        modelId,
        acceptancePassed: evaluation.passed,
        checksPassed: evaluation.checksPassed,
        checksTotal: evaluation.checksTotal,
        checks: evaluation.checks.map((c) => ({ ...c, detail: safeScrub(c.detail) })),
        interventions,
        elapsedMs,
        tokensIn,
        tokensOut,
        estimatedCostUsd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
        stepsCount,
        checkpointResumed,
        workspaceFilesCount: finalRows.length,
        stopReason: stopReason ? safeScrub(stopReason) : null,
        error: errorMsg,
      });

      writeSnapshot();

      console.log(
        `[${task.id}] ${status.toUpperCase()} (${evaluation.checksPassed}/${evaluation.checksTotal}) ` +
          `${(elapsedMs / 1000).toFixed(1)}s tokens=${tokensIn}/${tokensOut} $${estimatedCostUsd.toFixed(4)} steps=${stepsCount} restart=${checkpointResumed}` +
          (errorMsg ? ` err=${errorMsg.slice(0, 120)}` : '')
      );
    }

    writeSnapshot();
    console.log(`\nSaved raw JSON: ${jsonPath}\nSaved report: ${mdPath}\nLatest report: ${latestPath}`);
  } finally {
    await closeDatabaseAsync().catch(() => {});
    await pgEnv.drop().catch(() => {});
    fs.rmSync(tempDataDir, { recursive: true, force: true });
    fs.rmSync(evalRootDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
