import type { Express, Request, RequestHandler, Response } from 'express';
import {
  approveProjectMcpServerAsync,
  checkProjectMcpServerAsync,
  deleteProjectMcpServerAsync,
  importProjectMcpJsonAsync,
  listProjectMcpServersAsync,
  revokeProjectMcpServerAsync,
  upsertProjectMcpServerAsync,
} from './manager';
import { exchangeMcpOAuthCodeAsync, startMcpOAuthFlowAsync } from './oauth';

export interface McpRouteDeps {
  requireAuth: RequestHandler;
  requireProjectOwner: RequestHandler;
  asyncHandler: (fn: (req: Request, res: Response) => Promise<unknown>) => RequestHandler;
  mcpRateLimiter?: RequestHandler;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function registerMcpRoutes(app: Express, deps: McpRouteDeps): void {
  const { requireAuth, requireProjectOwner, asyncHandler } = deps;
  const rateLimit: RequestHandler = deps.mcpRateLimiter ?? ((_req, _res, next) => next());

  app.get(
    '/api/projects/:id/mcp',
    requireAuth,
    requireProjectOwner,
    asyncHandler(async (req, res) => {
      const projectId = String(req.params.id || '');
      const servers = await listProjectMcpServersAsync(projectId);
      return res.json({ servers });
    })
  );

  app.post(
    '/api/projects/:id/mcp/import-json',
    requireAuth,
    requireProjectOwner,
    rateLimit,
    asyncHandler(async (req, res) => {
      const projectId = String(req.params.id || '');
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const rawJson =
        typeof body.json === 'string'
          ? body.json
          : typeof body.mcpJson === 'string'
            ? body.mcpJson
            : body.config && typeof body.config === 'object'
              ? JSON.stringify(body.config)
              : '';
      if (!rawJson.trim()) {
        return res.status(400).json({ error: 'Konten .mcp.json wajib diisi.' });
      }
      const result = await importProjectMcpJsonAsync(projectId, rawJson);
      return res.json(result);
    })
  );

  app.put(
    '/api/projects/:id/mcp/:name',
    requireAuth,
    requireProjectOwner,
    rateLimit,
    asyncHandler(async (req, res) => {
      const projectId = String(req.params.id || '');
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const result = await upsertProjectMcpServerAsync(projectId, {
        ...body,
        name: String(req.params.name || body.name || ''),
      });
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
      return res.json({ server: result.server });
    })
  );

  app.delete(
    '/api/projects/:id/mcp/:name',
    requireAuth,
    requireProjectOwner,
    rateLimit,
    asyncHandler(async (req, res) => {
      const projectId = String(req.params.id || '');
      const deleted = await deleteProjectMcpServerAsync(projectId, String(req.params.name || ''));
      if (!deleted) {
        return res.status(404).json({ error: 'Server MCP tidak ditemukan.' });
      }
      return res.json({ ok: true });
    })
  );

  app.post(
    '/api/projects/:id/mcp/:name/approve',
    requireAuth,
    requireProjectOwner,
    rateLimit,
    asyncHandler(async (req, res) => {
      const projectId = String(req.params.id || '');
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const approvedTools = Array.isArray(body.approvedTools)
        ? body.approvedTools.filter((t): t is string => typeof t === 'string')
        : undefined;
      const result = await approveProjectMcpServerAsync(projectId, String(req.params.name || ''), approvedTools);
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
      return res.json({ server: result.server });
    })
  );

  app.post(
    '/api/projects/:id/mcp/:name/revoke',
    requireAuth,
    requireProjectOwner,
    rateLimit,
    asyncHandler(async (req, res) => {
      const projectId = String(req.params.id || '');
      const result = await revokeProjectMcpServerAsync(projectId, String(req.params.name || ''));
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
      return res.json({ server: result.server });
    })
  );

  app.post(
    '/api/projects/:id/mcp/:name/oauth/start',
    requireAuth,
    requireProjectOwner,
    rateLimit,
    asyncHandler(async (req, res) => {
      const userId = String((req as Request & { user?: { id?: string } }).user?.id || '');
      const projectId = String(req.params.id || '');
      const serverName = String(req.params.name || '');
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const host = req.get('host') || '127.0.0.1:3000';
      const defaultRedirect = `${req.protocol}://${host}/api/mcp/oauth/callback`;
      const result = await startMcpOAuthFlowAsync({
        userId,
        projectId,
        serverName,
        authorizationUrl: String(body.authorizationUrl || ''),
        tokenUrl: String(body.tokenUrl || ''),
        clientId: String(body.clientId || ''),
        scope: typeof body.scope === 'string' ? body.scope : '',
        redirectUri: typeof body.redirectUri === 'string' && body.redirectUri.trim() ? body.redirectUri : defaultRedirect,
      });
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
      return res.json(result);
    })
  );

  app.post(
    '/api/projects/:id/mcp/:name/oauth/exchange',
    requireAuth,
    requireProjectOwner,
    rateLimit,
    asyncHandler(async (req, res) => {
      const userId = String((req as Request & { user?: { id?: string } }).user?.id || '');
      const projectId = String(req.params.id || '');
      const serverName = String(req.params.name || '');
      const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
      const result = await exchangeMcpOAuthCodeAsync({
        userId,
        projectId,
        serverName,
        state: String(body.state || ''),
        code: String(body.code || ''),
        clientSecret: typeof body.clientSecret === 'string' ? body.clientSecret : undefined,
      });
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error });
      }
      return res.json({ ok: true, server: result.server });
    })
  );

  app.get('/api/mcp/oauth/callback', (req, res) => {
    const code = typeof req.query.code === 'string' ? req.query.code.trim().slice(0, 1000) : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim().slice(0, 200) : '';
    const error = typeof req.query.error === 'string' ? req.query.error.trim().slice(0, 200) : '';
    const safeCode = escapeHtml(code);
    const safeState = escapeHtml(state);
    const safeError = escapeHtml(error);
    const payloadJson = JSON.stringify({ type: 'carmen-mcp-oauth-callback', code, state, error }).replace(/</g, '\\u003c');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="id" class="dark">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CARMEN MCP OAuth</title></head>
<body style="margin:0;background:#0A0B0F;color:#E2E8F0;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px;">
  <div style="max-width:480px;width:100%;background:#13151C;border:1px solid #2A3142;border-radius:12px;padding:24px;">
    <h1 style="margin:0 0 8px;font-size:18px;">${safeError ? 'Otorisasi OAuth Gagal' : 'Kode Otorisasi OAuth Diterima'}</h1>
    ${safeError
      ? `<p style="color:#FCA5A5;font-size:13px;margin:0 0 12px;">${safeError}</p>`
      : `<p style="color:#94A3B8;font-size:13px;margin:0 0 12px;">Salin kode ini kembali ke dialog MCP jika jendela tidak otomatis terhubung.</p>
         <div style="background:#0A0B0F;border:1px solid #2A3142;border-radius:8px;padding:10px;font-family:monospace;font-size:12px;word-break:break-all;margin-bottom:8px;"><strong>code:</strong> ${safeCode || '-'}</div>
         <div style="background:#0A0B0F;border:1px solid #2A3142;border-radius:8px;padding:10px;font-family:monospace;font-size:12px;word-break:break-all;"><strong>state:</strong> ${safeState || '-'}</div>`}
  </div>
  <script>
    try {
      if (window.opener && typeof window.opener.postMessage === 'function') {
        window.opener.postMessage(${payloadJson}, window.location.origin);
      }
    } catch (_e) {}
  </script>
</body>
</html>`);
  });

  app.post(
    '/api/projects/:id/mcp/:name/check',
    requireAuth,
    requireProjectOwner,
    rateLimit,
    asyncHandler(async (req, res) => {
      const projectId = String(req.params.id || '');
      const ac = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) {
          ac.abort();
        }
      };
      res.on('close', onClose);
      try {
        const result = await checkProjectMcpServerAsync(projectId, String(req.params.name || ''), {
          signal: ac.signal,
        });
        if (!result.ok) {
          const status =
            result.code === 'NOT_FOUND'
              ? 404
              : result.code === 'MCP_APPROVAL_REQUIRED'
                ? 403
                : result.code === 'CONNECTION_ERROR'
                  ? 502
                  : 400;
          return res.status(status).json({ error: result.error, code: result.code });
        }
        return res.json({ ok: true, server: result.server, tools: result.tools });
      } finally {
        res.off('close', onClose);
      }
    })
  );
}
