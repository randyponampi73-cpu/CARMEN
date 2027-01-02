import crypto from 'node:crypto';
import type { ProjectHookRule } from '../agent/hooksEngine';
import { ACTIVE_DB_DRIVER, asyncDb } from '../db';
import { dbBool, parseJsonColumn, toIsoTimestamp } from '../db/dialect';
import { decryptSecret, encryptSecret } from '../security';
import { loadPluginFilesFromFolder, loadPluginFilesFromGitUrl, loadPluginFilesFromZip } from './loaders';
import { parseMcpJsonConfig, parseUnifiedPluginFromFiles } from './parser';
import type {
  ParsedPluginPackage,
  PluginComponentsBundle,
  PluginIncompatibility,
  PluginPermission,
  PluginSourceFormat,
  PluginSourceType,
  PublicInstalledPluginRecord,
} from './types';

interface InstalledPluginRow {
  id: string;
  user_id: string;
  project_id: string | null;
  slug: string;
  name: string;
  version: string;
  description: string;
  source_format: string;
  source_type: string;
  source_ref: string;
  manifest_json: string;
  components_json: string;
  requested_permissions_json: string;
  approved_permissions_json: string;
  incompatibilities_json: string;
  encrypted_secrets: string | null;
  enabled: boolean | number;
  approved: boolean | number;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

let tableEnsured = false;

export async function ensurePluginsTableAsync(): Promise<void> {
  if (tableEnsured) return;
  const isPg = ACTIVE_DB_DRIVER === 'postgres';
  await asyncDb.exec(`
    CREATE TABLE IF NOT EXISTS installed_plugins (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
      slug TEXT NOT NULL,
      name TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '1.0.0',
      description TEXT NOT NULL DEFAULT '',
      source_format TEXT NOT NULL DEFAULT 'carmen',
      source_type TEXT NOT NULL DEFAULT 'zip',
      source_ref TEXT NOT NULL DEFAULT '',
      manifest_json TEXT NOT NULL DEFAULT '{}',
      components_json TEXT NOT NULL DEFAULT '{}',
      requested_permissions_json TEXT NOT NULL DEFAULT '[]',
      approved_permissions_json TEXT NOT NULL DEFAULT '[]',
      incompatibilities_json TEXT NOT NULL DEFAULT '[]',
      encrypted_secrets TEXT,
      enabled ${isPg ? 'BOOLEAN NOT NULL DEFAULT FALSE' : 'INTEGER NOT NULL DEFAULT 0'},
      approved ${isPg ? 'BOOLEAN NOT NULL DEFAULT FALSE' : 'INTEGER NOT NULL DEFAULT 0'},
      approved_at TEXT,
      created_at ${isPg ? 'TIMESTAMPTZ NOT NULL DEFAULT NOW()' : 'TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP'},
      updated_at ${isPg ? 'TIMESTAMPTZ NOT NULL DEFAULT NOW()' : 'TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP'},
      UNIQUE(user_id, slug)
    );
    CREATE INDEX IF NOT EXISTS idx_installed_plugins_user ON installed_plugins(user_id, enabled);
  `);
  tableEnsured = true;
}

function decryptSecrets(raw: string | null): Record<string, string> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(decryptSecret(raw)) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function toPublicPlugin(row: InstalledPluginRow): PublicInstalledPluginRecord {
  const components = parseJsonColumn<PluginComponentsBundle>(row.components_json, {
    skills: [],
    subagents: [],
    commands: [],
    hooks: [],
    mcpServers: [],
  });
  const secrets = decryptSecrets(row.encrypted_secrets);
  return {
    id: String(row.id),
    userId: String(row.user_id),
    projectId: row.project_id ? String(row.project_id) : null,
    slug: String(row.slug),
    name: String(row.name),
    version: String(row.version || '1.0.0'),
    description: String(row.description || ''),
    sourceFormat: (row.source_format as PluginSourceFormat) || 'carmen',
    sourceType: (row.source_type as PluginSourceType) || 'zip',
    sourceRef: String(row.source_ref || ''),
    componentCounts: {
      skills: components.skills?.length || 0,
      subagents: components.subagents?.length || 0,
      commands: components.commands?.length || 0,
      hooks: components.hooks?.length || 0,
      mcpServers: components.mcpServers?.length || 0,
    },
    components: {
      skills: (components.skills || []).map((s) => ({
        slug: s.slug,
        name: s.name,
        description: s.description,
        sourcePath: s.sourcePath,
      })),
      subagents: (components.subagents || []).map((a) => ({
        name: a.name,
        description: a.description,
        role: a.role,
        sourcePath: a.sourcePath,
      })),
      commands: (components.commands || []).map((c) => ({
        name: c.name,
        description: c.description,
        ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}),
        sourcePath: c.sourcePath,
      })),
      hooks: (components.hooks || []).map((h) => ({
        id: h.id,
        name: h.name,
        event: h.event,
        action: h.action,
        enabled: h.enabled,
      })),
      mcpServers: (components.mcpServers || []).map((m) => ({
        name: m.name,
        transport: m.transport,
        ...(m.url ? { url: m.url } : {}),
        ...(m.command ? { command: m.command } : {}),
      })),
    },
    requestedPermissions: parseJsonColumn<PluginPermission[]>(row.requested_permissions_json, []),
    approvedPermissions: parseJsonColumn<PluginPermission[]>(row.approved_permissions_json, []),
    incompatibilities: parseJsonColumn<PluginIncompatibility[]>(row.incompatibilities_json, []),
    secretKeys: Object.keys(secrets).sort(),
    enabled: Boolean(row.enabled),
    approved: Boolean(row.approved),
    approvedAt: row.approved_at ? toIsoTimestamp(row.approved_at) : null,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

export interface PluginSourceInput {
  sourceType: PluginSourceType;
  gitUrl?: string;
  gitSubpath?: string;
  gitBranch?: string;
  zipBase64?: string;
  folderPath?: string;
  mcpJson?: string;
  files?: Record<string, string>;
  isAdmin?: boolean;
}

export async function parsePluginFromSourceAsync(input: PluginSourceInput): Promise<ParsedPluginPackage> {
  if (input.sourceType === 'zip') {
    const raw = String(input.zipBase64 || '').replace(/^data:application\/[a-z0-9.+-]+;base64,/i, '').trim();
    if (!raw) throw new Error('Data ZIP plugin wajib diisi.');
    const buf = Buffer.from(raw, 'base64');
    const files = await loadPluginFilesFromZip(buf);
    return parseUnifiedPluginFromFiles(files, { sourceType: 'zip', sourceRef: 'upload.zip' });
  }
  if (input.sourceType === 'folder') {
    const folderPath = String(input.folderPath || '').trim();
    const files = loadPluginFilesFromFolder(folderPath, { isAdmin: input.isAdmin });
    return parseUnifiedPluginFromFiles(files, { sourceType: 'folder', sourceRef: folderPath });
  }
  if (input.sourceType === 'git') {
    const gitUrl = String(input.gitUrl || '').trim();
    const gitSubpath = typeof input.gitSubpath === 'string' && input.gitSubpath.trim() ? input.gitSubpath.trim() : undefined;
    const gitBranch = typeof input.gitBranch === 'string' && input.gitBranch.trim() ? input.gitBranch.trim() : undefined;
    const files = await loadPluginFilesFromGitUrl(gitUrl, { subpath: gitSubpath, branch: gitBranch });
    const sourceRef = gitSubpath ? `${gitUrl}#${gitSubpath}` : gitUrl;
    return parseUnifiedPluginFromFiles(files, { sourceType: 'git', sourceRef });
  }
  if (input.sourceType === 'json') {
    const rawJson = String(input.mcpJson || '').trim();
    const parsedMcp = parseMcpJsonConfig(rawJson);
    if (parsedMcp.servers.length === 0 && parsedMcp.incompatibilities.length === 0) {
      throw new Error('JSON MCP tidak berisi server yang valid.');
    }
    return parseUnifiedPluginFromFiles(
      { '.mcp.json': rawJson },
      { sourceType: 'json', sourceRef: '.mcp.json' }
    );
  }
  throw new Error('Tipe sumber plugin tidak didukung.');
}

export async function listInstalledPluginsAsync(userId: string): Promise<PublicInstalledPluginRecord[]> {
  await ensurePluginsTableAsync();
  const rows = await asyncDb.all<InstalledPluginRow>(
    'SELECT * FROM installed_plugins WHERE user_id = ? ORDER BY updated_at DESC',
    userId
  );
  return rows.map(toPublicPlugin);
}

/**
 * Installs (or updates) a plugin ALWAYS in unapproved & disabled state until
 * the user explicitly approves its requested permissions.
 */
export async function installPluginPackageAsync(
  userId: string,
  pkg: ParsedPluginPackage,
  projectId?: string | null
): Promise<PublicInstalledPluginRecord> {
  await ensurePluginsTableAsync();
  const now = new Date().toISOString();
  const existing = await asyncDb.get<InstalledPluginRow>(
    'SELECT * FROM installed_plugins WHERE user_id = ? AND slug = ?',
    userId,
    pkg.slug
  );
  const id = existing ? String(existing.id) : `plg_${crypto.randomUUID().slice(0, 12)}`;

  const falseVal = dbBool(ACTIVE_DB_DRIVER, false);
  if (existing) {
    await asyncDb.run(
      `UPDATE installed_plugins SET
         project_id = ?, name = ?, version = ?, description = ?,
         source_format = ?, source_type = ?, source_ref = ?,
         manifest_json = ?, components_json = ?,
         requested_permissions_json = ?, approved_permissions_json = '[]',
         incompatibilities_json = ?,
         enabled = ?, approved = ?, approved_at = NULL,
         updated_at = ?
       WHERE id = ? AND user_id = ?`,
      projectId ?? null,
      pkg.name,
      pkg.version,
      pkg.description,
      pkg.sourceFormat,
      pkg.sourceType,
      pkg.sourceRef,
      JSON.stringify(pkg.manifest),
      JSON.stringify(pkg.components),
      JSON.stringify(pkg.requestedPermissions),
      JSON.stringify(pkg.incompatibilities),
      falseVal,
      falseVal,
      now,
      id,
      userId
    );
  } else {
    await asyncDb.run(
      `INSERT INTO installed_plugins (
         id, user_id, project_id, slug, name, version, description,
         source_format, source_type, source_ref,
         manifest_json, components_json,
         requested_permissions_json, approved_permissions_json,
         incompatibilities_json, enabled, approved, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?)`,
      id,
      userId,
      projectId ?? null,
      pkg.slug,
      pkg.name,
      pkg.version,
      pkg.description,
      pkg.sourceFormat,
      pkg.sourceType,
      pkg.sourceRef,
      JSON.stringify(pkg.manifest),
      JSON.stringify(pkg.components),
      JSON.stringify(pkg.requestedPermissions),
      JSON.stringify(pkg.incompatibilities),
      falseVal,
      falseVal,
      now,
      now
    );
  }

  const saved = await asyncDb.get<InstalledPluginRow>(
    'SELECT * FROM installed_plugins WHERE id = ? AND user_id = ?',
    id,
    userId
  );
  return toPublicPlugin(saved!);
}

export async function approvePluginPermissionsAsync(
  userId: string,
  pluginId: string,
  approvedPermissions: PluginPermission[],
  secrets?: Record<string, string>
): Promise<PublicInstalledPluginRecord | null> {
  await ensurePluginsTableAsync();
  const row = await asyncDb.get<InstalledPluginRow>(
    'SELECT * FROM installed_plugins WHERE id = ? AND user_id = ?',
    pluginId,
    userId
  );
  if (!row) return null;

  const requested = parseJsonColumn<PluginPermission[]>(row.requested_permissions_json, []);
  const cleanApproved = Array.from(new Set(approvedPermissions.filter((p) => requested.includes(p))));
  const now = new Date().toISOString();

  let encryptedSecrets = row.encrypted_secrets;
  if (secrets && typeof secrets === 'object') {
    const merged = { ...decryptSecrets(row.encrypted_secrets) };
    for (const [k, v] of Object.entries(secrets)) {
      const ck = k.trim();
      if (!ck) continue;
      if (typeof v === 'string' && v.length > 0) merged[ck] = v;
    }
    encryptedSecrets = Object.keys(merged).length > 0 ? encryptSecret(JSON.stringify(merged)) : null;
  }

  const trueVal = dbBool(ACTIVE_DB_DRIVER, true);
  await asyncDb.run(
    `UPDATE installed_plugins
       SET approved = ?, enabled = ?,
           approved_permissions_json = ?,
           encrypted_secrets = ?,
           approved_at = ?, updated_at = ?
     WHERE id = ? AND user_id = ?`,
    trueVal,
    trueVal,
    JSON.stringify(cleanApproved),
    encryptedSecrets,
    now,
    now,
    pluginId,
    userId
  );

  const updated = await asyncDb.get<InstalledPluginRow>(
    'SELECT * FROM installed_plugins WHERE id = ? AND user_id = ?',
    pluginId,
    userId
  );
  return updated ? toPublicPlugin(updated) : null;
}

export async function revokePluginPermissionsAsync(
  userId: string,
  pluginId: string
): Promise<PublicInstalledPluginRecord | null> {
  await ensurePluginsTableAsync();
  const row = await asyncDb.get<InstalledPluginRow>(
    'SELECT * FROM installed_plugins WHERE id = ? AND user_id = ?',
    pluginId,
    userId
  );
  if (!row) return null;

  const now = new Date().toISOString();
  const falseVal = dbBool(ACTIVE_DB_DRIVER, false);
  await asyncDb.run(
    `UPDATE installed_plugins
       SET approved = ?, enabled = ?,
           approved_permissions_json = '[]',
           approved_at = NULL, updated_at = ?
     WHERE id = ? AND user_id = ?`,
    falseVal,
    falseVal,
    now,
    pluginId,
    userId
  );
  const updated = await asyncDb.get<InstalledPluginRow>(
    'SELECT * FROM installed_plugins WHERE id = ? AND user_id = ?',
    pluginId,
    userId
  );
  return updated ? toPublicPlugin(updated) : null;
}

export async function updatePluginSecretsAsync(
  userId: string,
  pluginId: string,
  secrets: Record<string, string>
): Promise<PublicInstalledPluginRecord | null> {
  await ensurePluginsTableAsync();
  const row = await asyncDb.get<InstalledPluginRow>(
    'SELECT * FROM installed_plugins WHERE id = ? AND user_id = ?',
    pluginId,
    userId
  );
  if (!row) return null;

  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(secrets)) {
    const ck = k.trim();
    if (ck && typeof v === 'string' && v.length > 0) clean[ck] = v;
  }
  const encryptedSecrets = Object.keys(clean).length > 0 ? encryptSecret(JSON.stringify(clean)) : null;
  const now = new Date().toISOString();
  await asyncDb.run(
    'UPDATE installed_plugins SET encrypted_secrets = ?, updated_at = ? WHERE id = ? AND user_id = ?',
    encryptedSecrets,
    now,
    pluginId,
    userId
  );
  const updated = await asyncDb.get<InstalledPluginRow>(
    'SELECT * FROM installed_plugins WHERE id = ? AND user_id = ?',
    pluginId,
    userId
  );
  return updated ? toPublicPlugin(updated) : null;
}

export async function deletePluginAsync(userId: string, pluginId: string): Promise<boolean> {
  await ensurePluginsTableAsync();
  const res = await asyncDb.run(
    'DELETE FROM installed_plugins WHERE id = ? AND user_id = ?',
    pluginId,
    userId
  );
  return (res?.changes ?? 0) > 0;
}

export async function getActivePluginComponentsForProjectAsync(
  userId: string,
  projectId: string
): Promise<{
  commands: Array<{ name: string; description: string; argumentHint?: string; mode?: 'build' | 'discuss'; body: string; pluginSlug: string }>;
  hooks: ProjectHookRule[];
  subagents: Array<{ name: string; description: string; role: string; tools: string[]; prompt: string; pluginSlug: string }>;
}> {
  await ensurePluginsTableAsync();
  const trueVal = dbBool(ACTIVE_DB_DRIVER, true);
  const rows = await asyncDb.all<InstalledPluginRow>(
    `SELECT * FROM installed_plugins
      WHERE user_id = ? AND enabled = ? AND approved = ?
        AND (project_id IS NULL OR project_id = ?)`,
    userId,
    trueVal,
    trueVal,
    projectId
  );
  const commands: Array<{ name: string; description: string; argumentHint?: string; mode?: 'build' | 'discuss'; body: string; pluginSlug: string }> = [];
  const hooks: ProjectHookRule[] = [];
  const subagents: Array<{ name: string; description: string; role: string; tools: string[]; prompt: string; pluginSlug: string }> = [];

  for (const row of rows) {
    const perms = new Set(parseJsonColumn<PluginPermission[]>(row.approved_permissions_json, []));
    const comps = parseJsonColumn<PluginComponentsBundle>(row.components_json, {
      skills: [],
      subagents: [],
      commands: [],
      hooks: [],
      mcpServers: [],
    });
    if (perms.has('commands:register')) {
      for (const c of comps.commands || []) {
        commands.push({ ...c, pluginSlug: String(row.slug) });
      }
    }
    if (perms.has('hooks:run')) {
      for (const h of comps.hooks || []) {
        hooks.push({ ...h, id: `${row.slug}:${h.id}` });
      }
    }
    if (perms.has('subagents:delegate')) {
      for (const a of comps.subagents || []) {
        subagents.push({ ...a, pluginSlug: String(row.slug) });
      }
    }
  }

  return { commands, hooks, subagents };
}
