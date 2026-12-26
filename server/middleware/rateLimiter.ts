import crypto from 'node:crypto';
import type express from 'express';
import type { Request } from 'express';
import IORedis from 'ioredis';
import { validateRedisConfiguration } from '../runtime/redisConfig';
import { asyncHandler, resolveClientIp } from './httpHelpers';

// Bounded per-category sliding/fixed-window rate limiters (with optional Redis atomic Lua sync & circuit-breaker)
const MAX_RATE_BUCKET_ENTRIES = 10_000;
const rateBuckets = new Map<string, Map<string, { count: number; resetAt: number }>>();
let rateLimitRedisConn: IORedis | null = null;
let rateLimitRedisUrl = '';
let rateLimitRedisCooldownUntil = 0;
let rateLimitRedisDegraded = false;
let rateLimitRedisLastError: string | null = null;
let rateLimitRedisConnectPromise: Promise<void> | null = null;

const RATE_LIMIT_INCR_LUA = `
local c = redis.call('INCR', KEYS[1])
if c == 1 then
  redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1]))
end
return c
`;

export function getRateLimiterHealthStatus() {
  const redisCfg = validateRedisConfiguration();
  const inCooldown = Date.now() < rateLimitRedisCooldownUntil;
  const degraded = Boolean(redisCfg.configured && (rateLimitRedisDegraded || inCooldown));
  return {
    mode: redisCfg.configured ? (degraded ? 'memory-degraded' : 'redis') : 'memory',
    redisConfigured: redisCfg.configured,
    degraded,
    lastError: degraded ? rateLimitRedisLastError : null,
  };
}

function getRateBucket(category: string): Map<string, { count: number; resetAt: number }> {
  let bucket = rateBuckets.get(category);
  if (!bucket) {
    bucket = new Map();
    rateBuckets.set(category, bucket);
  }
  return bucket;
}

// Per-account + IP progressive backoff & single-use PoW challenge (never hard-locks the real owner)
const LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;
const LOGIN_BACKOFF_START_ATTEMPT = 4;
const LOGIN_CHALLENGE_IP_THRESHOLD = 10;
const LOGIN_CHALLENGE_EMAIL_THRESHOLD = 25;
const LOGIN_CHALLENGE_TTL_MS = 120_000;
const LOGIN_CHALLENGE_DOMAIN = 'carmen-login-challenge-v1';
const EPHEMERAL_CHALLENGE_SECRET = crypto.randomBytes(32).toString('hex');
const loginFailureBuckets = new Map<string, { count: number; resetAt: number }>();
const usedLoginChallengeNonces = new Map<string, number>();

export interface LoginChallengePayload {
  token: string;
  algorithm: 'sha256-pow';
  salt: string;
  difficulty: number;
  expiresAt: string;
}

export interface LoginProtectionState {
  ipFailCount: number;
  emailFailCount: number;
  challengeRequired: boolean;
  backoffMs: number;
  retryAfterSeconds: number;
}

function getLoginChallengeSecret(): string {
  const configured =
    process.env.SESSION_SECRET?.trim() ||
    process.env.PREVIEW_TOKEN_SECRET?.trim() ||
    EPHEMERAL_CHALLENGE_SECRET;
  return crypto
    .createHash('sha256')
    .update(`${LOGIN_CHALLENGE_DOMAIN}:${configured}`)
    .digest('hex');
}

function getLoginBackoffBaseMs(): number {
  const raw = process.env.CARMEN_LOGIN_BACKOFF_BASE_MS;
  if (raw === undefined || raw.trim() === '') return 250;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 250;
  return Math.max(0, Math.min(2000, Math.floor(parsed)));
}

export function computeLoginBackoffMs(ipFailCount: number, emailFailCount: number): number {
  const baseMs = getLoginBackoffBaseMs();
  if (baseMs <= 0) return 0;
  const effective = Math.max(ipFailCount, Math.floor(emailFailCount / 2));
  if (effective < LOGIN_BACKOFF_START_ATTEMPT) return 0;
  return Math.min(4000, baseMs * Math.pow(2, Math.min(4, effective - LOGIN_BACKOFF_START_ATTEMPT)));
}

function resolveChallengeDifficulty(failCount: number): number {
  const rawOverride = process.env.CARMEN_LOGIN_CHALLENGE_DIFFICULTY;
  if (rawOverride !== undefined && rawOverride.trim() !== '') {
    const parsed = Number(rawOverride);
    if (Number.isFinite(parsed)) return Math.max(4, Math.min(20, Math.floor(parsed)));
  }
  const excess = Math.max(0, failCount - LOGIN_CHALLENGE_IP_THRESHOLD);
  if (excess >= 10) return 16;
  if (excess >= 5) return 14;
  return 12;
}

function hashCanonicalEmailForChallenge(canonicalEmail: string): string {
  return crypto.createHash('sha256').update(canonicalEmail.trim().toLowerCase()).digest('hex').slice(0, 24);
}

export function hasLeadingZeroBits(digest: Buffer, bits: number): boolean {
  const fullBytes = Math.floor(bits / 8);
  const remBits = bits % 8;
  for (let i = 0; i < fullBytes; i += 1) {
    if (digest[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = 0xff << (8 - remBits);
    if ((digest[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

export function issueLoginChallenge(canonicalEmail: string, failCount: number): LoginChallengePayload {
  const jti = crypto.randomBytes(8).toString('hex');
  const emailHash = hashCanonicalEmailForChallenge(canonicalEmail);
  const salt = crypto.randomBytes(8).toString('hex');
  const difficulty = resolveChallengeDifficulty(failCount);
  const expMs = Date.now() + LOGIN_CHALLENGE_TTL_MS;
  const payload = `${jti}.${emailHash}.${salt}.${difficulty}.${expMs}`;
  const sig = crypto.createHmac('sha256', getLoginChallengeSecret()).update(payload).digest('base64url');
  return {
    token: `${payload}.${sig}`,
    algorithm: 'sha256-pow',
    salt,
    difficulty,
    expiresAt: new Date(expMs).toISOString(),
  };
}

function pruneUsedLoginChallengeNonces(now: number): void {
  if (usedLoginChallengeNonces.size < MAX_RATE_BUCKET_ENTRIES) return;
  for (const [nonce, exp] of usedLoginChallengeNonces.entries()) {
    if (exp <= now) usedLoginChallengeNonces.delete(nonce);
  }
  while (usedLoginChallengeNonces.size >= MAX_RATE_BUCKET_ENTRIES) {
    const first = usedLoginChallengeNonces.keys().next().value;
    if (first === undefined) break;
    usedLoginChallengeNonces.delete(first);
  }
}

export async function verifyAndConsumeLoginChallengeAsync(
  canonicalEmail: string,
  challengeToken: unknown,
  challengeSolution: unknown
): Promise<{ ok: boolean; reason?: string }> {
  if (typeof challengeToken !== 'string' || typeof challengeSolution !== 'string') {
    return { ok: false, reason: 'missing_challenge' };
  }
  const token = challengeToken.trim();
  const solution = challengeSolution.trim();
  if (!token || token.length > 512 || !solution || solution.length > 64) {
    return { ok: false, reason: 'invalid_format' };
  }
  const parts = token.split('.');
  if (parts.length !== 6) {
    return { ok: false, reason: 'malformed_token' };
  }
  const [jti, emailHash, salt, diffRaw, expRaw, sig] = parts;
  if (!/^[0-9a-f]{16}$/.test(jti) || !/^[0-9a-f]{24}$/.test(emailHash) || !/^[0-9a-f]{16}$/.test(salt)) {
    return { ok: false, reason: 'malformed_fields' };
  }
  const difficulty = Number(diffRaw);
  const expMs = Number(expRaw);
  if (!Number.isInteger(difficulty) || difficulty < 4 || difficulty > 20 || !Number.isFinite(expMs)) {
    return { ok: false, reason: 'invalid_params' };
  }
  const now = Date.now();
  if (expMs <= now) {
    return { ok: false, reason: 'expired' };
  }
  if (emailHash !== hashCanonicalEmailForChallenge(canonicalEmail)) {
    return { ok: false, reason: 'email_mismatch' };
  }
  const payload = `${jti}.${emailHash}.${salt}.${diffRaw}.${expRaw}`;
  const expectedSig = crypto.createHmac('sha256', getLoginChallengeSecret()).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return { ok: false, reason: 'bad_signature' };
  }
  const digest = crypto.createHash('sha256').update(`${salt}:${solution}`).digest();
  if (!hasLeadingZeroBits(digest, difficulty)) {
    return { ok: false, reason: 'invalid_solution' };
  }
  const existingExp = usedLoginChallengeNonces.get(jti);
  if (existingExp && existingExp > now) {
    return { ok: false, reason: 'replayed' };
  }
  const ttlMs = Math.max(1000, expMs - now);
  const redis = await getReadyRateLimitRedis();
  if (redis) {
    try {
      const setRes = await redis.set(`carmen:loginpow:${jti}`, '1', 'PX', ttlMs, 'NX');
      if (setRes !== 'OK') {
        return { ok: false, reason: 'replayed' };
      }
    } catch (err) {
      rateLimitRedisDegraded = true;
      rateLimitRedisLastError = err instanceof Error ? err.message : String(err);
      rateLimitRedisCooldownUntil = Date.now() + 15_000;
    }
  }
  pruneUsedLoginChallengeNonces(now);
  usedLoginChallengeNonces.set(jti, expMs);
  return { ok: true };
}

function getLoginFailureKey(req: Request, canonicalEmail: string): string {
  const ip = resolveClientIp(req, req.app);
  return `${ip}::${canonicalEmail}`;
}

function getEmailFailureKey(canonicalEmail: string): string {
  return `email::${canonicalEmail}`;
}

function getBucketCount(key: string, now: number): number {
  const entry = loginFailureBuckets.get(key);
  if (!entry) return 0;
  if (entry.resetAt <= now) {
    loginFailureBuckets.delete(key);
    return 0;
  }
  return entry.count;
}

function incrementThrottleBucket(key: string, now: number): number {
  const entry = loginFailureBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    if (loginFailureBuckets.size >= MAX_RATE_BUCKET_ENTRIES) {
      for (const [k, v] of loginFailureBuckets.entries()) {
        if (v.resetAt <= now) loginFailureBuckets.delete(k);
      }
      if (loginFailureBuckets.size >= MAX_RATE_BUCKET_ENTRIES) {
        const firstKey = loginFailureBuckets.keys().next().value;
        if (firstKey) loginFailureBuckets.delete(firstKey);
      }
    }
    loginFailureBuckets.set(key, { count: 1, resetAt: now + LOGIN_FAILURE_WINDOW_MS });
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

export function isLoginThrottled(req: Request, canonicalEmail: string): boolean {
  const now = Date.now();
  const ipCount = getBucketCount(getLoginFailureKey(req, canonicalEmail), now);
  const emailCount = getBucketCount(getEmailFailureKey(canonicalEmail), now);
  return ipCount >= LOGIN_CHALLENGE_IP_THRESHOLD || emailCount >= LOGIN_CHALLENGE_EMAIL_THRESHOLD;
}

export function recordLoginFailure(req: Request, canonicalEmail: string): { ipFailCount: number; emailFailCount: number; backoffMs: number } {
  const now = Date.now();
  const ipFailCount = incrementThrottleBucket(getLoginFailureKey(req, canonicalEmail), now);
  const emailFailCount = incrementThrottleBucket(getEmailFailureKey(canonicalEmail), now);
  return {
    ipFailCount,
    emailFailCount,
    backoffMs: computeLoginBackoffMs(ipFailCount, emailFailCount),
  };
}

export function clearLoginFailures(req: Request, canonicalEmail: string): void {
  loginFailureBuckets.delete(getLoginFailureKey(req, canonicalEmail));
  loginFailureBuckets.delete(getEmailFailureKey(canonicalEmail));
}

async function getReadyRateLimitRedis(): Promise<IORedis | null> {
  const redisCfg = validateRedisConfiguration();
  if (!redisCfg.configured || !redisCfg.url) return null;
  if (Date.now() < rateLimitRedisCooldownUntil) return null;
  try {
    if (!rateLimitRedisConn || rateLimitRedisUrl !== redisCfg.url || rateLimitRedisConn.status === 'end') {
      if (rateLimitRedisConn) {
        try {
          rateLimitRedisConn.disconnect();
        } catch {
          // ignore disconnect cleanup failure
        }
      }
      rateLimitRedisConnectPromise = null;
      rateLimitRedisUrl = redisCfg.url;
      const conn = new IORedis(redisCfg.url, {
        maxRetriesPerRequest: 1,
        connectTimeout: 500,
        enableOfflineQueue: false,
        lazyConnect: true,
      });
      conn.on('error', (err) => {
        rateLimitRedisDegraded = true;
        rateLimitRedisLastError = err.message;
        rateLimitRedisCooldownUntil = Date.now() + 15_000;
      });
      rateLimitRedisConn = conn;
    }
    if (rateLimitRedisConn.status === 'wait') {
      if (!rateLimitRedisConnectPromise) {
        const connectPromise = rateLimitRedisConn.connect().finally(() => {
          if (rateLimitRedisConnectPromise === connectPromise) {
            rateLimitRedisConnectPromise = null;
          }
        });
        rateLimitRedisConnectPromise = connectPromise;
      }
      await rateLimitRedisConnectPromise;
    } else if (rateLimitRedisConn.status === 'connecting' && rateLimitRedisConnectPromise) {
      await rateLimitRedisConnectPromise;
    }
    return rateLimitRedisConn;
  } catch (err) {
    rateLimitRedisDegraded = true;
    rateLimitRedisLastError = err instanceof Error ? err.message : String(err);
    rateLimitRedisCooldownUntil = Date.now() + 15_000;
    return null;
  }
}

export async function getLoginProtectionStateAsync(
  req: Request,
  canonicalEmail: string
): Promise<LoginProtectionState> {
  const now = Date.now();
  let ipFailCount = getBucketCount(getLoginFailureKey(req, canonicalEmail), now);
  let emailFailCount = getBucketCount(getEmailFailureKey(canonicalEmail), now);
  const redis = await getReadyRateLimitRedis();
  if (redis) {
    try {
      const ipKey = `carmen:loginfail:${getLoginFailureKey(req, canonicalEmail)}`;
      const emailKey = `carmen:loginfail:${getEmailFailureKey(canonicalEmail)}`;
      const [ipRaw, emailRaw] = await redis.mget(ipKey, emailKey);
      ipFailCount = Math.max(ipFailCount, Number(ipRaw || 0));
      emailFailCount = Math.max(emailFailCount, Number(emailRaw || 0));
    } catch (err) {
      rateLimitRedisDegraded = true;
      rateLimitRedisLastError = err instanceof Error ? err.message : String(err);
      rateLimitRedisCooldownUntil = Date.now() + 15_000;
    }
  }
  const backoffMs = computeLoginBackoffMs(ipFailCount, emailFailCount);
  const challengeRequired =
    ipFailCount >= LOGIN_CHALLENGE_IP_THRESHOLD || emailFailCount >= LOGIN_CHALLENGE_EMAIL_THRESHOLD;
  const retryAfterSeconds = Math.max(1, Math.min(30, Math.ceil(backoffMs / 1000) || 1));
  return {
    ipFailCount,
    emailFailCount,
    challengeRequired,
    backoffMs,
    retryAfterSeconds,
  };
}

export async function isLoginThrottledAsync(req: Request, canonicalEmail: string): Promise<boolean> {
  return (await getLoginProtectionStateAsync(req, canonicalEmail)).challengeRequired;
}

export async function recordLoginFailureAsync(
  req: Request,
  canonicalEmail: string
): Promise<{ ipFailCount: number; emailFailCount: number; backoffMs: number }> {
  let { ipFailCount, emailFailCount } = recordLoginFailure(req, canonicalEmail);
  const redis = await getReadyRateLimitRedis();
  if (redis) {
    try {
      const ipKey = `carmen:loginfail:${getLoginFailureKey(req, canonicalEmail)}`;
      const emailKey = `carmen:loginfail:${getEmailFailureKey(canonicalEmail)}`;
      const [redisIp, redisEmail] = await Promise.all([
        redis.eval(RATE_LIMIT_INCR_LUA, 1, ipKey, String(LOGIN_FAILURE_WINDOW_MS)),
        redis.eval(RATE_LIMIT_INCR_LUA, 1, emailKey, String(LOGIN_FAILURE_WINDOW_MS)),
      ]);
      ipFailCount = Math.max(ipFailCount, Number(redisIp || 0));
      emailFailCount = Math.max(emailFailCount, Number(redisEmail || 0));
    } catch (err) {
      rateLimitRedisDegraded = true;
      rateLimitRedisLastError = err instanceof Error ? err.message : String(err);
      rateLimitRedisCooldownUntil = Date.now() + 15_000;
    }
  }
  return {
    ipFailCount,
    emailFailCount,
    backoffMs: computeLoginBackoffMs(ipFailCount, emailFailCount),
  };
}

export async function clearLoginFailuresAsync(req: Request, canonicalEmail: string): Promise<void> {
  clearLoginFailures(req, canonicalEmail);
  const redis = await getReadyRateLimitRedis();
  if (!redis) return;
  try {
    const ipKey = `carmen:loginfail:${getLoginFailureKey(req, canonicalEmail)}`;
    const emailKey = `carmen:loginfail:${getEmailFailureKey(canonicalEmail)}`;
    await redis.del(ipKey, emailKey);
  } catch {
    // Best-effort Redis cleanup
  }
}

export function resetRateLimitsForTest(): void {
  for (const bucket of rateBuckets.values()) {
    bucket.clear();
  }
  loginFailureBuckets.clear();
  usedLoginChallengeNonces.clear();
  rateLimitRedisCooldownUntil = 0;
  rateLimitRedisDegraded = false;
  rateLimitRedisLastError = null;
}

export async function closeRateLimiterRedis(): Promise<void> {
  rateLimitRedisConnectPromise = null;
  if (!rateLimitRedisConn) return;
  try {
    await rateLimitRedisConn.quit();
  } catch {
    rateLimitRedisConn.disconnect();
  }
  rateLimitRedisConn = null;
  rateLimitRedisConnectPromise = null;
  rateLimitRedisUrl = '';
  rateLimitRedisCooldownUntil = 0;
  rateLimitRedisDegraded = false;
  rateLimitRedisLastError = null;
}

function readRateLimitNumber(envKey: string, fallback: number, min: number, max: number): number {
  const raw = Number(process.env[envKey] || fallback);
  return Number.isFinite(raw) && raw >= min && raw <= max ? Math.floor(raw) : fallback;
}

async function tryIncrementRedisRateLimit(
  category: string,
  subjectKey: string,
  windowMs: number
): Promise<{ checked: boolean; degraded?: boolean; count?: number; resetAt?: number }> {
  const redisCfg = validateRedisConfiguration();
  if (!redisCfg.configured || !redisCfg.url) return { checked: false, degraded: false };
  if (Date.now() < rateLimitRedisCooldownUntil) {
    return { checked: false, degraded: true };
  }
  try {
    if (!rateLimitRedisConn || rateLimitRedisUrl !== redisCfg.url || rateLimitRedisConn.status === 'end') {
      if (rateLimitRedisConn) {
        try {
          rateLimitRedisConn.disconnect();
        } catch {
          // ignore disconnect cleanup failure
        }
      }
      rateLimitRedisConnectPromise = null;
      rateLimitRedisUrl = redisCfg.url;
      const conn = new IORedis(redisCfg.url, {
        maxRetriesPerRequest: 1,
        connectTimeout: 500,
        enableOfflineQueue: false,
        lazyConnect: true,
      });
      conn.on('error', (err) => {
        rateLimitRedisDegraded = true;
        rateLimitRedisLastError = err.message;
        rateLimitRedisCooldownUntil = Date.now() + 15_000;
      });
      rateLimitRedisConn = conn;
    }
    if (rateLimitRedisConn.status === 'wait') {
      if (!rateLimitRedisConnectPromise) {
        const connectPromise = rateLimitRedisConn.connect().finally(() => {
          if (rateLimitRedisConnectPromise === connectPromise) {
            rateLimitRedisConnectPromise = null;
          }
        });
        rateLimitRedisConnectPromise = connectPromise;
      }
      await rateLimitRedisConnectPromise;
    } else if (rateLimitRedisConn.status === 'connecting' && rateLimitRedisConnectPromise) {
      await rateLimitRedisConnectPromise;
    }
    const windowSlot = Math.floor(Date.now() / windowMs);
    const key = `carmen:rl:${category}:${windowSlot}:${subjectKey}`;
    const rawCount = await rateLimitRedisConn.eval(RATE_LIMIT_INCR_LUA, 1, key, String(windowMs + 1000));
    const count = Number(rawCount);
    const resetAt = (windowSlot + 1) * windowMs;
    rateLimitRedisDegraded = false;
    rateLimitRedisLastError = null;
    return { checked: true, degraded: false, count, resetAt };
  } catch (err) {
    rateLimitRedisDegraded = true;
    rateLimitRedisLastError = err instanceof Error ? err.message : String(err);
    rateLimitRedisCooldownUntil = Date.now() + 15_000;
    return { checked: false, degraded: true };
  }
}

function pruneAndSetBucketEntry(
  bucket: Map<string, { count: number; resetAt: number }>,
  key: string,
  value: { count: number; resetAt: number },
  now: number
): void {
  if (bucket.size >= MAX_RATE_BUCKET_ENTRIES && !bucket.has(key)) {
    for (const [k, v] of bucket.entries()) {
      if (now > v.resetAt) bucket.delete(k);
    }
    while (bucket.size >= MAX_RATE_BUCKET_ENTRIES) {
      const oldestKey = bucket.keys().next().value;
      if (oldestKey === undefined) break;
      bucket.delete(oldestKey);
    }
  }
  bucket.set(key, value);
}

export function createCategoryRateLimiter(options: {
  category: string;
  windowMs: number;
  getMax: () => number;
  keyBy: 'ip' | 'userOrIp';
  errorMessage: string;
}): express.RequestHandler {
  const bucket = getRateBucket(options.category);
  return asyncHandler(async (req, res, next) => {
    const now = Date.now();
    const baseMax = options.getMax();
    const authedUserId = (req as Request & { user?: { id?: string } }).user?.id;
    const subjectKey =
      options.keyBy === 'userOrIp' && authedUserId
        ? `u:${authedUserId}`
        : `ip:${resolveClientIp(req, req.app)}`;

    let count: number;
    let resetAt: number;
    let effectiveMax = baseMax;
    const redisRes = await tryIncrementRedisRateLimit(options.category, subjectKey, options.windowMs);
    if (redisRes.checked && typeof redisRes.count === 'number' && typeof redisRes.resetAt === 'number') {
      count = redisRes.count;
      resetAt = redisRes.resetAt;
    } else {
      // When Redis was configured for distributed enforcement but is currently unreachable,
      // tighten local fallback cap conservatively (50%) to limit multi-instance burst bypass.
      if (redisRes.degraded) {
        effectiveMax = Math.max(1, Math.floor(baseMax * 0.5));
      }
      const existing = bucket.get(subjectKey);
      if (!existing || now > existing.resetAt) {
        count = 1;
        resetAt = now + options.windowMs;
        pruneAndSetBucketEntry(bucket, subjectKey, { count, resetAt }, now);
      } else {
        existing.count += 1;
        count = existing.count;
        resetAt = existing.resetAt;
      }
    }

    const remaining = Math.max(0, effectiveMax - count);
    const resetSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    res.setHeader('X-RateLimit-Limit', String(effectiveMax));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(resetAt / 1000)));

    if (count > effectiveMax) {
      res.setHeader('Retry-After', String(resetSeconds));
      return res.status(429).json({
        error: options.errorMessage,
        code: 'RATE_LIMITED',
        retryAfterSeconds: resetSeconds,
      });
    }
    return next();
  });
}

const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const bucket of rateBuckets.values()) {
    for (const [k, v] of bucket.entries()) {
      if (now > v.resetAt) bucket.delete(k);
    }
  }
  for (const [k, v] of loginFailureBuckets.entries()) {
    if (now > v.resetAt) loginFailureBuckets.delete(k);
  }
  void import('../db')
    .then((m) => m.cleanupExpiredSessionsAsync())
    .catch((err) => {
      console.warn('[CARMEN][CLEANUP] cleanupExpiredSessionsAsync failed:', err instanceof Error ? err.message : String(err));
    });
}, 5 * 60_000);
cleanupTimer.unref();

export function stopRateLimiterCleanupTimer(): void {
  clearInterval(cleanupTimer);
}

export const apiGlobalRateLimiter = createCategoryRateLimiter({
  category: 'api',
  windowMs: 60_000,
  getMax: () => readRateLimitNumber('CARMEN_API_RATE_LIMIT_PER_MIN', 600, 60, 10_000),
  keyBy: 'ip',
  errorMessage: 'Terlalu banyak permintaan. Coba lagi dalam satu menit.',
});

export const authRateLimiter = createCategoryRateLimiter({
  category: 'auth',
  windowMs: 15 * 60_000,
  getMax: () => readRateLimitNumber('CARMEN_AUTH_RATE_LIMIT_PER_15M', 25, 5, 500),
  keyBy: 'ip',
  errorMessage: 'Terlalu banyak percobaan autentikasi. Coba lagi dalam 15 menit.',
});

// Tighter per-IP registration rate limit to prevent open-signup exhaustion of shared platform keys
export const registerRateLimiter = createCategoryRateLimiter({
  category: 'register',
  windowMs: 60 * 60_000,
  getMax: () => readRateLimitNumber('CARMEN_REGISTER_RATE_LIMIT_PER_HOUR', 10, 2, 200),
  keyBy: 'ip',
  errorMessage: 'Terlalu banyak pendaftaran akun baru dari IP ini. Coba lagi nanti.',
});

export const chatRateLimiter = createCategoryRateLimiter({
  category: 'chat',
  windowMs: 60_000,
  getMax: () => readRateLimitNumber('CARMEN_CHAT_RATE_LIMIT_PER_MIN', 40, 5, 1_000),
  keyBy: 'userOrIp',
  errorMessage: 'Batas permintaan chat AI per menit tercapai. Tunggu sebentar sebelum mengirim pesan berikutnya.',
});

export const importRateLimiter = createCategoryRateLimiter({
  category: 'import',
  windowMs: 5 * 60_000,
  getMax: () => readRateLimitNumber('CARMEN_IMPORT_RATE_LIMIT_PER_5M', 20, 5, 500),
  keyBy: 'userOrIp',
  errorMessage: 'Batas permintaan impor ZIP tercapai. Coba lagi beberapa menit lagi.',
});

export const gitNetworkRateLimiter = createCategoryRateLimiter({
  category: 'git_network',
  windowMs: 5 * 60_000,
  getMax: () => readRateLimitNumber('CARMEN_GIT_NET_RATE_LIMIT_PER_5M', 30, 5, 500),
  keyBy: 'userOrIp',
  errorMessage: 'Batas permintaan sinkronisasi GitHub tercapai. Tunggu beberapa menit sebelum mencoba lagi.',
});

export const skillWriteRateLimiter = createCategoryRateLimiter({
  category: 'skill_write',
  windowMs: 60_000,
  getMax: () => readRateLimitNumber('CARMEN_SKILL_WRITE_RATE_LIMIT_PER_MIN', 60, 10, 1_000),
  keyBy: 'userOrIp',
  errorMessage: 'Terlalu banyak operasi penulisan skill dalam satu menit.',
});

export const previewRateLimiter = createCategoryRateLimiter({
  category: 'preview',
  windowMs: 60_000,
  getMax: () => readRateLimitNumber('CARMEN_PREVIEW_RATE_LIMIT_PER_MIN', 600, 60, 10_000),
  keyBy: 'ip',
  errorMessage: 'Terlalu banyak permintaan ke endpoint pratinjau. Coba lagi dalam satu menit.',
});

export const deployRateLimiter = createCategoryRateLimiter({
  category: 'deploy',
  windowMs: 5 * 60_000,
  getMax: () => readRateLimitNumber('CARMEN_DEPLOY_RATE_LIMIT_PER_5M', 20, 5, 500),
  keyBy: 'userOrIp',
  errorMessage: 'Batas permintaan deployment tercapai. Tunggu beberapa menit sebelum mencoba lagi.',
});

export const mcpRateLimiter = createCategoryRateLimiter({
  category: 'mcp',
  windowMs: 60_000,
  getMax: () => readRateLimitNumber('CARMEN_MCP_RATE_LIMIT_PER_MIN', 60, 10, 1_000),
  keyBy: 'userOrIp',
  errorMessage: 'Terlalu banyak operasi konfigurasi/uji MCP dalam satu menit.',
});

export const passwordResetRateLimiter = createCategoryRateLimiter({
  category: 'password_reset',
  windowMs: 15 * 60_000,
  getMax: () => readRateLimitNumber('CARMEN_PASSWORD_RESET_RATE_LIMIT_PER_15M', 5, 1, 100),
  keyBy: 'ip',
  errorMessage: 'Terlalu banyak permintaan pengaturan ulang kata sandi. Coba lagi dalam 15 menit.',
});

export const adminRateLimiter = createCategoryRateLimiter({
  category: 'admin',
  windowMs: 60_000,
  getMax: () => readRateLimitNumber('CARMEN_ADMIN_RATE_LIMIT_PER_MIN', 120, 10, 2_000),
  keyBy: 'userOrIp',
  errorMessage: 'Terlalu banyak permintaan administrasi dalam satu menit.',
});
