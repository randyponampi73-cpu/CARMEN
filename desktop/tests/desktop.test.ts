import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import {
  DEFAULT_PUBLIC_BUILTIN_SKILLS_REPO_BRANCH,
  DEFAULT_PUBLIC_BUILTIN_SKILLS_REPO_URL,
  buildDesktopBackendEnv,
  buildDesktopConfig,
  buildLoopbackUrl,
  getOsChromiumCandidates,
  pickFreeLoopbackPort,
  resolveDesktopBuiltinSkillsEnv,
  resolveDesktopChromiumPath,
} from '../src/config';
import {
  EmbeddedPostgresManager,
  buildEmbeddedPostgresOptions,
  ensureLoopbackTrustPgHba,
} from '../src/embeddedPostgres';
import {
  DESKTOP_IPC_CHANNELS,
  buildSecureBrowserWindowOptions,
  registerDesktopIpcHandlers,
  validatePickedFolderPath,
} from '../src/ipcHandlers';
import { DesktopLifecycleManager, resolveDefaultServerEntry } from '../src/lifecycle';
import { DesktopSecretStore } from '../src/secretStore';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-desktop-test-'));

after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('CARMEN Desktop module', () => {
  it('builds loopback desktop config and backend env with CARMEN_DESKTOP_MODE=1', async () => {
    const port = await pickFreeLoopbackPort();
    const pgPort = await pickFreeLoopbackPort();
    assert.ok(port > 0 && pgPort > 0 && port !== pgPort);

    const cfg = buildDesktopConfig({
      userDataDir: path.join(tmpRoot, 'userdata'),
      appRootDir: path.resolve(__dirname, '..', '..'),
      port,
      pgPort,
      env: { OLLAMA_BASE_URL: 'http://127.0.0.1:11434' },
    });
    assert.equal(buildLoopbackUrl(cfg.port), `http://127.0.0.1:${port}`);
    assert.equal(cfg.externalDatabaseUrl, null);
    assert.equal(cfg.ollamaBaseUrl, 'http://127.0.0.1:11434');

    const env = buildDesktopBackendEnv(cfg, 'postgresql://carmen:secret@127.0.0.1:5432/carmen?sslmode=disable', {});
    assert.equal(env.HOST, '127.0.0.1');
    assert.equal(env.PORT, String(port));
    assert.equal(env.CARMEN_DESKTOP_MODE, '1');
    assert.equal(env.CARMEN_SANDBOX_FREE, 'host');
    assert.equal(env.CARMEN_ENABLE_DEMO, '0');
    assert.equal(env.CARMEN_TRUST_PROXY, '0');
    assert.equal(env.OLLAMA_BASE_URL, 'http://127.0.0.1:11434');
    assert.equal(env.PGSSL_ALLOW_INSECURE_IN_PROD, '1');
    const remoteEnv = buildDesktopBackendEnv(
      cfg,
      'postgresql://carmen:secret@db.example.com:5432/carmen?sslmode=disable',
      {}
    );
    assert.equal(remoteEnv.PGSSL_ALLOW_INSECURE_IN_PROD, undefined);
    assert.throws(() => buildLoopbackUrl(0), /Port desktop tidak valid/);
  });

  it('stores secrets via OS safeStorage when available and reports encrypted=false honestly when unavailable', () => {
    const encDir = path.join(tmpRoot, 'secrets-enc');
    const encStore = new DesktopSecretStore(encDir, {
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`ENC:${plain}`, 'utf8'),
      decryptString: (buf) => buf.toString('utf8').replace(/^ENC:/, ''),
    });
    const savedEnc = encStore.saveSecret('provider_key', 'sk-demo-123456');
    assert.deepEqual(savedEnc, { ok: true, encrypted: true });
    assert.equal(encStore.loadSecret('provider_key'), 'sk-demo-123456');
    const rawEncJson = fs.readFileSync(path.join(encDir, 'desktop-secrets.json'), 'utf8');
    assert.equal(rawEncJson.includes('sk-demo-123456'), false, 'Plaintext secret must not appear on disk');
    assert.equal(encStore.deleteSecret('provider_key'), true);
    assert.equal(encStore.loadSecret('provider_key'), null);

    const plainDir = path.join(tmpRoot, 'secrets-fallback');
    const fallbackStore = new DesktopSecretStore(plainDir, {
      isEncryptionAvailable: () => false,
      encryptString: () => Buffer.alloc(0),
      decryptString: () => '',
    });
    const savedFallback = fallbackStore.saveSecret('fallback_key', 'val-abc');
    assert.deepEqual(savedFallback, { ok: true, encrypted: false });
    assert.equal(fallbackStore.loadSecret('fallback_key'), 'val-abc');
    assert.throws(() => fallbackStore.saveSecret('../bad', 'x'), /tidak valid/);
  });

  it('enforces hardened BrowserWindow webPreferences and safe IPC folder validation', async () => {
    const winOpts = buildSecureBrowserWindowOptions('/app/preload.js');
    assert.equal(winOpts.webPreferences?.contextIsolation, true);
    assert.equal(winOpts.webPreferences?.nodeIntegration, false);
    assert.equal(winOpts.webPreferences?.sandbox, true);
    assert.equal(winOpts.webPreferences?.webSecurity, true);

    const validDir = path.join(tmpRoot, 'sample-project');
    fs.mkdirSync(validDir, { recursive: true });
    assert.equal(validatePickedFolderPath(validDir), fs.realpathSync(validDir));
    assert.equal(validatePickedFolderPath('/'), null);
    assert.equal(validatePickedFolderPath('/etc'), null);
    assert.equal(validatePickedFolderPath('relative/path'), null);
    assert.equal(validatePickedFolderPath(null), null);

    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const unregister = registerDesktopIpcHandlers({
      ipcMain: {
        handle: (channel, listener) => {
          handlers.set(channel, listener as (...args: unknown[]) => unknown);
        },
        removeHandler: (channel) => {
          handlers.delete(channel);
        },
      },
      openDialog: async () => ({ canceled: false, filePaths: [validDir] }),
      secretStore: new DesktopSecretStore(path.join(tmpRoot, 'ipc-secrets'), null),
    });

    try {
      const picked = await handlers.get(DESKTOP_IPC_CHANNELS.openFolderDialog)?.({ sender: {} });
      assert.equal(picked, fs.realpathSync(validDir));
      const status = await handlers.get(DESKTOP_IPC_CHANNELS.secretStatus)?.({ sender: {} });
      assert.deepEqual(status, { available: false });
      await handlers.get(DESKTOP_IPC_CHANNELS.saveSecret)?.({ sender: {} }, 'api_tok', 'tok-xyz');
      assert.equal(await handlers.get(DESKTOP_IPC_CHANNELS.loadSecret)?.({ sender: {} }, 'api_tok'), 'tok-xyz');
      assert.equal(await handlers.get(DESKTOP_IPC_CHANNELS.deleteSecret)?.({ sender: {} }, 'api_tok'), true);
    } finally {
      unregister();
    }
    assert.equal(handlers.size, 0);
  });

  it('EmbeddedPostgresManager supports external DATABASE_URL override, fails closed if binaries missing, and runs mock initdb/start/stop cleanly', async () => {
    const extUrl = 'postgresql://user:pass@db.example.com:5432/carmen';
    const extPg = new EmbeddedPostgresManager({
      pgDataDir: path.join(tmpRoot, 'pg-ext'),
      port: 55432,
      externalDatabaseUrl: extUrl,
    });
    const extStart = await extPg.start();
    assert.equal(extStart.mode, 'external');
    assert.equal(extStart.databaseUrl, extUrl);
    assert.equal(extStart.startedByUs, false);
    assert.equal(await extPg.stop(), false);

    // Missing binaries fail closed with clear message
    const missingPg = new EmbeddedPostgresManager({
      pgDataDir: path.join(tmpRoot, 'pg-missing'),
      port: 55433,
      findBinariesFn: () => null,
    });
    await assert.rejects(() => missingPg.start(), /tidak ditemukan|DATABASE_URL/i);

    // Verify Windows vs POSIX pg_ctl -o options
    assert.equal(
      buildEmbeddedPostgresOptions(55434, 'C:\\Users\\Demo\\AppData\\Roaming\\CARMEN Desktop\\postgres-data', 'win32'),
      '-h 127.0.0.1 -p 55434'
    );
    assert.equal(
      buildEmbeddedPostgresOptions(55434, '/Users/demo/Library/Application Support/CARMEN Desktop/postgres-data', 'darwin'),
      '-h 127.0.0.1 -p 55434 -k "/Users/demo/Library/Application Support/CARMEN Desktop"'
    );

    // Mocked binaries verify initdb + pg_ctl -w start (stdio: 'ignore') + default dbName + stop lifecycle
    const mockBinDir = path.join(tmpRoot, 'mock-pg-bin');
    fs.mkdirSync(mockBinDir, { recursive: true });
    for (const bin of ['initdb', 'pg_ctl', 'postgres']) {
      fs.writeFileSync(path.join(mockBinDir, process.platform === 'win32' ? `${bin}.exe` : bin), '#!/bin/sh\n', {
        mode: 0o755,
      });
    }
    const calls: string[] = [];
    const callOptions: Array<{ stdio?: string }> = [];
    const mockPgData = path.join(tmpRoot, 'pg-mock-data');
    const mockPg = new EmbeddedPostgresManager({
      pgDataDir: mockPgData,
      port: 55434,
      password: 'mock-desktop-pg-pass',
      binarySearchDirs: [mockBinDir],
      readinessProbeFn: async () => true,
      spawnSyncFn: (cmd, args, opts) => {
        calls.push(`${path.basename(cmd)} ${args.join(' ')}`);
        callOptions.push({ stdio: opts?.stdio });
        if (path.basename(cmd).startsWith('initdb')) {
          fs.mkdirSync(mockPgData, { recursive: true });
          fs.writeFileSync(path.join(mockPgData, 'PG_VERSION'), '16\n');
        }
        return { status: 0, stdout: 'ok', stderr: '' };
      },
    });
    assert.equal(mockPg.getConnectionUrl(), 'postgresql://carmen:mock-desktop-pg-pass@127.0.0.1:55434/postgres?sslmode=disable');

    const customDbPg = new EmbeddedPostgresManager({
      pgDataDir: mockPgData,
      port: 55434,
      password: 'mock-desktop-pg-pass',
      dbName: 'custom_db',
    });
    assert.equal(customDbPg.getConnectionUrl(), 'postgresql://carmen:mock-desktop-pg-pass@127.0.0.1:55434/custom_db?sslmode=disable');

    const started = await mockPg.start();
    assert.equal(started.mode, 'embedded');
    assert.equal(started.startedByUs, true);
    assert.equal(started.databaseUrl, 'postgresql://carmen:mock-desktop-pg-pass@127.0.0.1:55434/postgres?sslmode=disable');
    assert.equal(mockPg.isRunning(), true);
    const initCall = calls.find((c) => c.startsWith('initdb'));
    assert.ok(initCall, 'initdb must be invoked for a fresh data directory');
    assert.ok(initCall.includes('--auth=trust'), 'initdb must use --auth=trust for loopback embedded PG');
    assert.equal(initCall.includes('--pwfile'), false, 'initdb must not use --pwfile');
    const hbaContent = fs.readFileSync(path.join(mockPgData, 'pg_hba.conf'), 'utf8');
    assert.ok(hbaContent.includes('127.0.0.1/32') && hbaContent.includes('trust'));
    assert.ok(hbaContent.includes('::1/128') && hbaContent.includes('trust'));
    assert.equal(hbaContent.includes('0.0.0.0/0'), false);
    assert.equal(hbaContent.includes('scram-sha-256'), false);
    const startIdx = calls.findIndex((c) => c.includes('-w start'));
    assert.ok(startIdx >= 0, 'pg_ctl start must include -w flag');
    assert.equal(callOptions[startIdx].stdio, 'ignore', 'pg_ctl start must use stdio: ignore');
    assert.equal(fs.existsSync(path.join(tmpRoot, '.pg-desktop-pw.tmp')), false, 'Temp pw file must not be created');
    assert.equal(await mockPg.stop(), true);
    assert.equal(mockPg.isRunning(), false);
    assert.equal(calls.some((c) => c.includes('stop')), true);

    // Direct ensureLoopbackTrustPgHba checks for POSIX vs Windows
    const posixHbaDir = path.join(tmpRoot, 'hba-posix');
    const winHbaDir = path.join(tmpRoot, 'hba-win');
    fs.mkdirSync(posixHbaDir, { recursive: true });
    fs.mkdirSync(winHbaDir, { recursive: true });
    const posixHbaPath = ensureLoopbackTrustPgHba(posixHbaDir, 'linux');
    const posixHba = fs.readFileSync(posixHbaPath, 'utf8');
    assert.match(posixHba, /^local\s+all\s+all\s+trust$/m);
    assert.match(posixHba, /^host\s+all\s+all\s+127\.0\.0\.1\/32\s+trust$/m);
    assert.match(posixHba, /^host\s+all\s+all\s+::1\/128\s+trust$/m);
    assert.equal(posixHba.includes('0.0.0.0/0'), false);

    const winHbaPath = ensureLoopbackTrustPgHba(winHbaDir, 'win32');
    const winHba = fs.readFileSync(winHbaPath, 'utf8');
    assert.equal(winHba.includes('local   all'), false);
    assert.match(winHba, /^host\s+all\s+all\s+127\.0\.0\.1\/32\s+trust$/m);
    assert.match(winHba, /^host\s+all\s+all\s+::1\/128\s+trust$/m);
    assert.equal(winHba.includes('0.0.0.0/0'), false);

    // Existing cluster with legacy scram-sha-256 pg_hba.conf is auto-healed before pg_ctl start
    const legacyDir = path.join(tmpRoot, 'pg-legacy');
    const legacyDataDir = path.join(legacyDir, 'postgres-data');
    fs.mkdirSync(legacyDataDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDataDir, 'PG_VERSION'), '16\n');
    const legacyHbaPath = path.join(legacyDataDir, 'pg_hba.conf');
    fs.writeFileSync(legacyHbaPath, 'host all all 127.0.0.1/32 scram-sha-256\n');
    const legacyCalls: string[] = [];
    const legacyPg = new EmbeddedPostgresManager({
      pgDataDir: legacyDataDir,
      port: 55436,
      platform: 'win32',
      findBinariesFn: () => ({ initdb: 'initdb', pgCtl: 'pg_ctl', postgres: 'postgres' }),
      readinessProbeFn: async () => true,
      spawnSyncFn: (cmd, args) => {
        legacyCalls.push(`${path.basename(cmd)} ${args.join(' ')}`);
        return { status: 0, stdout: 'ok', stderr: '' };
      },
    });
    await legacyPg.start();
    assert.equal(legacyCalls.some((c) => c.startsWith('initdb')), false, 'Existing cluster must skip initdb');
    const healedHba = fs.readFileSync(legacyHbaPath, 'utf8');
    assert.equal(healedHba.includes('scram-sha-256'), false, 'Legacy scram-sha-256 rule must be replaced');
    assert.match(healedHba, /^host\s+all\s+all\s+127\.0\.0\.1\/32\s+trust$/m);
    assert.match(healedHba, /^host\s+all\s+all\s+::1\/128\s+trust$/m);
    assert.equal(healedHba.includes('local   all'), false);
    await legacyPg.stop();

    // Stale postmaster.pid cleanup and embedded-postgres.log tail on start failure
    const staleDir = path.join(tmpRoot, 'pg-stale');
    const staleDataDir = path.join(staleDir, 'postgres-data');
    fs.mkdirSync(staleDataDir, { recursive: true });
    fs.writeFileSync(path.join(staleDataDir, 'PG_VERSION'), '16\n');
    const stalePidFile = path.join(staleDataDir, 'postmaster.pid');
    fs.writeFileSync(stalePidFile, '999999\n');
    const staleLogFile = path.join(staleDir, 'embedded-postgres.log');
    fs.writeFileSync(staleLogFile, 'LOG: line one\nFATAL: synthetic bind error on port 55435\n');
    const failingPg = new EmbeddedPostgresManager({
      pgDataDir: staleDataDir,
      port: 55435,
      findBinariesFn: () => ({ initdb: 'initdb', pgCtl: 'pg_ctl', postgres: 'postgres' }),
      spawnSyncFn: (_cmd, args) => {
        if (args.includes('status')) {
          return { status: 3, stdout: '', stderr: '' };
        }
        return { status: 1, stdout: '', stderr: 'pg_ctl: could not start server' };
      },
    });
    await assert.rejects(() => failingPg.start(), /synthetic bind error on port 55435/);
    assert.equal(fs.existsSync(stalePidFile), false, 'Stale postmaster.pid must be removed');
  });

  it('DesktopLifecycleManager starts backend on loopback, waits for /api/health, fails fast on crash, and stops cleanly', async () => {
    const port = await pickFreeLoopbackPort();
    const cfg = buildDesktopConfig({
      userDataDir: path.join(tmpRoot, 'life-ud'),
      appRootDir: tmpRoot,
      port,
      pgPort: await pickFreeLoopbackPort(),
    });

    const serverScript = path.join(tmpRoot, 'mock-server.js');
    fs.writeFileSync(
      serverScript,
      `const http = require('http');
const port = Number(process.env.PORT);
const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`
    );

    let pgStarted = 0;
    let pgStopped = 0;
    const fakePg = {
      start: async () => {
        pgStarted += 1;
        return {
          mode: 'external' as const,
          databaseUrl: 'postgresql://u:p@127.0.0.1:5432/carmen',
          port: null,
          pgDataDir: cfg.pgDataDir,
          startedByUs: false,
        };
      },
      stop: async () => {
        pgStopped += 1;
        return true;
      },
    };

    const manager = new DesktopLifecycleManager(cfg, fakePg, {
      serverEntry: serverScript,
      startupTimeoutMs: 10_000,
    });
    const res = await manager.start();
    assert.equal(res.appUrl, `http://127.0.0.1:${port}`);
    assert.equal(pgStarted, 1);
    const pid = manager.getBackendPid();
    assert.ok(pid && pid > 0);

    const healthStatus = await new Promise<number>((resolve, reject) => {
      http.get(`${res.appUrl}/api/health`, (r) => resolve(r.statusCode || 0)).on('error', reject);
    });
    assert.equal(healthStatus, 200);

    await manager.stop();
    assert.equal(pgStopped, 1);
    assert.equal(manager.getBackendPid(), null);

    // Early crash fast-fail
    const crashScript = path.join(tmpRoot, 'crash-server.js');
    fs.writeFileSync(crashScript, `console.error('boom'); process.exit(7);\n`);
    const crashManager = new DesktopLifecycleManager(
      { ...cfg, port: await pickFreeLoopbackPort() },
      fakePg,
      { serverEntry: crashScript, startupTimeoutMs: 5_000 }
    );
    await assert.rejects(() => crashManager.start(), /berhenti terlalu cepat.*boom/i);
    assert.equal(pgStopped, 2, 'Crash must also trigger pgManager.stop() cleanup');

    // Timeout failure stops backend child and cleans up PostgreSQL
    const hangScript = path.join(tmpRoot, 'hang-server.js');
    fs.writeFileSync(hangScript, `setInterval(() => {}, 1000);\n`);
    const timeoutManager = new DesktopLifecycleManager(
      { ...cfg, port: await pickFreeLoopbackPort() },
      fakePg,
      { serverEntry: hangScript, startupTimeoutMs: 400 }
    );
    await assert.rejects(() => timeoutManager.start(), /Timeout/i);
    assert.equal(pgStopped, 3, 'Timeout must trigger pgManager.stop() cleanup once');
    assert.equal(timeoutManager.getBackendPid(), null, 'Timeout must stop backend child');

    // Synchronous spawn error still cleans up PostgreSQL
    const spawnErrManager = new DesktopLifecycleManager(
      { ...cfg, port: await pickFreeLoopbackPort() },
      fakePg,
      {
        serverEntry: serverScript,
        startupTimeoutMs: 1_000,
        spawnFn: (() => {
          throw new Error('synthetic spawn failure');
        }) as unknown as NonNullable<ConstructorParameters<typeof DesktopLifecycleManager>[2]>['spawnFn'],
      }
    );
    await assert.rejects(() => spawnErrManager.start(), /synthetic spawn failure/i);
    assert.equal(pgStopped, 4, 'Spawn error must trigger pgManager.stop() cleanup once');
  });

  it('respects explicit CARMEN_BUILTIN_SKILLS_DIR override even when packaged bundled skills exist', () => {
    const resourcesDir = path.join(tmpRoot, 'res-override');
    const bundledSkillDir = path.join(resourcesDir, 'builtin-skills', 'sample-skill');
    const explicitSkillsDir = path.join(tmpRoot, 'custom-skills-dir');
    fs.mkdirSync(bundledSkillDir, { recursive: true });
    fs.writeFileSync(path.join(bundledSkillDir, 'SKILL.md'), '# Sample\n');
    fs.mkdirSync(explicitSkillsDir, { recursive: true });

    const cfg = buildDesktopConfig({
      userDataDir: path.join(tmpRoot, 'ud-override'),
      appRootDir: tmpRoot,
      isPackaged: true,
      resourcesPath: resourcesDir,
      port: 34567,
      pgPort: 54567,
    });

    const baseEnv: NodeJS.ProcessEnv = { CARMEN_BUILTIN_SKILLS_DIR: explicitSkillsDir };
    const resolved = resolveDesktopBuiltinSkillsEnv(cfg, baseEnv);
    assert.equal(resolved.mode, 'explicit-dir');
    assert.equal(resolved.builtinSkillsDir, explicitSkillsDir);
    assert.equal(resolved.builtinSkillsRepoUrl, undefined);

    const env = buildDesktopBackendEnv(cfg, 'postgresql://u:p@127.0.0.1:5432/carmen', baseEnv);
    assert.equal(env.CARMEN_BUILTIN_SKILLS_DIR, explicitSkillsDir);
    assert.equal(env.CARMEN_BUILTIN_SKILLS_REPO_URL, undefined);
    assert.equal(env.CARMEN_BUILTIN_SKILLS_GIT_TOKEN, undefined);
  });

  it('auto-detects packaged resourcesPath/builtin-skills without Git repo URL and passes it through DesktopLifecycleManager', async () => {
    const resourcesDir = path.join(tmpRoot, 'res-packaged');
    const bundledRoot = path.join(resourcesDir, 'builtin-skills');
    const sampleSkillDir = path.join(bundledRoot, 'sample-skill');
    fs.mkdirSync(sampleSkillDir, { recursive: true });
    fs.writeFileSync(path.join(sampleSkillDir, 'SKILL.md'), '# Bundled Sample\n');

    const port = await pickFreeLoopbackPort();
    const cfg = buildDesktopConfig({
      userDataDir: path.join(tmpRoot, 'ud-packaged'),
      appRootDir: tmpRoot,
      isPackaged: true,
      resourcesPath: resourcesDir,
      port,
      pgPort: await pickFreeLoopbackPort(),
    });

    const resolved = resolveDesktopBuiltinSkillsEnv(cfg, {});
    assert.equal(resolved.mode, 'packaged-bundled');
    assert.equal(resolved.builtinSkillsDir, bundledRoot);
    assert.equal(resolved.builtinSkillsRepoUrl, undefined);

    const env = buildDesktopBackendEnv(cfg, 'postgresql://u:p@127.0.0.1:5432/carmen', {});
    assert.equal(env.CARMEN_BUILTIN_SKILLS_DIR, bundledRoot);
    assert.equal(env.CARMEN_BUILTIN_SKILLS_REPO_URL, undefined);
    assert.equal(env.CARMEN_BUILTIN_SKILLS_GIT_TOKEN, undefined);

    // Also verify lifecycle propagates packaged builtin-skills env to spawned backend offline
    const envProbeScript = path.join(tmpRoot, 'env-probe-server.js');
    fs.writeFileSync(
      envProbeScript,
      `const http = require('http');
const port = Number(process.env.PORT);
const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      builtinSkillsDir: process.env.CARMEN_BUILTIN_SKILLS_DIR || null,
      builtinSkillsRepoUrl: process.env.CARMEN_BUILTIN_SKILLS_REPO_URL || null,
      builtinSkillsGitToken: process.env.CARMEN_BUILTIN_SKILLS_GIT_TOKEN || null,
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`
    );

    const manager = new DesktopLifecycleManager(
      cfg,
      {
        start: async () => ({
          mode: 'external' as const,
          databaseUrl: 'postgresql://u:p@127.0.0.1:5432/carmen',
          port: null,
          pgDataDir: cfg.pgDataDir,
          startedByUs: false,
        }),
        stop: async () => true,
      },
      {
        serverEntry: envProbeScript,
        startupTimeoutMs: 10_000,
        baseEnv: {},
      }
    );

    try {
      const started = await manager.start();
      const body = await new Promise<string>((resolve, reject) => {
        http.get(`${started.appUrl}/api/health`, (r) => {
          let data = '';
          r.on('data', (chunk) => { data += String(chunk); });
          r.on('end', () => resolve(data));
        }).on('error', reject);
      });
      const parsed = JSON.parse(body) as {
        ok: boolean;
        builtinSkillsDir: string | null;
        builtinSkillsRepoUrl: string | null;
        builtinSkillsGitToken: string | null;
      };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.builtinSkillsDir, bundledRoot);
      assert.equal(parsed.builtinSkillsRepoUrl, null);
      assert.equal(parsed.builtinSkillsGitToken, null);
    } finally {
      await manager.stop();
    }
  });

  it('falls back to public CARMEN-skills repo URL without token when bundled skills dir is absent or empty', () => {
    const emptyResourcesDir = path.join(tmpRoot, 'res-empty');
    fs.mkdirSync(path.join(emptyResourcesDir, 'builtin-skills'), { recursive: true });

    const devCfg = buildDesktopConfig({
      userDataDir: path.join(tmpRoot, 'ud-dev'),
      appRootDir: tmpRoot,
      isPackaged: false,
      resourcesPath: null,
      port: 34568,
      pgPort: 54568,
    });
    const devEnv = buildDesktopBackendEnv(devCfg, 'postgresql://u:p@127.0.0.1:5432/carmen', {});
    assert.equal(devEnv.CARMEN_BUILTIN_SKILLS_DIR, undefined);
    assert.equal(devEnv.CARMEN_BUILTIN_SKILLS_REPO_URL, DEFAULT_PUBLIC_BUILTIN_SKILLS_REPO_URL);
    assert.equal(devEnv.CARMEN_BUILTIN_SKILLS_REPO_BRANCH, DEFAULT_PUBLIC_BUILTIN_SKILLS_REPO_BRANCH);
    assert.equal(devEnv.CARMEN_BUILTIN_SKILLS_GIT_TOKEN, undefined);

    const emptyPkgCfg = buildDesktopConfig({
      userDataDir: path.join(tmpRoot, 'ud-empty-pkg'),
      appRootDir: tmpRoot,
      isPackaged: true,
      resourcesPath: emptyResourcesDir,
      port: 34569,
      pgPort: 54569,
    });
    const emptyPkgEnv = buildDesktopBackendEnv(emptyPkgCfg, 'postgresql://u:p@127.0.0.1:5432/carmen', {});
    assert.equal(emptyPkgEnv.CARMEN_BUILTIN_SKILLS_DIR, undefined);
    assert.equal(emptyPkgEnv.CARMEN_BUILTIN_SKILLS_REPO_URL, DEFAULT_PUBLIC_BUILTIN_SKILLS_REPO_URL);
    assert.equal(emptyPkgEnv.CARMEN_BUILTIN_SKILLS_REPO_BRANCH, 'main');
    assert.equal(emptyPkgEnv.CARMEN_BUILTIN_SKILLS_GIT_TOKEN, undefined);

    const customRepoUrl = 'https://github.com/example-org/custom-skills.git';
    const customEnv = buildDesktopBackendEnv(emptyPkgCfg, 'postgresql://u:p@127.0.0.1:5432/carmen', {
      CARMEN_BUILTIN_SKILLS_REPO_URL: customRepoUrl,
      CARMEN_BUILTIN_SKILLS_REPO_BRANCH: 'release',
    });
    assert.equal(customEnv.CARMEN_BUILTIN_SKILLS_REPO_URL, customRepoUrl);
    assert.equal(customEnv.CARMEN_BUILTIN_SKILLS_REPO_BRANCH, 'release');
  });

  it('prefers server.cjs over server.ts automatically and passes ELECTRON_RUN_AS_NODE=1 to the child process', async () => {
    const appDirWithTsOnly = path.join(tmpRoot, 'app-ts-only');
    fs.mkdirSync(appDirWithTsOnly, { recursive: true });
    assert.equal(resolveDefaultServerEntry(appDirWithTsOnly), path.join(appDirWithTsOnly, 'server.ts'));

    const appDirWithCjs = path.join(tmpRoot, 'app-with-cjs');
    fs.mkdirSync(appDirWithCjs, { recursive: true });
    fs.writeFileSync(path.join(appDirWithCjs, 'server.ts'), '// dev fallback\n');
    const cjsEntry = path.join(appDirWithCjs, 'server.cjs');
    fs.writeFileSync(
      cjsEntry,
      `const http = require('http');
const port = Number(process.env.PORT);
const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE || null,
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => process.exit(0)));
`
    );
    assert.equal(resolveDefaultServerEntry(appDirWithCjs), cjsEntry);

    const port = await pickFreeLoopbackPort();
    const cfg = buildDesktopConfig({
      userDataDir: path.join(tmpRoot, 'ud-cjs'),
      appRootDir: appDirWithCjs,
      port,
      pgPort: await pickFreeLoopbackPort(),
    });
    const manager = new DesktopLifecycleManager(
      cfg,
      {
        start: async () => ({
          mode: 'external' as const,
          databaseUrl: 'postgresql://u:p@127.0.0.1:5432/carmen',
          port: null,
          pgDataDir: cfg.pgDataDir,
          startedByUs: false,
        }),
        stop: async () => true,
      },
      {
        startupTimeoutMs: 10_000,
        baseEnv: {},
      }
    );

    try {
      const started = await manager.start();
      const body = await new Promise<string>((resolve, reject) => {
        http.get(`${started.appUrl}/api/health`, (r) => {
          let data = '';
          r.on('data', (chunk) => { data += String(chunk); });
          r.on('end', () => resolve(data));
        }).on('error', reject);
      });
      const parsed = JSON.parse(body) as { ok: boolean; electronRunAsNode: string | null };
      assert.equal(parsed.ok, true);
      assert.equal(parsed.electronRunAsNode, '1');
    } finally {
      await manager.stop();
    }
  });

  it('resolveDesktopChromiumPath respects override, detects OS browser candidates, and omits CHROMIUM_PATH safely when absent', () => {
    const customChrome = '/custom/bin/my-chromium';
    assert.equal(
      resolveDesktopChromiumPath({ CHROMIUM_PATH: customChrome }, { platform: 'linux', existsSyncFn: () => false }),
      customChrome
    );

    const winCandidates = getOsChromiumCandidates('win32', {
      'ProgramFiles(x86)': 'C:\\PF86',
      ProgramFiles: 'C:\\PF',
      LOCALAPPDATA: 'C:\\Users\\Demo\\AppData\\Local',
    });
    assert.ok(winCandidates.some((c) => c.endsWith('msedge.exe')));
    assert.ok(winCandidates.some((c) => c.endsWith('chrome.exe')));
    assert.equal(
      resolveDesktopChromiumPath(
        { 'ProgramFiles(x86)': 'C:\\PF86', ProgramFiles: 'C:\\PF' },
        { platform: 'win32', existsSyncFn: (p) => p === 'C:\\PF\\Google\\Chrome\\Application\\chrome.exe' }
      ),
      'C:\\PF\\Google\\Chrome\\Application\\chrome.exe'
    );

    const macEdge = '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
    assert.equal(
      resolveDesktopChromiumPath({}, { platform: 'darwin', existsSyncFn: (p) => p === macEdge }),
      macEdge
    );

    assert.equal(
      resolveDesktopChromiumPath({}, { platform: 'linux', existsSyncFn: (p) => p === '/usr/bin/google-chrome' }),
      '/usr/bin/google-chrome'
    );

    assert.equal(
      resolveDesktopChromiumPath({}, { platform: 'linux', existsSyncFn: () => false }),
      null
    );

    const cfg = buildDesktopConfig({
      userDataDir: path.join(tmpRoot, 'ud-chrome'),
      appRootDir: tmpRoot,
      port: 34570,
      pgPort: 54570,
    });
    const envWithExplicit = buildDesktopBackendEnv(cfg, 'postgresql://u:p@127.0.0.1:5432/carmen', {
      CHROMIUM_PATH: customChrome,
    });
    assert.equal(envWithExplicit.CHROMIUM_PATH, customChrome);
    const envWithBlank = buildDesktopBackendEnv(cfg, 'postgresql://u:p@127.0.0.1:5432/carmen', {
      CHROMIUM_PATH: '   ',
    });
    const expectedDetected = resolveDesktopChromiumPath({});
    if (expectedDetected) {
      assert.equal(envWithBlank.CHROMIUM_PATH, expectedDetected);
    } else {
      assert.equal(envWithBlank.CHROMIUM_PATH, undefined);
    }
  });

  it('prepends bundled-node directory to PATH when present and emits CARMEN_DESKTOP_AUTH_TOKEN (P0-2, P0-3)', () => {
    const fakeResources = path.join(tmpRoot, 'res-node');
    const fakeBundledBin =
      process.platform === 'win32'
        ? path.join(fakeResources, 'bundled-node')
        : path.join(fakeResources, 'bundled-node', 'bin');
    fs.mkdirSync(fakeBundledBin, { recursive: true });
    const fakeNodeBin = path.join(fakeBundledBin, process.platform === 'win32' ? 'node.exe' : 'node');
    fs.writeFileSync(fakeNodeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

    const cfg = buildDesktopConfig({
      userDataDir: path.join(tmpRoot, 'ud-node'),
      appRootDir: tmpRoot,
      isPackaged: true,
      resourcesPath: fakeResources,
      port: 34571,
      pgPort: 54571,
    });
    const env = buildDesktopBackendEnv(cfg, 'postgresql://u:p@127.0.0.1:5432/carmen', {
      PATH: '/usr/bin:/bin',
    });
    assert.ok(env.CARMEN_DESKTOP_AUTH_TOKEN && env.CARMEN_DESKTOP_AUTH_TOKEN.length >= 24);
    assert.equal(env.CARMEN_DESKTOP_MODE, '1');
    const pathSep = process.platform === 'win32' ? ';' : ':';
    const parts = (env.PATH || '').split(pathSep);
    assert.equal(parts[0], fakeBundledBin);
  });
});
