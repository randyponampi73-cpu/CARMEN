import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  hasLeadingZeroBits,
  isLoginChallengePayload,
  sha256BytesFallback,
  solveLoginChallenge,
  type LoginChallengePayload,
} from './loginChallenge';

function makeChallenge(overrides?: Partial<LoginChallengePayload>): LoginChallengePayload {
  return {
    token: 'tok-abc123.sig',
    algorithm: 'sha256-pow',
    salt: 'salt-xyz-789',
    difficulty: 8,
    expiresAt: new Date(Date.now() + 120_000).toISOString(),
    ...overrides,
  };
}

test('isLoginChallengePayload accepts valid payloads and rejects malformed or out-of-range values', () => {
  assert.equal(isLoginChallengePayload(makeChallenge()), true);
  assert.equal(isLoginChallengePayload(makeChallenge({ difficulty: 4 })), true);
  assert.equal(isLoginChallengePayload(makeChallenge({ difficulty: 20 })), true);

  assert.equal(isLoginChallengePayload(null), false);
  assert.equal(isLoginChallengePayload(undefined), false);
  assert.equal(isLoginChallengePayload('challenge'), false);
  assert.equal(isLoginChallengePayload(makeChallenge({ algorithm: 'md5' as 'sha256-pow' })), false);
  assert.equal(isLoginChallengePayload(makeChallenge({ difficulty: 3 })), false);
  assert.equal(isLoginChallengePayload(makeChallenge({ difficulty: 21 })), false);
  assert.equal(isLoginChallengePayload(makeChallenge({ difficulty: 8.5 })), false);
  assert.equal(isLoginChallengePayload({ ...makeChallenge(), token: 123 }), false);
  assert.equal(isLoginChallengePayload({ ...makeChallenge(), salt: null }), false);
  assert.equal(isLoginChallengePayload({ ...makeChallenge(), expiresAt: 0 }), false);
});

test('hasLeadingZeroBits checks byte and partial-byte boundaries accurately', () => {
  assert.equal(hasLeadingZeroBits(new Uint8Array([0xff, 0xff]), 0), true);
  assert.equal(hasLeadingZeroBits(new Uint8Array([0x00, 0xff]), 8), true);
  assert.equal(hasLeadingZeroBits(new Uint8Array([0x01, 0x00]), 8), false);
  assert.equal(hasLeadingZeroBits(new Uint8Array([0x00, 0x0f]), 12), true);
  assert.equal(hasLeadingZeroBits(new Uint8Array([0x00, 0x10]), 12), false);
  assert.equal(hasLeadingZeroBits(new Uint8Array([0x00, 0x00, 0x80]), 16), true);
  assert.equal(hasLeadingZeroBits(new Uint8Array([0x00, 0x01, 0x00]), 16), false);
});

test('sha256BytesFallback matches node:crypto SHA-256 across empty, ASCII, UTF-8, and multi-block inputs', () => {
  const encoder = new TextEncoder();
  const samples = [
    '',
    'abc',
    'salt-xyz-789:1a2b',
    'Halo CARMEN! Kunci keamanan 🇮🇩 — uji UTF-8.',
    'a'.repeat(55),
    'a'.repeat(56),
    'a'.repeat(64),
    'b'.repeat(200) + 'carmen-pow-multi-block',
  ];

  for (const sample of samples) {
    const input = encoder.encode(sample);
    const expected = crypto.createHash('sha256').update(input).digest('hex');
    const actual = Buffer.from(sha256BytesFallback(input)).toString('hex');
    assert.equal(actual, expected, `SHA-256 mismatch for input length ${input.length}`);
  }
});

test('solveLoginChallenge finds valid PoW solutions via Web Crypto and when crypto.subtle is unavailable', async () => {
  const challenge = makeChallenge({ difficulty: 8, salt: 'unit-test-salt-1' });

  const webCryptoSolution = await solveLoginChallenge(challenge);
  const webDigest = crypto
    .createHash('sha256')
    .update(`${challenge.salt}:${webCryptoSolution}`)
    .digest();
  assert.equal(hasLeadingZeroBits(webDigest, challenge.difficulty), true);

  // Temporarily hide crypto.subtle to verify non-HTTPS LAN fallback path
  const cryptoObj = globalThis.crypto;
  const subtleDesc = Object.getOwnPropertyDescriptor(cryptoObj, 'subtle');
  const protoSubtleDesc = subtleDesc
    ? undefined
    : Object.getOwnPropertyDescriptor(Object.getPrototypeOf(cryptoObj), 'subtle');
  const target = subtleDesc ? cryptoObj : Object.getPrototypeOf(cryptoObj);
  const originalDesc = subtleDesc || protoSubtleDesc;

  Object.defineProperty(target, 'subtle', {
    configurable: true,
    get: () => undefined,
  });
  try {
    const fallbackChallenge = makeChallenge({ difficulty: 8, salt: 'unit-test-salt-fallback' });
    const fallbackSolution = await solveLoginChallenge(fallbackChallenge);
    const fallbackDigest = crypto
      .createHash('sha256')
      .update(`${fallbackChallenge.salt}:${fallbackSolution}`)
      .digest();
    assert.equal(hasLeadingZeroBits(fallbackDigest, fallbackChallenge.difficulty), true);
    assert.equal(fallbackSolution, await solveLoginChallenge(fallbackChallenge, { forceFallback: true }));
  } finally {
    if (originalDesc) {
      Object.defineProperty(target, 'subtle', originalDesc);
    }
  }
});
