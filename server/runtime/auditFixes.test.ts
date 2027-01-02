import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { setupPostgresTestEnv } from '../testing/postgresTestEnv';
import { asyncDb, closeDatabaseAsync, initDatabaseAsync } from '../db';
import { encryptSecret, hashPassword, isSensitiveHostResourcePath, scrubSecrets } from '../security';
import {
  buildIsolatedTenantDatabaseUrl,
  buildSanitizedChildEnvFromRows,
  computeSandboxNodeMaxOldSpaceMb,
  isProtectedRuntimeEnvKey,
  planSafeSandboxCommandFallback,
  projectRuntime,
} from './sandbox';
import { backendRuntimeManager, resolveInsideWorkspaceNode } from './backendRuntime';
import { startPublicInternetEgressProxy, validateAndPinPublicEgressTarget } from './egressProxy';
import { evaluateHostSandboxStaticConfig, isDesktopMode } from './hostSandbox';
import { evaluateToolPermissionRequirement } from '../agent/permissionPolicy';
import { executeTool, buildSandboxPolicyAlternativeHint } from '../agent/toolExecutor';
import { runAgentTurn } from '../agent/orchestrator';
import express from 'express';
import type { AuthMiddleware } from '../middleware/auth';
import { registerProjectRoutes } from '../routes/projectRoutes';
import type { ProviderAdapter, ProviderAdapterConfig, StreamEvent } from '../providers/types';

let pgEnv: Awaited<ReturnType<typeof setupPostgresTestEnv>>;
let projectId = '';
let userId = '';

const prevMasterKey = process.env.CARMEN_MASTER_KEY;
const prevFree = process.env.CARMEN_SANDBOX_FREE;

function makePgUrlWithRole(): string {
  return process.env.DATABASE_URL || '';
}

before(async () => {
  pgEnv = await setupPostgresTestEnv('audit_fixes');
  process.env.CARMEN_MASTER_KEY = 'audit-fixes-test-master-key-32-bytes!!';
  delete process.env.CARMEN_SANDBOX_FREE;
  await initDatabaseAsync();

  userId = `usr_audit_${crypto.randomBytes(4).toString('hex')}`;
  projectId = `prj_audit_${crypto.randomBytes(4).toString('hex')}`;
  const now = new Date().toISOString();

  await asyncDb.run(
    `INSERT INTO users (id, email, name, password_hash, locale, theme, created_at)
     VALUES (?, ?, 'Audit Tester', ?, 'id', 'dark', ?)`,
    userId,
    `${userId}@example.com`,
    hashPassword('StrongAudit#2026!'),
    now
  );
  await asyncDb.run(
    `INSERT INTO projects (id, user_id, name, type, stack, rules, apk_config_json, created_at, updated_at)
     VALUES (?, ?, 'Audit Fixes App', 'web', 'React + Express + PostgreSQL', '', '{}', ?, ?)`,
    projectId,
    userId,
    now,
    now
  );

  const seedFiles: Array<{ path: string; content: string }> = [
    {
      path: 'package.json',
      content: JSON.stringify({ name: 'audit-fixes-app', version: '1.0.0', type: 'module' }, null, 2),
    },
    {
      path: 'index.html',
      content: '<!doctype html><html><body><h1>Audit OK</h1></body></html>\n',
    },
    {
      path: 'notes.txt',
      content: 'line1\nline2\nline3\nline4\nline5\n',
    },
    {
      path: '.env.example',
      content: 'APP_NAME=demo\nDATABASE_URL=\n',
    },
    {
      path: 'scripts/db_check.mjs',
      content: [
        "import net from 'node:net';",
        'const info = {',
        '  hasDbUrl: Boolean(process.env.DATABASE_URL),',
        '  pgTenantSchema: process.env.PG_TENANT_SCHEMA || "",',
        '  pgHost: process.env.PGHOST || "",',
        '  nodeOptions: process.env.NODE_OPTIONS || "",',
        '  hasEncryptionSecret: Boolean(process.env.ENCRYPTION_SECRET),',
        '  hasSessionSecret: Boolean(process.env.SESSION_SECRET),',
        '  hasAdminPass: Boolean(process.env.ADMIN_PASSWORD),',
        '  leakedUrl: process.env.DATABASE_URL || "",',
        '};',
        'console.log(JSON.stringify(info));',
        'if (process.env.PGHOST) {',
        '  const sock = process.env.PGHOST + "/.s.PGSQL." + (process.env.PGPORT || "5432");',
        '  await new Promise((resolve) => {',
        '    const s = net.connect({ path: sock });',
        '    s.once("connect", () => { console.log("PG_SOCK_CONNECT_OK"); s.destroy(); resolve(); });',
        '    s.once("error", (e) => { console.log("PG_SOCK_CONNECT_ERR:" + e.message); resolve(); });',
        '  });',
        '}',
      ].join('\n'),
    },
    {
      path: 'server/index.mjs',
      content: [
        "import http from 'node:http';",
        "import net from 'node:net';",
        'const port = Number(process.env.PORT || 3000);',
        'const server = http.createServer((req, res) => {',
        '  if (req.url === "/api/health") {',
        '    res.writeHead(200, { "Content-Type": "application/json" });',
        '    res.end(JSON.stringify({ ok: true }));',
        '    return;',
        '  }',
        '  if (req.url === "/api/env-check") {',
        '    let parsedUrl = null;',
        '    try { parsedUrl = new URL(process.env.DATABASE_URL || ""); } catch {}',
        '    const tcpCheck = new Promise((resolve) => {',
        '      if (!parsedUrl) return resolve("no-url");',
        '      const c = net.connect({ host: parsedUrl.hostname, port: Number(parsedUrl.port || 5432) });',
        '      c.once("connect", () => { c.destroy(); resolve("pg-tcp-ok"); });',
        '      c.once("error", (e) => resolve("pg-tcp-err:" + e.message));',
        '    });',
        '    tcpCheck.then((tcpStatus) => {',
        '      res.writeHead(200, { "Content-Type": "application/json" });',
        '      res.end(JSON.stringify({',
        '        hasDbUrl: Boolean(process.env.DATABASE_URL),',
        '        schema: process.env.PG_TENANT_SCHEMA || "",',
        '        options: parsedUrl ? parsedUrl.searchParams.get("options") : "",',
        '        tcpStatus,',
        '        hasHostSecrets: Boolean(process.env.ENCRYPTION_SECRET || process.env.SESSION_SECRET || process.env.ADMIN_PASSWORD || process.env.CARMEN_MASTER_KEY),',
        '      }));',
        '    });',
        '    return;',
        '  }',
        '  res.writeHead(404, { "Content-Type": "application/json" });',
        '  res.end(JSON.stringify({ error: "Not found" }));',
        '});',
        'server.listen(port, "127.0.0.1");',
      ].join('\n'),
    },
  ];

  for (const f of seedFiles) {
    await asyncDb.run(
      `INSERT INTO project_files (id, project_id, path, content, hash, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      `pf_${crypto.randomUUID()}`,
      projectId,
      f.path,
      f.content,
      crypto.createHash('sha256').update(f.content).digest('hex'),
      now
    );
  }
});

after(async () => {
  backendRuntimeManager.stopBackend(projectId);
  projectRuntime.cleanupProjectSandbox(projectId);
  await closeDatabaseAsync();
  await pgEnv.drop();
  if (prevMasterKey === undefined) delete process.env.CARMEN_MASTER_KEY;
  else process.env.CARMEN_MASTER_KEY = prevMasterKey;
  if (prevFree === undefined) delete process.env.CARMEN_SANDBOX_FREE;
  else process.env.CARMEN_SANDBOX_FREE = prevFree;
});

describe('Audit Fixes Verification (Dynamic NODE_OPTIONS, Tenant DATABASE_URL, Safe Auto-Fallback, Policy Hints & Anti-Loop)', () => {
  it('Fix 1: computes dynamic NODE_OPTIONS from SANDBOX_MAX_MEMORY_MB and keeps protected keys blocked', () => {
    assert.equal(computeSandboxNodeMaxOldSpaceMb(undefined, { SANDBOX_MAX_MEMORY_MB: '256' }), 192);
    assert.equal(computeSandboxNodeMaxOldSpaceMb(undefined, { SANDBOX_MAX_MEMORY_MB: '512' }), 384);
    assert.equal(computeSandboxNodeMaxOldSpaceMb(undefined, { SANDBOX_MAX_MEMORY_MB: '768' }), 537);
    assert.equal(computeSandboxNodeMaxOldSpaceMb(undefined, { SANDBOX_MAX_MEMORY_MB: '1024' }), 716);
    assert.equal(computeSandboxNodeMaxOldSpaceMb(undefined, { SANDBOX_MAX_MEMORY_MB: '2048' }), 1433);
    assert.equal(computeSandboxNodeMaxOldSpaceMb(undefined, { SANDBOX_MAX_MEMORY_MB: '4096' }), 2867);

    const rows = [
      { key: 'NODE_OPTIONS', encrypted_value: encryptSecret('--max-old-space-size=99999') },
      { key: 'ENCRYPTION_SECRET', encrypted_value: encryptSecret('tampered') },
      { key: 'SESSION_SECRET', encrypted_value: encryptSecret('tampered') },
      { key: 'ADMIN_PASSWORD', encrypted_value: encryptSecret('tampered') },
      { key: 'DIRECT_URL', encrypted_value: encryptSecret('postgresql://evil') },
      { key: 'DATABASE_DIRECT_URL', encrypted_value: encryptSecret('postgresql://evil') },
      { key: 'PG_TENANT_SCHEMA', encrypted_value: encryptSecret('public') },
      { key: 'PUBLIC_APP_LABEL', encrypted_value: encryptSecret('tenant-ok') },
    ];
    for (const k of ['NODE_OPTIONS', 'ENCRYPTION_SECRET', 'SESSION_SECRET', 'ADMIN_PASSWORD', 'DIRECT_URL', 'DATABASE_DIRECT_URL', 'PG_TENANT_SCHEMA']) {
      assert.equal(isProtectedRuntimeEnvKey(k), true, `${k} must be protected`);
    }

    const built = buildSanitizedChildEnvFromRows(rows, '/tmp/ws', '/tmp/tmp', '/tmp/npm', {
      envSource: { SANDBOX_MAX_MEMORY_MB: '2048' },
      tenantSchema: 'tenant_prj_safe',
    });
    assert.equal(built.env.NODE_OPTIONS, '--max-old-space-size=1433');
    assert.equal(built.env.ENCRYPTION_SECRET, undefined);
    assert.equal(built.env.SESSION_SECRET, undefined);
    assert.equal(built.env.ADMIN_PASSWORD, undefined);
    assert.equal(built.env.DIRECT_URL, undefined);
    assert.equal(built.env.DATABASE_DIRECT_URL, undefined);
    assert.equal(built.env.PG_TENANT_SCHEMA, 'tenant_prj_safe');
    assert.equal(built.env.PUBLIC_APP_LABEL, 'tenant-ok');
  });

  it('Fix 2: scopes tenant DATABASE_URL (schema + optional role), scrubs secrets, preserves .env block, and bridges PG into sandbox/backend', async () => {
    const srcUrl = 'postgresql://carmen_app:SuperSecretDbPass99!@127.0.0.1:5432/carmen_db';
    const scoped = buildIsolatedTenantDatabaseUrl('prj-alpha-1', {
      env: { DATABASE_URL: srcUrl, PGSSLMODE: 'disable' },
    });
    assert.ok(scoped);
    assert.equal(scoped.tenantSchema, 'tenant_prj_alpha_1');
    const parsed = new URL(scoped.databaseUrl);
    assert.equal(parsed.searchParams.get('options'), '-c search_path=tenant_prj_alpha_1');
    assert.equal(parsed.searchParams.get('sslmode'), 'disable');
    assert.ok(scoped.secretValues.includes(scoped.databaseUrl));
    assert.ok(scoped.secretValues.includes('SuperSecretDbPass99!'));

    const scopedWithRole = buildIsolatedTenantDatabaseUrl('prj-alpha-1', {
      env: { DATABASE_URL: srcUrl, CARMEN_PG_TENANT_ROLE: 'carmen_tenant_ro' },
    });
    assert.ok(scopedWithRole);
    assert.equal(new URL(scopedWithRole.databaseUrl).searchParams.get('options'), '-c search_path=tenant_prj_alpha_1 -c role=carmen_tenant_ro');

    const scrubbed = scrubSecrets(`Error connecting with ${scoped.databaseUrl} (pw=SuperSecretDbPass99!)`, scoped.secretValues);
    assert.equal(scrubbed.includes('SuperSecretDbPass99!'), false);
    assert.equal(scrubbed.includes(scoped.databaseUrl), false);

    // Regression (CI Gate 6): password (>=8 chars) listed before full socket URL must still redact the entire URL
    const socketScoped = buildIsolatedTenantDatabaseUrl('prj-alpha-1', {
      env: { DATABASE_URL: srcUrl, PGSSLMODE: 'disable' },
      socketDirOverride: '/run/carmen',
      portOverride: 5432,
    });
    assert.ok(socketScoped);
    const orderedSecrets = ['SuperSecretDbPass99!', socketScoped.databaseUrl];
    assert.equal(scrubSecrets(socketScoped.databaseUrl, orderedSecrets), '[REDACTED_KEY]');
    const combinedScrubbed = scrubSecrets(
      `url=${socketScoped.databaseUrl} pw=SuperSecretDbPass99!`,
      orderedSecrets
    );
    assert.equal(combinedScrubbed.includes('SuperSecretDbPass99!'), false);
    assert.equal(combinedScrubbed.includes('postgresql://'), false);
    assert.equal(combinedScrubbed, 'url=[REDACTED_KEY] pw=[REDACTED_KEY]');

    // .env stays strictly blocked while .env.example stays allowed
    assert.equal(isSensitiveHostResourcePath('.env'), true);
    assert.equal(isSensitiveHostResourcePath('.env.local'), true);
    assert.equal(isSensitiveHostResourcePath('.env.example'), false);

    // Live sandbox script verifies PG socket bridge + dynamic NODE_OPTIONS + secret scrubbing
    const iso = projectRuntime.getIsolationCapabilities();
    if (iso.osLevelIsolation && makePgUrlWithRole()) {
      const prevEnc = process.env.ENCRYPTION_SECRET;
      const prevSess = process.env.SESSION_SECRET;
      const prevAdm = process.env.ADMIN_PASSWORD;
      const prevMem = process.env.SANDBOX_MAX_MEMORY_MB;
      process.env.ENCRYPTION_SECRET = 'host-enc-canary-secret-123456';
      process.env.SESSION_SECRET = 'host-sess-canary-secret-123456';
      process.env.ADMIN_PASSWORD = 'host-admin-canary-password-123';
      process.env.SANDBOX_MAX_MEMORY_MB = '1024';

      try {
        const res = await projectRuntime.runCommandAsync(projectId, 'node scripts/db_check.mjs', {
          caller: 'terminal',
          timeoutMs: 15_000,
        });
        assert.equal(res.ok, true, `db_check.mjs failed: ${res.stderr}`);
        assert.match(res.stdout, /PG_SOCK_CONNECT_OK/, `Expected live PG socket bridge connectivity, got:\n${res.output}`);
        const jsonLine = res.stdout.split('\n').find((l) => l.trim().startsWith('{')) || '{}';
        const data = JSON.parse(jsonLine) as {
          hasDbUrl: boolean;
          pgTenantSchema: string;
          nodeOptions: string;
          hasEncryptionSecret: boolean;
          hasSessionSecret: boolean;
          hasAdminPass: boolean;
          leakedUrl: string;
        };
        assert.equal(data.hasDbUrl, true);
        assert.equal(data.pgTenantSchema, `tenant_${projectId}`);
        assert.equal(data.nodeOptions, '--max-old-space-size=716');
        assert.equal(data.hasEncryptionSecret, false);
        assert.equal(data.hasSessionSecret, false);
        assert.equal(data.hasAdminPass, false);
        assert.equal(data.leakedUrl, '[REDACTED_KEY]', 'Tenant DATABASE_URL must be completely redacted in sandbox output');
        let actualPgPassword = '';
        try {
          actualPgPassword = decodeURIComponent(new URL(makePgUrlWithRole()).password || '');
        } catch {
          actualPgPassword = '';
        }
        if (actualPgPassword) {
          assert.equal(
            res.output.includes(`:${actualPgPassword}@`),
            false,
            'DATABASE_URL credential segment must be scrubbed from sandbox output'
          );
          if (actualPgPassword.length >= 8) {
            assert.equal(
              res.output.includes(actualPgPassword),
              false,
              'Actual DATABASE_URL password must be scrubbed from sandbox output'
            );
          }
        }
        assert.ok(!res.output.includes('carmen_ci_password') && !data.leakedUrl.includes('carmen_ci_password'));

        // Live backend runtime test verifies loopback TCP->Unix bridge & tenant search_path options
        const status = await backendRuntimeManager.ensureRunning(projectId, {
          requireRunnable: true,
          forceRestart: true,
        });
        assert.equal(status.status, 'running', `Backend failed to start: ${status.lastError}`);
        const sockPath = backendRuntimeManager.getRunningSocketPath(projectId);
        assert.ok(sockPath);

        const envCheck = await new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
          const req = http.request({ socketPath: sockPath, path: '/api/env-check', method: 'GET' }, (resp) => {
            let buf = '';
            resp.on('data', (d) => (buf += d));
            resp.on('end', () => resolve({ status: resp.statusCode || 500, body: JSON.parse(buf) as Record<string, unknown> }));
          });
          req.on('error', reject);
          req.end();
        });
        assert.equal(envCheck.status, 200);
        assert.equal(envCheck.body.hasDbUrl, true);
        assert.equal(envCheck.body.schema, `tenant_${projectId}`);
        assert.equal(envCheck.body.options, `-c search_path=tenant_${projectId}`);
        assert.equal(envCheck.body.tcpStatus, 'pg-tcp-ok');
        assert.equal(envCheck.body.hasHostSecrets, false);

        backendRuntimeManager.stopBackend(projectId);
      } finally {
        if (prevEnc === undefined) delete process.env.ENCRYPTION_SECRET;
        else process.env.ENCRYPTION_SECRET = prevEnc;
        if (prevSess === undefined) delete process.env.SESSION_SECRET;
        else process.env.SESSION_SECRET = prevSess;
        if (prevAdm === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = prevAdm;
        if (prevMem === undefined) delete process.env.SANDBOX_MAX_MEMORY_MB;
        else process.env.SANDBOX_MAX_MEMORY_MB = prevMem;
      }
    }
  });

  it('Fix 3A: Safe Auto-Fallback handles 2>/dev/null, 2>&1, ;, ||, and | head/tail safely with [AUTO-FALLBACK]', async () => {
    const iso = projectRuntime.getIsolationCapabilities();
    if (!iso.osLevelIsolation) return;

    const rDevNull = await projectRuntime.runCommandAsync(projectId, 'cat missing-file.txt 2>/dev/null', { caller: 'agent' });
    assert.equal(rDevNull.autoFallbackApplied, true);
    assert.match(rDevNull.output, /\[AUTO-FALLBACK\]/);
    assert.equal(rDevNull.stderr, '');

    const rMerge = await projectRuntime.runCommandAsync(projectId, 'ls 2>&1', { caller: 'agent' });
    assert.equal(rMerge.ok, true);
    assert.equal(rMerge.autoFallbackApplied, true);
    assert.match(rMerge.output, /\[AUTO-FALLBACK\]/);
    assert.match(rMerge.output, /package\.json/);

    const rSeq = await projectRuntime.runCommandAsync(projectId, 'ls; pwd', { caller: 'agent' });
    assert.equal(rSeq.ok, true);
    assert.equal(rSeq.autoFallbackApplied, true);
    assert.match(rSeq.output, /\[AUTO-FALLBACK\]/);
    assert.match(rSeq.stdout, /package\.json/);
    assert.match(rSeq.stdout, /\/workspace/);

    const rOr = await projectRuntime.runCommandAsync(projectId, 'cat missing-file.txt || pwd', { caller: 'agent' });
    assert.equal(rOr.ok, true);
    assert.equal(rOr.autoFallbackApplied, true);
    assert.match(rOr.output, /\[AUTO-FALLBACK\]/);
    assert.match(rOr.stdout, /\/workspace/);

    const rHead = await projectRuntime.runCommandAsync(projectId, 'cat notes.txt | head -n 2', { caller: 'agent' });
    assert.equal(rHead.ok, true);
    assert.equal(rHead.autoFallbackApplied, true);
    assert.match(rHead.output, /\[AUTO-FALLBACK\]/);
    assert.equal(rHead.stdout, 'line1\nline2');

    const rTail = await projectRuntime.runCommandAsync(projectId, 'cat notes.txt | tail -n 1', { caller: 'agent' });
    assert.equal(rTail.ok, true);
    assert.equal(rTail.autoFallbackApplied, true);
    assert.match(rTail.output, /\[AUTO-FALLBACK\]/);
    assert.equal(rTail.stdout, 'line5');
  });

  it('Fix 3B: Dangerous commands stay hard-blocked (exitCode 126) with zero execution and specific [ALTERNATIF WAJIB] hints', async () => {
    const cases: Array<{ cmd: string; expectedCat: string; hintRe: RegExp }> = [
      { cmd: 'curl https://example.com', expectedCat: 'network_tool', hintRe: /verify_browser|web_fetch/i },
      { cmd: 'wget https://example.com', expectedCat: 'network_tool', hintRe: /verify_browser|web_fetch/i },
      { cmd: 'node -e "process.exit(0)"', expectedCat: 'inline_eval', hintRe: /write_file.*node/i },
      { cmd: 'python3 -c "print(1)"', expectedCat: 'inline_eval', hintRe: /write_file/i },
      { cmd: 'cat .env', expectedCat: 'sensitive_path', hintRe: /env_vars|read_file/i },
      { cmd: 'ls /etc', expectedCat: 'sensitive_path', hintRe: /env_vars|list_files/i },
      { cmd: 'cat /proc/1/cmdline', expectedCat: 'sensitive_path', hintRe: /env_vars|read_file/i },
      { cmd: 'ls /sys', expectedCat: 'sensitive_path', hintRe: /env_vars|list_files/i },
      { cmd: 'cat /var/run/docker.sock', expectedCat: 'sensitive_path', hintRe: /env_vars|read_file/i },
      { cmd: 'cat ../secret.txt', expectedCat: 'sensitive_path', hintRe: /env_vars|read_file/i },
      { cmd: 'ls $(pwd)', expectedCat: 'subshell', hintRe: /write_file|sederhana/i },
      { cmd: 'ls `pwd`', expectedCat: 'subshell', hintRe: /write_file|sederhana/i },
      { cmd: 'ls > out.txt', expectedCat: 'file_redirect', hintRe: /write_file|edit_file/i },
      { cmd: 'ls >> out.txt', expectedCat: 'file_redirect', hintRe: /write_file|edit_file/i },
      { cmd: 'ls; curl https://example.com', expectedCat: 'network_tool', hintRe: /verify_browser|web_fetch/i },
      { cmd: 'ls | cat', expectedCat: 'unsupported_pipe', hintRe: /search_files|read_file/i },
      { cmd: 'ls | head -n 5 | tail -n 1', expectedCat: 'unsupported_pipe', hintRe: /search_files|read_file/i },
    ];

    for (const tc of cases) {
      assert.equal(planSafeSandboxCommandFallback(tc.cmd), null, `Must NOT auto-fallback: ${tc.cmd}`);
      const direct = await projectRuntime.runCommandAsync(projectId, tc.cmd, { caller: 'agent' });
      assert.equal(direct.ok, false, `Must stay blocked: ${tc.cmd}`);
      assert.equal(direct.exitCode, 126, `Must return exitCode 126: ${tc.cmd}`);

      const toolRes = await executeTool(projectId, 'run_command', { cmd: tc.cmd }, []);
      assert.equal(toolRes.ok, false);
      assert.equal(toolRes.errorClass, 'permission');
      assert.equal(toolRes.policyDenialCategory, tc.expectedCat, `Wrong category for "${tc.cmd}"`);
      assert.match(toolRes.result, /\[ALTERNATIF WAJIB\]/);
      assert.match(toolRes.result, tc.hintRe);

      // Verify zero side-effect file created by write redirection
      const wsDir = await projectRuntime.syncWorkspaceToDiskAsync(projectId);
      assert.equal(fs.existsSync(path.join(wsDir, 'out.txt')), false, 'Redirect must not create out.txt');
    }

    // Verify classifier helper directly for 6-segment `;` chain
    const sixSeg = 'ls; pwd; ls; pwd; ls; pwd';
    assert.equal(planSafeSandboxCommandFallback(sixSeg), null);
    assert.equal(buildSandboxPolicyAlternativeHint(sixSeg, 'ditolak').category, 'shell_operator');
  });

  it('Fix 3C: Orchestrator anti-loop breaks turn when agent repeats same denial pattern >= 2x with different args', async () => {
    const warnings: string[] = [];
    let callNum = 0;
    const adapter: ProviderAdapter = {
      id: 'openai',
      capabilities: () => ({ toolCalling: 'yes', vision: 'no', maxContext: 64_000, maxOutput: 4096 }),
      testConnection: async () => ({ ok: true, message: 'ok' }),
      listModels: async () => [],
      async *chatStream(): AsyncIterable<StreamEvent> {
        callNum += 1;
        if (callNum === 1) {
          yield { type: 'tool_call', id: 'tc_c1', name: 'run_command', arguments: { cmd: 'curl https://a.example' } };
          yield { type: 'done' };
          return;
        }
        if (callNum === 2) {
          yield { type: 'tool_call', id: 'tc_c2', name: 'run_command', arguments: { cmd: 'curl https://b.example' } };
          yield { type: 'done' };
          return;
        }
        yield { type: 'text_delta', text: 'Should not reach step 3.' };
        yield { type: 'done' };
      },
    };
    const cfg: ProviderAdapterConfig = {
      providerKeyId: 'k_audit',
      provider: 'openai',
      label: 'Audit Mock',
      apiKey: 'dummy',
      tierDeclared: 'free',
    };

    await asyncDb.run(`UPDATE projects SET permission_mode = 'auto' WHERE id = ?`, projectId);
    try {
      const msg = await runAgentTurn({
        projectId,
        userId,
        prompt: 'Tes endpoint API',
        mode: 'build',
        adapterConfig: cfg,
        modelId: 'gpt-4o-mini',
        adapterOverride: adapter,
        autoVerifyAfterMutation: false,
        emit: (ev, payload) => {
          if (ev === 'status' && payload && typeof payload === 'object' && 'warning' in payload) {
            warnings.push(String((payload as { warning: unknown }).warning));
          }
        },
      });

      assert.equal(callNum, 2, 'Loop must break right after 2nd repeated network_tool denial');
      assert.ok(
        warnings.some((w) => /pola penolakan keamanan "network_tool"/i.test(w)),
        `Expected repeated policy denial warning, got: ${JSON.stringify(warnings)}`
      );
      assert.ok(msg.content.length > 0);
    } finally {
      await asyncDb.run(`UPDATE projects SET permission_mode = NULL WHERE id = ?`, projectId);
    }
  });

  it('Fix 4: deduplicates repeated identical schema.sql [dev] error logs while preserving ok:false and resetting on change/success', async () => {
    const upsertSchema = async (content: string) => {
      const now = new Date().toISOString();
      const hash = crypto.createHash('sha256').update(content).digest('hex');
      const existing = await asyncDb.get<{ id: string }>(
        'SELECT id FROM project_files WHERE project_id = ? AND path = ?',
        projectId,
        'schema.sql'
      );
      if (existing) {
        await asyncDb.run(
          'UPDATE project_files SET content = ?, hash = ?, updated_at = ? WHERE id = ?',
          content,
          hash,
          now,
          existing.id
        );
      } else {
        await asyncDb.run(
          `INSERT INTO project_files (id, project_id, path, content, hash, updated_at)
           VALUES (?, ?, 'schema.sql', ?, ?, ?)`,
          `pf_${crypto.randomUUID()}`,
          projectId,
          content,
          hash,
          now
        );
      }
    };

    const getDevErrorLogs = () =>
      projectRuntime.getLogs(projectId).filter((l) => l.process === 'dev' && l.level === 'error');

    try {
      // 1) Same blocked schema repeated 4x -> ok:false each time, logged only once
      await upsertSchema('START TRANSACTION; SELECT 1;');
      const baseErrCount = getDevErrorLogs().length;
      for (let i = 0; i < 4; i += 1) {
        const res = await projectRuntime.syncSchemaAsync(projectId);
        assert.equal(res.ok, false, `Attempt ${i + 1} must still fail`);
        assert.match(res.error || '', /START|transaksi|isolasi/i);
      }
      assert.equal(getDevErrorLogs().length, baseErrCount + 1, 'Identical failing schema.sql must log only once');

      // 2) Different failing schema logs once more (stays +2 on repeat)
      await upsertSchema('BEGIN; SELECT 1;');
      assert.equal((await projectRuntime.syncSchemaAsync(projectId)).ok, false);
      assert.equal((await projectRuntime.syncSchemaAsync(projectId)).ok, false);
      assert.equal(getDevErrorLogs().length, baseErrCount + 2, 'Changed failing schema.sql must log once');

      // 3) Valid schema with CREATE SEQUENCE ... START WITH succeeds and resets dedup state
      await upsertSchema(
        [
          'CREATE SEQUENCE IF NOT EXISTS invoice_seq START WITH 1;',
          'CREATE TABLE IF NOT EXISTS invoices (',
          '  id INT GENERATED ALWAYS AS IDENTITY (START WITH 1) PRIMARY KEY,',
          '  code TEXT NOT NULL',
          ');',
        ].join('\n')
      );
      const okRes = await projectRuntime.syncSchemaAsync(projectId);
      assert.equal(okRes.ok, true, `Valid sequence/identity DDL must succeed: ${okRes.error}`);

      // 4) Re-introducing the earlier failing schema logs again (dedup cleared on success)
      await upsertSchema('START TRANSACTION; SELECT 1;');
      assert.equal((await projectRuntime.syncSchemaAsync(projectId)).ok, false);
      assert.equal(getDevErrorLogs().length, baseErrCount + 3, 'Dedup must reset after schema succeeds');
    } finally {
      await asyncDb.run('DELETE FROM project_files WHERE project_id = ? AND path = ?', projectId, 'schema.sql');
      await projectRuntime.syncSchemaAsync(projectId);
    }
  });

  it('Fix 5: ls lists real workspace disk directories (node_modules, node_modules/@types, dist), hides .env, caps output, and blocks traversal/symlinks (exitCode 126)', async () => {
    const wsDir = await projectRuntime.syncWorkspaceToDiskAsync(projectId);
    const createdDirs = [
      path.join(wsDir, 'node_modules', '@types', 'node'),
      path.join(wsDir, 'node_modules', '@tailwindcss', 'vite'),
      path.join(wsDir, 'dist', 'many'),
    ];
    const escapeLink = path.join(wsDir, 'node_modules', 'escape_etc');
    try {
      for (const d of createdDirs) fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(wsDir, 'node_modules', '@types', 'node', 'index.d.ts'), 'export {};\n');
      fs.writeFileSync(path.join(wsDir, 'node_modules', '@tailwindcss', 'vite', 'index.js'), 'export default {};\n');
      fs.writeFileSync(path.join(wsDir, 'dist', 'index.html'), '<!doctype html><html></html>\n');
      fs.writeFileSync(path.join(wsDir, 'dist', '.env'), 'SECRET_KEY=must-stay-hidden\n');
      fs.writeFileSync(path.join(wsDir, 'dist', '.env.example'), 'PUBLIC_KEY=\n');
      for (let i = 0; i < 210; i += 1) {
        fs.writeFileSync(path.join(wsDir, 'dist', 'many', `f_${String(i).padStart(3, '0')}.js`), '// ok\n');
      }
      fs.symlinkSync('/etc', escapeLink);

      // Real disk directories are visible even though absent from project_files
      const lsNm = await projectRuntime.runCommandAsync(projectId, 'ls node_modules', { caller: 'terminal' });
      assert.equal(lsNm.ok, true);
      assert.match(lsNm.stdout, /node_modules\/@types\//);
      assert.match(lsNm.stdout, /node_modules\/@tailwindcss\//);
      assert.equal(lsNm.stdout.includes('escape_etc'), false, 'Escaping symlink must not be listed');

      const lsTypes = await projectRuntime.runCommandAsync(projectId, 'ls node_modules/@types', { caller: 'terminal' });
      assert.equal(lsTypes.ok, true);
      assert.match(lsTypes.stdout, /node_modules\/@types\/node\//);

      const lsDist = await projectRuntime.runCommandAsync(projectId, 'ls dist', { caller: 'terminal' });
      assert.equal(lsDist.ok, true);
      assert.match(lsDist.stdout, /dist\/index\.html/);
      assert.match(lsDist.stdout, /dist\/\.env\.example/);
      assert.equal(lsDist.stdout.includes('dist/.env\n') || lsDist.stdout.endsWith('dist/.env'), false, '.env must be hidden');

      // Output cap at 200 entries with summary
      const lsMany = await projectRuntime.runCommandAsync(projectId, 'ls dist/many', { caller: 'terminal' });
      assert.equal(lsMany.ok, true);
      const entryLines = lsMany.stdout.split('\n').filter((l) => l.startsWith('dist/many/'));
      assert.equal(entryLines.length, 200, 'Disk ls output must cap at 200 entries');
      assert.match(lsMany.stdout, /menampilkan 200 dari 210 entri/i);

      // Dangerous paths & symlink escapes remain hard-blocked with exitCode 126
      for (const blockedCmd of [
        'ls /tmp/x',
        'ls ../',
        'ls .env',
        'ls node_modules/escape_etc',
        'ls node_modules/escape_etc/passwd',
      ]) {
        const res = await projectRuntime.runCommandAsync(projectId, blockedCmd, { caller: 'terminal' });
        assert.equal(res.ok, false, `Must stay blocked: ${blockedCmd}`);
        assert.equal(res.exitCode, 126, `Must return exitCode 126: ${blockedCmd}`);
      }
    } finally {
      try {
        fs.unlinkSync(escapeLink);
      } catch {
        // ignore
      }
      fs.rmSync(path.join(wsDir, 'node_modules'), { recursive: true, force: true });
      fs.rmSync(path.join(wsDir, 'dist'), { recursive: true, force: true });
    }
  });

  it('Fix 6: backend resolver distinguishes missing local imports from outside-workspace/symlink escapes, and deduplicates identical TS compile errors', async () => {
    const wsDir = await projectRuntime.syncWorkspaceToDiskAsync(projectId);
    const realWs = fs.realpathSync(wsDir);
    const outsideLink = path.join(realWs, 'escape-mod.ts');
    try {
      const missingRes = resolveInsideWorkspaceNode(realWs, realWs, './does-not-exist');
      assert.deepEqual(missingRes, { status: 'not_found' });

      const travRes = resolveInsideWorkspaceNode(realWs, realWs, '../../etc/passwd');
      assert.deepEqual(travRes, { status: 'outside_workspace' });

      fs.symlinkSync('/etc/hosts', outsideLink);
      const symRes = resolveInsideWorkspaceNode(realWs, realWs, './escape-mod.ts');
      assert.deepEqual(symRes, { status: 'outside_workspace' });

      // Compile error log dedup: upsert server/index.ts with missing local import
      const upsertFile = async (relPath: string, content: string) => {
        const now = new Date().toISOString();
        const hash = crypto.createHash('sha256').update(content).digest('hex');
        const existing = await asyncDb.get<{ id: string }>(
          'SELECT id FROM project_files WHERE project_id = ? AND path = ?',
          projectId,
          relPath
        );
        if (existing) {
          await asyncDb.run(
            'UPDATE project_files SET content = ?, hash = ?, updated_at = ? WHERE id = ?',
            content,
            hash,
            now,
            existing.id
          );
        } else {
          await asyncDb.run(
            `INSERT INTO project_files (id, project_id, path, content, hash, updated_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            `pf_${crypto.randomUUID()}`,
            projectId,
            relPath,
            content,
            hash,
            now
          );
        }
      };

      const countBackendCompileErrLogs = () =>
        projectRuntime
          .getLogs(projectId)
          .filter((l) => l.process === 'dev' && l.level === 'error' && l.message.includes('[backend]')).length;

      await upsertFile('server/index.ts', "import { x } from './missing-helper';\nconsole.log(x);\n");
      const baseCount = countBackendCompileErrLogs();
      const first = await backendRuntimeManager.ensureRunning(projectId, {
        requireRunnable: true,
        forceRestart: true,
        depInstaller: async () => ({ ok: true, installed: false, packageManager: 'npm', missingPackages: [] }),
      });
      assert.equal(first.status, 'error');
      assert.match(first.lastError || '', /tidak ditemukan di workspace proyek/i);
      const afterFirstCount = countBackendCompileErrLogs();
      assert.ok(afterFirstCount > baseCount, 'First backend compile error must emit [backend] error log line(s)');

      const second = await backendRuntimeManager.ensureRunning(projectId, {
        requireRunnable: true,
        forceRestart: true,
        depInstaller: async () => ({ ok: true, installed: false, packageManager: 'npm', missingPackages: [] }),
      });
      assert.equal(second.status, 'error');
      assert.match(second.lastError || '', /tidak ditemukan di workspace proyek/i);
      assert.equal(countBackendCompileErrLogs(), afterFirstCount, 'Identical backend compile error must emit zero extra log lines');

      // Changing source to an escape import logs once more with outside-workspace message
      await upsertFile('server/index.ts', "import { y } from '../../etc/passwd';\nconsole.log(y);\n");
      const third = await backendRuntimeManager.ensureRunning(projectId, {
        requireRunnable: true,
        forceRestart: true,
        depInstaller: async () => ({ ok: true, installed: false, packageManager: 'npm', missingPackages: [] }),
      });
      assert.equal(third.status, 'error');
      assert.match(third.lastError || '', /di luar workspace proyek ditolak/i);
      const afterThirdCount = countBackendCompileErrLogs();
      assert.ok(afterThirdCount > afterFirstCount, 'Changed backend compile error must emit new [backend] error log line(s)');
    } finally {
      try {
        fs.unlinkSync(outsideLink);
      } catch {
        // ignore
      }
      backendRuntimeManager.removeProject(projectId);
      await asyncDb.run('DELETE FROM project_files WHERE project_id = ? AND path = ?', projectId, 'server/index.ts');
    }
  });

  it('Fix 7: desktop mode auto-enables single-user host mode, guards destructive outside-project commands, and gates POST /api/projects/open-local-folder', async () => {
    assert.equal(isDesktopMode({ CARMEN_DESKTOP_MODE: '1', HOST: '127.0.0.1' }), true);
    assert.equal(isDesktopMode({ CARMEN_DESKTOP_MODE: '1' }), false);
    assert.equal(isDesktopMode({ CARMEN_DESKTOP_MODE: '1', HOST: '0.0.0.0' }), false);
    assert.equal(isDesktopMode({}), false);

    const staticDesktop = evaluateHostSandboxStaticConfig({ CARMEN_DESKTOP_MODE: '1', HOST: '127.0.0.1' }, true);
    assert.equal(staticDesktop.requested, true);
    assert.equal(staticDesktop.eligible, true);

    // Non-loopback or missing HOST never auto-enables desktop host mode
    assert.equal(evaluateHostSandboxStaticConfig({ CARMEN_DESKTOP_MODE: '1', HOST: '0.0.0.0' }, true).requested, false);
    assert.equal(evaluateHostSandboxStaticConfig({ CARMEN_DESKTOP_MODE: '1' }, true).requested, false);

    // Offline / demo still block even in desktop mode
    assert.equal(
      evaluateHostSandboxStaticConfig({ CARMEN_DESKTOP_MODE: '1', HOST: '127.0.0.1', CARMEN_SANDBOX_OFFLINE_ONLY: '1' }, true).eligible,
      false
    );
    assert.equal(
      evaluateHostSandboxStaticConfig({ CARMEN_DESKTOP_MODE: '1', HOST: '127.0.0.1', CARMEN_ENABLE_DEMO: '1' }, true).eligible,
      false
    );

    // Destructive outside-project command requires interactive approval even in auto mode on desktop
    const reqApproval = evaluateToolPermissionRequirement({
      toolName: 'run_command',
      args: { cmd: 'rm -rf /home/someone/important' },
      effectiveMode: 'auto',
      sandboxMode: 'host',
      desktopMode: true,
    });
    assert.equal(reqApproval.requiresApproval, true);
    assert.deepEqual(reqApproval.riskCategories, ['delete', 'outside_project']);

    const normalCmd = evaluateToolPermissionRequirement({
      toolName: 'run_command',
      args: { cmd: 'node -e "console.log(123)" | cat' },
      effectiveMode: 'auto',
      sandboxMode: 'host',
      desktopMode: true,
    });
    assert.equal(normalCmd.requiresApproval, false);

    // POST /api/projects/open-local-folder route tests
    const app = express();
    app.use(express.json());
    registerProjectRoutes(app, {
      auth: {
        requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
          (req as express.Request & { user?: { id: string; email: string; role: string } }).user = {
            id: userId,
            email: `${userId}@example.com`,
            role: 'user',
          };
          next();
        },
        requireProjectOwner: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
        requireAdmin: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
      } as unknown as AuthMiddleware,
    });
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;
    const prevDesktop = process.env.CARMEN_DESKTOP_MODE;
    const prevHost = process.env.HOST;
    const localDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-local-open-'));
    let createdProjectId: string | null = null;

    try {
      fs.writeFileSync(path.join(localDir, 'index.html'), '<h1>Hi</h1>\n');
      fs.writeFileSync(path.join(localDir, '.env'), 'SECRET=skipme\n');
      fs.writeFileSync(path.join(localDir, '.env.example'), 'SECRET=\n');

      // Disabled when CARMEN_DESKTOP_MODE is off
      delete process.env.CARMEN_DESKTOP_MODE;
      const offRes = await fetch(`${baseUrl}/api/projects/open-local-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: localDir }),
      });
      assert.equal(offRes.status, 403);

      // Enabled in desktop mode on loopback: blocks root & /etc, accepts safe folder and skips .env
      process.env.CARMEN_DESKTOP_MODE = '1';
      process.env.HOST = '127.0.0.1';
      const rootRes = await fetch(`${baseUrl}/api/projects/open-local-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: '/' }),
      });
      assert.equal(rootRes.status, 403);

      const etcRes = await fetch(`${baseUrl}/api/projects/open-local-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: '/etc' }),
      });
      assert.equal(etcRes.status, 403);

      const okRes = await fetch(`${baseUrl}/api/projects/open-local-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: localDir }),
      });
      assert.equal(okRes.status, 201);
      const data = (await okRes.json()) as { project: { id: string; localFolderPath: string }; fileCount: number };
      createdProjectId = data.project.id;
      assert.equal(data.project.localFolderPath, fs.realpathSync(localDir));
      const importedPaths = (
        await asyncDb.all<{ path: string }>('SELECT path FROM project_files WHERE project_id = ?', createdProjectId)
      ).map((r) => r.path);
      assert.ok(importedPaths.includes('index.html'));
      assert.ok(importedPaths.includes('.env.example'));
      assert.equal(importedPaths.includes('.env'), false, '.env must never be imported into project_files');

      // Re-opening same folder reuses project
      const reuseRes = await fetch(`${baseUrl}/api/projects/open-local-folder`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderPath: localDir }),
      });
      assert.equal(reuseRes.status, 200);
      const reuseData = (await reuseRes.json()) as { reused: boolean; project: { id: string } };
      assert.equal(reuseData.reused, true);
      assert.equal(reuseData.project.id, createdProjectId);
    } finally {
      if (prevDesktop === undefined) delete process.env.CARMEN_DESKTOP_MODE;
      else process.env.CARMEN_DESKTOP_MODE = prevDesktop;
      if (prevHost === undefined) delete process.env.HOST;
      else process.env.HOST = prevHost;
      server.close();
      fs.rmSync(localDir, { recursive: true, force: true });
      if (createdProjectId) {
        await asyncDb.run('DELETE FROM projects WHERE id = ?', createdProjectId).catch(() => {});
      }
    }
  });

  it('Fix 8: public internet egress proxy blocks loopback, RFC1918, metadata, DNS-rebinding, and internal CARMEN ports while allowing public targets', async () => {
    const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
    const rebindLoopbackLookup = async () => [{ address: '127.0.0.1', family: 4 }];
    const rebindMetadataLookup = async () => [{ address: '169.254.169.254', family: 4 }];

    const allowed = await validateAndPinPublicEgressTarget('api.supabase.co', 443, {
      lookupFn: publicLookup,
      env: { PORT: '8080', CARMEN_REMOTE_RUNNER_PORT: '8787' },
    });
    assert.equal(allowed.ok, true);
    if (allowed.ok) assert.equal(allowed.ip, '93.184.216.34');

    const blockedCases: Array<[string, number, () => Promise<Array<{ address: string; family: number }>>]> = [
      ['127.0.0.1', 80, publicLookup],
      ['::1', 80, publicLookup],
      ['10.0.0.1', 443, publicLookup],
      ['172.16.0.5', 443, publicLookup],
      ['192.168.1.1', 443, publicLookup],
      ['169.254.169.254', 80, publicLookup],
      ['fe80::1', 80, publicLookup],
      ['localhost', 443, publicLookup],
      ['host.docker.internal', 443, publicLookup],
      ['metadata.google.internal', 80, publicLookup],
      ['evil-rebind.example', 443, rebindLoopbackLookup],
      ['evil-meta.example', 443, rebindMetadataLookup],
      ['api.example.com', 8787, publicLookup],
      ['api.example.com', 8080, publicLookup],
    ];
    for (const [host, port, lookupFn] of blockedCases) {
      const res = await validateAndPinPublicEgressTarget(host, port, {
        lookupFn,
        env: { PORT: '8080', CARMEN_REMOTE_RUNNER_PORT: '8787' },
      });
      assert.equal(res.ok, false, `Target ${host}:${port} must be blocked by public egress validator`);
    }

    const proxy = await startPublicInternetEgressProxy({
      bindHost: '127.0.0.1',
      requireProxyAuth: true,
      lookupFn: rebindMetadataLookup,
      env: { PORT: '8080', CARMEN_REMOTE_RUNNER_PORT: '8787' },
    });
    try {
      const parsed = new URL(proxy.url);
      const auth = `Basic ${Buffer.from(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`).toString('base64')}`;
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: parsed.hostname,
            port: parsed.port,
            method: 'GET',
            path: 'http://rebind.example.com/latest/meta-data/',
            headers: { 'Proxy-Authorization': auth, Host: 'rebind.example.com' },
          },
          (res) => resolve(res.statusCode || 0)
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(status, 403, 'DNS-rebinding to 169.254.169.254 must return HTTP 403');
    } finally {
      await proxy.close();
    }
  });
});
