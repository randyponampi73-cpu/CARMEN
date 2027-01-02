import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  extractTrustedProxyHeaderHop,
  isPrivateOrReservedIp,
  parseForwardedHeader,
  scrubSecrets,
} from '../security';

export function asyncHandler<Req extends Request<Record<string, string | string[]>> = Request>(
  fn: (req: Req, res: Response, next: NextFunction) => unknown | Promise<unknown>
): express.RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req as Req, res, next)).catch(next);
  };
}

export function resolveTrustProxySetting(env: NodeJS.ProcessEnv = process.env): boolean | number | string {
  const raw = (env.CARMEN_TRUST_PROXY ?? '').trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off') return false;
  if (lower === 'true') return true;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}

// Strict 1mb default JSON limit without global rawBody buffering.
// Large-payload routes parse their body ONLY AFTER requireAuth using route-scoped parsers.
export const defaultJsonParser = express.json({ limit: '1mb' });
export const chatJsonParser = express.json({ limit: '40mb' });
export const skillImportJsonParser = express.json({ limit: '4mb' });
export const importZipJsonParser = express.json({ limit: '75mb' });

export function normalizeJsonBody(req: Request, _res: Response, next: NextFunction): void {
  if (req.body === undefined || req.body === null || typeof req.body !== 'object' || Array.isArray(req.body)) {
    req.body = {};
  }
  next();
}

export function isDeferredLargeBodyRoute(req: Request): boolean {
  if (req.method !== 'POST') return false;
  const p = req.path.replace(/\/+$/, '').toLowerCase();
  if (p === '/api/projects/import-zip' || p === '/api/skills/import') return true;
  return /^\/api\/projects\/[^/]+\/chat$/.test(p);
}

export function extractHostnameFromHostHeader(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    return closeIdx > 0 ? trimmed.slice(1, closeIdx) : trimmed;
  }
  return trimmed.split(':')[0].trim();
}

export function isEmbeddedPreviewHost(host: string): boolean {
  const cleanHost = extractHostnameFromHostHeader(host);
  if (!cleanHost) return false;
  return (
    /^ais-(?:dev|pre)-[a-z0-9-]+(?:\.[a-z0-9-]+)*\.run\.app$/i.test(cleanHost) ||
    /\.scf\.usercontent\.com$/i.test(cleanHost) ||
    /\.usercontent\.goog$/i.test(cleanHost) ||
    /\.aistudio\.google\.com$/i.test(cleanHost) ||
    /\.cloudworkstations\.dev$/i.test(cleanHost) ||
    /\.webcontainer\.io$/i.test(cleanHost) ||
    /\.app\.github\.dev$/i.test(cleanHost) ||
    /\.gitpod\.io$/i.test(cleanHost)
  );
}

export function extractUrlHost(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function extractIpCandidate(raw: string): string | null {
  const trimmed = raw.trim().replace(/^["']|["']$/g, '').trim();
  if (!trimmed || trimmed.length > 64) return null;
  // Bracketed IPv6 with optional :port, e.g. [2001:db8::1]:443
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    if (closeIdx <= 1) return null;
    const inside = trimmed.slice(1, closeIdx);
    return inside.includes(':') && /^[0-9a-fA-F:]+(?:%[a-zA-Z0-9._-]+)?$/.test(inside) ? inside : null;
  }
  // IPv4 with optional :port, e.g. 203.0.113.1:54321
  const ipv4Port = trimmed.match(/^(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?$/);
  if (ipv4Port) {
    const octets = ipv4Port[1].split('.').map(Number);
    return octets.every((o) => Number.isInteger(o) && o >= 0 && o <= 255) ? ipv4Port[1] : null;
  }
  // Bare IPv6 (including IPv4-mapped IPv6 like ::ffff:127.0.0.1)
  if (trimmed.includes(':') && /^[0-9a-fA-F:.]+$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

type TrustProxyAppLike = { get: (name: string) => unknown };

function getEffectiveTrustProxyForApp(app?: TrustProxyAppLike): boolean | number | string {
  const rawEnv = process.env.CARMEN_TRUST_PROXY;
  if (rawEnv !== undefined && rawEnv.trim() !== '') {
    return resolveTrustProxySetting(process.env);
  }
  if (app) {
    return app.get('trust proxy') as boolean | number | string;
  }
  return resolveTrustProxySetting(process.env);
}

function isPeerTrustedForApp(req: Request, setting: boolean | number | string, app?: TrustProxyAppLike): boolean {
  if (!setting) return false;
  const remoteAddr = (req.socket?.remoteAddress || '').trim();
  if (!remoteAddr) return false;
  if (app && typeof setting === 'string' && setting === app.get('trust proxy')) {
    const fn = app.get('trust proxy fn') as ((addr: string, i: number) => boolean) | undefined;
    if (typeof fn === 'function') {
      try {
        return Boolean(fn(remoteAddr, 0));
      } catch {
        return false;
      }
    }
  }
  return isPrivateOrReservedIp(remoteAddr);
}

/**
 * Resolves the authoritative client IP for rate limiting and login throttling.
 * Always returns `req.socket.remoteAddress` when `trust proxy` is disabled or when
 * the immediate TCP peer is not a trusted reverse proxy.
 */
export function resolveClientIp(req: Request, app?: TrustProxyAppLike): string {
  const remoteAddr = (req.socket?.remoteAddress || '').trim() || 'unknown';
  const setting = getEffectiveTrustProxyForApp(app);
  if (!setting || !isPeerTrustedForApp(req, setting, app)) {
    return remoteAddr;
  }
  const hops = typeof setting === 'number' && Number.isInteger(setting) && setting >= 1 ? setting : 1;
  const rawXff = typeof req.headers['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : '';
  const xffHop = extractTrustedProxyHeaderHop(rawXff, hops);
  if (xffHop) {
    const parsed = extractIpCandidate(xffHop);
    if (parsed) return parsed;
  }
  const rawForwarded = typeof req.headers.forwarded === 'string' ? req.headers.forwarded : '';
  const fwdHop = extractTrustedProxyHeaderHop(rawForwarded, hops);
  if (fwdHop) {
    for (const seg of fwdHop.split(';')) {
      const eq = seg.indexOf('=');
      if (eq <= 0) continue;
      if (seg.slice(0, eq).trim().toLowerCase() === 'for') {
        const parsed = extractIpCandidate(seg.slice(eq + 1));
        if (parsed) return parsed;
      }
    }
  }
  return remoteAddr;
}

export interface ProxyHelpers {
  getEffectiveTrustProxySetting: () => boolean | number | string;
  isTrustProxyEnabled: () => boolean;
  getTrustProxyHops: () => number;
  isSocketFromTrustedProxy: (req: Request) => boolean;
  getClientIp: (req: Request) => string;
  getTrustedForwardedHeader: (req: Request, headerName: 'x-forwarded-proto' | 'x-forwarded-host') => string;
  isHttpsRequest: (req: Request) => boolean;
  isServerVerifiedEmbeddedMode: (req?: Request) => boolean;
  isEmbeddedMode: (req?: Request) => boolean;
}

export function createProxyHelpers(app: Express): ProxyHelpers {
  function getEffectiveTrustProxySetting(): boolean | number | string {
    return getEffectiveTrustProxyForApp(app);
  }

  function isTrustProxyEnabled(): boolean {
    return Boolean(getEffectiveTrustProxySetting());
  }

  function getTrustProxyHops(): number {
    const setting = getEffectiveTrustProxySetting();
    if (typeof setting === 'number' && Number.isInteger(setting) && setting >= 1) {
      return setting;
    }
    return 1;
  }

  function isSocketFromTrustedProxy(req: Request): boolean {
    return isPeerTrustedForApp(req, getEffectiveTrustProxySetting(), app);
  }

  function getClientIp(req: Request): string {
    return resolveClientIp(req, app);
  }

  function getTrustedForwardedHeader(req: Request, headerName: 'x-forwarded-proto' | 'x-forwarded-host'): string {
    if (!isTrustProxyEnabled() || !isSocketFromTrustedProxy(req)) return '';
    const hops = getTrustProxyHops();
    const direct = extractTrustedProxyHeaderHop(
      typeof req.headers[headerName] === 'string' ? req.headers[headerName] : '',
      hops
    );
    if (direct) return direct;

    // Fallback to standard RFC 7239 Forwarded header when X-Forwarded-* is absent
    const forwarded = parseForwardedHeader(
      typeof req.headers.forwarded === 'string' ? req.headers.forwarded : '',
      hops
    );
    if (headerName === 'x-forwarded-host' && forwarded.host) return forwarded.host;
    if (headerName === 'x-forwarded-proto' && forwarded.proto) return forwarded.proto;
    return '';
  }

  function isHttpsRequest(req: Request): boolean {
    const forwardedProto = getTrustedForwardedHeader(req, 'x-forwarded-proto').toLowerCase();
    if (forwardedProto === 'https') return true;
    if (req.secure) return true;

    const forwardedHost = getTrustedForwardedHeader(req, 'x-forwarded-host').toLowerCase();
    const host = (forwardedHost || String(req.headers.host || '')).toLowerCase();
    const cleanHost = extractHostnameFromHostHeader(host);
    const isLocalOrIpHost =
      !cleanHost ||
      cleanHost === 'localhost' ||
      cleanHost === '127.0.0.1' ||
      cleanHost === '0.0.0.0' ||
      cleanHost === '::1' ||
      /^\d{1,3}(?:\.\d{1,3}){3}$/.test(cleanHost);

    if (forwardedProto === 'http' && isLocalOrIpHost) return false;

    // Server-authoritative HTTPS configuration MUST take precedence over untrusted client Origin/Referer headers
    // so an attacker cannot spoof `Origin: http://...` to force a CSRF scheme downgrade or strip Secure cookies.
    const appUrl = (process.env.APP_URL || '').trim();
    if (appUrl.startsWith('https://')) {
      const appHost = extractUrlHost(appUrl);
      if (appHost && appHost === cleanHost && !isLocalOrIpHost) {
        return true;
      }
    }
    if (process.env.NODE_ENV === 'production' && !isLocalOrIpHost && forwardedProto !== 'http') {
      return true;
    }

    // Only consult Origin/Referer as a heuristic when server-level TLS config did not already establish HTTPS
    if (forwardedProto !== 'http') {
      const origin = String(req.headers.origin || '').trim().toLowerCase();
      if (origin.startsWith('https://')) return true;
      const referer = String(req.headers.referer || '').trim().toLowerCase();
      if (referer.startsWith('https://')) return true;
    }
    return false;
  }

  function isServerVerifiedEmbeddedMode(req?: Request): boolean {
    if (process.env.CARMEN_EMBEDDED === '1') return true;
    if (process.env.CARMEN_EMBEDDED === '0') return false;
    if (!req || !isHttpsRequest(req)) return false;

    // Auto-detect cross-site preview iframe hosts over HTTPS so session auth works
    // inside embedded previews without weakening SameSite=Lax on standard deployments (S4).
    const forwardedHost = getTrustedForwardedHeader(req, 'x-forwarded-host');
    const rawHost = forwardedHost || String(req.headers.host || '').trim();
    if (isEmbeddedPreviewHost(rawHost)) return true;

    const appHost = extractUrlHost(process.env.APP_URL);
    if (appHost && isEmbeddedPreviewHost(appHost)) {
      const originHost = extractUrlHost(req.headers.origin);
      const refererHost = extractUrlHost(req.headers.referer);
      if (originHost === appHost || refererHost === appHost) {
        return true;
      }
    }
    return false;
  }

  function isEmbeddedMode(req?: Request): boolean {
    if (process.env.CARMEN_EMBEDDED === '1') return true;
    if (process.env.CARMEN_EMBEDDED === '0') return false;
    if (isServerVerifiedEmbeddedMode(req)) return true;
    if (!req) return false;

    // Frontend detects window.self !== window.top and sends X-Carmen-Embedded: 1 on auth mutations
    // so login/register work inside any iframe even when third-party cookies are blocked.
    const embeddedHint = String(req.headers['x-carmen-embedded'] || '').trim();
    if (embeddedHint === '1') return true;
    const fetchDest = String(req.headers['sec-fetch-dest'] || '').trim().toLowerCase();
    if (fetchDest === 'iframe') return true;
    return false;
  }

  return {
    getEffectiveTrustProxySetting,
    isTrustProxyEnabled,
    getTrustProxyHops,
    isSocketFromTrustedProxy,
    getClientIp,
    getTrustedForwardedHeader,
    isHttpsRequest,
    isServerVerifiedEmbeddedMode,
    isEmbeddedMode,
  };
}

// Global error handler — preserve 4xx client/parser statuses, attach requestId, and never expose internal stack traces, DB errors, or secrets
export const globalErrorHandler: express.ErrorRequestHandler = (
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
) => {
  const errObj =
    err && typeof err === 'object'
      ? (err as { status?: unknown; statusCode?: unknown; type?: unknown; code?: unknown })
      : null;
  const rawStatus =
    typeof errObj?.status === 'number'
      ? errObj.status
      : typeof errObj?.statusCode === 'number'
        ? errObj.statusCode
        : 500;
  const status = Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
  const requestId = (req as Request & { requestId?: string }).requestId || 'unknown';
  const internalMessage = scrubSecrets(err instanceof Error ? err.message : 'Terjadi kesalahan internal server.');
  let clientMessage = status >= 500 ? 'Terjadi kesalahan internal server.' : internalMessage;
  if (errObj?.type === 'entity.parse.failed') {
    clientMessage = 'Body JSON tidak valid.';
  } else if (errObj?.type === 'entity.too.large') {
    clientMessage = 'Ukuran payload melebihi batas yang diizinkan.';
  }
  if (status >= 500) {
    console.error(`[CARMEN][${requestId}] ${req.method} ${req.path} -> ${status}: ${internalMessage}`);
  }
  if (!res.headersSent) {
    const code = status < 500 && typeof errObj?.code === 'string' ? errObj.code : undefined;
    res.status(status).json({ error: clientMessage, ...(code ? { code } : {}), requestId });
  }
};
