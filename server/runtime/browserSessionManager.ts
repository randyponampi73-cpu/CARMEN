import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { normalizeProjectPath, scrubSecrets } from '../security';
import {
  buildHardenedChromiumArgs,
  buildIsolatedChromiumEnv,
  proxyBackendApiRequestWithLimits,
  resolveHeadlessChromiumExecutable,
} from './browserVerifier';
import { backendRuntimeManager } from './backendRuntime';
import { servePreviewStaticAsset } from './preview';

export interface BrowserConsoleEntry {
  level: string;
  text: string;
  timestamp: string;
}

export interface BrowserNetworkEntry {
  method: string;
  url: string;
  status: number;
  contentType: string;
  timestamp: string;
  snippet?: string;
}

export type InteractiveBrowserAction =
  | 'navigate'
  | 'click'
  | 'type'
  | 'select'
  | 'wait'
  | 'screenshot'
  | 'console'
  | 'network'
  | 'close';

export interface BrowserActionParams {
  action: InteractiveBrowserAction;
  routePath?: string;
  selector?: string;
  text?: string;
  value?: string;
  waitMs?: number;
  activeSecrets?: string[];
  chromiumExecutablePath?: string | null;
}

export interface BrowserActionResult {
  ok: boolean;
  action: InteractiveBrowserAction;
  url?: string;
  title?: string;
  summary: string;
  consoleLogs?: BrowserConsoleEntry[];
  networkLogs?: BrowserNetworkEntry[];
  screenshotDataUrl?: string;
  blockedReason?: string;
}

interface ActiveBrowserSession {
  projectId: string;
  browser: Browser;
  context: BrowserContext;
  page: Page;
  server: http.Server;
  baseUrl: string;
  profileDir: string;
  consoleLogs: BrowserConsoleEntry[];
  networkLogs: BrowserNetworkEntry[];
  idleTimer: ReturnType<typeof setTimeout>;
  activeSecrets: string[];
}

const SESSION_IDLE_MS = 2 * 60_000;
const MAX_LOG_ENTRIES = 50;
const MAX_SCREENSHOT_BYTES = 250 * 1024;
const sessionsByProject = new Map<string, ActiveBrowserSession>();

function pushBounded<T>(arr: T[], item: T): void {
  arr.push(item);
  if (arr.length > MAX_LOG_ENTRIES) {
    arr.splice(0, arr.length - MAX_LOG_ENTRIES);
  }
}

function resetSessionIdle(session: ActiveBrowserSession): void {
  clearTimeout(session.idleTimer);
  session.idleTimer = setTimeout(() => {
    void closeBrowserSessionAsync(session.projectId);
  }, SESSION_IDLE_MS);
  session.idleTimer.unref?.();
}

export async function closeBrowserSessionAsync(projectId: string): Promise<boolean> {
  const session = sessionsByProject.get(projectId);
  if (!session) return false;
  sessionsByProject.delete(projectId);
  clearTimeout(session.idleTimer);
  await session.page.close().catch(() => {});
  await session.context.close().catch(() => {});
  await session.browser.close().catch(() => {});
  await new Promise<void>((resolve) => session.server.close(() => resolve()));
  fs.rmSync(session.profileDir, { recursive: true, force: true });
  return true;
}

export async function closeAllBrowserSessionsAsync(): Promise<number> {
  const ids = Array.from(sessionsByProject.keys());
  let count = 0;
  for (const id of ids) {
    if (await closeBrowserSessionAsync(id)) count += 1;
  }
  return count;
}

async function createLoopbackServerAsync(projectId: string): Promise<{ server: http.Server; port: number; baseUrl: string }> {
  const server = http.createServer(async (req, res) => {
    try {
      const rawUrl = req.url || '/';
      const parsed = new URL(rawUrl, 'http://127.0.0.1');
      if (parsed.pathname.startsWith('/api/')) {
        const backend = backendRuntimeManager.getStatus(projectId);
        if (backend.status !== 'running' || !backend.port) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Backend proyek tidak sedang berjalan.' }));
          return;
        }
        await proxyBackendApiRequestWithLimits({
          req,
          res,
          target: {
            port: backend.port,
            path: `${parsed.pathname}${parsed.search}`,
          },
        });
        return;
      }
      const rawSub = parsed.pathname.replace(/^\/+/, '');
      const cleanedSub = rawSub ? normalizeProjectPath(decodeURIComponent(rawSub)) : 'index.html';
      if (!cleanedSub) {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Path pratinjau tidak valid.');
        return;
      }
      const served = await servePreviewStaticAsset({
        projectId,
        cleanedSub,
        previewBasePath: '/',
        token: '',
        deferMissingDependencyInstall: true,
      });
      res.writeHead(served.status, {
        'Content-Type': served.contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(served.body);
    } catch {
      if (!res.writableEnded) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Internal preview error');
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return { server, port: addr.port, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function isSandboxUnsupportedErr(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no usable sandbox|setuid|suid sandbox|clone_newuser|operation not permitted|running as root without --no-sandbox|namespace|seccomp/i.test(
    msg
  );
}

async function getOrCreateSessionAsync(
  projectId: string,
  activeSecrets: string[],
  chromiumOverride?: string | null
): Promise<{ session?: ActiveBrowserSession; blockedReason?: string }> {
  const existing = sessionsByProject.get(projectId);
  if (existing) {
    existing.activeSecrets = activeSecrets;
    resetSessionIdle(existing);
    return { session: existing };
  }

  let chromium: typeof import('playwright-core')['chromium'] | null;
  try {
    const mod = await import('playwright-core');
    chromium = mod.chromium ?? null;
  } catch {
    chromium = null;
  }
  const executablePath = resolveHeadlessChromiumExecutable(chromiumOverride, chromium);
  if (!chromium || !executablePath) {
    return { blockedReason: 'Headless Chromium tidak tersedia di lingkungan server ini.' };
  }

  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-bsess-'));
  const { server, port, baseUrl } = await createLoopbackServerAsync(projectId);
  const env = buildIsolatedChromiumEnv(profileDir);

  let browser: Browser;
  try {
    try {
      browser = await chromium.launch({
        headless: true,
        executablePath,
        env,
        args: buildHardenedChromiumArgs({ disableSandbox: false, allowedLoopbackPort: port }),
      });
    } catch (firstErr) {
      if (!isSandboxUnsupportedErr(firstErr)) throw firstErr;
      browser = await chromium.launch({
        headless: true,
        executablePath,
        env,
        args: buildHardenedChromiumArgs({ disableSandbox: true, allowedLoopbackPort: port }),
      });
    }
  } catch (err) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(profileDir, { recursive: true, force: true });
    return {
      blockedReason: `Gagal meluncurkan Headless Chromium: ${scrubSecrets(err instanceof Error ? err.message : String(err), activeSecrets)}`,
    };
  }

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const consoleLogs: BrowserConsoleEntry[] = [];
  const networkLogs: BrowserNetworkEntry[] = [];

  await context.route('**/*', async (route) => {
    const urlStr = route.request().url();
    if (urlStr.startsWith(baseUrl) || urlStr.startsWith('data:') || urlStr.startsWith('blob:') || urlStr === 'about:blank') {
      await route.continue();
      return;
    }
    await route.abort('blockedbyclient');
  });

  const page = await context.newPage();
  page.setDefaultTimeout(8_000);

  page.on('console', (msg) => {
    pushBounded(consoleLogs, {
      level: msg.type(),
      text: scrubSecrets(msg.text().slice(0, 400), activeSecrets),
      timestamp: new Date().toISOString(),
    });
  });
  page.on('pageerror', (err) => {
    pushBounded(consoleLogs, {
      level: 'pageerror',
      text: scrubSecrets(String(err.message || err).slice(0, 400), activeSecrets),
      timestamp: new Date().toISOString(),
    });
  });
  page.on('response', (resp) => {
    const req = resp.request();
    const ct = resp.headers()['content-type'] || '';
    pushBounded(networkLogs, {
      method: req.method(),
      url: resp.url().replace(baseUrl, ''),
      status: resp.status(),
      contentType: ct.split(';')[0] || '',
      timestamp: new Date().toISOString(),
    });
  });

  const session: ActiveBrowserSession = {
    projectId,
    browser,
    context,
    page,
    server,
    baseUrl,
    profileDir,
    consoleLogs,
    networkLogs,
    idleTimer: setTimeout(() => {
      void closeBrowserSessionAsync(projectId);
    }, SESSION_IDLE_MS),
    activeSecrets,
  };
  session.idleTimer.unref?.();
  sessionsByProject.set(projectId, session);
  return { session };
}

function sanitizeRoutePath(raw?: string): string {
  const clean = String(raw || '/').trim();
  if (!clean || clean === '/') return '/';
  const [pathname, search] = clean.split('?');
  const stripped = pathname.replace(/^\/+/, '');
  if (!stripped) return search ? `/?${search}` : '/';
  const norm = normalizeProjectPath(stripped);
  if (!norm) return '/';
  return search ? `/${norm}?${search}` : `/${norm}`;
}

export async function executeBrowserActionAsync(
  projectId: string,
  params: BrowserActionParams
): Promise<BrowserActionResult> {
  const activeSecrets = params.activeSecrets ?? [];
  if (params.action === 'close') {
    const closed = await closeBrowserSessionAsync(projectId);
    return {
      ok: true,
      action: 'close',
      summary: closed ? 'Sesi browser interaktif ditutup.' : 'Tidak ada sesi browser aktif untuk ditutup.',
    };
  }

  const created = await getOrCreateSessionAsync(projectId, activeSecrets, params.chromiumExecutablePath);
  if (!created.session) {
    return {
      ok: false,
      action: params.action,
      blockedReason: created.blockedReason,
      summary: `BLOCKED: ${created.blockedReason || 'Browser tidak tersedia.'}`,
    };
  }
  const session = created.session;
  resetSessionIdle(session);

  try {
    if (params.action === 'navigate') {
      const routePath = sanitizeRoutePath(params.routePath);
      const targetUrl = `${session.baseUrl}${routePath}`;
      const resp = await session.page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 12_000 });
      await session.page.waitForTimeout(200);
      const title = await session.page.title().catch(() => '');
      return {
        ok: (resp?.status() ?? 200) < 400,
        action: 'navigate',
        url: routePath,
        title,
        summary: `Navigasi ke ${routePath} (HTTP ${resp?.status() ?? 'n/a'}, title="${title || '-'}"). Console logs: ${session.consoleLogs.length}, network requests: ${session.networkLogs.length}.`,
      };
    }

    if (params.action === 'click') {
      if (!params.selector?.trim()) {
        return { ok: false, action: 'click', summary: 'Argumen "selector" wajib untuk aksi click.' };
      }
      await session.page.locator(params.selector.trim()).first().click({ timeout: 6_000 });
      await session.page.waitForTimeout(150);
      return {
        ok: true,
        action: 'click',
        url: session.page.url().replace(session.baseUrl, ''),
        summary: `Klik "${params.selector.trim()}" berhasil. Console entries: ${session.consoleLogs.length}.`,
      };
    }

    if (params.action === 'type') {
      if (!params.selector?.trim()) {
        return { ok: false, action: 'type', summary: 'Argumen "selector" wajib untuk aksi type.' };
      }
      await session.page.locator(params.selector.trim()).first().fill(String(params.text ?? ''), { timeout: 6_000 });
      return {
        ok: true,
        action: 'type',
        url: session.page.url().replace(session.baseUrl, ''),
        summary: `Mengisi "${params.selector.trim()}" berhasil.`,
      };
    }

    if (params.action === 'select') {
      if (!params.selector?.trim() || params.value === undefined) {
        return { ok: false, action: 'select', summary: 'Argumen "selector" dan "value" wajib untuk aksi select.' };
      }
      await session.page.locator(params.selector.trim()).first().selectOption(String(params.value), { timeout: 6_000 });
      return {
        ok: true,
        action: 'select',
        summary: `Memilih opsi "${params.value}" pada "${params.selector.trim()}" berhasil.`,
      };
    }

    if (params.action === 'wait') {
      const ms = Math.max(50, Math.min(8000, Math.floor(params.waitMs ?? 500)));
      if (params.selector?.trim()) {
        await session.page.locator(params.selector.trim()).first().waitFor({ state: 'visible', timeout: ms });
        return { ok: true, action: 'wait', summary: `Elemen "${params.selector.trim()}" terlihat.` };
      }
      await session.page.waitForTimeout(ms);
      return { ok: true, action: 'wait', summary: `Menunggu ${ms} ms selesai.` };
    }

    if (params.action === 'console') {
      const formatted =
        session.consoleLogs.map((c) => `[${c.level}] ${c.text}`).join('\n') || '(tidak ada log console)';
      return {
        ok: true,
        action: 'console',
        consoleLogs: session.consoleLogs.slice(),
        summary: `Console (${session.consoleLogs.length} entri):\n${formatted.slice(-3000)}`,
      };
    }

    if (params.action === 'network') {
      const formatted =
        session.networkLogs.map((n) => `${n.method} ${n.url} -> ${n.status} (${n.contentType || 'n/a'})`).join('\n') ||
        '(tidak ada request jaringan)';
      return {
        ok: true,
        action: 'network',
        networkLogs: session.networkLogs.slice(),
        summary: `Network (${session.networkLogs.length} entri):\n${formatted.slice(-3000)}`,
      };
    }

    // screenshot
    const buf = await session.page.screenshot({ type: 'png', fullPage: false });
    const dataUrl = buf.byteLength <= MAX_SCREENSHOT_BYTES
      ? `data:image/png;base64,${buf.toString('base64')}`
      : undefined;
    return {
      ok: true,
      action: 'screenshot',
      url: session.page.url().replace(session.baseUrl, ''),
      screenshotDataUrl: dataUrl,
      summary: dataUrl
        ? `Screenshot berhasil diambil (${Math.round(buf.byteLength / 1024)} KB PNG, siap ditampilkan ke pengguna).`
        : `Screenshot diambil (${Math.round(buf.byteLength / 1024)} KB PNG, melebihi batas inline ${Math.round(MAX_SCREENSHOT_BYTES / 1024)} KB).`,
    };
  } catch (err) {
    return {
      ok: false,
      action: params.action,
      summary: `Aksi browser "${params.action}" gagal: ${scrubSecrets(err instanceof Error ? err.message : String(err), activeSecrets).slice(0, 400)}`,
    };
  }
}
