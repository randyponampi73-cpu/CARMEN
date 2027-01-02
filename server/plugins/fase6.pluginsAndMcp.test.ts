import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import JSZip from 'jszip';
import { setupPostgresTestEnv } from '../testing/postgresTestEnv';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-fase6-test-'));
const pgEnv = await setupPostgresTestEnv('fase6');
process.env.CARMEN_DATA_DIR = tempDir;
process.env.ENCRYPTION_SECRET = crypto.randomBytes(32).toString('hex');

const { asyncDb, closeDatabaseAsync, initDatabaseAsync } = await import('../db');
await initDatabaseAsync();

const { parseMcpJsonConfig, parseUnifiedPluginFromFiles } = await import('./parser');
const { loadPluginFilesFromFolder, loadPluginFilesFromGitUrl, loadPluginFilesFromZip } = await import('./loaders');
const {
  approvePluginPermissionsAsync,
  deletePluginAsync,
  getActivePluginComponentsForProjectAsync,
  installPluginPackageAsync,
  listInstalledPluginsAsync,
  revokePluginPermissionsAsync,
} = await import('./manager');
const { registerPluginRoutes } = await import('./routes');
const { loadProjectHooksAsync } = await import('../agent/hooksEngine');
const { dispatchSlashCommandAsync, loadProjectSlashCommandsAsync } = await import('../agent/slashCommands');
const {
  approveProjectMcpServerAsync,
  importProjectMcpJsonAsync,
  listProjectMcpServersAsync,
  revokeProjectMcpServerAsync,
  upsertProjectMcpServerAsync,
} = await import('../mcp/manager');
const { clearPendingOAuthFlowsForTest, exchangeMcpOAuthCodeAsync, startMcpOAuthFlowAsync } = await import('../mcp/oauth');
const { registerMcpRoutes } = await import('../mcp/routes');
const { asyncHandler } = await import('../middleware/httpHelpers');

async function seedUserAndProject(label: string) {
  const userId = `u_${crypto.randomBytes(6).toString('hex')}`;
  const projectId = `p_${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();

  await asyncDb.run(
    `INSERT INTO users (id, email, name, password_hash, locale, theme, created_at)
     VALUES (?, ?, 'Fase6 Tester', 'hash', 'id', 'dark', ?)`,
    userId,
    `${userId}@example.com`,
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

test('Fase 6: parser handles CARMEN, Claude Code, and Codex plugin formats with honest incompatibilities', () => {
  const claudePkg = parseUnifiedPluginFromFiles(
    {
      '.claude-plugin/plugin.json': JSON.stringify({
        name: 'claude-helper',
        version: '2.1.0',
        description: 'Sample Claude Code plugin',
        lspServers: { ts: { command: 'typescript-language-server' } },
      }),
      'skills/lint/SKILL.md': '---\nname: Lint Helper\ndescription: Helps lint code\n---\nAlways run lint checks.',
      'agents/reviewer.md': '---\nname: reviewer\ndescription: Reviews diffs\nrole: Code Reviewer\n---\nReview carefully.',
      'commands/audit.md': '---\ndescription: Run audit\nmode: discuss\n---\nAudit $ARGUMENTS.',
      'hooks/hooks.json': JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: 'write_file', hooks: [{ type: 'command', command: 'echo pre-check' }] },
          ],
          Stop: [{ hooks: [{ type: 'command', command: 'echo done' }] }],
        },
      }),
      '.mcp.json': JSON.stringify({
        mcpServers: {
          docs: { type: 'http', url: 'https://mcp.example.com/v1' },
          localBad: { command: '${CLAUDE_PLUGIN_ROOT}/bin/server' },
        },
      }),
    },
    { sourceType: 'zip', sourceRef: 'claude.zip' }
  );

  assert.equal(claudePkg.sourceFormat, 'claude-code');
  assert.equal(claudePkg.components.skills.length, 1);
  assert.equal(claudePkg.components.subagents.length, 1);
  assert.equal(claudePkg.components.commands.length, 1);
  assert.ok(claudePkg.components.hooks.length >= 2);
  assert.ok(claudePkg.components.hooks.some((h) => h.event === 'before_tool'));
  assert.ok(claudePkg.components.hooks.some((h) => h.event === 'on_finish'));
  assert.equal(claudePkg.components.mcpServers.length, 1);
  assert.ok(claudePkg.incompatibilities.some((i) => i.item === 'lspServers'));
  assert.ok(claudePkg.incompatibilities.some((i) => i.item === 'localBad'));
  assert.ok(claudePkg.requestedPermissions.includes('commands:register'));
  assert.ok(claudePkg.requestedPermissions.includes('hooks:run'));
  assert.ok(claudePkg.requestedPermissions.includes('mcp:http'));

  const codexPkg = parseUnifiedPluginFromFiles(
    {
      '.codex-plugin/plugin.json': JSON.stringify({
        name: 'codex-kit',
        version: '0.5.0',
        description: 'Codex compatible plugin',
      }),
      'skills/refactor/SKILL.md': '---\nname: Refactor\ndescription: Clean refactors\n---\nKeep changes minimal.',
      'mcp.json': JSON.stringify({
        servers: {
          api: { url: 'https://codex-mcp.example.com/mcp' },
        },
      }),
    },
    { sourceType: 'folder', sourceRef: '/tmp/codex-kit' }
  );
  assert.equal(codexPkg.sourceFormat, 'codex');
  assert.equal(codexPkg.components.skills.length, 1);
  assert.equal(codexPkg.components.mcpServers.length, 1);

  const carmenPkg = parseUnifiedPluginFromFiles(
    {
      'carmen.plugin.json': JSON.stringify({
        name: 'carmen-native',
        version: '1.0.0',
        description: 'Native CARMEN plugin',
      }),
      'commands/hello.md': '---\ndescription: Say hello\n---\nSay hi to $ARGUMENTS.',
    },
    { sourceType: 'zip', sourceRef: 'native.zip' }
  );
  assert.equal(carmenPkg.sourceFormat, 'carmen');
  assert.equal(carmenPkg.components.commands.length, 1);
});

test('Fase 6: ZIP, folder, and Git loaders enforce path traversal, sensitive dir, admin-only, and SSRF guards', async () => {
  // Valid ZIP
  const goodZip = new JSZip();
  goodZip.file('demo/carmen.plugin.json', JSON.stringify({ name: 'demo-zip', version: '1.0.0' }));
  goodZip.file('demo/commands/ping.md', '---\ndescription: Ping\n---\nPong!');
  const goodBuf = await goodZip.generateAsync({ type: 'nodebuffer' });
  const loadedZip = await loadPluginFilesFromZip(goodBuf);
  assert.ok(loadedZip['demo/carmen.plugin.json']);

  // Malicious ZIP with genuine traversal entry in local + central headers (bypassing JSZip write normalization)
  const badZip = new JSZip();
  badZip.file('xx/escape.txt', 'nope');
  const rawBadBuf = await badZip.generateAsync({ type: 'nodebuffer' });
  const badBuf = Buffer.from(rawBadBuf.toString('latin1').replaceAll('xx/escape.txt', '../escape.txt'), 'latin1');
  await assert.rejects(() => loadPluginFilesFromZip(badBuf));

  // Folder loader: valid temp folder
  const validFolder = path.join(tempDir, 'sample-plugin');
  fs.mkdirSync(validFolder, { recursive: true });
  fs.writeFileSync(path.join(validFolder, 'carmen.plugin.json'), JSON.stringify({ name: 'folder-ok', version: '1.0.0' }));
  const loadedFolder = loadPluginFilesFromFolder(validFolder, { isAdmin: false });
  assert.ok(loadedFolder['carmen.plugin.json']);

  // Folder loader: reject sensitive directory
  assert.throws(() => loadPluginFilesFromFolder('/etc', { isAdmin: true }));

  // Folder loader: reject non-admin access to CARMEN_BUILTIN_SKILLS_DIR
  const fakePrivate = path.join(tempDir, 'CARMEN-skills');
  fs.mkdirSync(fakePrivate, { recursive: true });
  fs.writeFileSync(path.join(fakePrivate, 'secret.md'), 'top secret');
  const prevBuiltinDir = process.env.CARMEN_BUILTIN_SKILLS_DIR;
  process.env.CARMEN_BUILTIN_SKILLS_DIR = fakePrivate;
  try {
    assert.throws(() => loadPluginFilesFromFolder(fakePrivate, { isAdmin: false }));
  } finally {
    if (prevBuiltinDir === undefined) delete process.env.CARMEN_BUILTIN_SKILLS_DIR;
    else process.env.CARMEN_BUILTIN_SKILLS_DIR = prevBuiltinDir;
  }

  // Git loader: reject file://, option injection, and private IP SSRF
  await assert.rejects(() => loadPluginFilesFromGitUrl('file:///etc/passwd'));
  await assert.rejects(() => loadPluginFilesFromGitUrl('--upload-pack=/bin/sh'));
  await assert.rejects(() => loadPluginFilesFromGitUrl('https://127.0.0.1/repo.git'));
  await assert.rejects(() => loadPluginFilesFromGitUrl('https://169.254.169.254/latest/meta-data/'));
});

test('Fase 6: plugin install -> unapproved -> approve with encrypted secrets -> runtime injection -> revoke -> delete', async () => {
  const { userId, projectId } = await seedUserAndProject('Plugin Lifecycle');
  const pkg = parseUnifiedPluginFromFiles(
    {
      '.claude-plugin/plugin.json': JSON.stringify({
        name: 'ops-toolkit',
        version: '1.2.3',
        description: 'Ops plugin',
      }),
      'commands/ops-check.md': '---\ndescription: Ops check command\nmode: discuss\n---\nRun ops check for $ARGUMENTS.',
      'hooks/hooks.json': JSON.stringify([
        { id: 'h_block_env', event: 'before_tool', action: 'block', matcher: { pathPattern: '.env.secret' }, message: 'Blocked by plugin' },
      ]),
      'agents/auditor.md': '---\nname: ops-auditor\ndescription: Audits ops\nrole: Ops Auditor\n---\nAudit strictly.',
    },
    { sourceType: 'zip', sourceRef: 'ops-toolkit.zip' }
  );

  // Install MUST start disabled and unapproved
  const installed = await installPluginPackageAsync(userId, pkg, projectId);
  assert.equal(installed.approved, false);
  assert.equal(installed.enabled, false);
  assert.deepEqual(installed.approvedPermissions, []);

  const beforeActive = await getActivePluginComponentsForProjectAsync(userId, projectId);
  assert.equal(beforeActive.commands.length, 0);
  assert.equal(beforeActive.hooks.length, 0);

  // Approve with AES-256-GCM secret
  const secretValue = 'plg_super_secret_token_987654';
  const approved = await approvePluginPermissionsAsync(
    userId,
    installed.id,
    ['commands:register', 'hooks:run', 'subagents:delegate'],
    { OPS_API_KEY: secretValue }
  );
  assert.ok(approved);
  assert.equal(approved.approved, true);
  assert.equal(approved.enabled, true);
  assert.deepEqual(approved.secretKeys, ['OPS_API_KEY']);
  assert.ok(!JSON.stringify(approved).includes(secretValue));

  // Verify DB stores ciphertext, never plaintext
  const rawRow = await asyncDb.get<{ encrypted_secrets: string }>(
    'SELECT encrypted_secrets FROM installed_plugins WHERE id = ?',
    installed.id
  );
  assert.ok(rawRow?.encrypted_secrets);
  assert.ok(!rawRow.encrypted_secrets.includes(secretValue));

  // Runtime injection for commands & hooks
  const cmdList = await loadProjectSlashCommandsAsync(projectId, [], false, userId);
  assert.ok(cmdList.commands.some((c) => c.name === 'ops-check' && c.source === 'plugin'));

  const dispatched = await dispatchSlashCommandAsync({
    projectId,
    userId,
    rawPrompt: '/ops-check staging',
    locale: 'en',
  });
  assert.equal(dispatched.kind, 'rewrite');
  if (dispatched.kind === 'rewrite') {
    assert.match(dispatched.prompt, /Run ops check for staging/);
  }

  const hooks = await loadProjectHooksAsync(projectId, userId);
  assert.ok(hooks.some((h) => h.id === 'ops-toolkit:h_block_env'));

  // Revoke stops injection immediately
  const revoked = await revokePluginPermissionsAsync(userId, installed.id);
  assert.ok(revoked);
  assert.equal(revoked.approved, false);
  assert.equal(revoked.enabled, false);
  const afterRevoke = await getActivePluginComponentsForProjectAsync(userId, projectId);
  assert.equal(afterRevoke.commands.length, 0);
  assert.equal(afterRevoke.hooks.length, 0);

  // Delete removes record
  const deleted = await deletePluginAsync(userId, installed.id);
  assert.equal(deleted, true);
  const remaining = await listInstalledPluginsAsync(userId);
  assert.equal(remaining.length, 0);
});

test('Fase 6: .mcp.json import, OAuth 2.0 PKCE encrypted storage, SSRF block, replay block, and revoke', async () => {
  clearPendingOAuthFlowsForTest();
  const { userId, projectId } = await seedUserAndProject('MCP OAuth Project');

  // Parse directly
  const parsedDirect = parseMcpJsonConfig(
    JSON.stringify({
      mcpServers: {
        docs: { url: 'https://docs-mcp.example.com/mcp', headers: { 'X-Custom': 'yes' } },
        privateBad: { url: 'https://127.0.0.1:9999/mcp' },
        rootBad: { command: '${CLAUDE_PLUGIN_ROOT}/server' },
      },
    })
  );
  assert.equal(parsedDirect.servers.length, 1);
  assert.equal(parsedDirect.incompatibilities.length, 2);

  // Import into DB (always unapproved)
  const imported = await importProjectMcpJsonAsync(
    projectId,
    JSON.stringify({
      mcpServers: {
        'github-docs': { url: 'https://mcp.example.com/github' },
        'bad-local': { url: 'https://10.0.0.1/mcp' },
      },
    })
  );
  assert.equal(imported.imported.length, 1);
  assert.equal(imported.imported[0].approved, false);
  assert.ok(imported.incompatibilities.some((i) => i.item === 'bad-local'));

  // OAuth rejects SSRF private IP URL
  const ssrfStart = await startMcpOAuthFlowAsync({
    userId,
    projectId,
    serverName: 'github-docs',
    authorizationUrl: 'https://127.0.0.1/authorize',
    tokenUrl: 'https://oauth.example.com/token',
    clientId: 'cli_123',
    redirectUri: 'https://app.example.com/api/mcp/oauth/callback',
  });
  assert.equal(ssrfStart.ok, false);

  // OAuth start with PKCE S256
  const startRes = await startMcpOAuthFlowAsync({
    userId,
    projectId,
    serverName: 'github-docs',
    authorizationUrl: 'https://oauth.example.com/authorize',
    tokenUrl: 'https://oauth.example.com/token',
    clientId: 'cli_123',
    scope: 'read:docs',
    redirectUri: 'https://app.example.com/api/mcp/oauth/callback',
  });
  assert.equal(startRes.ok, true);
  if (!startRes.ok) return;
  assert.equal(startRes.codeChallengeMethod, 'S256');
  assert.match(startRes.authorizationUrl, /code_challenge_method=S256/);

  const rawAccessToken = 'oauth_tok_very_secret_abc123';
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({ access_token: rawAccessToken, token_type: 'Bearer', expires_in: 3600, scope: 'read:docs' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );

  // Exchange succeeds and never returns raw token
  const exRes = await exchangeMcpOAuthCodeAsync({
    userId,
    projectId,
    serverName: 'github-docs',
    state: startRes.state,
    code: 'auth_code_xyz',
    fetchImpl: mockFetch,
  });
  assert.equal(exRes.ok, true);
  if (!exRes.ok) return;
  assert.equal(exRes.server.authType, 'oauth');
  assert.equal(exRes.server.oauthConnected, true);
  assert.ok(exRes.server.headerKeys.includes('Authorization'));
  assert.ok(!JSON.stringify(exRes).includes(rawAccessToken));

  // Verify DB ciphertext
  const dbRow = await asyncDb.get<{ encrypted_secrets: string }>(
    'SELECT encrypted_secrets FROM project_mcp_servers WHERE project_id = ? AND name = ?',
    projectId,
    'github-docs'
  );
  assert.ok(dbRow?.encrypted_secrets);
  assert.ok(!dbRow.encrypted_secrets.includes(rawAccessToken));

  // Replay with same state MUST fail
  const replay = await exchangeMcpOAuthCodeAsync({
    userId,
    projectId,
    serverName: 'github-docs',
    state: startRes.state,
    code: 'auth_code_xyz',
    fetchImpl: mockFetch,
  });
  assert.equal(replay.ok, false);

  // Approve then revoke
  const appRes = await approveProjectMcpServerAsync(projectId, 'github-docs');
  assert.equal(appRes.ok, true);
  const revRes = await revokeProjectMcpServerAsync(projectId, 'github-docs');
  assert.equal(revRes.ok, true);
  if (revRes.ok) {
    assert.equal(revRes.server.approved, false);
    assert.deepEqual(revRes.server.approvedTools, []);
  }

  // Upsert stdio still works alongside
  const stdioRes = await upsertProjectMcpServerAsync(projectId, {
    name: 'local-node-mcp',
    transport: 'stdio',
    command: 'node',
    args: ['mcp-server.js'],
  });
  assert.equal(stdioRes.ok, true);
  const listAll = await listProjectMcpServersAsync(projectId);
  assert.equal(listAll.length, 2);
});

test('Fase 6: HTTP routes /api/plugins/* and /api/projects/:id/mcp/* + OAuth callback XSS guard', async () => {
  const { userId, projectId } = await seedUserAndProject('HTTP Routes Project');
  const app = express();
  app.use(express.json());
  const fakeAuth = {
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      (req as express.Request & { user?: unknown }).user = { id: userId, email: 't@example.com', role: 'user' };
      next();
    },
    requireProjectOwner: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
  };

  registerPluginRoutes(app, { auth: fakeAuth as never });
  registerMcpRoutes(app, {
    requireAuth: fakeAuth.requireAuth,
    requireProjectOwner: fakeAuth.requireProjectOwner,
    asyncHandler,
  });

  const server = app.listen(0);
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  try {
    // Preview JSON plugin
    const prevResp = await fetch(`${baseUrl}/api/plugins/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sourceType: 'json',
        mcpJson: JSON.stringify({ mcpServers: { docs: { url: 'https://docs.example.com/mcp' } } }),
      }),
    });
    assert.equal(prevResp.status, 200);
    const prevBody = (await prevResp.json()) as { preview: { componentCounts: { mcpServers: number } } };
    assert.equal(prevBody.preview.componentCounts.mcpServers, 1);

    // Import MCP JSON route
    const impResp = await fetch(`${baseUrl}/api/projects/${projectId}/mcp/import-json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ json: JSON.stringify({ mcpServers: { demo: { url: 'https://demo.example.com/mcp' } } }) }),
    });
    assert.equal(impResp.status, 200);
    const impBody = (await impResp.json()) as { imported: Array<{ name: string; approved: boolean }> };
    assert.equal(impBody.imported[0].name, 'demo');
    assert.equal(impBody.imported[0].approved, false);

    // Approve & revoke MCP routes
    const appResp = await fetch(`${baseUrl}/api/projects/${projectId}/mcp/demo/approve`, { method: 'POST' });
    assert.equal(appResp.status, 200);
    const revResp = await fetch(`${baseUrl}/api/projects/${projectId}/mcp/demo/revoke`, { method: 'POST' });
    assert.equal(revResp.status, 200);
    const revBody = (await revResp.json()) as { server: { approved: boolean } };
    assert.equal(revBody.server.approved, false);

    // OAuth callback escapes XSS and posts strictly to window.location.origin
    const cbResp = await fetch(`${baseUrl}/api/mcp/oauth/callback?code=%3Cscript%3Ealert(1)%3C/script%3E&state=abc`);
    assert.equal(cbResp.status, 200);
    const html = await cbResp.text();
    assert.ok(!html.includes('<script>alert(1)</script>'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(html.includes('window.location.origin'));
    assert.ok(!html.includes("postMessage(*") && !html.includes("'*'"));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('P1-12: normalizes Git monorepo subpath and rejects traversal sequences', async () => {
  const { normalizeGitSubpath, parseGitMonorepoUrl } = await import('./loaders');
  assert.equal(normalizeGitSubpath('src/filesystem/'), 'src/filesystem');
  assert.equal(normalizeGitSubpath('  packages/plugin-a  '), 'packages/plugin-a');
  assert.equal(normalizeGitSubpath(''), undefined);
  assert.throws(() => normalizeGitSubpath('./packages/plugin-a'), /tidak valid|traversal/i);
  assert.throws(() => normalizeGitSubpath('../secret'), /tidak valid|traversal/i);

  const parsed = parseGitMonorepoUrl('https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem');
  assert.equal(parsed.repoUrl, 'https://github.com/modelcontextprotocol/servers.git');
  assert.equal(parsed.branch, 'main');
  assert.equal(parsed.subpath, 'src/filesystem');
});

test.after(async () => {
  await closeDatabaseAsync();
  await pgEnv.drop();
  fs.rmSync(tempDir, { recursive: true, force: true });
});
