import crypto from 'node:crypto';
import { asyncDb } from '../db';
import { decryptSecret, encryptSecret, scrubSecrets, validateCustomBaseUrl } from '../security';
import { ensureMcpTableAsync, listProjectMcpServersAsync } from './manager';
import type { McpSecretBundle, PublicMcpServerRecord } from './types';

const OAUTH_FLOW_TTL_MS = 10 * 60 * 1000;
const OAUTH_EXCHANGE_TIMEOUT_MS = 15_000;
const MAX_PENDING_OAUTH_FLOWS = 500;

interface PendingOAuthFlow {
  state: string;
  userId: string;
  projectId: string;
  serverName: string;
  authorizationUrl: string;
  tokenUrl: string;
  clientId: string;
  scope: string;
  redirectUri: string;
  codeVerifier: string;
  createdAt: number;
  expiresAt: number;
}

const pendingFlows = new Map<string, PendingOAuthFlow>();

function pruneExpiredFlows(now = Date.now()): void {
  for (const [key, flow] of pendingFlows.entries()) {
    if (flow.expiresAt <= now) {
      pendingFlows.delete(key);
    }
  }
  if (pendingFlows.size > MAX_PENDING_OAUTH_FLOWS) {
    const oldest = Array.from(pendingFlows.entries()).sort((a, b) => a[1].createdAt - b[1].createdAt);
    const excess = pendingFlows.size - MAX_PENDING_OAUTH_FLOWS;
    for (let i = 0; i < excess; i += 1) {
      pendingFlows.delete(oldest[i][0]);
    }
  }
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function computePkceChallenge(codeVerifier: string): string {
  return base64UrlEncode(crypto.createHash('sha256').update(codeVerifier, 'utf8').digest());
}

function validateOAuthRedirectUri(raw: string): { valid: true; normalized: string } | { valid: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, error: 'Redirect URI OAuth wajib diisi.' };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, error: 'Redirect URI OAuth hanya mendukung HTTP/HTTPS.' };
    }
    if (parsed.protocol === 'http:' && parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') {
      return { valid: false, error: 'Redirect URI HTTP hanya diizinkan untuk localhost/127.0.0.1.' };
    }
    return { valid: true, normalized: parsed.toString() };
  } catch {
    return { valid: false, error: 'Redirect URI OAuth tidak valid.' };
  }
}

function decryptSecretsBundle(raw: string | null): McpSecretBundle {
  if (!raw) return { headers: {}, env: {} };
  try {
    const parsed = JSON.parse(decryptSecret(raw)) as Partial<McpSecretBundle>;
    return {
      headers: parsed.headers && typeof parsed.headers === 'object' ? { ...parsed.headers } : {},
      env: parsed.env && typeof parsed.env === 'object' ? { ...parsed.env } : {},
    };
  } catch {
    return { headers: {}, env: {} };
  }
}

export interface StartMcpOAuthInput {
  userId: string;
  projectId: string;
  serverName: string;
  authorizationUrl: string;
  tokenUrl: string;
  clientId: string;
  scope?: string;
  redirectUri: string;
}

export type StartMcpOAuthResult =
  | {
      ok: true;
      state: string;
      authorizationUrl: string;
      codeChallengeMethod: 'S256';
      expiresAt: string;
    }
  | { ok: false; status: number; error: string };

/**
 * Initiates an SSRF-safe OAuth 2.0 Authorization Code + PKCE (S256) flow for a project MCP server.
 * The flow is bound to `(userId, projectId, serverName)` with a 10-minute TTL.
 */
export async function startMcpOAuthFlowAsync(input: StartMcpOAuthInput): Promise<StartMcpOAuthResult> {
  await ensureMcpTableAsync();
  pruneExpiredFlows();

  const row = await asyncDb.get<{ id: string; transport: string; name: string }>(
    'SELECT id, transport, name FROM project_mcp_servers WHERE project_id = ? AND name = ?',
    input.projectId,
    input.serverName.trim()
  );
  if (!row) {
    return { ok: false, status: 404, error: `Server MCP "${input.serverName}" tidak ditemukan.` };
  }
  if (row.transport === 'stdio') {
    return { ok: false, status: 400, error: 'OAuth 2.0 hanya didukung untuk server MCP HTTP/SSE.' };
  }

  const authCheck = validateCustomBaseUrl(String(input.authorizationUrl || '').trim());
  if (!authCheck.valid || !authCheck.normalized) {
    return { ok: false, status: 400, error: authCheck.error || 'Authorization URL OAuth ditolak oleh kebijakan SSRF.' };
  }
  const tokenCheck = validateCustomBaseUrl(String(input.tokenUrl || '').trim());
  if (!tokenCheck.valid || !tokenCheck.normalized) {
    return { ok: false, status: 400, error: tokenCheck.error || 'Token URL OAuth ditolak oleh kebijakan SSRF.' };
  }

  const clientId = String(input.clientId || '').trim();
  if (!clientId || clientId.length > 200) {
    return { ok: false, status: 400, error: 'Client ID OAuth wajib diisi (maks 200 karakter).' };
  }

  const redirectCheck = validateOAuthRedirectUri(String(input.redirectUri || ''));
  if (!redirectCheck.valid) {
    return { ok: false, status: 400, error: redirectCheck.error };
  }

  const scope = String(input.scope || '').trim().slice(0, 400);
  const state = base64UrlEncode(crypto.randomBytes(24));
  const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = computePkceChallenge(codeVerifier);
  const now = Date.now();
  const expiresAt = now + OAUTH_FLOW_TTL_MS;

  pendingFlows.set(state, {
    state,
    userId: input.userId,
    projectId: input.projectId,
    serverName: row.name,
    authorizationUrl: authCheck.normalized,
    tokenUrl: tokenCheck.normalized,
    clientId,
    scope,
    redirectUri: redirectCheck.normalized,
    codeVerifier,
    createdAt: now,
    expiresAt,
  });

  const authUrlObj = new URL(authCheck.normalized);
  authUrlObj.searchParams.set('response_type', 'code');
  authUrlObj.searchParams.set('client_id', clientId);
  authUrlObj.searchParams.set('redirect_uri', redirectCheck.normalized);
  authUrlObj.searchParams.set('state', state);
  authUrlObj.searchParams.set('code_challenge', codeChallenge);
  authUrlObj.searchParams.set('code_challenge_method', 'S256');
  if (scope) {
    authUrlObj.searchParams.set('scope', scope);
  }

  return {
    ok: true,
    state,
    authorizationUrl: authUrlObj.toString(),
    codeChallengeMethod: 'S256',
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

export interface ExchangeMcpOAuthInput {
  userId: string;
  projectId: string;
  serverName: string;
  state: string;
  code: string;
  clientSecret?: string;
  fetchImpl?: typeof fetch;
}

export type ExchangeMcpOAuthResult =
  | { ok: true; server: PublicMcpServerRecord }
  | { ok: false; status: number; error: string };

/**
 * Exchanges an OAuth authorization code using the stored PKCE verifier and saves the resulting
 * Bearer token strictly inside the AES-256-GCM encrypted `encrypted_secrets` column.
 * Raw tokens are NEVER returned in the API response or logged.
 */
export async function exchangeMcpOAuthCodeAsync(input: ExchangeMcpOAuthInput): Promise<ExchangeMcpOAuthResult> {
  await ensureMcpTableAsync();
  pruneExpiredFlows();

  const state = String(input.state || '').trim();
  const code = String(input.code || '').trim();
  if (!state || !code) {
    return { ok: false, status: 400, error: 'Parameter state dan code OAuth wajib diisi.' };
  }

  const flow = pendingFlows.get(state);
  if (!flow) {
    return { ok: false, status: 400, error: 'Sesi OAuth tidak ditemukan atau sudah kedaluwarsa.' };
  }
  // Single-use state: delete immediately to prevent replay attacks
  pendingFlows.delete(state);

  if (flow.expiresAt <= Date.now()) {
    return { ok: false, status: 400, error: 'Sesi OAuth telah kedaluwarsa. Mulai ulang koneksi OAuth.' };
  }
  if (
    flow.userId !== input.userId ||
    flow.projectId !== input.projectId ||
    flow.serverName !== input.serverName.trim()
  ) {
    return { ok: false, status: 403, error: 'Sesi OAuth tidak cocok dengan pengguna atau server MCP ini.' };
  }

  const tokenCheck = validateCustomBaseUrl(flow.tokenUrl);
  if (!tokenCheck.valid || !tokenCheck.normalized) {
    return { ok: false, status: 400, error: tokenCheck.error || 'Token URL OAuth ditolak oleh kebijakan SSRF.' };
  }

  const row = await asyncDb.get<{ id: string; encrypted_secrets: string | null }>(
    'SELECT id, encrypted_secrets FROM project_mcp_servers WHERE project_id = ? AND name = ?',
    input.projectId,
    flow.serverName
  );
  if (!row) {
    return { ok: false, status: 404, error: `Server MCP "${flow.serverName}" tidak ditemukan.` };
  }

  const form = new URLSearchParams();
  form.set('grant_type', 'authorization_code');
  form.set('code', code);
  form.set('redirect_uri', flow.redirectUri);
  form.set('client_id', flow.clientId);
  form.set('code_verifier', flow.codeVerifier);
  const clientSecret = typeof input.clientSecret === 'string' ? input.clientSecret.trim() : '';
  if (clientSecret) {
    form.set('client_secret', clientSecret);
  }

  const fetcher = input.fetchImpl ?? fetch;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), OAUTH_EXCHANGE_TIMEOUT_MS);
  let payload: Record<string, unknown>;
  try {
    const resp = await fetcher(tokenCheck.normalized, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
      redirect: 'manual',
      signal: ac.signal,
    });
    if (resp.status >= 300 && resp.status < 400) {
      return { ok: false, status: 400, error: 'Endpoint token OAuth melakukan redirect yang tidak diizinkan.' };
    }
    const text = await resp.text();
    if (!resp.ok) {
      const safeMsg = scrubSecrets(text.slice(0, 200), [code, clientSecret, flow.codeVerifier]);
      return { ok: false, status: 502, error: `Pertukaran token OAuth gagal (HTTP ${resp.status}): ${safeMsg}` };
    }
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch (err) {
    const msg = scrubSecrets(err instanceof Error ? err.message : String(err), [code, clientSecret, flow.codeVerifier]);
    return { ok: false, status: 502, error: `Gagal menghubungi endpoint token OAuth: ${msg.slice(0, 200)}` };
  } finally {
    clearTimeout(timer);
  }

  const accessToken = typeof payload.access_token === 'string' ? payload.access_token.trim() : '';
  if (!accessToken) {
    return { ok: false, status: 502, error: 'Respons OAuth tidak menyertakan access_token.' };
  }

  const existingSecrets = decryptSecretsBundle(row.encrypted_secrets);
  existingSecrets.headers.Authorization = `Bearer ${accessToken}`;
  const encryptedSecrets = encryptSecret(JSON.stringify(existingSecrets));

  const expiresInSec = typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) ? payload.expires_in : null;
  const nowIso = new Date().toISOString();
  const nonSecretMeta = {
    clientId: flow.clientId,
    authorizationUrl: flow.authorizationUrl,
    tokenUrl: tokenCheck.normalized,
    scope: typeof payload.scope === 'string' ? payload.scope : flow.scope,
    redirectUri: flow.redirectUri,
    connectedAt: nowIso,
    expiresAt: expiresInSec ? new Date(Date.now() + expiresInSec * 1000).toISOString() : null,
  };

  await asyncDb.run(
    `UPDATE project_mcp_servers
       SET encrypted_secrets = ?, auth_type = 'oauth', oauth_config_json = ?, updated_at = ?
     WHERE project_id = ? AND name = ?`,
    encryptedSecrets,
    JSON.stringify(nonSecretMeta),
    nowIso,
    input.projectId,
    flow.serverName
  );

  const servers = await listProjectMcpServersAsync(input.projectId);
  const updated = servers.find((s) => s.name === flow.serverName);
  if (!updated) {
    return { ok: false, status: 500, error: 'Gagal memuat ulang status server MCP setelah OAuth.' };
  }
  return { ok: true, server: updated };
}

export function clearPendingOAuthFlowsForTest(): void {
  pendingFlows.clear();
}
