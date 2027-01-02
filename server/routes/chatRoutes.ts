import fs from 'node:fs';
import path from 'node:path';
import type { Express } from 'express';
import type { ModelTier, ProviderType } from '../../src/types';
import {
  formatAttachmentSize,
  MAX_CHAT_ATTACHMENTS_PER_MESSAGE,
  MAX_CHAT_ATTACHMENT_BYTES,
  sanitizeAttachmentFilename,
  validateChatAttachmentMeta,
} from '../../shared/chatAttachments';
import { compactProjectMessagesHistoryAsync } from '../agent/contextCompaction';
import {
  getActiveSessionCount,
  hasActiveSession,
  runAgentTurn,
  stopAgentSession,
} from '../agent/orchestrator';
import { extractPdfText } from '../agent/pdfTextExtract';
import {
  listPendingInteractionsForProject,
  resolveCheckpointExtension,
  resolvePlanApproval,
  resolveUserQuestion,
  type EditablePlanStep,
} from '../agent/interactionGate';
import { listPendingApprovalsForProject, resolveToolApproval } from '../agent/permissionGate';
import { type RouteCandidate } from '../agent/router';
import { listResumableTurnCheckpointsAsync } from '../agent/turnCheckpoint';
import { asyncDb } from '../db';
import { normalizeServerLocale, tServer } from '../i18n';
import type { AuthMiddleware, AuthedRequest } from '../middleware/auth';
import { asyncHandler, chatJsonParser, normalizeJsonBody } from '../middleware/httpHelpers';
import { chatRateLimiter } from '../middleware/rateLimiter';
import { getWorkspacePaths } from '../runtime/sandbox';
import { validateTenantWorkspacePath } from '../security';
import {
  buildPlatformFallbackAdapterConfig,
  canUserAccessProvider,
  DEFAULT_LOCAL_PROVIDER_URLS,
  getCachedModels,
  getProviderAdapter,
  isAdminOnlyProvider,
  isAdminUser,
  isCoarenaHostnameUrl,
  isCoarenaKeyReference,
  isCoarenaModelId,
  isLocalProviderId,
  loadModelCatalog,
  PROVIDER_ADMIN_ONLY_CODE,
  PROVIDER_ADMIN_ONLY_ERROR,
  resolveEffectiveProviderConfig,
  type ProviderAdapterConfig,
} from '../providers';
import {
  checkAndReserveSharedKeyQuota,
  getSharedKeyQuotaStatus,
  recordSharedKeyCompletionUsage,
} from '../providers/sharedQuota';
import { getSecretsToScrub, sanitizeOllamaModelOptions } from '../providers/types';
import { computeRuntimeResourceBudget } from '../runtime/resourceBudget';
import {
  MASTER_KEY_MISSING_ERROR,
  scrubSecrets,
  validateCustomBaseUrl,
  validateLocalProviderUrl,
  validateProviderChatPath,
  validateProviderExtraHeaders,
  validateProviderHeaderName,
} from '../security';
import { dispatchSlashCommandAsync } from '../agent/slashCommands';
import {
  getAllUserSecrets,
  getUserByokAdapterConfigs,
  resolveAdapterConfigFromRow,
} from '../services/providerKeyService';
import type { SkillInvocationMode } from '../skills';
import { ensureBuiltinSkillsSyncedAsync } from './skillRoutes';

export interface ChatRoutesDeps {
  auth: AuthMiddleware;
  chatAdmittingProjects: Set<string>;
}

export function registerChatRoutes(app: Express, deps: ChatRoutesDeps): void {
  const { requireAuth, requireProjectOwner } = deps.auth;
  const { chatAdmittingProjects } = deps;

  app.post('/api/projects/:id/chat', requireAuth, requireProjectOwner, chatRateLimiter, chatJsonParser, normalizeJsonBody, asyncHandler(async (req: AuthedRequest, res) => {
    const reqLocale = normalizeServerLocale(
      (req.body as { locale?: unknown })?.locale ?? req.user?.locale,
      typeof req.headers['accept-language'] === 'string' ? req.headers['accept-language'] : undefined
    );

    // Reject concurrent chat turns on the same project explicitly with HTTP 409
    if (hasActiveSession(req.params.id) || chatAdmittingProjects.has(req.params.id)) {
      return res.status(409).json({
        error: tServer(reqLocale, 'errSessionActive'),
        code: 'AGENT_SESSION_ACTIVE',
      });
    }
    const chatAdmissionProjectId = req.params.id;
    chatAdmittingProjects.add(chatAdmissionProjectId);
    try {

    const {
      prompt,
      mode = 'build',
      providerKeyId,
      modelId,
      imageBase64,
      imageMimeType,
      localProviderConfig,
      ollamaOptions: rawTopLevelOllamaOptions,
      skillMode: rawSkillMode,
      selectedSkillNames: rawSelectedSkillNames,
      disableAllSkills: rawDisableAllSkills,
      requirePlanApproval: rawRequirePlanApproval,
      maxSteps: rawMaxSteps,
      maxTurnCostUsd: rawMaxTurnCostUsd,
      resumeCheckpointId: rawResumeCheckpointId,
    } = req.body as {
      prompt?: unknown;
      mode?: 'build' | 'discuss';
      providerKeyId?: string;
      modelId?: string;
      imageBase64?: unknown;
      imageMimeType?: unknown;
      ollamaOptions?: unknown;
      skillMode?: SkillInvocationMode;
      selectedSkillNames?: string[];
      disableAllSkills?: boolean;
      requirePlanApproval?: unknown;
      maxSteps?: unknown;
      maxTurnCostUsd?: unknown;
      resumeCheckpointId?: unknown;
      recoveryMode?: unknown;
      attachments?: unknown;
      localProviderConfig?: {
        provider: ProviderType;
        label: string;
        apiKey: string;
        tierDeclared: ModelTier;
        baseUrl?: string;
        authHeader?: string;
        chatPath?: string;
        streamConnectTimeoutMs?: number | null;
        contextWindow?: number | null;
        ollamaOptions?: unknown;
      };
    };

    const skillMode: SkillInvocationMode =
      rawSkillMode === 'manual' || rawSkillMode === 'advanced' ? rawSkillMode : 'auto';
    const selectedSkillNames = Array.isArray(rawSelectedSkillNames)
      ? rawSelectedSkillNames
          .filter((s): s is string => typeof s === 'string')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
          .slice(0, 10)
      : undefined;
    const disableAllSkills = Boolean(rawDisableAllSkills);

    const rawAttachments = Array.isArray((req.body as { attachments?: unknown }).attachments)
      ? ((req.body as { attachments: Array<Record<string, unknown>> }).attachments)
      : [];
    if (rawAttachments.length > MAX_CHAT_ATTACHMENTS_PER_MESSAGE) {
      return res.status(400).json({
        error: `Maksimal ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} lampiran per pesan.`,
      });
    }

    const validatedImages: Array<{ base64: string; mimeType: string; name?: string }> = [];
    const savedFileAttachments: Array<{
      name: string;
      mimeType: string;
      sizeBytes: number;
      workspacePath: string;
      extractedPath?: string;
    }> = [];

    for (const att of rawAttachments) {
      const attName = typeof att?.name === 'string' && att.name.trim() ? att.name.trim() : 'lampiran';
      const attMime = typeof att?.mimeType === 'string' ? att.mimeType.trim().toLowerCase() : 'application/octet-stream';
      const attBase64Raw = typeof att?.base64 === 'string' ? att.base64.trim() : '';
      const attBase64 = attBase64Raw.replace(/^data:[^;]+;base64,/i, '');
      if (!attBase64) {
        return res.status(400).json({ error: `Lampiran "${attName}" tidak berisi data base64 yang valid.` });
      }
      if (attBase64.length > Math.ceil((MAX_CHAT_ATTACHMENT_BYTES * 4) / 3) + 64) {
        return res.status(400).json({
          error: `Lampiran "${attName}" melebihi batas maksimal 5 MB.`,
        });
      }
      const decodedBuf = Buffer.from(attBase64, 'base64');
      const metaCheck = validateChatAttachmentMeta(attName, attMime, decodedBuf.byteLength);
      if (!metaCheck.ok) {
        return res.status(400).json({ error: metaCheck.error || `Lampiran "${attName}" ditolak.` });
      }
      if (metaCheck.kind === 'image') {
        validatedImages.push({ base64: attBase64, mimeType: attMime, name: attName });
      } else {
        const { workspaceDir } = getWorkspacePaths(req.params.id);
        const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
        const safeFile = `${stamp}_${sanitizeAttachmentFilename(attName)}`;
        const relPath = `.carmen_attachments/${safeFile}`;
        const pathCheck = validateTenantWorkspacePath(workspaceDir, relPath);
        if (!pathCheck.valid || !pathCheck.resolvedPath) {
          return res.status(400).json({ error: pathCheck.reason || 'Path lampiran tidak valid.' });
        }
        fs.mkdirSync(path.dirname(pathCheck.resolvedPath), { recursive: true });
        fs.writeFileSync(pathCheck.resolvedPath, decodedBuf);

        let extractedRel: string | undefined;
        if (attName.toLowerCase().endsWith('.pdf') || attMime === 'application/pdf') {
          const pdf = extractPdfText(decodedBuf, 12_000);
          extractedRel = `${relPath}.extracted.txt`;
          const pdfTextContent = pdf.isLikelyScanned
            ? `[PDF ${attName}: ${pdf.pageCountEstimate} halaman — kemungkinan hasil scan/gambar tanpa lapisan teks.]`
            : `[Ekstrak PDF ${attName} (${pdf.pageCountEstimate} halaman)]\n\n${pdf.text}`;
          fs.writeFileSync(`${pathCheck.resolvedPath}.extracted.txt`, pdfTextContent, 'utf8');
        }
        savedFileAttachments.push({
          name: attName,
          mimeType: attMime,
          sizeBytes: decodedBuf.byteLength,
          workspacePath: relPath,
          ...(extractedRel ? { extractedPath: extractedRel } : {}),
        });
      }
    }

    // Strict input validation on prompt and optional image attachment
    const hasAnyAttachment =
      validatedImages.length > 0 ||
      savedFileAttachments.length > 0 ||
      (typeof imageBase64 === 'string' && imageBase64.length > 0);
    if (typeof prompt !== 'string' || (!prompt.trim() && !hasAnyAttachment)) {
      return res.status(400).json({ error: tServer(reqLocale, 'errInvalidPrompt') });
    }
    const maxPromptCharsInitial =
      localProviderConfig && typeof localProviderConfig === 'object' && localProviderConfig.provider === 'ollama'
        ? 1_000_000
        : 100_000;
    if (prompt.length > maxPromptCharsInitial && !(providerKeyId && !localProviderConfig)) {
      return res.status(400).json({
        error: tServer(reqLocale, 'errPromptTooLong', {
          max: maxPromptCharsInitial.toLocaleString(reqLocale === 'en' ? 'en-US' : 'id-ID'),
        }),
      });
    }

    let validatedImageBase64: string | undefined;
    let validatedImageMimeType: string | undefined;
    const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
    if (imageBase64 !== undefined && imageBase64 !== null && imageBase64 !== '') {
      if (typeof imageBase64 !== 'string') {
        return res.status(400).json({ error: tServer(reqLocale, 'errImageMustBeBase64') });
      }
      const cleanRaw = imageBase64.replace(/^data:[^;]+;base64,/i, '');
      if (cleanRaw.length > Math.ceil((MAX_CHAT_ATTACHMENT_BYTES * 4) / 3) + 64) {
        return res.status(400).json({
          error: 'Gambar melebihi batas maksimal 5 MB.',
        });
      }
      const decodedBytes = Buffer.from(cleanRaw, 'base64').byteLength;
      if (decodedBytes > MAX_CHAT_ATTACHMENT_BYTES) {
        return res.status(400).json({
          error: `Gambar melebihi batas maksimal 5 MB (${formatAttachmentSize(decodedBytes)}).`,
        });
      }
      const cleanMime = typeof imageMimeType === 'string' ? imageMimeType.trim().toLowerCase() : 'image/png';
      if (!ALLOWED_IMAGE_MIME.has(cleanMime)) {
        return res.status(400).json({ error: tServer(reqLocale, 'errUnsupportedImage') });
      }
      validatedImageBase64 = cleanRaw;
      validatedImageMimeType = cleanMime;
      if (validatedImages.length === 0) {
        validatedImages.push({ base64: cleanRaw, mimeType: cleanMime });
      }
    } else if (validatedImages.length > 0) {
      validatedImageBase64 = validatedImages[0].base64;
      validatedImageMimeType = validatedImages[0].mimeType;
    }

    const isAdmin = isAdminUser(req.user);

    let effectivePrompt = prompt.trim() || (reqLocale === 'en' ? 'Please review the attached file(s).' : 'Mohon periksa lampiran berikut.');
    if (savedFileAttachments.length > 0) {
      const manifestLines = ['\n\n[Lampiran File di Workspace]'];
      for (const f of savedFileAttachments) {
        const readTarget = f.extractedPath || f.workspacePath;
        manifestLines.push(
          `- ${f.name} (${formatAttachmentSize(f.sizeBytes)}, tersimpan di \`${f.workspacePath}\`) — gunakan \`read_file("${readTarget}")\` untuk membaca isinya.`
        );
      }
      effectivePrompt = `${effectivePrompt}${manifestLines.join('\n')}`;
    }
    let effectiveMode: 'build' | 'discuss' = mode === 'discuss' ? 'discuss' : 'build';

    if (effectivePrompt.startsWith('/')) {
      const userSecretsForSlash = await getAllUserSecrets(req.user!.id).catch(() => []);
      const slash = await dispatchSlashCommandAsync({
        projectId: req.params.id,
        userId: req.user!.id,
        rawPrompt: effectivePrompt,
        locale: reqLocale,
        activeSecrets: userSecretsForSlash,
        isAdmin,
      });
      if (slash.kind === 'instant') {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.flushHeaders?.();
        const instantId = `msg_${crypto.randomUUID().slice(0, 12)}`;
        res.write(`event: text_delta\ndata: ${JSON.stringify({ text: slash.text })}\n\n`);
        res.write(
          `event: done\ndata: ${JSON.stringify({
            messageId: instantId,
            text: slash.text,
            tokensIn: 0,
            tokensOut: 0,
            estimatedCostUsd: 0,
            stopReason: 'instant_command',
            canContinue: false,
            clearLocal: Boolean(slash.clearLocal),
            instantCommand: true,
          })}\n\n`
        );
        res.end();
        return;
      }
      if (slash.kind === 'rewrite') {
        effectivePrompt = slash.prompt;
        if (slash.mode) effectiveMode = slash.mode;
        if (slash.requirePlanApproval) {
          (req.body as { requirePlanApproval?: boolean }).requirePlanApproval = true;
        }
      }
    }

    if (!isAdmin && typeof modelId === 'string' && isCoarenaModelId(modelId)) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }
    if (!isAdmin && typeof providerKeyId === 'string' && isCoarenaKeyReference(providerKeyId)) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }
    let adapterConfig: ProviderAdapterConfig | null = null;
    const localProviderKeyless =
      Boolean(localProviderConfig) &&
      typeof localProviderConfig === 'object' &&
      isLocalProviderId(localProviderConfig.provider) &&
      !(typeof localProviderConfig.apiKey === 'string' && localProviderConfig.apiKey.trim());
    if (localProviderKeyless && localProviderConfig) {
      // Keyless Ollama / LM Studio: synthesize a sentinel key (never sent upstream, see buildLocalHeaders)
      localProviderConfig.apiKey = `${localProviderConfig.provider}-local`;
    }
    if (localProviderConfig && typeof localProviderConfig === 'object' && typeof localProviderConfig.apiKey === 'string' && localProviderConfig.apiKey.trim()) {
      if (
        !localProviderConfig.provider ||
        !['anthropic', 'openai', 'openrouter', 'groq', 'gemini', 'coarena', 'ollama', 'lmstudio', 'custom'].includes(
          localProviderConfig.provider
        )
      ) {
        return res.status(400).json({ error: 'Provider lokal tidak valid.' });
      }
      if (!canUserAccessProvider(req.user, localProviderConfig.provider, localProviderConfig.baseUrl)) {
        return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
      }
      let normalizedLocalBaseUrl: string | undefined;
      if (localProviderConfig.provider === 'custom') {
        const check = validateCustomBaseUrl(typeof localProviderConfig.baseUrl === 'string' ? localProviderConfig.baseUrl : '');
        if (!check.valid) {
          return res.status(400).json({ error: check.error || 'Base URL Custom Provider tidak valid.' });
        }
        normalizedLocalBaseUrl = check.normalized;
      } else if (isLocalProviderId(localProviderConfig.provider)) {
        const candidate =
          typeof localProviderConfig.baseUrl === 'string' && localProviderConfig.baseUrl.trim()
            ? localProviderConfig.baseUrl
            : DEFAULT_LOCAL_PROVIDER_URLS[localProviderConfig.provider];
        const check = validateLocalProviderUrl(candidate);
        if (!check.valid) {
          return res.status(400).json({ error: check.error || 'Base URL provider lokal tidak valid.' });
        }
        normalizedLocalBaseUrl = check.normalized;
      } else if (
        localProviderConfig.provider === 'coarena' &&
        typeof localProviderConfig.baseUrl === 'string' &&
        localProviderConfig.baseUrl.trim()
      ) {
        const check = validateCustomBaseUrl(localProviderConfig.baseUrl);
        if (!check.valid) {
          return res.status(400).json({ error: check.error || 'Base URL Coarena AI tidak valid.' });
        }
        normalizedLocalBaseUrl = check.normalized;
      }
      let normalizedLocalAuthHeader: string | undefined;
      if (typeof localProviderConfig.authHeader === 'string' && localProviderConfig.authHeader.trim()) {
        const authCheck = validateProviderHeaderName(localProviderConfig.authHeader);
        if (!authCheck.valid) {
          return res.status(400).json({ error: authCheck.error });
        }
        normalizedLocalAuthHeader = authCheck.normalized;
      }
      const localChatPathCheck = validateProviderChatPath(
        typeof localProviderConfig.chatPath === 'string' ? localProviderConfig.chatPath : '/chat/completions'
      );
      if (!localChatPathCheck.valid) {
        return res.status(400).json({ error: localChatPathCheck.error });
      }
      const localRaw = localProviderConfig as Record<string, unknown>;
      const localExtraHeadersCheck = validateProviderExtraHeaders(localRaw.extraHeaders);
      if (!localExtraHeadersCheck.valid) {
        return res.status(400).json({ error: localExtraHeadersCheck.error });
      }
      const localCustomModels = Array.isArray(localRaw.customModels)
        ? localRaw.customModels.filter((m): m is string => typeof m === 'string').map((m) => m.trim()).filter(Boolean)
        : undefined;
      const localSupportsTools =
        localRaw.supportsTools === 'yes' || localRaw.supportsTools === 'no' || localRaw.supportsTools === 'unknown'
          ? localRaw.supportsTools
          : undefined;
      const localSupportsVision =
        localRaw.supportsVision === 'yes' || localRaw.supportsVision === 'no' || localRaw.supportsVision === 'unknown'
          ? localRaw.supportsVision
          : undefined;
      const sanitizedLocalOllamaOptions =
        localProviderConfig.provider === 'ollama'
          ? sanitizeOllamaModelOptions(localRaw.ollamaOptions ?? rawTopLevelOllamaOptions)
          : undefined;

      adapterConfig = {
        providerKeyId: 'local_device',
        provider: localProviderConfig.provider,
        label: (typeof localProviderConfig.label === 'string' ? localProviderConfig.label.trim().slice(0, 80) : '') || localProviderConfig.provider,
        apiKey: localProviderConfig.apiKey.trim(),
        tierDeclared:
          localProviderConfig.tierDeclared === 'free' || localProviderConfig.tierDeclared === 'paid' || localProviderConfig.tierDeclared === 'unknown'
            ? localProviderConfig.tierDeclared
            : 'unknown',
        baseUrl: normalizedLocalBaseUrl,
        authHeader: normalizedLocalAuthHeader,
        chatPath: localChatPathCheck.normalized,
        customModels: localCustomModels,
        ...(localExtraHeadersCheck.normalized ? { extraHeaders: localExtraHeadersCheck.normalized } : {}),
        supportsTools: localSupportsTools,
        supportsVision: localSupportsVision,
        ...(sanitizedLocalOllamaOptions ? { ollamaOptions: sanitizedLocalOllamaOptions } : {}),
      };
    } else {
      const userByokConfigs = await getUserByokAdapterConfigs(req.user!.id, { allowAdminOnly: isAdmin });
      const resolved = resolveEffectiveProviderConfig({
        userByokConfigs,
        requestedProviderKeyId: providerKeyId,
        allowAdminOnly: isAdmin,
      });

      if (resolved) {
        adapterConfig = resolved;
      } else if (providerKeyId) {
        // Check if an encrypted user key failed decryption specifically so we return 503 with clear error
        const rawRow = await asyncDb.get<Record<string, unknown>>(
          'SELECT * FROM provider_keys WHERE id = ? AND user_id = ?',
          providerKeyId,
          req.user!.id
        );
        if (rawRow) {
          if (
            !isAdmin &&
            (isAdminOnlyProvider(rawRow.provider) ||
              rawRow.is_disabled === true ||
              rawRow.is_disabled === 1 ||
              isCoarenaHostnameUrl(rawRow.base_url))
          ) {
            return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
          }
          try {
            adapterConfig = resolveAdapterConfigFromRow(rawRow);
          } catch (err) {
            return res.status(503).json({
              error: err instanceof Error ? err.message : MASTER_KEY_MISSING_ERROR,
            });
          }
        }
      }

      if (!adapterConfig) {
        return res.status(400).json({
          error: 'Belum ada API key provider yang terhubung. Tambahkan key di Pengaturan > Provider & Key atau atur key platform di .env.',
        });
      }
      if (!canUserAccessProvider(req.user, adapterConfig.provider, adapterConfig.baseUrl)) {
        return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
      }
      if (adapterConfig.provider === 'ollama') {
        const sanitizedOllama = sanitizeOllamaModelOptions(rawTopLevelOllamaOptions);
        if (sanitizedOllama) {
          adapterConfig = {
            ...adapterConfig,
            ollamaOptions: { ...(adapterConfig.ollamaOptions || {}), ...sanitizedOllama },
          };
        }
      }
    }

    const maxPromptCharsFinal = adapterConfig.provider === 'ollama' ? 1_000_000 : 100_000;
    if (prompt.length > maxPromptCharsFinal) {
      return res.status(400).json({
        error: `Prompt melebihi batas maksimal ${maxPromptCharsFinal.toLocaleString('id-ID')} karakter.`,
      });
    }

    const defaultModelForProvider =
      (getCachedModels(adapterConfig.providerKeyId) || []).find((m) => !m.isNonChat)?.id ||
      adapterConfig.customModels?.[0] ||
      loadModelCatalog().find((e) => e.provider === adapterConfig.provider)?.modelId ||
      '';
    const chosenModel = (typeof modelId === 'string' ? modelId : '').trim() || defaultModelForProvider;
    if (!chosenModel) {
      return res.status(400).json({
        error: 'Model AI belum dipilih. Pilih model pada pemilih model atau Pengaturan terlebih dahulu.',
      });
    }
    if (!isAdmin && isCoarenaModelId(chosenModel)) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }

    // Build ordered fallback candidates strictly from:
    //   (1) user's explicitly configured fallback model ("Model cadangan"), and
    //   (2) cached secondary models on the SAME provider key.
    // Never silently send user prompts/code to unrelated provider keys or call listModels() in the chat hot path.
    const fallbackCandidates: RouteCandidate[] = [];
    if (!localProviderConfig) {
      const seenRoutes = new Set<string>([`${adapterConfig.providerKeyId}::${chosenModel}`]);
      const pushCandidate = (cfg: ProviderAdapterConfig, candModel: string, priority: number) => {
        if (!canUserAccessProvider(req.user, cfg.provider, cfg.baseUrl)) return;
        if (!isAdmin && isCoarenaModelId(candModel)) return;
        const k = `${cfg.providerKeyId}::${candModel}`;
        if (seenRoutes.has(k)) return;
        seenRoutes.add(k);
        const cachedMeta = (getCachedModels(cfg.providerKeyId) || []).find((m) => m.id === candModel);
        const caps = getProviderAdapter(cfg.provider).capabilities(candModel, cfg);
        const effectiveToolCalling = cachedMeta?.toolCalling ?? caps.toolCalling;
        const effectiveMaxContext =
          typeof cachedMeta?.maxContext === 'number' ? cachedMeta.maxContext : caps.maxContext;
        fallbackCandidates.push({
          adapterConfig: cfg,
          modelId: candModel,
          priority,
          supportsTools: effectiveToolCalling !== 'no',
          maxContext: effectiveMaxContext,
        });
      };

      // 1) User's explicitly configured fallback model ("Model cadangan") ALWAYS gets highest backup priority (500)
      const userFallbackKeyId = req.user!.fallbackProviderKeyId;
      const userFallbackModelId = req.user!.fallbackModelId;
      if (userFallbackKeyId && userFallbackModelId) {
        if (userFallbackKeyId.startsWith('key_platform_')) {
          if (isAdmin || !isCoarenaKeyReference(userFallbackKeyId)) {
            const platProvider = userFallbackKeyId.slice('key_platform_'.length) as import('../../src/types').BuiltInProviderId;
            const platCfg = buildPlatformFallbackAdapterConfig(platProvider, process.env, { allowAdminOnly: isAdmin });
            if (platCfg) {
              pushCandidate(platCfg, userFallbackModelId, 500);
            }
          }
        } else {
          const fbRow = await asyncDb.get<Record<string, unknown>>(
            'SELECT * FROM provider_keys WHERE id = ? AND user_id = ? AND is_disabled = FALSE',
            userFallbackKeyId,
            req.user!.id
          );
          if (fbRow && (isAdmin || (!isAdminOnlyProvider(fbRow.provider) && !isCoarenaHostnameUrl(fbRow.base_url)))) {
            try {
              pushCandidate(resolveAdapterConfigFromRow(fbRow), userFallbackModelId, 500);
            } catch {
              // Skip undecryptable fallback key
            }
          }
        }
      }

      // 2) Add secondary models from cached discovery for the ACTIVE provider key only (priority 60)
      const activeCached = getCachedModels(adapterConfig.providerKeyId) || [];
      let activeSameKeyAdded = 0;
      for (const m of activeCached) {
        if (m.isNonChat) continue;
        if (activeSameKeyAdded >= 6) break;
        const before = seenRoutes.size;
        pushCandidate(adapterConfig, m.id, 60);
        if (seenRoutes.size > before) activeSameKeyAdded += 1;
      }
    }

    const runtimeBudget = computeRuntimeResourceBudget();
    let pendingAdmittingOnly = 0;
    for (const pid of chatAdmittingProjects) {
      if (pid !== chatAdmissionProjectId && !hasActiveSession(pid)) {
        pendingAdmittingOnly += 1;
      }
    }
    const effectiveConcurrent = getActiveSessionCount() + pendingAdmittingOnly;
    if (!hasActiveSession(req.params.id) && effectiveConcurrent >= runtimeBudget.maxConcurrentAgentSessions) {
      return res.status(429).json({
        error: `Kapasitas sesi AI bersamaan penuh (${effectiveConcurrent}/${runtimeBudget.maxConcurrentAgentSessions}). Tunggu salah satu giliran selesai.`,
        code: 'AGENT_CAPACITY_EXCEEDED',
      });
    }

    // Enforce server-side shared-key daily request/token/cost quotas before executing platform .env fallback turns
    const usesPlatformSharedKey = !localProviderConfig && adapterConfig.providerKeyId.startsWith('key_platform_');
    if (usesPlatformSharedKey) {
      const quotaCheck = await checkAndReserveSharedKeyQuota(req.user!.id);
      if (!quotaCheck.ok) {
        return res.status(429).json({
          error: quotaCheck.error || 'Kuota harian key platform tercapai.',
          code: 'SHARED_KEY_QUOTA_EXCEEDED',
          quota: quotaCheck.summary,
        });
      }
    } else if (!localProviderConfig && fallbackCandidates.some((c) => c.adapterConfig.providerKeyId.startsWith('key_platform_'))) {
      // Strip platform fallback candidates if the user's daily shared-key quota is already exhausted
      const quotaStatus = await getSharedKeyQuotaStatus(req.user!.id);
      const exhausted =
        quotaStatus.requestCount >= quotaStatus.limits.maxRequestsPerDay ||
        quotaStatus.tokensUsed >= quotaStatus.limits.maxTokensPerDay ||
        quotaStatus.estimatedCostUsd >= quotaStatus.limits.maxCostUsdPerDay ||
        (quotaStatus.globalRequestCount ?? 0) >= quotaStatus.limits.globalMaxRequestsPerDay ||
        (quotaStatus.globalTokensUsed ?? 0) >= quotaStatus.limits.globalMaxTokensPerDay ||
        (quotaStatus.globalEstimatedCostUsd ?? 0) >= quotaStatus.limits.globalMaxCostUsdPerDay;
      if (exhausted) {
        for (let idx = fallbackCandidates.length - 1; idx >= 0; idx -= 1) {
          if (fallbackCandidates[idx].adapterConfig.providerKeyId.startsWith('key_platform_')) {
            fallbackCandidates.splice(idx, 1);
          }
        }
      }
    }

    const sessionId = `sess_${crypto.randomUUID().slice(0, 12)}`;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let clientClosed = false;
    const heartbeat = setInterval(() => {
      if (!clientClosed && !res.writableEnded) {
        res.write(': ping\n\n');
      }
    }, 15_000);
    heartbeat.unref?.();

    // Client disconnect detaches SSE writer only; the agent turn finishes & persists cleanly.
    // Explicit cancellation is performed via POST /api/projects/:id/chat/stop.
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
        clearInterval(heartbeat);
      }
    });

    let actualRoutedProviderKeyId = adapterConfig.providerKeyId;
    const emit = (event: string, payload: unknown) => {
      if (event === 'done' && payload && typeof payload === 'object' && 'usedProviderKeyId' in payload) {
        const k = (payload as { usedProviderKeyId?: unknown }).usedProviderKeyId;
        if (typeof k === 'string') actualRoutedProviderKeyId = k;
      }
      if (clientClosed || res.writableEnded) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      await ensureBuiltinSkillsSyncedAsync();
      const effectiveRequirePlanApproval =
        Boolean(rawRequirePlanApproval) ||
        Boolean((req.body as { requirePlanApproval?: boolean }).requirePlanApproval);
      const parsedMaxSteps =
        typeof rawMaxSteps === 'number' && Number.isFinite(rawMaxSteps)
          ? Math.max(5, Math.min(500, Math.floor(rawMaxSteps)))
          : undefined;
      const parsedMaxTurnCostUsd =
        typeof rawMaxTurnCostUsd === 'number' && Number.isFinite(rawMaxTurnCostUsd) && rawMaxTurnCostUsd > 0
          ? Math.min(500, rawMaxTurnCostUsd)
          : undefined;
      const resumeCheckpointId =
        typeof rawResumeCheckpointId === 'string' && rawResumeCheckpointId.trim()
          ? rawResumeCheckpointId.trim()
          : undefined;
      const persistedAttachments = [
        ...validatedImages.map((img, i) => ({
          kind: 'image' as const,
          name: img.name || `gambar-${i + 1}.${img.mimeType.split('/')[1] || 'png'}`,
          mimeType: img.mimeType,
          sizeBytes: Buffer.from(img.base64, 'base64').byteLength,
          ...(img.base64.length <= 280_000
            ? { previewUrl: `data:${img.mimeType};base64,${img.base64}` }
            : {}),
        })),
        ...savedFileAttachments.map((f) => ({
          kind: 'file' as const,
          name: f.name,
          mimeType: f.mimeType,
          sizeBytes: f.sizeBytes,
          workspacePath: f.workspacePath,
        })),
      ];
      const attachmentsJson =
        persistedAttachments.length > 0 ? JSON.stringify(persistedAttachments) : null;
      const savedMsg = await runAgentTurn({
        projectId: req.params.id,
        userId: req.user!.id,
        prompt: effectivePrompt,
        locale: reqLocale,
        mode: effectiveMode,
        imageBase64: validatedImageBase64,
        imageMimeType: validatedImageMimeType,
        ...(validatedImages.length > 0 ? { images: validatedImages } : {}),
        ...(attachmentsJson ? { attachmentsJson } : {}),
        adapterConfig,
        modelId: chosenModel,
        fallbackCandidates,
        sessionId,
        skillMode,
        requestedSkillNames: selectedSkillNames,
        disableAllSkills,
        isAdmin,
        requirePlanApproval: effectiveRequirePlanApproval,
        ...(parsedMaxSteps !== undefined ? { maxSteps: parsedMaxSteps } : {}),
        ...(parsedMaxTurnCostUsd !== undefined ? { maxTurnCostUsd: parsedMaxTurnCostUsd } : {}),
        ...(resumeCheckpointId ? { resumeCheckpointId } : {}),
        recoveryMode: Boolean((req.body as { recoveryMode?: unknown }).recoveryMode),
        interactive: true,
        emit,
      });
      const routedToPlatformKey = actualRoutedProviderKeyId.startsWith('key_platform_');
      if (usesPlatformSharedKey || routedToPlatformKey) {
        const usedTokens = (savedMsg.tokensIn || 0) + (savedMsg.tokensOut || 0);
        const unreservedFallbackReq = !usesPlatformSharedKey && routedToPlatformKey ? 1 : 0;
        await recordSharedKeyCompletionUsage(
          req.user!.id,
          usedTokens,
          savedMsg.estimatedCostUsd || 0,
          new Date(),
          unreservedFallbackReq
        ).catch(() => {});
      }
    } catch (err) {
      const allChatSecrets = [
        ...getSecretsToScrub(adapterConfig),
        ...fallbackCandidates.flatMap((c) => getSecretsToScrub(c.adapterConfig)),
      ];
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err), allChatSecrets);
      emit('error', { code: 'UNKNOWN', message: msg });
    } finally {
      clearInterval(heartbeat);
      if (!res.writableEnded) res.end();
    }
    } finally {
      chatAdmittingProjects.delete(chatAdmissionProjectId);
    }
  }));

  app.post('/api/projects/:id/chat/stop', requireAuth, requireProjectOwner, (req: AuthedRequest, res) => {
    const stopped = stopAgentSession(req.params.id);
    return res.json({ ok: true, stopped });
  });

  app.get('/api/projects/:id/chat/approvals', requireAuth, requireProjectOwner, (req: AuthedRequest, res) => {
    const approvals = listPendingApprovalsForProject(req.params.id, req.user!.id);
    return res.json({ approvals });
  });

  app.post('/api/projects/:id/chat/approval', requireAuth, requireProjectOwner, (req: AuthedRequest, res) => {
    const { approvalId, decision } = (req.body || {}) as {
      approvalId?: unknown;
      decision?: unknown;
    };
    if (typeof approvalId !== 'string' || !approvalId.trim()) {
      return res.status(400).json({ error: 'approvalId wajib berupa teks dan tidak boleh kosong.' });
    }
    if (decision !== 'allow' && decision !== 'deny') {
      return res.status(400).json({ error: 'decision wajib berupa "allow" atau "deny".' });
    }
    const result = resolveToolApproval({
      approvalId: approvalId.trim(),
      projectId: req.params.id,
      userId: req.user!.id,
      decision,
    });
    if (!result.ok) {
      const status = result.code === 'APPROVAL_FORBIDDEN' ? 403 : 404;
      return res.status(status).json({ error: result.error, code: result.code });
    }
    return res.json({ ok: true, approvalId: approvalId.trim(), decision });
  });

  app.get('/api/projects/:id/chat/interactions', requireAuth, requireProjectOwner, (req: AuthedRequest, res) => {
    const pending = listPendingInteractionsForProject(req.params.id, req.user!.id);
    const approvals = listPendingApprovalsForProject(req.params.id, req.user!.id);
    return res.json({ approvals, ...pending });
  });

  app.get('/api/projects/:id/chat/checkpoints', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    const rawLimit = Number(req.query.limit || 10);
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.floor(rawLimit))) : 10;
    const checkpoints = await listResumableTurnCheckpointsAsync(req.params.id, req.user!.id, limit);
    return res.json({ checkpoints });
  }));

  app.post('/api/projects/:id/chat/compact', requireAuth, requireProjectOwner, asyncHandler(async (req: AuthedRequest, res) => {
    const result = await compactProjectMessagesHistoryAsync(req.params.id);
    return res.json({ ok: true, ...result });
  }));

  app.post('/api/projects/:id/chat/plan-decision', requireAuth, requireProjectOwner, (req: AuthedRequest, res) => {
    const { requestId, decision, feedback, editedSteps } = (req.body || {}) as {
      requestId?: unknown;
      decision?: unknown;
      feedback?: unknown;
      editedSteps?: unknown;
    };
    if (typeof requestId !== 'string' || !requestId.trim()) {
      return res.status(400).json({ error: 'requestId wajib berupa teks dan tidak boleh kosong.' });
    }
    if (decision !== 'approve' && decision !== 'revise' && decision !== 'reject') {
      return res.status(400).json({ error: 'decision wajib berupa "approve", "revise", atau "reject".' });
    }
    const cleanSteps = Array.isArray(editedSteps)
      ? editedSteps
          .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
          .map((s): EditablePlanStep => ({
            id: typeof s.id === 'string' ? s.id.trim().slice(0, 40) : '',
            title: typeof s.title === 'string' ? s.title.trim().slice(0, 200) : '',
            phase:
              s.phase === 'inspect' ||
              s.phase === 'design' ||
              s.phase === 'implement' ||
              s.phase === 'verify' ||
              s.phase === 'repair'
                ? s.phase
                : undefined,
          }))
          .filter((s) => s.id && s.title)
      : undefined;
    const result = resolvePlanApproval({
      requestId: requestId.trim(),
      projectId: req.params.id,
      userId: req.user!.id,
      decision,
      feedback: typeof feedback === 'string' ? feedback : undefined,
      editedSteps: cleanSteps,
    });
    if (!result.ok) {
      const status = result.code === 'PLAN_REQUEST_FORBIDDEN' ? 403 : 404;
      return res.status(status).json({ error: result.error, code: result.code });
    }
    return res.json({ ok: true, requestId: requestId.trim(), decision });
  });

  app.post('/api/projects/:id/chat/answer', requireAuth, requireProjectOwner, (req: AuthedRequest, res) => {
    const { questionId, answer, selectedOption } = (req.body || {}) as {
      questionId?: unknown;
      answer?: unknown;
      selectedOption?: unknown;
    };
    if (typeof questionId !== 'string' || !questionId.trim()) {
      return res.status(400).json({ error: 'questionId wajib berupa teks dan tidak boleh kosong.' });
    }
    const cleanAnswer = typeof answer === 'string' ? answer.trim() : '';
    const cleanOpt = typeof selectedOption === 'string' ? selectedOption.trim() : '';
    if (!cleanAnswer && !cleanOpt) {
      return res.status(400).json({ error: 'answer atau selectedOption wajib diisi.' });
    }
    const result = resolveUserQuestion({
      questionId: questionId.trim(),
      projectId: req.params.id,
      userId: req.user!.id,
      answer: cleanAnswer || cleanOpt,
      selectedOption: cleanOpt || undefined,
    });
    if (!result.ok) {
      const status = result.code === 'QUESTION_FORBIDDEN' ? 403 : 404;
      return res.status(status).json({ error: result.error, code: result.code });
    }
    return res.json({ ok: true, questionId: questionId.trim() });
  });

  app.post('/api/projects/:id/chat/checkpoint-decision', requireAuth, requireProjectOwner, (req: AuthedRequest, res) => {
    const { checkpointId, decision, extraSteps } = (req.body || {}) as {
      checkpointId?: unknown;
      decision?: unknown;
      extraSteps?: unknown;
    };
    if (typeof checkpointId !== 'string' || !checkpointId.trim()) {
      return res.status(400).json({ error: 'checkpointId wajib berupa teks dan tidak boleh kosong.' });
    }
    if (decision !== 'extend' && decision !== 'stop') {
      return res.status(400).json({ error: 'decision wajib berupa "extend" atau "stop".' });
    }
    const parsedExtra =
      typeof extraSteps === 'number' && Number.isFinite(extraSteps)
        ? Math.max(5, Math.min(100, Math.floor(extraSteps)))
        : undefined;
    const result = resolveCheckpointExtension({
      checkpointId: checkpointId.trim(),
      projectId: req.params.id,
      userId: req.user!.id,
      decision,
      extraSteps: parsedExtra,
    });
    if (!result.ok) {
      const status = result.code === 'CHECKPOINT_REQUEST_FORBIDDEN' ? 403 : 404;
      return res.status(status).json({ error: result.error, code: result.code });
    }
    return res.json({ ok: true, checkpointId: checkpointId.trim(), decision, extraSteps: result.extraSteps ?? 0 });
  });

}
