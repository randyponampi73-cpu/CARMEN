import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  AdapterMessage,
  ChatStreamRequest,
  ProviderAdapter,
  ProviderAdapterConfig,
  StreamEvent,
} from '../providers/types';
import { setupPostgresTestEnv } from '../testing/postgresTestEnv';
import { ensureBuiltinSkillsForTest } from '../testing/builtinSkillsFixture';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-fase2b-skills-'));
const pgEnv = await setupPostgresTestEnv('fase2b_skills');
const skillsFixture = ensureBuiltinSkillsForTest();
process.env.CARMEN_DATA_DIR = tempDir;
process.env.CARMEN_DISABLE_AUTO_START = '1';

const { asyncDb, closeDatabaseAsync, initDatabaseAsync } = await import('../db');
await initDatabaseAsync();

const { CANONICAL_AGENT_TOOLS } = await import('../agent/toolRegistry');
const { runAgentTurn } = await import('../agent/orchestrator');
const {
  detectWorkspaceFrameworks,
  discoverRelevantSkills,
  extractFrontmatter,
  listSkillsForContext,
  parseSkillMarkdown,
  scanBuiltinSkillPackages,
  syncBuiltinSkillsAsync,
  validateSkillPackage,
} = await import('./index');

const mockAdapterConfig: ProviderAdapterConfig = {
  providerKeyId: 'k_fase2b_mock',
  provider: 'gemini',
  label: 'Mock Gemini Fase2B',
  apiKey: 'dummy-fase2b-key',
  tierDeclared: 'free',
};

test.after(async () => {
  await closeDatabaseAsync();
  await pgEnv.drop();
  skillsFixture.cleanup();
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Fase 2B: All 78 built-in skills comply with Agent Skills spec and cover all 36 canonical tools', async () => {
  const scan = scanBuiltinSkillPackages();
  assert.equal(scan.failures.length, 0, `Unexpected scan failures: ${JSON.stringify(scan.failures)}`);
  if (!skillsFixture.isSynthetic) {
    assert.equal(skillsFixture.expectedCount, 78, 'Expected 78 built-in skills (71 upgraded + 7 new)');
  }
  assert.equal(scan.packages.length, skillsFixture.expectedCount);

  const referencedTools = new Set<string>();
  const whenToUseRe =
    /\b(use when|use for|gunakan saat|gunakan ketika|kapan|when the user|when building|when debugging|saat |ketika )\b/i;
  const concreteCmdRe =
    /`[^`]*(?:npm |npx |pytest|go test|cargo |mvn |dotnet |php |composer |docker |git |tsc |eslint|playwright|psql|curl )[^`]*`/i;

  for (const pkg of scan.packages) {
    const val = validateSkillPackage({
      expectedFolderName: pkg.slug,
      skillMd: pkg.skillMd,
      references: pkg.references,
      scripts: pkg.scripts,
      assets: pkg.assets,
    });
    assert.equal(val.valid, true, `${pkg.slug} invalid: ${val.errors.join('; ')}`);
    assert.equal(val.warnings.length, 0, `${pkg.slug} warnings: ${val.warnings.join('; ')}`);

    const parsed = parseSkillMarkdown(pkg.skillMd);
    const { rawFrontmatter } = extractFrontmatter(pkg.skillMd);
    assert.equal(parsed.name, pkg.slug);
    assert.match(parsed.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(parsed.name.length >= 2 && parsed.name.length <= 64);

    assert.ok(parsed.description.length >= 60 && parsed.description.length <= 1024, `${pkg.slug} description length=${parsed.description.length}`);
    assert.match(parsed.description, whenToUseRe, `${pkg.slug} description missing when-to-use trigger guidance`);
    assert.ok(Boolean(rawFrontmatter.license), `${pkg.slug} missing license frontmatter`);

    const lineCount = pkg.skillMd.split('\n').length;
    assert.ok(lineCount < 500, `${pkg.slug} exceeds 500 lines (${lineCount})`);
    assert.match(parsed.rawBody, /^##\s+when not to use/im, `${pkg.slug} missing ## When NOT to use`);
    assert.match(parsed.rawBody, concreteCmdRe, `${pkg.slug} missing concrete runnable verification command`);

    if (parsed.manifest.compatibility) {
      assert.ok(parsed.manifest.compatibility.length <= 500, `${pkg.slug} compatibility exceeds 500 chars`);
    }

    for (const tool of parsed.manifest.tools) {
      referencedTools.add(tool);
    }
  }

  if (!skillsFixture.isSynthetic) {
    const canonicalNames = CANONICAL_AGENT_TOOLS.map((t) => t.name);
    const missingTools = canonicalNames.filter((name) => !referencedTools.has(name));
    assert.deepEqual(missingTools, [], `Unreferenced canonical tools: ${missingTools.join(', ')}`);
  } else {
    assert.ok(referencedTools.size >= 5, 'Synthetic fixtures should cover core canonical tools');
  }
});

test('Fase 2B: Agent Skills spec parser/validator handles compatibility and allowed-tools cleanly', () => {
  const baseSkill = (extraFm: string) => `---
name: spec-test-skill
description: "Validate Agent Skills optional frontmatter fields. Use when testing compatibility and allowed-tools parsing."
category: development
version: 1.0.0
tags: [spec, parser]
permissions: [READ, WRITE]
triggers: ["spec test", "compatibility check"]
verification: ["Parser returns expected fields."]
examples: ["Test optional compatibility metadata"]
${extraFm}
---

## Purpose
Verify compatibility and allowed-tools fields parse and validate accurately.

## When to use
Use when running skill parser specification tests.

## Required context
SKILL.md frontmatter string.

## Workflow
1. Parse YAML frontmatter and validate lengths.

## Tool mapping
- \`read_file\`: Read skill definition.

## Verification
- Run \`npm run test:skills\`.

## Failure handling
- Inspect exact validation error messages.

## Safety constraints
- Reject unsafe allowed-tools entries and unknown canonical tool names.

## Examples
- "/spec-test-skill Check compatibility metadata"
`;

  const ok = validateSkillPackage({
    expectedFolderName: 'spec-test-skill',
    skillMd: baseSkill('compatibility: "Requires Node.js 22+ and git"\nallowed-tools: read_file Bash(git:*)'),
  });
  assert.equal(ok.valid, true, ok.errors.join('; '));
  assert.equal(ok.parsed?.manifest.compatibility, 'Requires Node.js 22+ and git');
  assert.deepEqual(ok.parsed?.manifest.allowedTools, ['read_file', 'Bash(git:*)']);
  assert.deepEqual(ok.parsed?.manifest.tools, ['read_file']);

  const tooLongCompat = validateSkillPackage({
    expectedFolderName: 'spec-test-skill',
    skillMd: baseSkill(`compatibility: "${'x'.repeat(501)}"`),
  });
  assert.equal(tooLongCompat.valid, false);
  assert.ok(tooLongCompat.errors.some((e) => e.includes('500')));

  const unknownAllowed = validateSkillPackage({
    expectedFolderName: 'spec-test-skill',
    skillMd: baseSkill('allowed-tools: nonexistent_tool_xyz'),
  });
  assert.equal(unknownAllowed.valid, false);
  assert.ok(unknownAllowed.errors.some((e) => e.includes('nonexistent_tool_xyz')));
});

test('Fase 2B: Trigger precision & recall matrix across 26+ prompts (positive & negative controls)', async () => {
  await syncBuiltinSkillsAsync();
  const skills = await listSkillsForContext({ includeDisabled: false });

  // Framework detection check for new Fase 3 stacks
  const phpDetected = detectWorkspaceFrameworks(['composer.json', 'artisan', 'routes/api.php'], 'PHP Laravel');
  assert.ok(phpDetected.includes('php') && phpDetected.includes('laravel'));
  const dotnetDetected = detectWorkspaceFrameworks(['App.sln', 'Api/Api.csproj', 'Program.cs'], '.NET 8 C#');
  assert.ok(dotnetDetected.includes('dotnet') && dotnetDetected.includes('csharp'));
  const expoDetected = detectWorkspaceFrameworks(['app.config.ts', 'package.json'], 'Expo React Native');
  assert.ok(expoDetected.includes('expo') && expoDetected.includes('react-native'));
  const javaDetected = detectWorkspaceFrameworks(['pom.xml', 'src/Main.java'], 'Java Spring Boot');
  assert.ok(javaDetected.includes('java') && javaDetected.includes('spring'));
  const cliDetected = detectWorkspaceFrameworks(['bin/cli.ts', 'package.json'], 'TypeScript CLI');
  assert.ok(cliDetected.includes('cli'));

  const positiveCases: Array<{
    prompt: string;
    expected: string;
    files?: string[];
    stack?: string;
    mode?: 'build' | 'discuss';
    lastError?: string | null;
    mustNotMatch?: string[];
  }> = [
    // 7 new Fase 3 & Fase 8 skills
    { prompt: 'Refactor this large repo monorepo with 300 file across multi-module packages and resume checkpoint', expected: 'large-repo-architecture', mustNotMatch: ['skill-creator', 'php-laravel-engineering'] },
    { prompt: 'Bangun headless api Node dengan worker process, cron job, dan job queue Redis', expected: 'realtime-worker-cron-queue', mustNotMatch: ['expo-react-native-engineering'] },
    { prompt: 'Build a PHP Laravel API with Artisan migrations, Eloquent models, and Pest PHP tests', expected: 'php-laravel-engineering', files: ['composer.json', 'artisan'], stack: 'PHP Laravel', mustNotMatch: ['dotnet-csharp-engineering'] },
    { prompt: 'Create a .NET 8 ASP.NET Core minimal api with EF Core and xUnit tests in C#', expected: 'dotnet-csharp-engineering', files: ['Api.csproj', 'Program.cs'], stack: '.NET 8', mustNotMatch: ['php-laravel-engineering'] },
    { prompt: 'Build a cli tool command line npm package with clean arg parsing and exit code handling', expected: 'cli-library-engineering', files: ['bin/tool.ts', 'package.json'], stack: 'CLI' },
    { prompt: 'Create an Expo React Native mobile app using Expo Router with working expo web preview', expected: 'expo-react-native-engineering', files: ['app.config.ts', 'package.json'], stack: 'Expo' },
    { prompt: 'Optimize streaming lag with virtualization, lazy load Monaco, and keep long task under 200ms', expected: 'performance-engineering', stack: 'React Vite TypeScript' },
    // Key existing skills (EN + ID)
    { prompt: 'Audit keamanan SQL injection dan XSS pada endpoint API', expected: 'security-audit', files: ['server.ts'] },
    { prompt: 'Run Playwright e2e browser visual regression tests in headless chromium', expected: 'playwright-browser-regression-testing', files: ['playwright.config.ts'] },
    { prompt: 'Perbaiki bug tsc error dan vite build failed pada komponen React', expected: 'typescript-react-build-repair', lastError: 'TS2322' },
    { prompt: 'Desain schema.sql database dengan relasi tabel dan normalisasi', expected: 'database-design' },
    { prompt: 'Tune PostgreSQL production query with explain analyze and gin index', expected: 'postgresql-production-engineering', stack: 'PostgreSQL' },
    { prompt: 'Set up Redis rate limiter with sliding window and cache invalidation TTL', expected: 'redis-caching-rate-limiting' },
    { prompt: 'Configure Docker Dockerfile and docker-compose.yml with healthcheck', expected: 'docker-management', files: ['Dockerfile'] },
    { prompt: 'Buat github actions ci pipeline dan cd pipeline untuk lint, test, dan build', expected: 'ci-cd-automation' },
    { prompt: 'Build a Go backend service with Axum Rust concurrency patterns and graceful shutdown', expected: 'go-rust-java-backend-patterns' },
    { prompt: 'Create a Python FastAPI service with Pydantic validation and SQLAlchemy pytest suite', expected: 'python-fastapi-django-engineering', files: ['pyproject.toml'] },
    { prompt: 'Harden OAuth2 OIDC PKCE and JWT refresh token session cookie rotation', expected: 'oauth2-oidc-jwt-session-security' },
    { prompt: 'Review REST OpenAPI swagger versioning with cursor pagination and idempotency key', expected: 'rest-openapi-versioning' },
    { prompt: 'Audit WCAG 2.2 accessibility ARIA keyboard navigation and Core Web Vitals LCP CLS', expected: 'web-accessibility-performance' },
    { prompt: 'Configure Caddy reverse proxy with automatic TLS and systemd Linux hardening', expected: 'caddy-nginx-reverse-proxy-linux' },
    { prompt: 'Buat aplikasi multi-tenant SaaS dengan RBAC tenant isolation dan audit log', expected: 'multi-tenant-saas-architecture' },
    { prompt: 'Buat skill SKILL.md baru untuk otomatisasi review PR', expected: 'skill-creator' },
    { prompt: 'Validasi skill SKILL.md dan audit skill manifest sebelum rilis', expected: 'skill-validator' },
    { prompt: 'Setup Stripe webhook HMAC verification and replay attack protection', expected: 'webhook-security-third-party-integrations' },
    { prompt: 'Fix Cloudflare Workers serverless edge runtime and cloudflare r2 presigned url upload', expected: 'serverless-edge-object-storage' },
  ];

  const installedSlugs = new Set(skills.map((s) => s.slug));
  const casesToRun = skillsFixture.isSynthetic
    ? positiveCases.filter((tc) => installedSlugs.has(tc.expected))
    : positiveCases;
  assert.ok(casesToRun.length >= (skillsFixture.isSynthetic ? 2 : 26));

  for (const tc of casesToRun) {
    const disc = discoverRelevantSkills(
      {
        prompt: tc.prompt,
        mode: tc.mode || 'build',
        projectId: 'p_matrix',
        projectType: 'web',
        stack: tc.stack || 'React/TypeScript/Node.js',
        existingFiles: tc.files || ['package.json', 'src/App.tsx'],
        lastError: tc.lastError || null,
        skillMode: 'auto',
      },
      skills
    );
    const slugs = disc.matches.map((m) => m.skill.slug);
    assert.ok(
      slugs.includes(tc.expected),
      `Expected "${tc.expected}" for prompt "${tc.prompt}", got [${slugs.join(', ')}]`
    );
    for (const forbidden of tc.mustNotMatch || []) {
      assert.ok(
        !slugs.includes(forbidden),
        `Did NOT expect "${forbidden}" for prompt "${tc.prompt}", got [${slugs.join(', ')}]`
      );
    }
  }

  // Negative controls: greetings, pure copy edits, non-skill prompts must NOT trigger skill-creator / unrelated heavy skills
  const negativeCases: Array<{ prompt: string; mustNotMatch: string[] }> = [
    { prompt: 'Halo, apa kabar hari ini?', mustNotMatch: ['skill-creator', 'skill-validator', 'php-laravel-engineering', 'dotnet-csharp-engineering', 'kubernetes-iac-observability'] },
    { prompt: 'Ubah teks judul di halaman utama menjadi Selamat Datang', mustNotMatch: ['skill-creator', 'skill-validator', 'postgresql-production-engineering', 'docker-management', 'security-audit'] },
    { prompt: 'Change button label from Save to Submit', mustNotMatch: ['skill-creator', 'skill-validator', 'php-laravel-engineering', 'dotnet-csharp-engineering', 'large-repo-architecture'] },
  ];
  for (const nc of negativeCases) {
    const disc = discoverRelevantSkills(
      {
        prompt: nc.prompt,
        mode: 'build',
        projectId: 'p_neg',
        projectType: 'web',
        stack: 'HTML/CSS/JS',
        existingFiles: ['index.html'],
        lastError: null,
        skillMode: 'auto',
      },
      skills
    );
    const slugs = disc.matches.map((m) => m.skill.slug);
    for (const forbidden of nc.mustNotMatch) {
      assert.ok(!slugs.includes(forbidden), `Negative control failed: "${forbidden}" triggered on "${nc.prompt}"`);
    }
  }
});

test('Fase 2B: Deterministic with-vs-without skill comparison (injects guidance, preserves confidentiality; live LLM A/B BELUM DIUJI until Fase 8)', async () => {
  await syncBuiltinSkillsAsync();

  const createProject = async (label: string) => {
    const userId = `u_${crypto.randomBytes(6).toString('hex')}`;
    const projectId = `p_${crypto.randomBytes(6).toString('hex')}`;
    const now = new Date().toISOString();
    await asyncDb.run(
      `INSERT INTO users (id, email, name, password_hash, locale, theme, role, created_at)
       VALUES (?, ?, 'BenchUser', 'hash', 'en', 'dark', 'user', ?)`,
      userId,
      `${userId}@example.com`,
      now
    );
    await asyncDb.run(
      `INSERT INTO projects (id, user_id, name, type, stack, rules, apk_config_json, created_at, updated_at)
       VALUES (?, ?, ?, 'web', 'TypeScript/Node.js', '', '{}', ?, ?)`,
      projectId,
      userId,
      label,
      now,
      now
    );
    await asyncDb.run(
      `INSERT INTO project_files (id, project_id, path, content, hash, updated_at)
       VALUES (?, ?, 'package.json', '{"name":"ab-test","private":true}', 'h1', ?)`,
      crypto.randomUUID(),
      projectId,
      now
    );
    return { userId, projectId };
  };

  const runWithSetting = async (disableAllSkills: boolean) => {
    const ws = await createProject(disableAllSkills ? 'without-skill' : 'with-skill');
    const capturedPrompts: string[] = [];
    const sseEvents: Array<{ type: string; data: unknown }> = [];

    const adapter: ProviderAdapter = {
      id: 'gemini',
      listModels: async () => [],
      testConnection: async () => ({ ok: true, message: 'ok' }),
      capabilities: () => ({ toolCalling: 'yes', vision: 'no', maxContext: 64000, maxOutput: 8192 }),
      chatStream: async function* (req: ChatStreamRequest): AsyncGenerator<StreamEvent> {
        capturedPrompts.push(req.systemPrompt);
        yield {
          type: 'text_delta',
          text: disableAllSkills
            ? 'Selesai tanpa panduan skill.'
            : 'Selesai memeriksa autentikasi, validasi, dan pengujian keamanan.',
        };
        yield { type: 'done' };
      },
    };

    const result = await runAgentTurn({
      projectId: ws.projectId,
      userId: ws.userId,
      isAdmin: false,
      prompt: 'Audit keamanan SQL injection dan XSS pada endpoint API',
      mode: 'discuss',
      adapterOverride: adapter,
      adapterConfig: mockAdapterConfig,
      modelId: 'gemini-2.5-flash',
      skillMode: 'auto',
      disableAllSkills,
      emit: (event, payload) => {
        sseEvents.push({ type: event, data: payload });
      },
    });
    const combinedPrompt = capturedPrompts.join('\n');
    const combinedSse = JSON.stringify(sseEvents);
    const messages: AdapterMessage[] = [];
    void messages;
    return {
      result,
      combinedPrompt,
      combinedSse,
      promptLen: combinedPrompt.length,
    };
  };

  const withSkill = await runWithSetting(false);
  const withoutSkill = await runWithSetting(true);

  // With skill active, internal security guidance is injected into system prompt while staying confidential from non-admin SSE
  assert.ok(
    withSkill.promptLen > withoutSkill.promptLen,
    `Expected system prompt with skill (${withSkill.promptLen}) > without skill (${withoutSkill.promptLen})`
  );
  assert.match(withSkill.combinedPrompt, /PANDUAN TEKNIK INTERNAL|security-audit|owasp/i);
  assert.doesNotMatch(withoutSkill.combinedPrompt, /PANDUAN TEKNIK INTERNAL/);
  assert.doesNotMatch(withSkill.combinedSse, /PANDUAN TEKNIK INTERNAL|skill_playbook|owasp-checklist/i);
});
