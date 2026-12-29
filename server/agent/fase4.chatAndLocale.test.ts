import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProviderAdapter, ProviderAdapterConfig, StreamEvent } from '../providers/types';
import { setupPostgresTestEnv } from '../testing/postgresTestEnv';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-fase4-test-'));
const pgEnv = await setupPostgresTestEnv('fase4');
process.env.CARMEN_DATA_DIR = tempDir;

const { asyncDb, closeDatabaseAsync, initDatabaseAsync } = await import('../db');
await initDatabaseAsync();

const { runAgentTurn } = await import('./orchestrator');
const { runSubagentTurn } = await import('./subagentRunner');
const { ProviderHealthMonitor } = await import('./router');
const { buildExecutionPlan, formatPlanMarkdown } = await import('./planner');
const { tServer } = await import('../i18n');

const primaryConfig: ProviderAdapterConfig = {
  providerKeyId: 'k_primary',
  provider: 'gemini',
  label: 'Primary Gemini',
  apiKey: 'dummy-primary',
  tierDeclared: 'free',
};

const fallbackConfig: ProviderAdapterConfig = {
  providerKeyId: 'k_fallback',
  provider: 'groq',
  label: 'Fallback Groq',
  apiKey: 'dummy-fallback',
  tierDeclared: 'free',
};

async function seedProject(label: string, locale: 'id' | 'en' = 'id') {
  const userId = `u_${crypto.randomBytes(6).toString('hex')}`;
  const projectId = `p_${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();

  await asyncDb.run(
    `INSERT INTO users (id, email, name, password_hash, locale, theme, created_at)
     VALUES (?, ?, 'Tester', 'hash', ?, 'dark', ?)`,
    userId,
    `${userId}@example.com`,
    locale,
    now
  );

  await asyncDb.run(
    `INSERT INTO projects (id, user_id, name, type, stack, rules, apk_config_json, created_at, updated_at)
     VALUES (?, ?, ?, 'web', 'HTML/CSS/JS', '', '{}', ?, ?)`,
    projectId,
    userId,
    label,
    now,
    now
  );

  return { userId, projectId };
}

test('formatPlanMarkdown localizes step statuses in ID and EN', () => {
  const plan = buildExecutionPlan({
    prompt: 'Build a multi-page dashboard with auth and API endpoints',
    mode: 'build',
    projectType: 'web',
    existingFiles: ['index.html'],
    lastError: null,
    isBlankStarter: false,
  });

  const idMd = formatPlanMarkdown(plan, 'id');
  const enMd = formatPlanMarkdown(plan, 'en');
  assert.match(idMd, /^Tujuan:/m);
  assert.match(idMd, /^Klasifikasi:.*kompleksitas:/m);
  assert.match(idMd, /^Langkah:/m);
  assert.match(enMd, /^Objective:/m);
  assert.match(enMd, /^Classification:.*complexity:/m);
  assert.match(enMd, /^Steps:/m);
});

test('runAgentTurn injects strict locale and task-vs-discuss format directives', async () => {
  const { projectId, userId } = await seedProject('Locale Directives', 'en');
  const seenPrompts: string[] = [];

  const captureAdapter: ProviderAdapter = {
    id: 'gemini',
    capabilities: () => ({ toolCalling: 'yes', vision: 'no', maxContext: 128_000, maxOutput: 4096 }),
    async testConnection() {
      return { ok: true, message: 'ok' };
    },
    async listModels() {
      return [];
    },
    async *chatStream(req): AsyncIterable<StreamEvent> {
      seenPrompts.push(req.systemPrompt);
      yield { type: 'text_delta', text: 'Direct concise reply.' };
      yield { type: 'done' };
    },
  };

  // EN discuss turn
  await runAgentTurn({
    projectId,
    userId,
    prompt: 'What is a closure in JavaScript?',
    mode: 'discuss',
    locale: 'en',
    adapterConfig: primaryConfig,
    modelId: 'gemini-2.5-flash',
    maxSteps: 2,
    adapterOverride: captureAdapter,
    emit() {},
  });

  // EN build turn
  await runAgentTurn({
    projectId,
    userId,
    prompt: 'Add a helper function to format dates',
    mode: 'build',
    locale: 'en',
    adapterConfig: primaryConfig,
    modelId: 'gemini-2.5-flash',
    maxSteps: 2,
    adapterOverride: captureAdapter,
    emit() {},
  });

  // ID discuss turn
  await runAgentTurn({
    projectId,
    userId,
    prompt: 'Apa itu closure di JavaScript?',
    mode: 'discuss',
    locale: 'id',
    adapterConfig: primaryConfig,
    modelId: 'gemini-2.5-flash',
    maxSteps: 2,
    adapterOverride: captureAdapter,
    emit() {},
  });

  assert.equal(seenPrompts.length, 3);
  assert.match(seenPrompts[0], /\[LANGUAGE POLICY — ENGLISH\]/);
  assert.match(seenPrompts[0], /\[RESPONSE STYLE\]/);
  assert.match(seenPrompts[1], /\[LANGUAGE POLICY — ENGLISH\]/);
  assert.match(seenPrompts[1], /\[FINAL REPORT FORMAT — TASK RUN\]/);
  assert.match(seenPrompts[2], /\[KEBIJAKAN BAHASA — BAHASA INDONESIA\]/);
  assert.match(seenPrompts[2], /\[GAYA JAWABAN\]/);
});

test('post-failover preserves locale directive on fallback model and localizes failover warning', async () => {
  for (const locale of ['en', 'id'] as const) {
    const { projectId, userId } = await seedProject(`Failover Locale ${locale}`, locale);
    const warnings: string[] = [];
    let fallbackSystemPrompt = '';
    let primaryCalled = 0;
    let fallbackCalled = 0;

    const primaryAdapter: ProviderAdapter = {
      id: 'gemini',
      capabilities: () => ({ toolCalling: 'yes', vision: 'no', maxContext: 128_000, maxOutput: 4096 }),
      async testConnection() {
        return { ok: true, message: 'ok' };
      },
      async listModels() {
        return [];
      },
      async *chatStream(): AsyncIterable<StreamEvent> {
        primaryCalled += 1;
        yield { type: 'error', code: 'PROVIDER_DOWN', message: 'upstream down' };
      },
    };

    const fallbackAdapter: ProviderAdapter = {
      id: 'groq',
      capabilities: () => ({ toolCalling: 'yes', vision: 'no', maxContext: 128_000, maxOutput: 4096 }),
      async testConnection() {
        return { ok: true, message: 'ok' };
      },
      async listModels() {
        return [];
      },
      async *chatStream(req): AsyncIterable<StreamEvent> {
        fallbackCalled += 1;
        fallbackSystemPrompt = req.systemPrompt;
        yield { type: 'text_delta', text: locale === 'en' ? 'Handled after failover.' : 'Ditangani setelah failover.' };
        yield { type: 'done' };
      },
    };

    const health = new ProviderHealthMonitor();
    await runAgentTurn({
      projectId,
      userId,
      prompt: locale === 'en' ? 'Explain this project briefly' : 'Jelaskan proyek ini singkat saja',
      mode: 'discuss',
      locale,
      adapterConfig: primaryConfig,
      modelId: 'gemini-2.5-flash',
      fallbackCandidates: [
        {
          adapterConfig: fallbackConfig,
          modelId: 'llama-3.3-70b-versatile',
        },
      ],
      adapterResolver: (provider) => (provider === 'groq' ? fallbackAdapter : primaryAdapter),
      healthMonitor: health,
      maxSteps: 3,
      emit(event, payload) {
        if (event === 'status' && typeof payload === 'object' && payload && 'warning' in payload) {
          const msg = String((payload as { warning?: unknown }).warning ?? '');
          if (msg) warnings.push(msg);
        }
      },
    });

    assert.ok(primaryCalled >= 1, `Expected primary adapter call for ${locale}`);
    assert.ok(fallbackCalled >= 1, `Expected fallback adapter call for ${locale}`);
    assert.match(
      fallbackSystemPrompt,
      locale === 'en' ? /\[LANGUAGE POLICY — ENGLISH\]/ : /\[KEBIJAKAN BAHASA — BAHASA INDONESIA\]/
    );
    const expectedPrefix = tServer(locale, 'statusFailoverSwitch', {
      from: 'gemini/gemini-2.5-flash',
      reason: 'PROVIDER_DOWN',
      to: 'groq/llama-3.3-70b-versatile',
    });
    assert.ok(
      warnings.some((w) => w === expectedPrefix),
      `Expected localized failover warning "${expectedPrefix}" for ${locale}, got: ${JSON.stringify(warnings)}`
    );
  }
});

test('runSubagentTurn injects language directive matching requested locale', async () => {
  const { projectId } = await seedProject('Subagent Locale', 'en');
  let seenSubPrompt = '';

  const adapter: ProviderAdapter = {
    id: 'gemini',
    capabilities: () => ({ toolCalling: 'yes', vision: 'no', maxContext: 128_000, maxOutput: 4096 }),
    async testConnection() {
      return { ok: true, message: 'ok' };
    },
    async listModels() {
      return [];
    },
    async *chatStream(req): AsyncIterable<StreamEvent> {
      seenSubPrompt = req.systemPrompt;
      yield { type: 'text_delta', text: 'Inspection complete.' };
      yield { type: 'done' };
    },
  };

  const result = await runSubagentTurn({
    projectId,
    role: 'explorer',
    prompt: 'Inspect the repository layout',
    locale: 'en',
    adapterConfig: primaryConfig,
    modelId: 'gemini-2.5-flash',
    adapterOverride: adapter,
    maxSteps: 1,
  });

  assert.equal(result.ok, true);
  assert.match(seenSubPrompt, /\[LANGUAGE POLICY — ENGLISH\]/);
});

test('assistant output sanitizer strips leaked XML tags and raw tool JSON from saved message', async () => {
  const { projectId, userId } = await seedProject('Output Hygiene', 'id');

  const leakyAdapter: ProviderAdapter = {
    id: 'gemini',
    capabilities: () => ({ toolCalling: 'yes', vision: 'no', maxContext: 128_000, maxOutput: 4096 }),
    async testConnection() {
      return { ok: true, message: 'ok' };
    },
    async listModels() {
      return [];
    },
    async *chatStream(): AsyncIterable<StreamEvent> {
      yield {
        type: 'text_delta',
        text: [
          'Jawaban bersih.',
          '<carmen_action tool="write_file">{"path":"x.js"}</carmen_action>',
          '{"tool":"read_file","arguments":{"path":"secret.env"}}',
          '```json',
          '{"tool":"demo","arguments":{"ok":true}}',
          '```',
        ].join('\n'),
      };
      yield { type: 'done' };
    },
  };

  const saved = await runAgentTurn({
    projectId,
    userId,
    prompt: 'Jelaskan contoh JSON tool',
    mode: 'discuss',
    locale: 'id',
    adapterConfig: primaryConfig,
    modelId: 'gemini-2.5-flash',
    maxSteps: 1,
    adapterOverride: leakyAdapter,
    emit() {},
  });

  assert.match(saved.content, /Jawaban bersih\./);
  assert.doesNotMatch(saved.content, /<carmen_action/);
  assert.doesNotMatch(saved.content, /<internal_engineering_guidance/);
  assert.doesNotMatch(saved.content, /secret\.env/);
  assert.match(saved.content, /```json\n\{"tool":"demo","arguments":\{"ok":true\}\}\n```/);
});

test('buildLanguageDirective and runAgentTurn enforce first-token locale anchor and monotonic text_delta seq/offset', async () => {
  const { buildLanguageDirective } = await import('../i18n');
  const idDir = buildLanguageDirective('id');
  assert.match(idDir, /\[KEBIJAKAN BAHASA — BAHASA INDONESIA\]/);
  assert.match(idDir, /Sejak token pertama/i);
  assert.match(idDir, /I'll start by/i);
  assert.match(idDir, /JSON tool call/i);

  const enDir = buildLanguageDirective('en');
  assert.match(enDir, /\[LANGUAGE POLICY — ENGLISH\]/);
  assert.match(enDir, /From the very first token/i);
  assert.match(enDir, /tool-call JSON/i);

  const { projectId, userId } = await seedProject('Locale Anchor + Seq', 'id');
  let capturedSystemPrompt = '';
  const textEvents: Array<{ text?: string; seq?: number; offset?: number }> = [];

  const seqAdapter: ProviderAdapter = {
    id: 'gemini',
    capabilities: () => ({ toolCalling: 'yes', vision: 'no', maxContext: 128_000, maxOutput: 4096 }),
    async testConnection() {
      return { ok: true, message: 'ok' };
    },
    async listModels() {
      return [];
    },
    async *chatStream(req): AsyncIterable<StreamEvent> {
      capturedSystemPrompt = req.systemPrompt;
      yield { type: 'text_delta', text: 'Saya mulai ' };
      yield { type: 'text_delta', text: 'memeriksa struktur proyek.' };
      yield { type: 'done' };
    },
  };

  await runAgentTurn({
    projectId,
    userId,
    prompt: 'Cek struktur proyek ini',
    mode: 'discuss',
    locale: 'id',
    adapterConfig: primaryConfig,
    modelId: 'gemini-2.5-flash',
    maxSteps: 1,
    adapterOverride: seqAdapter,
    emit(event, payload) {
      if (event === 'text_delta' && payload && typeof payload === 'object') {
        textEvents.push(payload as { text?: string; seq?: number; offset?: number });
      }
    },
  });

  // Both top opening anchor and bottom directive must enforce Indonesian
  assert.match(capturedSystemPrompt.slice(0, 400), /\[JANGKAR BAHASA\]/);
  assert.match(capturedSystemPrompt, /\[KEBIJAKAN BAHASA — BAHASA INDONESIA\]/);
  assert.equal(textEvents.length, 2);
  assert.equal(textEvents[0].seq, 1);
  assert.equal(textEvents[0].offset, 0);
  assert.equal(textEvents[1].seq, 2);
  assert.equal(textEvents[1].offset, 'Saya mulai '.length);
});

test.after(async () => {
  await closeDatabaseAsync();
  await pgEnv.drop();
  fs.rmSync(tempDir, { recursive: true, force: true });
});
