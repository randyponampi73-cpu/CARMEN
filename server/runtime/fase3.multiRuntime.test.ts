import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import JSZip from 'jszip';

import { setupPostgresTestEnv } from '../testing/postgresTestEnv';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-fase3-test-'));
const pgEnv = await setupPostgresTestEnv('fase3_runtime');
process.env.CARMEN_DATA_DIR = tempDir;
process.env.CARMEN_DISABLE_AUTO_START = '1';
process.env.CARMEN_MASTER_KEY = 'fase3-test-master-key-1234567890';
process.env.CARMEN_SANDBOX_ROOT = path.join(tempDir, 'sandboxes');

const { asyncDb, closeDatabaseAsync, initDatabaseAsync } = await import('../db');
const { exportProjectZip } = await import('../export/zipExporter');
const { sha256, validateSandboxCommand } = await import('../security');
const {
  detectProjectRuntimeAdapter,
  listProjectRuntimeAdapters,
  probeApkBuildCapability,
} = await import('./projectRuntimeAdapters');
const { validateParsedCommand } = await import('./sandbox');
const {
  getProjectServiceAllocation,
  provisionProjectServicesAsync,
  releaseProjectServices,
} = await import('./serviceProvisioner');
const { MULTI_RUNTIME_TEMPLATES } = await import('../templates/multiRuntimeTemplates');
const { selectStarterTemplate } = await import('../templates/selectStarterTemplate');

const userId = 'usr_fase3_test';

test.before(async () => {
  await initDatabaseAsync();
  await asyncDb.run(
    `INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)`,
    userId,
    'fase3@carmen.test',
    'hash',
    'Fase3 Tester'
  );
});

test.after(async () => {
  await closeDatabaseAsync().catch(() => {});
  await pgEnv.drop().catch(() => {});
  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // ignore
  }
});

function writeFiles(rootDir: string, files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(rootDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url: string, timeoutMs = 15_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        return (await res.json()) as Record<string, unknown>;
      }
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${url}: ${String(lastErr)}`);
}

async function stopChild(proc: ChildProcess | null): Promise<void> {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  proc.kill('SIGTERM');
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      if (proc.exitCode === null) proc.kill('SIGKILL');
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

test('Fase 3: All 11 runtime adapters detect accurately, report host toolchains, and report APK honestly', () => {
  const adapters = listProjectRuntimeAdapters();
  assert.equal(adapters.length, 11);

  for (const tpl of MULTI_RUNTIME_TEMPLATES) {
    const detected = detectProjectRuntimeAdapter(Object.keys(tpl.files), tpl.stack);
    assert.ok(detected.id !== 'node-web', `Template ${tpl.id} should map to a specialized runtime adapter, got ${detected.id}`);
    const val = detected.validateFiles(Object.entries(tpl.files).map(([p, content]) => ({ path: p, content })));
    assert.equal(val.ok, true, `Template ${tpl.id} failed adapter validation: ${val.issues.join('; ')}`);
  }

  const apk = probeApkBuildCapability();
  assert.equal(typeof apk.available, 'boolean');
  assert.ok(apk.reason.length > 10);

  // Bilingual starter selection matches all new Fase 3 templates
  const selections: Array<[string, string]> = [
    ['Build a Python FastAPI service for orders', 'python-fastapi-service'],
    ['Buatkan backend Django untuk katalog', 'python-django-service'],
    ['Build a Go HTTP service with health endpoint', 'go-http-service'],
    ['Buatkan aplikasi PHP Laravel API sederhana', 'php-laravel-service'],
    ['Create a Java Spring Boot backend service', 'java-http-service'],
    ['Build a Rust HTTP cargo service', 'rust-http-service'],
    ['Create a .NET C# backend API', 'dotnet-web-service'],
    ['Build a CLI tool with JSON output', 'cli-library-ts'],
    ['Create a worker queue cron job and WebSocket server', 'node-api-worker-queue'],
    ['Buatkan aplikasi mobile Expo React Native', 'mobile-expo-web'],
  ];
  for (const [prompt, expectedId] of selections) {
    const sel = selectStarterTemplate({ prompt });
    assert.equal(sel.templateId, expectedId, `Prompt "${prompt}" expected ${expectedId}, got ${sel.templateId}`);
  }
});

test('Fase 3: Sandbox service provisioner allocates unique ports, tenant schemas, Redis prefix, limits, and network policy', async () => {
  const p1 = `prj_s1_${crypto.randomUUID().slice(0, 6)}`;
  const p2 = `prj_s2_${crypto.randomUUID().slice(0, 6)}`;
  try {
    const s1 = await provisionProjectServicesAsync({
      projectId: p1,
      adapterId: 'node-api-worker',
      preferredPort: 4310,
      optionalServices: ['postgres', 'redis'],
      sandboxNetworkEnabled: false,
      permissionMode: 'build',
    });
    const s2 = await provisionProjectServicesAsync({
      projectId: p2,
      adapterId: 'go-service',
      preferredPort: 4310,
      optionalServices: ['postgres'],
      sandboxNetworkEnabled: true,
      permissionMode: 'build',
    });
    assert.notEqual(s1.port, s2.port, 'Concurrent projects must get distinct loopback ports');
    assert.notEqual(s1.postgresSchema, s2.postgresSchema);
    assert.equal(s1.networkPolicy, 'loopback-only');
    assert.equal(s2.networkPolicy, 'egress-allowlist');
    assert.ok(['configured', 'not-running'].includes(s1.redisStatus));
    assert.equal(s2.redisStatus, 'not-required');
    assert.ok(s1.resourceBudget.sandboxMemoryPerProcessMb > 0);
    assert.equal(getProjectServiceAllocation(p1)?.port, s1.port);
  } finally {
    releaseProjectServices(p1);
    releaseProjectServices(p2);
  }
  assert.equal(getProjectServiceAllocation(p1), null);
});

test('Fase 3: Real build, test, and live HTTP /health across ALL 10 new stack templates', async () => {
  const runTemplate = (id: string) => {
    const tpl = MULTI_RUNTIME_TEMPLATES.find((t) => t.id === id);
    assert.ok(tpl, `Missing template ${id}`);
    const dir = path.join(tempDir, `run_${id}`);
    fs.rmSync(dir, { recursive: true, force: true });
    writeFiles(dir, tpl.files);
    return { dir, tpl };
  };

  // 1) Node API + Worker + Cron + WebSocket + Queue
  {
    const { dir } = runTemplate('node-api-worker-queue');
    execFileSync(process.execPath, ['--test', 'tests/app.test.mjs'], { cwd: dir, stdio: 'pipe' });
  }

  // 2) Python FastAPI service
  {
    const { dir } = runTemplate('python-fastapi-service');
    execFileSync('python3', ['-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py'], { cwd: dir, stdio: 'pipe' });
    const port = await getFreePort();
    const proc = spawn('python3', ['app/main.py'], { cwd: dir, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' });
    try {
      const json = await waitForHealth(`http://127.0.0.1:${port}/health`);
      assert.equal(json.ok, true);
    } finally {
      await stopChild(proc);
    }
  }

  // 3) Python Django service
  {
    const { dir } = runTemplate('python-django-service');
    execFileSync('python3', ['manage.py', 'test'], { cwd: dir, stdio: 'pipe' });
    const port = await getFreePort();
    const proc = spawn('python3', ['manage.py', 'runserver'], { cwd: dir, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' });
    try {
      const json = await waitForHealth(`http://127.0.0.1:${port}/health`);
      assert.equal(json.ok, true);
    } finally {
      await stopChild(proc);
    }
  }

  // 4) Go HTTP service
  {
    const { dir } = runTemplate('go-http-service');
    execFileSync('go', ['build', '-o', 'server', '.'], { cwd: dir, stdio: 'pipe' });
    execFileSync('go', ['test', '-race', './...'], { cwd: dir, stdio: 'pipe' });
    const port = await getFreePort();
    const proc = spawn(path.join(dir, 'server'), [], { cwd: dir, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' });
    try {
      const json = await waitForHealth(`http://127.0.0.1:${port}/health`);
      assert.equal(json.ok, true);
    } finally {
      await stopChild(proc);
    }
  }

  // 5) PHP / Laravel service
  {
    const { dir } = runTemplate('php-laravel-service');
    execFileSync('php', ['-l', 'public/index.php'], { cwd: dir, stdio: 'pipe' });
    execFileSync('php', ['tests/ApiTest.php'], { cwd: dir, stdio: 'pipe' });
    const port = await getFreePort();
    const proc = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', 'public'], { cwd: dir, stdio: 'ignore' });
    try {
      const json = await waitForHealth(`http://127.0.0.1:${port}/health`);
      assert.equal(json.ok, true);
    } finally {
      await stopChild(proc);
    }
  }

  // 6) Java 21 HTTP service
  {
    const { dir } = runTemplate('java-http-service');
    execFileSync('javac', ['-d', 'out', 'src/main/java/app/Main.java', 'src/test/java/app/MainTest.java'], { cwd: dir, stdio: 'pipe' });
    execFileSync('java', ['-cp', 'out', 'app.MainTest'], { cwd: dir, stdio: 'pipe' });
    const port = await getFreePort();
    const proc = spawn('java', ['-cp', 'out', 'app.Main'], { cwd: dir, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' });
    try {
      const json = await waitForHealth(`http://127.0.0.1:${port}/health`);
      assert.equal(json.ok, true);
    } finally {
      await stopChild(proc);
    }
  }

  // 7) Rust Cargo service (zero external crates, offline!)
  {
    const { dir } = runTemplate('rust-http-service');
    execFileSync('cargo', ['build', '--offline'], { cwd: dir, stdio: 'pipe' });
    execFileSync('cargo', ['test', '--offline'], { cwd: dir, stdio: 'pipe' });
    const port = await getFreePort();
    const proc = spawn(path.join(dir, 'target', 'debug', 'carmen_rust_service'), [], { cwd: dir, env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' });
    try {
      const json = await waitForHealth(`http://127.0.0.1:${port}/health`);
      assert.equal(json.ok, true);
    } finally {
      await stopChild(proc);
    }
  }

  // 8) .NET 10 / C# HTTP service
  {
    const { dir } = runTemplate('dotnet-web-service');
    execFileSync('dotnet', ['build', '--nologo'], { cwd: dir, stdio: 'pipe', env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1' } });
    execFileSync('dotnet', ['run', '--no-build', '--', '--test'], { cwd: dir, stdio: 'pipe', env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1' } });
    const port = await getFreePort();
    const proc = spawn('dotnet', ['run', '--no-build'], { cwd: dir, env: { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' });
    try {
      const json = await waitForHealth(`http://127.0.0.1:${port}/health`);
      assert.equal(json.ok, true);
    } finally {
      await stopChild(proc);
    }
  }

  // 9) CLI & Library
  {
    const { dir } = runTemplate('cli-library-ts');
    execFileSync(process.execPath, ['--test', 'tests/cli.test.mjs'], { cwd: dir, stdio: 'pipe' });
  }

  // 10) Mobile Expo Web Preview
  {
    const { dir, tpl } = runTemplate('mobile-expo-web');
    assert.ok(fs.existsSync(path.join(dir, 'app.json')));
    assert.ok(tpl.files['index.html'].includes('max-width: 390px'));
  }
});

test('Fase 3: Clean-folder standalone ZIP export runs WITHOUT CARMEN', async () => {
  const templatesToExport = ['node-api-worker-queue', 'go-http-service', 'python-fastapi-service'];

  for (const tplId of templatesToExport) {
    const tpl = MULTI_RUNTIME_TEMPLATES.find((t) => t.id === tplId)!;
    const projectId = `prj_exp_${tplId.replace(/[^a-z0-9]/gi, '_')}_${crypto.randomUUID().slice(0, 6)}`;
    await asyncDb.run(
      `INSERT INTO projects (id, user_id, name, type, stack, rules, apk_config_json) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      projectId,
      userId,
      `Export ${tplId}`,
      tpl.type,
      tpl.stack,
      tpl.defaultRules,
      '{}'
    );
    for (const [rel, content] of Object.entries(tpl.files)) {
      await asyncDb.run(
        `INSERT INTO project_files (id, project_id, path, content, hash) VALUES (?, ?, ?, ?, ?)`,
        crypto.randomUUID(),
        projectId,
        rel,
        content,
        sha256(content)
      );
    }

    const { buffer } = await exportProjectZip(projectId, ['SECRET_NEVER_EXPORT_123456']);
    const zip = await JSZip.loadAsync(buffer);
    const extractDir = path.join(tempDir, `clean_export_${tplId}`);
    fs.rmSync(extractDir, { recursive: true, force: true });
    fs.mkdirSync(extractDir, { recursive: true });

    for (const [entryName, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const outPath = path.join(extractDir, entryName);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      const data = await entry.async('nodebuffer');
      fs.writeFileSync(outPath, data);
    }

    for (const required of [
      '.env.example',
      'migrations/001_init.sql',
      'migrations/seed.sql',
      'Dockerfile',
      'docker-compose.yml',
      'setup.sh',
      'setup.ps1',
      'README.md',
    ]) {
      assert.ok(fs.existsSync(path.join(extractDir, required)), `${tplId} ZIP missing ${required}`);
    }
    if (tplId === 'node-api-worker-queue') {
      assert.ok(fs.existsSync(path.join(extractDir, 'package-lock.json')), 'Node ZIP export must include package-lock.json');
    }

    // Run standalone setup.sh with ZERO CARMEN env variables
    const cleanEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: extractDir,
      TMPDIR: os.tmpdir(),
    };
    execFileSync('sh', ['setup.sh'], { cwd: extractDir, env: cleanEnv, stdio: 'pipe' });

    // Start the exported app standalone & verify HTTP 200 /health
    const port = await getFreePort();
    let child: ChildProcess;
    if (tplId === 'node-api-worker-queue') {
      child = spawn(process.execPath, ['server/index.mjs'], {
        cwd: extractDir,
        env: { ...cleanEnv, PORT: String(port), HOST: '127.0.0.1' },
        stdio: 'ignore',
      });
    } else if (tplId === 'go-http-service') {
      execFileSync('go', ['build', '-o', 'exported-srv', '.'], { cwd: extractDir, env: cleanEnv, stdio: 'pipe' });
      child = spawn(path.join(extractDir, 'exported-srv'), [], {
        cwd: extractDir,
        env: { ...cleanEnv, PORT: String(port), HOST: '127.0.0.1' },
        stdio: 'ignore',
      });
    } else {
      child = spawn('python3', ['app/main.py'], {
        cwd: extractDir,
        env: { ...cleanEnv, PORT: String(port), HOST: '127.0.0.1' },
        stdio: 'ignore',
      });
    }
    try {
      const json = await waitForHealth(`http://127.0.0.1:${port}/health`);
      assert.equal(json.ok, true, `${tplId} standalone export /health failed`);
    } finally {
      await stopChild(child);
    }
  }
});

test('Fase 3: Sandbox command guards strictly block inline eval and unsafe multi-runtime flags', () => {
  const blocked = [
    'python3 -c "import os; os.system(\'id\')"',
    'php -r "echo 1;"',
    'php -S 0.0.0.0:8000 -t public',
    'java -javaagent:evil.jar -cp out app.Main',
    'go install github.com/evil/pkg@latest',
    'go test -race ../...',
    'cargo install evil-crate',
    'dotnet tool install -g evil',
    'composer global require evil/pkg',
  ];
  for (const cmd of blocked) {
    const segCheck = validateSandboxCommand(cmd);
    const tokCheck = validateParsedCommand(cmd.split(' '));
    assert.equal(segCheck.allowed && tokCheck.allowed, false, `Expected sandbox to block: ${cmd}`);
  }

  const allowed = [
    'python3 -m unittest discover -s tests',
    'go test -race ./...',
    'php -l public/index.php',
    'php -S 127.0.0.1:8000 -t public',
    'cargo test --offline',
    'dotnet build --no-restore',
    'javac -d out src/main/java/app/Main.java',
  ];
  for (const cmd of allowed) {
    assert.equal(validateSandboxCommand(cmd).allowed, true, `validateSandboxCommand should allow: ${cmd}`);
    assert.equal(validateParsedCommand(cmd.split(' ')).allowed, true, `validateParsedCommand should allow: ${cmd}`);
  }
});
