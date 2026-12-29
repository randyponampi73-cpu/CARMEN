import { spawn as defaultSpawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildDesktopBackendEnv, buildLoopbackUrl, type DesktopConfig } from './config.js';
import type { EmbeddedPostgresManager } from './embeddedPostgres.js';

export interface LifecycleDeps {
  spawnFn?: typeof defaultSpawn;
  healthCheckFn?: (url: string) => Promise<boolean>;
  startupTimeoutMs?: number;
  serverEntry?: string;
  baseEnv?: NodeJS.ProcessEnv;
}

async function defaultHealthCheck(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/api/health`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function resolveDefaultServerEntry(appRootDir: string): string {
  const bundledServer = path.join(appRootDir, 'server.cjs');
  if (fs.existsSync(bundledServer)) {
    return bundledServer;
  }
  return path.join(appRootDir, 'server.ts');
}

export class DesktopLifecycleManager {
  private readonly cfg: DesktopConfig;
  private readonly pgManager: Pick<EmbeddedPostgresManager, 'start' | 'stop'>;
  private readonly spawnFn: typeof defaultSpawn;
  private readonly healthCheckFn: (url: string) => Promise<boolean>;
  private readonly startupTimeoutMs: number;
  private readonly serverEntry: string;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private backendChild: ChildProcess | null = null;
  private backendExitedEarly = false;
  private shuttingDown = false;
  private appUrl: string | null = null;

  constructor(
    cfg: DesktopConfig,
    pgManager: Pick<EmbeddedPostgresManager, 'start' | 'stop'>,
    deps: LifecycleDeps = {}
  ) {
    this.cfg = cfg;
    this.pgManager = pgManager;
    this.spawnFn = deps.spawnFn ?? defaultSpawn;
    this.healthCheckFn = deps.healthCheckFn ?? defaultHealthCheck;
    this.startupTimeoutMs = deps.startupTimeoutMs ?? 30_000;
    this.serverEntry = deps.serverEntry ?? resolveDefaultServerEntry(cfg.appRootDir);
    this.baseEnv = deps.baseEnv ?? process.env;
  }

  getAppUrl(): string | null {
    return this.appUrl;
  }

  getBackendPid(): number | null {
    return this.backendChild?.pid ?? null;
  }

  private resolveBackendCommand(): { command: string; args: string[]; useElectronAsNode: boolean } {
    if (this.serverEntry.endsWith('.js') || this.serverEntry.endsWith('.mjs') || this.serverEntry.endsWith('.cjs')) {
      return { command: process.execPath, args: [this.serverEntry], useElectronAsNode: true };
    }
    const localTsx = path.join(this.cfg.appRootDir, 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
    if (fs.existsSync(localTsx)) {
      return { command: localTsx, args: [this.serverEntry], useElectronAsNode: false };
    }
    return { command: 'npx', args: ['tsx', this.serverEntry], useElectronAsNode: false };
  }

  async start(): Promise<{ appUrl: string; dbMode: 'external' | 'embedded' }> {
    this.shuttingDown = false;
    this.backendExitedEarly = false;
    fs.mkdirSync(this.cfg.dataDir, { recursive: true });

    const pgResult = await this.pgManager.start();

    try {
      const appUrl = buildLoopbackUrl(this.cfg.port);
      const backendEnv = buildDesktopBackendEnv(this.cfg, pgResult.databaseUrl, this.baseEnv);
      const { command, args, useElectronAsNode } = this.resolveBackendCommand();
      const childEnv: NodeJS.ProcessEnv = useElectronAsNode
        ? { ...backendEnv, ELECTRON_RUN_AS_NODE: '1' }
        : backendEnv;

      let exitInfo = '';
      const child = this.spawnFn(command, args, {
        cwd: this.cfg.appRootDir,
        env: childEnv,
        stdio: 'pipe',
      });
      this.backendChild = child;

      let stderrBuf = '';
      child.stderr?.on('data', (chunk) => {
        stderrBuf = `${stderrBuf}${String(chunk)}`.slice(-4000);
      });
      child.once('error', (spawnErr) => {
        this.backendExitedEarly = true;
        exitInfo = `error=${spawnErr.message}`;
        this.backendChild = null;
      });
      child.once('exit', (code, signal) => {
        this.backendExitedEarly = true;
        exitInfo = `code=${code ?? 'null'} signal=${signal ?? 'null'}`;
        this.backendChild = null;
      });

      const deadline = Date.now() + this.startupTimeoutMs;
      while (Date.now() < deadline) {
        if (this.shuttingDown) {
          throw new Error('Startup CARMEN Desktop dibatalkan.');
        }
        if (this.backendExitedEarly) {
          throw new Error(
            `Backend lokal CARMEN berhenti terlalu cepat (${exitInfo}). ${stderrBuf.trim()}`.trim()
          );
        }
        const healthy = await this.healthCheckFn(appUrl);
        if (healthy) {
          this.appUrl = appUrl;
          return { appUrl, dbMode: pgResult.mode };
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      throw new Error(`Timeout menunggu backend lokal CARMEN siap di ${appUrl}/api/health.`);
    } catch (err) {
      await this.stop().catch(() => {});
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.shuttingDown = true;
    const child = this.backendChild;
    this.backendChild = null;
    this.appUrl = null;

    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already gone
          }
          resolve();
        }, 4_000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        try {
          child.kill('SIGTERM');
        } catch {
          clearTimeout(timer);
          resolve();
        }
      });
    }

    await this.pgManager.stop().catch(() => {});
  }
}
