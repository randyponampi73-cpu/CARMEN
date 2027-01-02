import type { Express } from 'express';
import type { AuthMiddleware, AuthedRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/httpHelpers';
import { isAdminUser } from '../providers';
import {
  approvePluginPermissionsAsync,
  deletePluginAsync,
  installPluginPackageAsync,
  listInstalledPluginsAsync,
  parsePluginFromSourceAsync,
  revokePluginPermissionsAsync,
  updatePluginSecretsAsync,
} from './manager';
import type { PluginPermission, PluginSourceType } from './types';

export interface PluginRoutesDeps {
  auth: AuthMiddleware;
}

const VALID_PERMISSIONS = new Set<PluginPermission>([
  'skills:inject',
  'subagents:delegate',
  'commands:register',
  'hooks:run',
  'mcp:connect',
  'mcp:stdio',
  'mcp:http',
  'network:external',
  'secrets:read',
]);

export function registerPluginRoutes(app: Express, deps: PluginRoutesDeps): void {
  const { requireAuth } = deps.auth;

  app.get('/api/plugins', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const plugins = await listInstalledPluginsAsync(req.user!.id);
    return res.json({ plugins });
  }));

  app.post('/api/plugins/preview', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const sourceType = String(body.sourceType || '').trim() as PluginSourceType;
    if (!['git', 'zip', 'folder', 'json'].includes(sourceType)) {
      return res.status(400).json({ error: 'sourceType harus git, zip, folder, atau json.' });
    }
    try {
      const pkg = await parsePluginFromSourceAsync({
        sourceType,
        gitUrl: typeof body.gitUrl === 'string' ? body.gitUrl : undefined,
        gitSubpath: typeof body.gitSubpath === 'string' ? body.gitSubpath : undefined,
        gitBranch: typeof body.gitBranch === 'string' ? body.gitBranch : undefined,
        zipBase64: typeof body.zipBase64 === 'string' ? body.zipBase64 : undefined,
        folderPath: typeof body.folderPath === 'string' ? body.folderPath : undefined,
        mcpJson: typeof body.mcpJson === 'string' ? body.mcpJson : undefined,
        isAdmin: isAdminUser(req.user),
      });
      return res.json({
        preview: {
          slug: pkg.slug,
          name: pkg.name,
          version: pkg.version,
          description: pkg.description,
          sourceFormat: pkg.sourceFormat,
          sourceType: pkg.sourceType,
          sourceRef: pkg.sourceRef,
          requestedPermissions: pkg.requestedPermissions,
          incompatibilities: pkg.incompatibilities,
          componentCounts: {
            skills: pkg.components.skills.length,
            subagents: pkg.components.subagents.length,
            commands: pkg.components.commands.length,
            hooks: pkg.components.hooks.length,
            mcpServers: pkg.components.mcpServers.length,
          },
          components: {
            skills: pkg.components.skills.map((s) => ({ slug: s.slug, name: s.name, description: s.description })),
            subagents: pkg.components.subagents.map((a) => ({ name: a.name, description: a.description, role: a.role })),
            commands: pkg.components.commands.map((c) => ({ name: c.name, description: c.description })),
            hooks: pkg.components.hooks.map((h) => ({ id: h.id, name: h.name, event: h.event, action: h.action })),
            mcpServers: pkg.components.mcpServers.map((m) => ({ name: m.name, transport: m.transport, url: m.url, command: m.command })),
          },
        },
      });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }));

  app.post('/api/plugins/install', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const sourceType = String(body.sourceType || '').trim() as PluginSourceType;
    if (!['git', 'zip', 'folder', 'json'].includes(sourceType)) {
      return res.status(400).json({ error: 'sourceType harus git, zip, folder, atau json.' });
    }
    try {
      const pkg = await parsePluginFromSourceAsync({
        sourceType,
        gitUrl: typeof body.gitUrl === 'string' ? body.gitUrl : undefined,
        gitSubpath: typeof body.gitSubpath === 'string' ? body.gitSubpath : undefined,
        gitBranch: typeof body.gitBranch === 'string' ? body.gitBranch : undefined,
        zipBase64: typeof body.zipBase64 === 'string' ? body.zipBase64 : undefined,
        folderPath: typeof body.folderPath === 'string' ? body.folderPath : undefined,
        mcpJson: typeof body.mcpJson === 'string' ? body.mcpJson : undefined,
        isAdmin: isAdminUser(req.user),
      });
      const projectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim() : null;
      const plugin = await installPluginPackageAsync(req.user!.id, pkg, projectId);
      return res.status(201).json({ plugin });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }));

  app.post('/api/plugins/:id/approve', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const rawPerms = Array.isArray(body.approvedPermissions) ? body.approvedPermissions : [];
    const approvedPermissions = rawPerms.filter(
      (p): p is PluginPermission => typeof p === 'string' && VALID_PERMISSIONS.has(p as PluginPermission)
    );
    const secrets =
      body.secrets && typeof body.secrets === 'object' && !Array.isArray(body.secrets)
        ? (body.secrets as Record<string, string>)
        : undefined;
    const plugin = await approvePluginPermissionsAsync(req.user!.id, String(req.params.id), approvedPermissions, secrets);
    if (!plugin) return res.status(404).json({ error: 'Plugin tidak ditemukan.' });
    return res.json({ plugin });
  }));

  app.post('/api/plugins/:id/revoke', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const plugin = await revokePluginPermissionsAsync(req.user!.id, String(req.params.id));
    if (!plugin) return res.status(404).json({ error: 'Plugin tidak ditemukan.' });
    return res.json({ plugin });
  }));

  app.put('/api/plugins/:id/secrets', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const secrets =
      body.secrets && typeof body.secrets === 'object' && !Array.isArray(body.secrets)
        ? (body.secrets as Record<string, string>)
        : {};
    const plugin = await updatePluginSecretsAsync(req.user!.id, String(req.params.id), secrets);
    if (!plugin) return res.status(404).json({ error: 'Plugin tidak ditemukan.' });
    return res.json({ plugin });
  }));

  app.delete('/api/plugins/:id', requireAuth, asyncHandler(async (req: AuthedRequest, res) => {
    const ok = await deletePluginAsync(req.user!.id, String(req.params.id));
    if (!ok) return res.status(404).json({ error: 'Plugin tidak ditemukan.' });
    return res.json({ ok: true });
  }));
}
