export const ADMIN_ONLY_PROVIDER_IDS = new Set<string>(['coarena']);

export const PROVIDER_ADMIN_ONLY_CODE = 'PROVIDER_ADMIN_ONLY' as const;
export const PROVIDER_ADMIN_ONLY_ERROR = 'Provider tidak tersedia untuk akun Anda.';

export function isAdminUser(user?: { role?: string | null } | null): boolean {
  return String(user?.role || '').trim().toLowerCase() === 'admin';
}

export function isAdminOnlyProvider(provider: unknown): boolean {
  return ADMIN_ONLY_PROVIDER_IDS.has(String(provider || '').trim().toLowerCase());
}

export function isCoarenaHostnameUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    return host === 'coarena.ai' || host.endsWith('.coarena.ai');
  } catch {
    return /(?:^|\/|\.)coarena\.ai(?:[:/]|$)/i.test(trimmed);
  }
}

export function isCoarenaModelId(modelId: unknown): boolean {
  const clean = String(modelId || '').trim();
  if (!clean) return false;
  return /(?:^|[/:_.\s-])coarena(?:[/:_.\s-]|$)/i.test(clean);
}

export function isCoarenaKeyReference(keyId: unknown): boolean {
  const clean = String(keyId || '').trim().toLowerCase();
  return clean === 'key_platform_coarena';
}

export function canUserAccessProvider(
  user: { role?: string | null } | null | undefined,
  provider: unknown,
  baseUrl?: unknown
): boolean {
  if (isAdminUser(user)) return true;
  if (isAdminOnlyProvider(provider)) return false;
  if (isCoarenaHostnameUrl(baseUrl)) return false;
  return true;
}

export function sanitizeUserProviderRefForRole(
  role: string,
  keyId: string | null,
  modelId: string | null
): { keyId: string | null; modelId: string | null } {
  if (role === 'admin') {
    return { keyId, modelId };
  }
  const blockedKey = Boolean(keyId && isCoarenaKeyReference(keyId));
  const blockedModel = Boolean(modelId && isCoarenaModelId(modelId));
  return {
    keyId: blockedKey ? null : keyId,
    modelId: blockedKey || blockedModel ? null : modelId,
  };
}
