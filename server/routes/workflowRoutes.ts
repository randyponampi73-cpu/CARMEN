import type { Express } from 'express';
import { getEngineeringMemoryAsync, refreshProjectCodeIndexAsync } from '../agent/codeMemory';
import {
  createVersionSnapshotAsync,
  getActiveSessionCount,
  hasActiveSession,
  hydrateVersionSnapshotAsync,
  restoreWorkspaceSnapshotMapAsync,
} from '../agent/orchestrator';
import { listEngineeringRoles } from '../agent/roles';
import { runSubagentTurn } from '../agent/subagentRunner';
import {
  approveEngineeringWorkflowAsync,
  cancelEngineeringWorkflowAsync,
  createEngineeringWorkflowAsync,
  executeEngineeringWorkflowAsync,
  getEngineeringWorkflowAsync,
  hasActiveWorkflowExecution,
  listEngineeringWorkflowsAsync,
  resumeEngineeringWorkflowAsync,
  rollbackEngineeringWorkflowAsync,
  WorkflowConcurrencyError,
  WorkflowStateConflictError,
} from '../agent/workflowEngine';
import { asyncDb } from '../db';
import type { AuthMiddleware, AuthedRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/httpHelpers';
import { chatRateLimiter } from '../middleware/rateLimiter';
import {
  canUserAccessProvider,
  getCachedModels,
  isAdminOnlyProvider,
  isAdminUser,
  isCoarenaHostnameUrl,
  isCoarenaKeyReference,
  isCoarenaModelId,
  loadModelCatalog,
  PROVIDER_ADMIN_ONLY_CODE,
  PROVIDER_ADMIN_ONLY_ERROR,
  resolveEffectiveProviderConfig,
} from '../providers';
import {
  checkAndReserveSharedKeyQuota,
  recordSharedKeyCompletionUsage,
  releaseSharedKeyQuotaReservation,
} from '../providers/sharedQuota';
import { invalidatePreviewCache } from '../runtime/preview';
import { computeRuntimeResourceBudget } from '../runtime/resourceBudget';
import { scrubSecrets } from '../security';
import {
  getUserByokAdapterConfigs,
} from '../services/providerKeyService';
import { ensureBuiltinSkillsSyncedAsync } from './skillRoutes';

export interface WorkflowRoutesDeps {
  auth: AuthMiddleware;
  chatAdmittingProjects: Set<string>;
}

export function registerWorkflowRoutes(app: Express, deps: WorkflowRoutesDeps): void {
  const { requireAuth, requireProjectOwner } = deps.auth;
  const { chatAdmittingProjects } = deps;

  app.get('/api/projects/:id/workflows', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    const workflows = await listEngineeringWorkflowsAsync(req.params.id);
    return res.json({ workflows, roles: listEngineeringRoles() });
  }));

  app.post('/api/projects/:id/workflows', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    const { prompt } = req.body as { prompt?: unknown };
    if (typeof prompt !== 'string' || prompt.trim().length < 6) {
      return res.status(400).json({ error: 'Deskripsi kebutuhan proyek (prompt) wajib diisi minimal 6 karakter.' });
    }
    const checkpointVersionId = await createVersionSnapshotAsync(
      req.params.id,
      null,
      `Workflow checkpoint: ${prompt.trim().slice(0, 60)}`
    );
    const workflow = await createEngineeringWorkflowAsync({
      projectId: req.params.id,
      prompt: prompt.trim(),
      checkpointVersionId,
    });
    return res.status(201).json({ workflow });
  }));

  app.get('/api/projects/:id/workflows/:workflowId', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    const workflow = await getEngineeringWorkflowAsync(req.params.id, req.params.workflowId);
    if (!workflow) {
      return res.status(404).json({ error: 'Workflow proyek tidak ditemukan.' });
    }
    return res.json({ workflow });
  }));

  app.post('/api/projects/:id/workflows/:workflowId/execute', requireAuth, requireProjectOwner, chatRateLimiter, asyncHandler(async (req: AuthedRequest, res) => {
    if (hasActiveSession(req.params.id) || chatAdmittingProjects.has(req.params.id)) {
      return res.status(409).json({
        error: 'Sesi AI sedang berjalan untuk proyek ini. Tunggu hingga selesai atau hentikan sesi terlebih dahulu.',
        code: 'AGENT_SESSION_ACTIVE',
      });
    }
    const runtimeBudget = computeRuntimeResourceBudget();
    let pendingAdmittingOnly = 0;
    for (const pid of chatAdmittingProjects) {
      if (!hasActiveSession(pid)) pendingAdmittingOnly += 1;
    }
    const effectiveConcurrent = getActiveSessionCount() + pendingAdmittingOnly;
    if (effectiveConcurrent >= runtimeBudget.maxConcurrentAgentSessions) {
      return res.status(429).json({
        error: `Kapasitas sesi AI bersamaan penuh (${effectiveConcurrent}/${runtimeBudget.maxConcurrentAgentSessions}).`,
        code: 'AGENT_CAPACITY_EXCEEDED',
      });
    }
    chatAdmittingProjects.add(req.params.id);
    try {

    const wf = await getEngineeringWorkflowAsync(req.params.id, req.params.workflowId);
    if (!wf) {
      return res.status(404).json({ error: 'Workflow proyek tidak ditemukan.' });
    }
    if (wf.status === 'cancelled' || wf.status === 'rolled_back' || wf.status === 'completed') {
      return res.status(409).json({
        error: `Workflow berstatus "${wf.status}" tidak dapat dijalankan.`,
        code: 'EXECUTE_TERMINAL_WORKFLOW',
      });
    }

    const isAdmin = isAdminUser(req.user);
    const body = req.body && typeof req.body === 'object'
      ? (req.body as {
          providerKeyId?: string;
          modelId?: string;
          maxTasksPerRun?: number;
          maxParallel?: number;
          localProviderConfig?: { provider?: unknown; baseUrl?: unknown };
        })
      : {};

    if (!isAdmin) {
      if (
        body.localProviderConfig &&
        typeof body.localProviderConfig === 'object' &&
        !canUserAccessProvider(req.user, body.localProviderConfig.provider, body.localProviderConfig.baseUrl)
      ) {
        return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
      }
      if (typeof body.providerKeyId === 'string' && isCoarenaKeyReference(body.providerKeyId)) {
        return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
      }
      if (typeof body.modelId === 'string' && isCoarenaModelId(body.modelId)) {
        return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
      }
      if (typeof body.providerKeyId === 'string' && body.providerKeyId.trim() && !body.providerKeyId.startsWith('key_platform_')) {
        const keyRow = await asyncDb.get<{ provider?: string; base_url?: string | null; is_disabled?: boolean | number }>(
          'SELECT provider, base_url, is_disabled FROM provider_keys WHERE id = ? AND user_id = ?',
          body.providerKeyId.trim(),
          req.user!.id
        );
        if (
          keyRow &&
          (isAdminOnlyProvider(keyRow.provider) ||
            keyRow.is_disabled === true ||
            keyRow.is_disabled === 1 ||
            isCoarenaHostnameUrl(keyRow.base_url))
        ) {
          return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
        }
      }
    }

    const userByokConfigs = await getUserByokAdapterConfigs(req.user!.id, { allowAdminOnly: isAdmin });
    const adapterConfig = resolveEffectiveProviderConfig({
      userByokConfigs,
      requestedProviderKeyId: typeof body.providerKeyId === 'string' ? body.providerKeyId : undefined,
      allowAdminOnly: isAdmin,
    });
    if (!adapterConfig) {
      return res.status(400).json({
        error: 'Belum ada API key provider AI yang terhubung. Hubungkan API key di Pengaturan > Provider & Key sebelum menjalankan workflow.',
      });
    }
    if (!canUserAccessProvider(req.user, adapterConfig.provider, adapterConfig.baseUrl)) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }

    const defaultModelForProvider =
      (getCachedModels(adapterConfig.providerKeyId) || []).find((m) => !m.isNonChat)?.id ||
      adapterConfig.customModels?.[0] ||
      loadModelCatalog().find((e) => e.provider === adapterConfig.provider)?.modelId ||
      '';
    const chosenModel = (typeof body.modelId === 'string' ? body.modelId : '').trim() || defaultModelForProvider;
    if (!chosenModel) {
      return res.status(400).json({
        error: 'Model AI belum dipilih untuk menjalankan workflow.',
      });
    }
    if (!isAdmin && isCoarenaModelId(chosenModel)) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }

    const usesPlatformSharedKey = adapterConfig.providerKeyId.startsWith('key_platform_');
    let reservedSharedTasks = 0;
    let executedSharedTasks = 0;
    if (usesPlatformSharedKey) {
      const quotaCheck = await checkAndReserveSharedKeyQuota(req.user!.id);
      if (!quotaCheck.ok) {
        return res.status(429).json({
          error: quotaCheck.error || 'Kuota harian key platform tercapai.',
          code: 'SHARED_KEY_QUOTA_EXCEEDED',
          quota: quotaCheck.summary,
        });
      }
      reservedSharedTasks = 1;
    }

    const projRow = await asyncDb.get<{ locked_paths_json?: unknown }>(
      'SELECT locked_paths_json FROM projects WHERE id = ?',
      req.params.id
    );
    let projectLockedPaths: string[] = [];
    if (projRow?.locked_paths_json) {
      try {
        const parsed = typeof projRow.locked_paths_json === 'string'
          ? JSON.parse(projRow.locked_paths_json)
          : projRow.locked_paths_json;
        if (Array.isArray(parsed)) {
          projectLockedPaths = parsed.filter((p): p is string => typeof p === 'string' && p.trim().length > 0);
        }
      } catch {
        projectLockedPaths = [];
      }
    }

    const maxTasksPerRun =
      typeof body.maxTasksPerRun === 'number' && Number.isFinite(body.maxTasksPerRun)
        ? Math.max(1, Math.min(20, Math.floor(body.maxTasksPerRun)))
        : 4;
    const maxParallel =
      typeof body.maxParallel === 'number' && Number.isFinite(body.maxParallel)
        ? Math.max(1, Math.min(4, Math.floor(body.maxParallel)))
        : 2;

    try {
      await ensureBuiltinSkillsSyncedAsync();
      const updated = await executeEngineeringWorkflowAsync({
        projectId: req.params.id,
        workflowId: wf.id,
        projectLockedPaths,
        maxParallel,
        maxTasksPerRun,
        requireStructuredVerification: true,
        activeSecrets: [adapterConfig.apiKey],
        onCheckpoint: async (label) =>
          await createVersionSnapshotAsync(req.params.id, null, label.slice(0, 120)),
        taskExecutor: async ({ task, rolePromptContext, roleContext, signal }) => {
          if (usesPlatformSharedKey) {
            if (executedSharedTasks >= reservedSharedTasks) {
              const taskQuota = await checkAndReserveSharedKeyQuota(req.user!.id);
              if (!taskQuota.ok) {
                return {
                  ok: false,
                  summary: '',
                  error: taskQuota.error || 'Kuota harian key platform tercapai.',
                  buildRan: false,
                  buildOk: false,
                  testRan: false,
                  testOk: false,
                };
              }
              reservedSharedTasks += 1;
            }
            executedSharedTasks += 1;
          }
          const promptText = [
            rolePromptContext,
            `Selesaikan tugas: ${task.title}`,
            task.description ? `Detail: ${task.description}` : '',
            task.ownedFiles.length > 0 ? `Fokus pada file: ${task.ownedFiles.join(', ')}` : '',
          ]
            .filter(Boolean)
            .join('\n\n');

          const subRes = await runSubagentTurn({
            projectId: req.params.id,
            workflowId: wf.id,
            role: task.assignedRole,
            prompt: promptText,
            state: roleContext.state,
            ownedFiles: task.ownedFiles,
            enforceOwnedFiles: roleContext.enforceOwnedFiles,
            useWorktree: maxParallel > 1 && task.ownedFiles.length === 0 && task.stage === 'IMPLEMENTATION',
            maxSteps: 18,
            adapterConfig,
            modelId: chosenModel,
            signal,
            activeSecrets: [adapterConfig.apiKey],
          });

          if (adapterConfig.providerKeyId.startsWith('key_platform_')) {
            const usedTokens = (subRes.tokensIn || 0) + (subRes.tokensOut || 0);
            await recordSharedKeyCompletionUsage(
              req.user!.id,
              usedTokens,
              subRes.estimatedCostUsd || 0,
              new Date(),
              0
            ).catch(() => {});
          }

          if (signal.aborted) {
            return {
              ok: false,
              summary: '',
              error: 'Workflow dibatalkan saat tugas sedang dijalankan.',
              buildRan: subRes.buildRan,
              buildOk: subRes.buildOk,
              testRan: subRes.testRan,
              testOk: subRes.testOk,
            };
          }

          const hasRealEvidence = subRes.verificationEvidence.length > 0;
          const primaryEvidence =
            subRes.verificationEvidence[0] ||
            (subRes.buildOk ? 'build_project:success' : subRes.testOk ? 'run_tests:success' : '');
          const criteriaEvaluations = task.acceptanceCriteria.map((criterion) => {
            const lower = criterion.toLowerCase();
            let ev: string;
            if (/\b(test|pengujian|node --test)\b/.test(lower)) {
              ev = subRes.testOk ? 'run_tests:success' : subRes.verificationEvidence.find((e) => e.startsWith('run_tests:')) || '';
            } else if (/\b(build|kompilasi|release)\b/.test(lower)) {
              ev = subRes.buildOk ? 'build_project:success' : subRes.verificationEvidence.find((e) => e.startsWith('build_project:')) || '';
            } else if (/\b(review|read-only|regression|diff)\b/.test(lower)) {
              ev = subRes.ok ? (primaryEvidence || `subagent_review:${subRes.role}`) : '';
            } else {
              ev = subRes.ok && hasRealEvidence ? primaryEvidence : '';
            }
            return {
              criterion,
              met: Boolean(subRes.ok && ev),
              ...(ev ? { evidence: ev } : {}),
            };
          });

          return {
            ok: subRes.ok,
            summary: subRes.summary.slice(0, 800),
            error: subRes.ok ? undefined : subRes.error || 'Eksekusi subagent workflow gagal.',
            buildRan: subRes.buildRan,
            buildOk: subRes.buildOk,
            testRan: subRes.testRan,
            testOk: subRes.testOk,
            verification: {
              changedFiles: subRes.changedFiles,
              build: { executed: subRes.buildRan, passed: subRes.buildOk },
              tests: { executed: subRes.testRan, passed: subRes.testOk },
              acceptanceCriteria: criteriaEvaluations,
              verificationEvidence: subRes.verificationEvidence,
              failureReasons: subRes.ok ? [] : [subRes.error || 'Eksekusi subagent gagal.'],
            },
          };
        },
      });
      return res.json({ workflow: updated });
    } catch (err) {
      if (err instanceof WorkflowConcurrencyError || err instanceof WorkflowStateConflictError) {
        return res.status(409).json({
          error: scrubSecrets(err.message, [adapterConfig.apiKey]),
          code: err.code,
        });
      }
      return res.status(500).json({
        error: scrubSecrets(err instanceof Error ? err.message : 'Gagal menjalankan workflow.', [adapterConfig.apiKey]),
      });
    } finally {
      if (usesPlatformSharedKey && reservedSharedTasks > executedSharedTasks) {
        const unused = reservedSharedTasks - executedSharedTasks;
        for (let i = 0; i < unused; i += 1) {
          await releaseSharedKeyQuotaReservation(req.user!.id).catch(() => {});
        }
      }
    }
    } finally {
      chatAdmittingProjects.delete(req.params.id);
    }
  }));

  app.post('/api/projects/:id/workflows/:workflowId/approve', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    const editedTasks = Array.isArray((req.body || {}).tasks)
      ? (req.body.tasks as Array<{ id: string; title?: string; description?: string; acceptanceCriteria?: string[] }>)
      : undefined;
    try {
      const workflow = await approveEngineeringWorkflowAsync(req.params.id, req.params.workflowId, editedTasks);
      if (!workflow) {
        return res.status(404).json({ error: 'Workflow proyek tidak ditemukan.' });
      }
      return res.json({ workflow });
    } catch (err) {
      if (err instanceof WorkflowStateConflictError) {
        return res.status(409).json({ error: err.message, code: err.code });
      }
      throw err;
    }
  }));

  app.post('/api/projects/:id/workflows/:workflowId/resume', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    const workflow = await resumeEngineeringWorkflowAsync(req.params.id, req.params.workflowId);
    if (!workflow) {
      return res.status(404).json({ error: 'Workflow proyek tidak ditemukan.' });
    }
    return res.json({ workflow });
  }));

  app.post('/api/projects/:id/workflows/:workflowId/cancel', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    const body = req.body && typeof req.body === 'object' ? (req.body as { reason?: unknown }) : {};
    const rawReason =
      typeof body.reason === 'string'
        ? Array.from(body.reason)
            .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? ' ' : ch))
            .join('')
            .trim()
        : '';
    const cleanReason = rawReason ? rawReason.slice(0, 240) : 'Dibatalkan oleh pengguna.';
    const workflow = await cancelEngineeringWorkflowAsync(req.params.id, req.params.workflowId, cleanReason);
    if (!workflow) {
      return res.status(404).json({ error: 'Workflow proyek tidak ditemukan.' });
    }
    return res.json({ ok: true, workflow });
  }));

  app.post('/api/projects/:id/workflows/:workflowId/rollback', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    if (
      hasActiveSession(req.params.id) ||
      chatAdmittingProjects.has(req.params.id) ||
      hasActiveWorkflowExecution(req.params.id, req.params.workflowId)
    ) {
      return res.status(409).json({
        error: 'Rollback ditolak saat eksekusi agen/workflow sedang berjalan. Batalkan eksekusi aktif terlebih dahulu.',
        code: 'WORKFLOW_ACTIVE_EXECUTION',
      });
    }

    chatAdmittingProjects.add(req.params.id);
    try {
      const result = await rollbackEngineeringWorkflowAsync({
        projectId: req.params.id,
        workflowId: req.params.workflowId,
        hydrateSnapshot: (snapshotJson) => hydrateVersionSnapshotAsync(req.params.id, snapshotJson),
        restoreSnapshot: (snapshot) => restoreWorkspaceSnapshotMapAsync(req.params.id, snapshot),
      });
      if (!result) {
        return res.status(404).json({ error: 'Workflow proyek tidak ditemukan.' });
      }
      invalidatePreviewCache(req.params.id);
      return res.json({
        ok: true,
        restoredFiles: result.restoredFiles,
        checkpointVersionId: result.checkpointVersionId,
        rolledBackAt: result.rolledBackAt,
        workflow: result.workflow,
      });
    } catch (err) {
      if (err instanceof WorkflowStateConflictError) {
        if (err.code === 'MISSING_CHECKPOINT') {
          return res.status(400).json({ error: err.message, code: err.code });
        }
        if (err.code === 'CHECKPOINT_NOT_FOUND') {
          return res.status(404).json({ error: err.message, code: err.code });
        }
        return res.status(409).json({ error: err.message, code: err.code });
      }
      throw err;
    } finally {
      chatAdmittingProjects.delete(req.params.id);
    }
  }));

  app.get('/api/projects/:id/engineering-memory', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    if (refresh) {
      await refreshProjectCodeIndexAsync(req.params.id);
    }
    const memory = await getEngineeringMemoryAsync(req.params.id);
    return res.json({ memory });
  }));


}
