export type BenchmarkTier = 'small' | 'medium' | 'heavy' | 'very_large';

export interface BenchmarkFile {
  path: string;
  content: string;
}

export interface BenchmarkTaskSpec {
  id: string;
  tier: BenchmarkTier;
  title: string;
  prompt: string;
  stack: string;
  projectType: 'web' | 'api' | 'cli' | 'library';
  defaultMaxSteps: number;
  defaultMaxDurationMs: number;
  requiresMidRunRestart?: boolean;
  /** Returns initial files placed in the project workspace before the agent runs. */
  buildSeedFiles: () => BenchmarkFile[];
  /** Human-readable list of hidden acceptance criteria categories (NOT shown to agent). */
  hiddenChecksSummary: string[];
}

export interface AcceptanceCheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface AcceptanceEvaluationResult {
  taskId: string;
  passed: boolean;
  checksPassed: number;
  checksTotal: number;
  checks: AcceptanceCheckResult[];
}

export interface BenchmarkTaskRunRecord {
  taskId: string;
  tier: BenchmarkTier;
  title: string;
  status: 'passed' | 'failed' | 'timeout' | 'error' | 'skipped';
  usedRealLlm: true;
  provider: string;
  modelId: string;
  acceptancePassed: boolean;
  checksPassed: number;
  checksTotal: number;
  checks: AcceptanceCheckResult[];
  interventions: number;
  elapsedMs: number;
  tokensIn: number;
  tokensOut: number;
  estimatedCostUsd: number;
  stepsCount: number;
  checkpointResumed: boolean;
  workspaceFilesCount: number;
  stopReason?: string | null;
  error?: string | null;
}

export interface BenchmarkRunReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  usedRealLlm: true;
  provider: string;
  modelId: string;
  maxCostUsdPerTask: number;
  simulatedRestartEnabled: boolean;
  summary: {
    totalTasks: number;
    passedTasks: number;
    failedTasks: number;
    errorOrTimeoutTasks: number;
    passRate: number;
    totalChecksPassed: number;
    totalChecks: number;
    totalInterventions: number;
    totalElapsedMs: number;
    totalTokensIn: number;
    totalTokensOut: number;
    totalEstimatedCostUsd: number;
    byTier: Record<BenchmarkTier, { total: number; passed: number; checksPassed: number; checksTotal: number }>;
  };
  results: BenchmarkTaskRunRecord[];
  externalComparisons: {
    antigravity: 'BELUM_DIJALANKAN_MANUAL';
    claudeCode: 'BELUM_DIJALANKAN_MANUAL';
    codex: 'BELUM_DIJALANKAN_MANUAL';
    openCode: 'BELUM_DIJALANKAN_MANUAL';
  };
}
