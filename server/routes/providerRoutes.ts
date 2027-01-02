import crypto from 'node:crypto';
import type { Express } from 'express';
import type {
  ModelTier,
  ProviderKeyRecord,
  ProviderModel,
  ProviderType,
  TriState,
} from '../../src/types';
import { asyncDb } from '../db';
import { toBooleanFlag } from '../db/dialect';
import type { AuthMiddleware, AuthedRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/httpHelpers';
import {
  buildPlatformFallbackAdapterConfig,
  canUserAccessProvider,
  DEFAULT_LOCAL_PROVIDER_URLS,
  deduplicateModels,
  getAllBrandCatalogSummary,
  getCachedModels,
  getProviderAdapter,
  invalidateCachedModels,
  isAdminOnlyProvider,
  isAdminUser,
  isCoarenaHostnameUrl,
  isCoarenaKeyReference,
  isCoarenaModelId,
  isLocalProviderId,
  isNonChatModel,
  listAvailablePlatformFallbackProviders,
  loadModelCatalog,
  PROVIDER_ADMIN_ONLY_CODE,
  PROVIDER_ADMIN_ONLY_ERROR,
  registerLocalProviderRoutes,
  resolveKnownModelMetadata,
  resolveModelIdentity,
  resolveModelTier,
  setCachedModels,
  type ProviderAdapterConfig,
} from '../providers';
import { getSharedKeyQuotaStatus } from '../providers/sharedQuota';
import { getSecretsToScrub, sanitizeOllamaModelOptions } from '../providers/types';
import {
  decryptSecret,
  encryptSecret,
  getMasterKeyConfigurationError,
  isMasterKeyConfigured,
  maskSecretLast4,
  MASTER_KEY_MISSING_ERROR,
  scrubSecrets,
  validateCustomBaseUrl,
  validateLocalProviderUrl,
  validateProviderChatPath,
  validateProviderExtraHeaders,
  validateProviderHeaderName,
} from '../security';
import {
  mapProviderKeyRow,
  resolveAdapterConfigFromRow,
} from '../services/providerKeyService';

function parseOptionalStreamConnectTimeoutMs(
  raw: unknown
): { ok: true; value: number | null | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null || raw === '') return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 5_000 || n > 600_000) {
    return { ok: false, error: 'streamConnectTimeoutMs harus berupa bilangan bulat 5000–600000 ms (5–600 detik).' };
  }
  return { ok: true, value: n };
}

function parseOptionalContextWindow(
  raw: unknown
): { ok: true; value: number | null | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null || raw === '') return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 2_048 || n > 2_000_000) {
    return { ok: false, error: 'contextWindow harus berupa bilangan bulat 2048–2000000 token.' };
  }
  return { ok: true, value: n };
}

export interface ProviderRoutesDeps {
  auth: AuthMiddleware;
}

export function registerProviderRoutes(app: Express, deps: ProviderRoutesDeps): void {
  const { requireAuth } = deps.auth;

  app.get('/api/providers/keys', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const isAdmin = isAdminUser(req.user);
    const rows = await asyncDb.all<Record<string, unknown>>(
      'SELECT * FROM provider_keys WHERE user_id = ? AND is_disabled = FALSE ORDER BY created_at DESC',
      req.user!.id
    );
    const visibleRows = isAdmin
      ? rows
      : rows.filter((row) => !isAdminOnlyProvider(row.provider) && !isCoarenaHostnameUrl(row.base_url));
    const undecryptableKeyIds: string[] = [];
    const userKeys = visibleRows.map((row) => {
      const mapped = mapProviderKeyRow(row);
      if (!mapped.isServerEnv) {
        try {
          decryptSecret(String(row.encrypted_key || ''));
        } catch {
          undecryptableKeyIds.push(mapped.id);
          mapped.lastTestStatus = 'error';
          mapped.lastTestMessage =
            'Key tidak dapat didekripsi (ENCRYPTION_SECRET/CARMEN_MASTER_KEY berubah atau belum diatur). Simpan ulang key ini atau atur ENCRYPTION_SECRET_PREVIOUS.';
        }
      }
      return mapped;
    });
    const platformFallbacks: ProviderKeyRecord[] = [];
    for (const plat of listAvailablePlatformFallbackProviders(process.env, { includeAdminOnly: isAdmin })) {
      const alreadyDbEnv = userKeys.some((k) => k.isServerEnv && k.provider === plat.provider);
      if (alreadyDbEnv) continue;
      const cfg = buildPlatformFallbackAdapterConfig(plat.provider, process.env, { allowAdminOnly: isAdmin });
      if (!cfg) continue;
      platformFallbacks.push({
        id: cfg.providerKeyId,
        provider: plat.provider,
        label: cfg.label,
        keyLast4: plat.keyLast4,
        tierDeclared: cfg.tierDeclared,
        supportsTools: cfg.supportsTools ?? 'yes',
        supportsVision: cfg.supportsVision ?? 'unknown',
        isServerEnv: true,
        lastTestStatus: 'ok',
        lastTestMessage: `Tersedia melalui ${plat.envVar} di server (prioritas di bawah BYOK pribadi Anda).`,
        createdAt: new Date(0).toISOString(),
      });
    }
    return res.json({
      keys: [...userKeys, ...platformFallbacks],
      masterKeyConfigured: isMasterKeyConfigured(),
      undecryptableKeyIds,
      decryptionWarning:
        undecryptableKeyIds.length > 0
          ? `${undecryptableKeyIds.length} API key tidak dapat didekripsi dengan master key saat ini.`
          : null,
    });
  }));

  app.post('/api/providers/keys', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const {
      provider,
      label,
      apiKey,
      tierDeclared = 'unknown',
      baseUrl,
      authHeader,
      chatPath,
      customModels,
      extraHeaders,
      supportsTools = 'unknown',
      supportsVision = 'unknown',
      streamConnectTimeoutMs,
      contextWindow,
      ollamaOptions,
    } = req.body as {
      provider?: ProviderType;
      label?: string;
      apiKey?: string;
      tierDeclared?: ModelTier;
      baseUrl?: string;
      authHeader?: string;
      chatPath?: string;
      customModels?: string[];
      extraHeaders?: Record<string, string>;
      supportsTools?: TriState;
      supportsVision?: TriState;
      streamConnectTimeoutMs?: number | null;
      contextWindow?: number | null;
      ollamaOptions?: unknown;
    };

    const MAX_PROVIDER_KEYS_PER_USER = 50;
    const keyCountRow = await asyncDb.get<{ c: number | string }>(
      'SELECT COUNT(*) AS c FROM provider_keys WHERE user_id = ?',
      req.user!.id
    );
    if (Number(keyCountRow?.c ?? 0) >= MAX_PROVIDER_KEYS_PER_USER) {
      return res.status(400).json({
        error: `Batas maksimal ${MAX_PROVIDER_KEYS_PER_USER} provider key per akun telah tercapai. Hapus key lama terlebih dahulu.`,
        code: 'PROVIDER_KEY_LIMIT_EXCEEDED',
      });
    }

    if (
      !provider ||
      !['anthropic', 'openai', 'openrouter', 'groq', 'gemini', 'coarena', 'ollama', 'lmstudio', 'custom'].includes(provider)
    ) {
      return res.status(400).json({ error: 'Provider tidak valid.' });
    }
    if (!canUserAccessProvider(req.user, provider, baseUrl)) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }
    const effectiveApiKey =
      isLocalProviderId(provider) && (typeof apiKey !== 'string' || !apiKey.trim())
        ? `${provider}-local`
        : apiKey;
    if (typeof effectiveApiKey !== 'string' || effectiveApiKey.trim().length < 4) {
      return res.status(400).json({ error: 'API key wajib diisi.' });
    }
    if (!['free', 'paid', 'unknown'].includes(tierDeclared)) {
      return res.status(400).json({ error: 'Tier provider tidak valid (harus free, paid, atau unknown).' });
    }
    if (!['yes', 'no', 'unknown'].includes(supportsTools)) {
      return res.status(400).json({ error: 'Nilai supportsTools tidak valid (harus yes, no, atau unknown).' });
    }
    if (!['yes', 'no', 'unknown'].includes(supportsVision)) {
      return res.status(400).json({ error: 'Nilai supportsVision tidak valid (harus yes, no, atau unknown).' });
    }
    const timeoutCheck = parseOptionalStreamConnectTimeoutMs(streamConnectTimeoutMs);
    if (!timeoutCheck.ok) {
      return res.status(400).json({ error: timeoutCheck.error });
    }
    const ctxCheck = parseOptionalContextWindow(contextWindow);
    if (!ctxCheck.ok) {
      return res.status(400).json({ error: ctxCheck.error });
    }

    let normalizedBaseUrl: string | null = null;
    if (provider === 'custom') {
      const check = validateCustomBaseUrl(typeof baseUrl === 'string' ? baseUrl : '');
      if (!check.valid) {
        return res.status(400).json({ error: check.error });
      }
      normalizedBaseUrl = check.normalized ?? null;
    } else if (isLocalProviderId(provider)) {
      const candidate = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl : DEFAULT_LOCAL_PROVIDER_URLS[provider];
      const check = validateLocalProviderUrl(candidate);
      if (!check.valid) {
        return res.status(400).json({ error: check.error });
      }
      normalizedBaseUrl = check.normalized ?? null;
    } else if (provider === 'coarena' && typeof baseUrl === 'string' && baseUrl.trim()) {
      const check = validateCustomBaseUrl(baseUrl);
      if (!check.valid) {
        return res.status(400).json({ error: check.error });
      }
      normalizedBaseUrl = check.normalized ?? null;
    }

    let normalizedAuthHeader: string | null = null;
    if (typeof authHeader === 'string' && authHeader.trim()) {
      const authCheck = validateProviderHeaderName(authHeader);
      if (!authCheck.valid) {
        return res.status(400).json({ error: authCheck.error });
      }
      normalizedAuthHeader = authCheck.normalized ?? null;
    }

    const chatPathCheck = validateProviderChatPath(typeof chatPath === 'string' ? chatPath : '/chat/completions');
    if (!chatPathCheck.valid) {
      return res.status(400).json({ error: chatPathCheck.error });
    }

    const extraHeadersCheck = validateProviderExtraHeaders(extraHeaders);
    if (!extraHeadersCheck.valid) {
      return res.status(400).json({ error: extraHeadersCheck.error });
    }

    const keyId = `key_${crypto.randomUUID().slice(0, 12)}`;
    const cleanLabel =
      (typeof label === 'string' ? label : '').trim().slice(0, 80) ||
      (provider === 'coarena'
        ? 'Coarena AI'
        : provider === 'ollama'
          ? 'Ollama'
          : provider === 'lmstudio'
            ? 'LM Studio'
            : provider === 'custom'
              ? 'Custom Provider'
              : provider.charAt(0).toUpperCase() + provider.slice(1));

    const keyConfigErr = getMasterKeyConfigurationError();
    if (keyConfigErr) {
      return res.status(503).json({ error: keyConfigErr });
    }

    const encryptedKey = encryptSecret(effectiveApiKey.trim());
    const keyLast4 = maskSecretLast4(effectiveApiKey.trim());
    const extraHeadersEnc =
      extraHeadersCheck.normalized && Object.keys(extraHeadersCheck.normalized).length > 0
        ? encryptSecret(JSON.stringify(extraHeadersCheck.normalized))
        : null;

    const safeCustomModels = Array.isArray(customModels)
      ? customModels.filter((m): m is string => typeof m === 'string').map((m) => m.trim()).filter(Boolean)
      : [];
    const sanitizedOllamaOptions = provider === 'ollama' ? sanitizeOllamaModelOptions(ollamaOptions) : undefined;
    const ollamaOptionsJson = sanitizedOllamaOptions ? JSON.stringify(sanitizedOllamaOptions) : null;

    await asyncDb.run(
      `INSERT INTO provider_keys (
        id, user_id, provider, label, encrypted_key, key_last4, tier_declared,
        base_url, auth_header, chat_path, custom_models_json, extra_headers_enc,
        ollama_options_json, supports_tools, supports_vision, stream_connect_timeout_ms, context_window
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      keyId,
      req.user!.id,
      provider,
      cleanLabel,
      encryptedKey,
      keyLast4,
      tierDeclared,
      normalizedBaseUrl,
      normalizedAuthHeader,
      chatPathCheck.normalized || '/chat/completions',
      JSON.stringify(safeCustomModels),
      extraHeadersEnc,
      ollamaOptionsJson,
      supportsTools,
      supportsVision,
      timeoutCheck.value ?? null,
      ctxCheck.value ?? null
    );

    const createdRow = await asyncDb.get<Record<string, unknown>>('SELECT * FROM provider_keys WHERE id = ?', keyId);
    return res.status(201).json({ key: mapProviderKeyRow(createdRow!) });
  }));

  app.patch('/api/providers/keys/:id', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const row = await asyncDb.get<Record<string, unknown>>(
      'SELECT * FROM provider_keys WHERE id = ? AND user_id = ?',
      req.params.id,
      req.user!.id
    );
    if (!row) return res.status(404).json({ error: 'Key tidak ditemukan.' });
    const isAdmin = isAdminUser(req.user);

    const {
      label,
      apiKey,
      tierDeclared,
      baseUrl,
      authHeader,
      chatPath,
      customModels,
      extraHeaders,
      supportsTools,
      supportsVision,
      streamConnectTimeoutMs,
      contextWindow,
      ollamaOptions,
    } = req.body as {
      label?: string;
      apiKey?: string;
      tierDeclared?: ModelTier;
      baseUrl?: string;
      authHeader?: string;
      chatPath?: string;
      customModels?: string[];
      extraHeaders?: Record<string, string> | null;
      supportsTools?: TriState;
      supportsVision?: TriState;
      streamConnectTimeoutMs?: number | null;
      contextWindow?: number | null;
      ollamaOptions?: unknown;
    };

    if (
      !isAdmin &&
      (isAdminOnlyProvider(row.provider) ||
        toBooleanFlag(row.is_disabled) ||
        isCoarenaHostnameUrl(row.base_url) ||
        isCoarenaHostnameUrl(baseUrl))
    ) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }

    if (tierDeclared !== undefined && !['free', 'paid', 'unknown'].includes(tierDeclared)) {
      return res.status(400).json({ error: 'Tier provider tidak valid (harus free, paid, atau unknown).' });
    }
    if (supportsTools !== undefined && !['yes', 'no', 'unknown'].includes(supportsTools)) {
      return res.status(400).json({ error: 'Nilai supportsTools tidak valid (harus yes, no, atau unknown).' });
    }
    if (supportsVision !== undefined && !['yes', 'no', 'unknown'].includes(supportsVision)) {
      return res.status(400).json({ error: 'Nilai supportsVision tidak valid (harus yes, no, atau unknown).' });
    }
    const timeoutCheck = parseOptionalStreamConnectTimeoutMs(streamConnectTimeoutMs);
    if (!timeoutCheck.ok) {
      return res.status(400).json({ error: timeoutCheck.error });
    }
    const ctxCheck = parseOptionalContextWindow(contextWindow);
    if (!ctxCheck.ok) {
      return res.status(400).json({ error: ctxCheck.error });
    }

    let nextBaseUrl = row.base_url as string | null;
    if (row.provider === 'custom' && baseUrl !== undefined) {
      if (typeof baseUrl !== 'string') return res.status(400).json({ error: 'Base URL harus berupa teks.' });
      const check = validateCustomBaseUrl(baseUrl);
      if (!check.valid) return res.status(400).json({ error: check.error });
      nextBaseUrl = check.normalized ?? null;
    } else if (isLocalProviderId(row.provider) && baseUrl !== undefined) {
      const candidate = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl : DEFAULT_LOCAL_PROVIDER_URLS[row.provider];
      const check = validateLocalProviderUrl(candidate);
      if (!check.valid) return res.status(400).json({ error: check.error });
      nextBaseUrl = check.normalized ?? null;
    } else if (row.provider === 'coarena' && baseUrl !== undefined) {
      if (typeof baseUrl !== 'string' || !baseUrl.trim()) {
        nextBaseUrl = null;
      } else {
        const check = validateCustomBaseUrl(baseUrl);
        if (!check.valid) return res.status(400).json({ error: check.error });
        nextBaseUrl = check.normalized ?? null;
      }
    }

    let nextAuthHeader = row.auth_header as string | null;
    if (authHeader !== undefined) {
      if (typeof authHeader !== 'string' || !authHeader.trim()) {
        nextAuthHeader = null;
      } else {
        const authCheck = validateProviderHeaderName(authHeader);
        if (!authCheck.valid) return res.status(400).json({ error: authCheck.error });
        nextAuthHeader = authCheck.normalized ?? null;
      }
    }

    let nextChatPath = row.chat_path as string | null;
    if (chatPath !== undefined) {
      if (typeof chatPath !== 'string') return res.status(400).json({ error: 'Chat path harus berupa teks.' });
      const pathCheck = validateProviderChatPath(chatPath);
      if (!pathCheck.valid) return res.status(400).json({ error: pathCheck.error });
      nextChatPath = pathCheck.normalized || '/chat/completions';
    }

    let nextExtraHeadersEnc = row.extra_headers_enc as string | null;
    if (extraHeaders !== undefined) {
      if (extraHeaders === null) {
        nextExtraHeadersEnc = null;
      } else {
        const extraHeadersCheck = validateProviderExtraHeaders(extraHeaders);
        if (!extraHeadersCheck.valid) {
          return res.status(400).json({ error: extraHeadersCheck.error });
        }
        if (extraHeadersCheck.normalized && Object.keys(extraHeadersCheck.normalized).length > 0) {
          const keyConfigErr = getMasterKeyConfigurationError();
          if (keyConfigErr) {
            return res.status(503).json({ error: keyConfigErr });
          }
          nextExtraHeadersEnc = encryptSecret(JSON.stringify(extraHeadersCheck.normalized));
        } else {
          nextExtraHeadersEnc = null;
        }
      }
    }

    let nextOllamaOptionsJson = (row.ollama_options_json as string | null) ?? null;
    if (row.provider === 'ollama' && ollamaOptions !== undefined) {
      if (ollamaOptions === null) {
        nextOllamaOptionsJson = null;
      } else {
        const sanitized = sanitizeOllamaModelOptions(ollamaOptions);
        nextOllamaOptionsJson = sanitized ? JSON.stringify(sanitized) : null;
      }
    }

    if (apiKey !== undefined && typeof apiKey !== 'string') {
      return res.status(400).json({ error: 'API key harus berupa teks.' });
    }
    const trimmedApiKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (trimmedApiKey.length > 0 && trimmedApiKey.length < 4) {
      return res.status(400).json({ error: 'API key minimal 4 karakter.' });
    }
    if (trimmedApiKey.length >= 4) {
      const keyConfigErr = getMasterKeyConfigurationError();
      if (keyConfigErr) {
        return res.status(503).json({ error: keyConfigErr });
      }
    }

    const nextEncKey = trimmedApiKey.length >= 4 ? encryptSecret(trimmedApiKey) : String(row.encrypted_key);
    const nextLast4 = trimmedApiKey.length >= 4 ? maskSecretLast4(trimmedApiKey) : String(row.key_last4);
    const nextStreamConnectTimeoutMs =
      timeoutCheck.value !== undefined
        ? timeoutCheck.value
        : ((row.stream_connect_timeout_ms as number | null) ?? null);
    const nextContextWindow =
      ctxCheck.value !== undefined
        ? ctxCheck.value
        : ((row.context_window as number | null) ?? null);

    await asyncDb.run(
      `UPDATE provider_keys SET
        label = ?, encrypted_key = ?, key_last4 = ?, tier_declared = ?,
        base_url = ?, auth_header = ?, chat_path = ?, custom_models_json = ?,
        extra_headers_enc = ?, ollama_options_json = ?, supports_tools = ?, supports_vision = ?,
        stream_connect_timeout_ms = ?, context_window = ?
       WHERE id = ? AND user_id = ?`,
      (typeof label === 'string' ? label.trim().slice(0, 80) : '') || String(row.label),
      nextEncKey,
      nextLast4,
      tierDeclared || String(row.tier_declared),
      nextBaseUrl,
      nextAuthHeader,
      nextChatPath,
      Array.isArray(customModels)
        ? JSON.stringify(customModels.filter((m): m is string => typeof m === 'string').map((m) => m.trim()).filter(Boolean))
        : (row.custom_models_json as string | null),
      nextExtraHeadersEnc,
      nextOllamaOptionsJson,
      supportsTools || String(row.supports_tools),
      supportsVision || String(row.supports_vision),
      nextStreamConnectTimeoutMs,
      nextContextWindow,
      req.params.id,
      req.user!.id
    );

    invalidateCachedModels(req.params.id);
    const updatedRow = await asyncDb.get<Record<string, unknown>>('SELECT * FROM provider_keys WHERE id = ?', req.params.id);
    return res.json({ key: mapProviderKeyRow(updatedRow!) });
  }));

  app.delete('/api/providers/keys/:id', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const isAdmin = isAdminUser(req.user);
    const existing = await asyncDb.get<{ provider?: string; base_url?: string | null }>(
      'SELECT provider, base_url FROM provider_keys WHERE id = ? AND user_id = ?',
      req.params.id,
      req.user!.id
    );
    if (existing && !isAdmin && (isAdminOnlyProvider(existing.provider) || isCoarenaHostnameUrl(existing.base_url))) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }
    await asyncDb.run('DELETE FROM provider_keys WHERE id = ? AND user_id = ?', req.params.id, req.user!.id);
    await asyncDb.run(
      `UPDATE users
       SET default_provider_key_id = CASE WHEN default_provider_key_id = ? THEN NULL ELSE default_provider_key_id END,
           default_model_id = CASE WHEN default_provider_key_id = ? THEN NULL ELSE default_model_id END,
           fallback_provider_key_id = CASE WHEN fallback_provider_key_id = ? THEN NULL ELSE fallback_provider_key_id END,
           fallback_model_id = CASE WHEN fallback_provider_key_id = ? THEN NULL ELSE fallback_model_id END
       WHERE id = ?`,
      req.params.id,
      req.params.id,
      req.params.id,
      req.params.id,
      req.user!.id
    );
    invalidateCachedModels(req.params.id);
    return res.json({ ok: true });
  }));

  app.post('/api/providers/keys/:id/test', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const isAdmin = isAdminUser(req.user);
    if (req.params.id.startsWith('key_platform_')) {
      if (!isAdmin && isCoarenaKeyReference(req.params.id)) {
        return res.status(403).json({ ok: false, error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
      }
      const platProvider = req.params.id.slice('key_platform_'.length) as import('../../src/types').BuiltInProviderId;
      const platConfig = buildPlatformFallbackAdapterConfig(platProvider, process.env, { allowAdminOnly: isAdmin });
      if (!platConfig) return res.status(404).json({ error: 'Key platform fallback tidak dikonfigurasi.' });
      const adapter = getProviderAdapter(platConfig.provider);
      const result = await adapter.testConnection(platConfig);
      const cleanMessage = scrubSecrets(result.message, getSecretsToScrub(platConfig));
      return res.json({ ok: result.ok, message: cleanMessage, errorCode: result.errorCode });
    }

    const row = await asyncDb.get<Record<string, unknown>>(
      'SELECT * FROM provider_keys WHERE id = ? AND user_id = ?',
      req.params.id,
      req.user!.id
    );
    if (!row) return res.status(404).json({ error: 'Key tidak ditemukan.' });
    if (
      !isAdmin &&
      (isAdminOnlyProvider(row.provider) || toBooleanFlag(row.is_disabled) || isCoarenaHostnameUrl(row.base_url))
    ) {
      return res.status(403).json({ ok: false, error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }

    let config: ProviderAdapterConfig;
    try {
      config = resolveAdapterConfigFromRow(row);
    } catch (err) {
      return res.status(503).json({
        ok: false,
        message: err instanceof Error ? err.message : MASTER_KEY_MISSING_ERROR,
        errorCode: 'UNKNOWN',
      });
    }
    const adapter = getProviderAdapter(config.provider);
    const result = await adapter.testConnection(config);
    const cleanMessage = scrubSecrets(result.message, getSecretsToScrub(config));

    await asyncDb.run(
      'UPDATE provider_keys SET last_test_status = ?, last_test_message = ? WHERE id = ? AND user_id = ?',
      result.ok ? 'ok' : 'error',
      cleanMessage,
      req.params.id,
      req.user!.id
    );

    return res.json({ ok: result.ok, message: cleanMessage, errorCode: result.errorCode });
  }));

  app.post('/api/providers/test-ephemeral', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const {
      provider,
      label,
      apiKey,
      baseUrl,
      authHeader,
      chatPath,
      customModels,
      extraHeaders,
      tierDeclared = 'unknown',
      supportsTools = 'unknown',
      supportsVision = 'unknown',
      streamConnectTimeoutMs,
      contextWindow,
    } = req.body as {
      provider?: ProviderType;
      label?: string;
      apiKey?: string;
      baseUrl?: string;
      authHeader?: string;
      chatPath?: string;
      customModels?: string[];
      extraHeaders?: Record<string, string>;
      tierDeclared?: ModelTier;
      supportsTools?: TriState;
      supportsVision?: TriState;
      streamConnectTimeoutMs?: number | null;
      contextWindow?: number | null;
    };
    if (
      !provider ||
      !['anthropic', 'openai', 'openrouter', 'groq', 'gemini', 'coarena', 'ollama', 'lmstudio', 'custom'].includes(provider)
    ) {
      return res.status(400).json({ ok: false, message: 'Provider tidak valid.' });
    }
    if (!canUserAccessProvider(req.user, provider, baseUrl)) {
      return res.status(403).json({ ok: false, code: PROVIDER_ADMIN_ONLY_CODE, message: PROVIDER_ADMIN_ONLY_ERROR });
    }
    if (!['free', 'paid', 'unknown'].includes(tierDeclared)) {
      return res.status(400).json({ ok: false, message: 'Tier provider tidak valid (harus free, paid, atau unknown).' });
    }
    if (!['yes', 'no', 'unknown'].includes(supportsTools)) {
      return res.status(400).json({ ok: false, message: 'Nilai supportsTools tidak valid (harus yes, no, atau unknown).' });
    }
    if (!['yes', 'no', 'unknown'].includes(supportsVision)) {
      return res.status(400).json({ ok: false, message: 'Nilai supportsVision tidak valid (harus yes, no, atau unknown).' });
    }
    const timeoutCheck = parseOptionalStreamConnectTimeoutMs(streamConnectTimeoutMs);
    if (!timeoutCheck.ok) return res.status(400).json({ ok: false, message: timeoutCheck.error });
    const ctxCheck = parseOptionalContextWindow(contextWindow);
    if (!ctxCheck.ok) return res.status(400).json({ ok: false, message: ctxCheck.error });
    const effectiveTestApiKey =
      isLocalProviderId(provider) && (typeof apiKey !== 'string' || !apiKey.trim())
        ? `${provider}-local`
        : apiKey;
    if (typeof effectiveTestApiKey !== 'string' || !effectiveTestApiKey.trim()) {
      return res.status(400).json({ ok: false, message: 'Provider dan API key wajib diisi.' });
    }
    let normalizedBaseUrl: string | undefined;
    if (provider === 'custom') {
      const check = validateCustomBaseUrl(typeof baseUrl === 'string' ? baseUrl : '');
      if (!check.valid) return res.status(400).json({ ok: false, message: check.error });
      normalizedBaseUrl = check.normalized;
    } else if (isLocalProviderId(provider)) {
      const candidate = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl : DEFAULT_LOCAL_PROVIDER_URLS[provider];
      const check = validateLocalProviderUrl(candidate);
      if (!check.valid) return res.status(400).json({ ok: false, message: check.error });
      normalizedBaseUrl = check.normalized;
    } else if (provider === 'coarena' && typeof baseUrl === 'string' && baseUrl.trim()) {
      const check = validateCustomBaseUrl(baseUrl);
      if (!check.valid) return res.status(400).json({ ok: false, message: check.error });
      normalizedBaseUrl = check.normalized;
    }
    let normalizedAuthHeader: string | undefined;
    if (typeof authHeader === 'string' && authHeader.trim()) {
      const authCheck = validateProviderHeaderName(authHeader);
      if (!authCheck.valid) return res.status(400).json({ ok: false, message: authCheck.error });
      normalizedAuthHeader = authCheck.normalized;
    }
    const chatPathCheck = validateProviderChatPath(typeof chatPath === 'string' ? chatPath : '/chat/completions');
    if (!chatPathCheck.valid) return res.status(400).json({ ok: false, message: chatPathCheck.error });
    const extraHeadersCheck = validateProviderExtraHeaders(extraHeaders);
    if (!extraHeadersCheck.valid) return res.status(400).json({ ok: false, message: extraHeadersCheck.error });
    const safeCustomModels = Array.isArray(customModels)
      ? customModels.filter((m): m is string => typeof m === 'string').map((m) => m.trim()).filter(Boolean)
      : undefined;

    const ephemeralConfig: ProviderAdapterConfig = {
      providerKeyId: 'ephemeral',
      provider,
      label: (typeof label === 'string' ? label.trim().slice(0, 80) : '') || provider,
      apiKey: effectiveTestApiKey.trim(),
      tierDeclared,
      baseUrl: normalizedBaseUrl,
      authHeader: normalizedAuthHeader,
      chatPath: chatPathCheck.normalized,
      customModels: safeCustomModels,
      extraHeaders: extraHeadersCheck.normalized,
      ...(typeof timeoutCheck.value === 'number' ? { streamConnectTimeoutMs: timeoutCheck.value } : {}),
      ...(typeof ctxCheck.value === 'number' ? { contextWindow: ctxCheck.value } : {}),
    };
    const adapter = getProviderAdapter(provider);
    const result = await adapter.testConnection(ephemeralConfig);
    return res.json({
      ok: result.ok,
      message: scrubSecrets(result.message, getSecretsToScrub(ephemeralConfig)),
      errorCode: result.errorCode,
    });
  }));

  app.get('/api/providers/shared-quota', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const quota = await getSharedKeyQuotaStatus(req.user!.id);
    return res.json({ quota });
  }));

  registerLocalProviderRoutes(app, { requireAuth, asyncHandler });

  app.post('/api/providers/models/ephemeral', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const {
      keyId = 'local_device',
      provider,
      label,
      apiKey,
      baseUrl,
      authHeader,
      chatPath,
      customModels,
      extraHeaders,
      tierDeclared = 'unknown',
      supportsTools = 'unknown',
      supportsVision = 'unknown',
      streamConnectTimeoutMs,
      contextWindow,
    } = req.body as {
      keyId?: string;
      provider?: ProviderType;
      label?: string;
      apiKey?: string;
      baseUrl?: string;
      authHeader?: string;
      chatPath?: string;
      customModels?: string[];
      extraHeaders?: Record<string, string>;
      tierDeclared?: ModelTier;
      supportsTools?: TriState;
      supportsVision?: TriState;
      streamConnectTimeoutMs?: number | null;
      contextWindow?: number | null;
    };
    if (
      !provider ||
      !['anthropic', 'openai', 'openrouter', 'groq', 'gemini', 'coarena', 'ollama', 'lmstudio', 'custom'].includes(provider)
    ) {
      return res.status(400).json({ error: 'Provider tidak valid.' });
    }
    if (!canUserAccessProvider(req.user, provider, baseUrl)) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }
    if (!['free', 'paid', 'unknown'].includes(tierDeclared)) {
      return res.status(400).json({ error: 'Tier provider tidak valid (harus free, paid, atau unknown).' });
    }
    if (!['yes', 'no', 'unknown'].includes(supportsTools)) {
      return res.status(400).json({ error: 'Nilai supportsTools tidak valid (harus yes, no, atau unknown).' });
    }
    if (!['yes', 'no', 'unknown'].includes(supportsVision)) {
      return res.status(400).json({ error: 'Nilai supportsVision tidak valid (harus yes, no, atau unknown).' });
    }
    const timeoutCheck = parseOptionalStreamConnectTimeoutMs(streamConnectTimeoutMs);
    if (!timeoutCheck.ok) return res.status(400).json({ error: timeoutCheck.error });
    const ctxCheck = parseOptionalContextWindow(contextWindow);
    if (!ctxCheck.ok) return res.status(400).json({ error: ctxCheck.error });
    const effectiveEphApiKey =
      isLocalProviderId(provider) && (typeof apiKey !== 'string' || !apiKey.trim())
        ? `${provider}-local`
        : apiKey;
    if (typeof effectiveEphApiKey !== 'string' || !effectiveEphApiKey.trim()) {
      return res.status(400).json({ error: 'API key wajib diisi.' });
    }
    let normalizedBaseUrl: string | undefined;
    if (provider === 'custom') {
      const check = validateCustomBaseUrl(typeof baseUrl === 'string' ? baseUrl : '');
      if (!check.valid) return res.status(400).json({ error: check.error });
      normalizedBaseUrl = check.normalized;
    } else if (isLocalProviderId(provider)) {
      const candidate = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl : DEFAULT_LOCAL_PROVIDER_URLS[provider];
      const check = validateLocalProviderUrl(candidate);
      if (!check.valid) return res.status(400).json({ error: check.error });
      normalizedBaseUrl = check.normalized;
    } else if (provider === 'coarena' && typeof baseUrl === 'string' && baseUrl.trim()) {
      const check = validateCustomBaseUrl(baseUrl);
      if (!check.valid) return res.status(400).json({ error: check.error });
      normalizedBaseUrl = check.normalized;
    }
    let normalizedAuthHeader: string | undefined;
    if (typeof authHeader === 'string' && authHeader.trim()) {
      const authCheck = validateProviderHeaderName(authHeader);
      if (!authCheck.valid) return res.status(400).json({ error: authCheck.error });
      normalizedAuthHeader = authCheck.normalized;
    }
    const chatPathCheck = validateProviderChatPath(typeof chatPath === 'string' ? chatPath : '/chat/completions');
    if (!chatPathCheck.valid) return res.status(400).json({ error: chatPathCheck.error });
    const extraHeadersCheck = validateProviderExtraHeaders(extraHeaders);
    if (!extraHeadersCheck.valid) return res.status(400).json({ error: extraHeadersCheck.error });
    const safeCustomModels = Array.isArray(customModels)
      ? customModels.filter((m): m is string => typeof m === 'string').map((m) => m.trim()).filter(Boolean)
      : undefined;

    const resolvedKeyId = String(keyId || 'local_device').slice(0, 64);
    const config: ProviderAdapterConfig = {
      providerKeyId: resolvedKeyId,
      provider,
      label: (typeof label === 'string' ? label.trim().slice(0, 80) : '') || provider,
      apiKey: effectiveEphApiKey.trim(),
      tierDeclared,
      baseUrl: normalizedBaseUrl,
      authHeader: normalizedAuthHeader,
      chatPath: chatPathCheck.normalized,
      customModels: safeCustomModels,
      extraHeaders: extraHeadersCheck.normalized,
      supportsTools,
      supportsVision,
      ...(typeof timeoutCheck.value === 'number' ? { streamConnectTimeoutMs: timeoutCheck.value } : {}),
      ...(typeof ctxCheck.value === 'number' ? { contextWindow: ctxCheck.value } : {}),
    };
    const adapter = getProviderAdapter(provider);
    try {
      const list = await adapter.listModels(config);
      return res.json({ models: deduplicateModels(list), warnings: [] });
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err), getSecretsToScrub(config));
      const fallbackModels: ProviderModel[] = [];
      if (provider === 'custom' && safeCustomModels?.length) {
        const { tier } = resolveModelTier({ provider: 'custom', tierDeclared });
        for (const mid of safeCustomModels) {
          const knownMeta = resolveKnownModelMetadata('custom', mid);
          fallbackModels.push({
            id: mid,
            name: mid,
            provider: 'custom',
            providerKeyId: resolvedKeyId,
            providerLabel: config.label,
            tier,
            toolCalling: supportsTools,
            vision: supportsVision,
            maxContext: config.contextWindow ?? knownMeta?.maxContext ?? 'unknown',
            maxOutput: knownMeta?.maxOutput ?? 'unknown',
            source: 'manual',
            lastVerified: new Date().toISOString().slice(0, 10),
          });
        }
      } else {
        for (const entry of loadModelCatalog().filter((e) => e.provider === provider)) {
          const { tier, tierNote } = resolveModelTier({ provider, tierDeclared, catalogEntry: entry });
          fallbackModels.push({
            id: entry.modelId,
            name: entry.name,
            provider,
            providerKeyId: resolvedKeyId,
            providerLabel: config.label,
            tier,
            tierNote,
            toolCalling: entry.toolCalling,
            vision: entry.vision,
            maxContext: entry.maxContext,
            maxOutput: entry.maxOutput,
            source: entry.source,
            lastVerified: entry.lastVerified,
            isNonChat: isNonChatModel(entry.modelId, entry.name),
          });
        }
      }
      return res.json({ models: deduplicateModels(fallbackModels), warnings: [`${config.label}: ${msg}`] });
    }
  }));

  app.get('/api/models/identity', requireAuth, (req: AuthedRequest, res) => {
    const isAdmin = isAdminUser(req.user);
    const catalog = getAllBrandCatalogSummary();
    const provider = typeof req.query.provider === 'string' ? req.query.provider.trim() : '';
    const modelId = typeof req.query.modelId === 'string' ? req.query.modelId.trim() : '';
    const modelName = typeof req.query.modelName === 'string' ? req.query.modelName.trim() : undefined;
    if (!isAdmin && (isAdminOnlyProvider(provider) || isCoarenaModelId(modelId))) {
      return res.status(403).json({ error: PROVIDER_ADMIN_ONLY_ERROR, code: PROVIDER_ADMIN_ONLY_CODE });
    }
    const visibleCatalog = isAdmin
      ? catalog
      : {
          providers: catalog.providers.filter((p) => !isAdminOnlyProvider(p.id)),
          creators: catalog.creators.filter((c) => !isAdminOnlyProvider(c.id)),
        };
    const resolved =
      provider && modelId
        ? resolveModelIdentity({ provider, modelId, modelName })
        : null;
    return res.json({
      ...visibleCatalog,
      ...(resolved ? { resolved, identity: resolved } : {}),
    });
  });

  app.get('/api/providers/models', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const isAdmin = isAdminUser(req.user);
    const forceRefresh = req.query.refresh === '1';
    const rawRows = await asyncDb.all<Record<string, unknown>>(
      'SELECT * FROM provider_keys WHERE user_id = ? AND is_disabled = FALSE ORDER BY created_at DESC',
      req.user!.id
    );
    const rows = isAdmin
      ? rawRows
      : rawRows.filter((r) => !isAdminOnlyProvider(r.provider) && !isCoarenaHostnameUrl(r.base_url));

    const allModels: ProviderModel[] = [];
    const warnings: string[] = [];

    const perRowModels = await Promise.all(
      rows.map(async (row) => {
        const rowModels: ProviderModel[] = [];
        const keyId = String(row.id);
        if (!forceRefresh) {
          const cached = getCachedModels(keyId);
          if (cached) {
            rowModels.push(...cached);
            return rowModels;
          }
        }

        let config: ProviderAdapterConfig;
        try {
          config = resolveAdapterConfigFromRow(row);
        } catch (err) {
          warnings.push(`${String(row.label)}: ${err instanceof Error ? err.message : MASTER_KEY_MISSING_ERROR}`);
          return rowModels;
        }
        const adapter = getProviderAdapter(config.provider);
        try {
          const list = await adapter.listModels(config);
          setCachedModels(keyId, list);
          rowModels.push(...list);
        } catch (err) {
          const msg = scrubSecrets(err instanceof Error ? err.message : String(err), getSecretsToScrub(config));
          warnings.push(`${config.label}: ${msg}`);
          if (config.provider === 'custom' && config.customModels?.length) {
            const { tier } = resolveModelTier({ provider: 'custom', tierDeclared: config.tierDeclared });
            for (const mid of config.customModels) {
              const knownMeta = resolveKnownModelMetadata('custom', mid);
              rowModels.push({
                id: mid,
                name: mid,
                provider: 'custom',
                providerKeyId: keyId,
                providerLabel: config.label,
                tier,
                toolCalling: config.supportsTools ?? 'unknown',
                vision: config.supportsVision ?? 'unknown',
                maxContext: config.contextWindow ?? knownMeta?.maxContext ?? 'unknown',
                maxOutput: knownMeta?.maxOutput ?? 'unknown',
                source: 'manual',
                lastVerified: new Date().toISOString().slice(0, 10),
              });
            }
          } else {
            const fallbackEntries = loadModelCatalog().filter((e) => e.provider === config.provider);
            for (const entry of fallbackEntries) {
              const { tier, tierNote } = resolveModelTier({
                provider: config.provider,
                tierDeclared: config.tierDeclared,
                catalogEntry: entry,
              });
              rowModels.push({
                id: entry.modelId,
                name: entry.name,
                provider: config.provider,
                providerKeyId: keyId,
                providerLabel: config.label,
                tier,
                tierNote,
                toolCalling: entry.toolCalling,
                vision: entry.vision,
                maxContext: entry.maxContext,
                maxOutput: entry.maxOutput,
                source: entry.source,
                lastVerified: entry.lastVerified,
                isNonChat: isNonChatModel(entry.modelId, entry.name),
              });
            }
          }
        }
        return rowModels;
      })
    );
    for (const rm of perRowModels) allModels.push(...rm);

    const platformEntries = listAvailablePlatformFallbackProviders(process.env, { includeAdminOnly: isAdmin });
    const virtualConfigs: ProviderAdapterConfig[] = [];
    for (const plat of platformEntries) {
      const hasDbEnvRow = rows.some((r) => toBooleanFlag(r.is_server_env) && String(r.provider) === plat.provider);
      if (hasDbEnvRow) continue;
      const cfg = buildPlatformFallbackAdapterConfig(plat.provider, process.env, { allowAdminOnly: isAdmin });
      if (cfg) virtualConfigs.push(cfg);
    }

    for (const config of virtualConfigs) {
      const keyId = config.providerKeyId;
      if (!forceRefresh) {
        const cached = getCachedModels(keyId);
        if (cached) {
          allModels.push(...cached);
          continue;
        }
      }
      const adapter = getProviderAdapter(config.provider);
      try {
        const list = await adapter.listModels(config);
        setCachedModels(keyId, list);
        allModels.push(...list);
      } catch {
        const fallbackEntries = loadModelCatalog().filter((e) => e.provider === config.provider);
        for (const entry of fallbackEntries) {
          const { tier, tierNote } = resolveModelTier({
            provider: config.provider,
            tierDeclared: config.tierDeclared,
            catalogEntry: entry,
          });
          allModels.push({
            id: entry.modelId,
            name: entry.name,
            provider: config.provider,
            providerKeyId: keyId,
            providerLabel: config.label,
            tier,
            tierNote,
            toolCalling: entry.toolCalling,
            vision: entry.vision,
            maxContext: entry.maxContext,
            maxOutput: entry.maxOutput,
            source: entry.source,
            lastVerified: entry.lastVerified,
            isNonChat: isNonChatModel(entry.modelId, entry.name),
          });
        }
      }
    }

    const filteredModels = isAdmin
      ? allModels
      : allModels.filter((m) => !isAdminOnlyProvider(m.provider) && !isCoarenaModelId(m.id));
    const filteredWarnings = isAdmin ? warnings : warnings.filter((w) => !/coarena/i.test(w));

    return res.json({ models: deduplicateModels(filteredModels), warnings: filteredWarnings });
  }));

}
