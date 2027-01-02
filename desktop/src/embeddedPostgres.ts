import { spawnSync as defaultSpawnSync, type SpawnSyncReturns } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export interface PostgresBinaries {
  initdb: string;
  pgCtl: string;
  postgres: string;
}

export type SpawnSyncFn = (
  cmd: string,
  args: string[],
  options?: { encoding?: 'utf8'; timeout?: number; stdio?: 'pipe' | 'ignore'; env?: NodeJS.ProcessEnv; windowsHide?: boolean }
) => Pick<SpawnSyncReturns<string>, 'status' | 'stdout' | 'stderr' | 'error'>;

export interface EmbeddedPostgresOptions {
  pgDataDir: string;
  port: number;
  externalDatabaseUrl?: string | null;
  password?: string;
  dbName?: string;
  dbUser?: string;
  binarySearchDirs?: string[];
  findBinariesFn?: () => PostgresBinaries | null;
  spawnSyncFn?: SpawnSyncFn;
  readinessProbeFn?: (port: number) => Promise<boolean>;
  platform?: NodeJS.Platform;
}

export interface EmbeddedPostgresStartResult {
  mode: 'external' | 'embedded';
  databaseUrl: string;
  port: number | null;
  pgDataDir: string;
  startedByUs: boolean;
}

function getExecutableName(base: string, platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? `${base}.exe` : base;
}

function discoverPostgresBinariesInDir(dir: string, platform: NodeJS.Platform = process.platform): PostgresBinaries | null {
  const initdb = path.join(dir, getExecutableName('initdb', platform));
  const pgCtl = path.join(dir, getExecutableName('pg_ctl', platform));
  const postgres = path.join(dir, getExecutableName('postgres', platform));
  if (fs.existsSync(initdb) && fs.existsSync(pgCtl) && fs.existsSync(postgres)) {
    return { initdb, pgCtl, postgres };
  }
  return null;
}

export function findPostgresBinaries(extraDirs: string[] = []): PostgresBinaries | null {
  const candidateDirs: string[] = [...extraDirs];
  const pathEnv = process.env.PATH || '';
  if (pathEnv) {
    for (const part of pathEnv.split(path.delimiter)) {
      if (part.trim()) candidateDirs.push(part.trim());
    }
  }
  // Common OS-specific PostgreSQL 16+ installation directories
  if (process.platform === 'linux') {
    candidateDirs.push('/usr/lib/postgresql/16/bin', '/usr/lib/postgresql/17/bin', '/usr/lib/postgresql/15/bin');
  } else if (process.platform === 'darwin') {
    candidateDirs.push(
      '/opt/homebrew/opt/postgresql@16/bin',
      '/usr/local/opt/postgresql@16/bin',
      '/Applications/Postgres.app/Contents/Versions/16/bin'
    );
  } else if (process.platform === 'win32') {
    candidateDirs.push(
      'C:\\Program Files\\PostgreSQL\\16\\bin',
      'C:\\Program Files\\PostgreSQL\\17\\bin',
      'C:\\Program Files\\PostgreSQL\\15\\bin'
    );
  }

  for (const dir of candidateDirs) {
    const found = discoverPostgresBinariesInDir(dir);
    if (found) return found;
  }
  return null;
}

async function defaultWaitForTcpPort(port: number, host = '127.0.0.1', timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ok = await new Promise<boolean>((resolve) => {
      const sock = net.createConnection({ host, port });
      sock.setTimeout(500);
      sock.once('connect', () => {
        sock.destroy();
        resolve(true);
      });
      sock.once('error', () => {
        sock.destroy();
        resolve(false);
      });
      sock.once('timeout', () => {
        sock.destroy();
        resolve(false);
      });
    });
    if (ok) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}

/**
 * Manages a free, Docker-less local PostgreSQL 16+ cluster inside the user's OS data directory,
 * or transparently passes through an external `DATABASE_URL` (e.g. Supabase, Neon, self-hosted PG).
 */
export function buildEmbeddedPostgresOptions(
  port: number,
  dataDir: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'win32') {
    return `-h 127.0.0.1 -p ${port}`;
  }
  const socketDir = path.dirname(dataDir).replace(/"/g, '\\"');
  return `-h 127.0.0.1 -p ${port} -k "${socketDir}"`;
}

export function ensureLoopbackTrustPgHba(
  dataDir: string,
  platform: NodeJS.Platform = process.platform
): string {
  const lines = ['# CARMEN Desktop local embedded PostgreSQL (loopback-only)'];
  if (platform !== 'win32') {
    lines.push('local   all             all                                     trust');
  }
  lines.push('host    all             all             127.0.0.1/32            trust');
  lines.push('host    all             all             ::1/128                 trust');
  const hbaPath = path.join(dataDir, 'pg_hba.conf');
  fs.writeFileSync(hbaPath, `${lines.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  return hbaPath;
}

function readLogTail(logFile: string, maxLines = 20): string {
  try {
    if (!fs.existsSync(logFile)) return '';
    const raw = fs.readFileSync(logFile, 'utf8');
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0);
    return lines.slice(-maxLines).join('\n');
  } catch {
    return '';
  }
}

export class EmbeddedPostgresManager {
  private readonly opts: EmbeddedPostgresOptions;
  private readonly spawnSyncFn: SpawnSyncFn;
  private readonly dbName: string;
  private readonly dbUser: string;
  private readonly password: string;
  private activeBinaries: PostgresBinaries | null = null;
  private running = false;

  constructor(opts: EmbeddedPostgresOptions) {
    this.opts = opts;
    this.spawnSyncFn =
      opts.spawnSyncFn ??
      ((cmd, args, o) =>
        defaultSpawnSync(cmd, args, {
          encoding: 'utf8',
          timeout: o?.timeout ?? 30_000,
          stdio: o?.stdio ?? 'pipe',
          env: o?.env ?? process.env,
        }));
    this.dbName = opts.dbName || 'postgres';
    this.dbUser = opts.dbUser || 'carmen';
    this.password = opts.password || crypto.randomBytes(24).toString('hex');
  }

  isRunning(): boolean {
    return this.running;
  }

  getConnectionUrl(): string {
    if (this.opts.externalDatabaseUrl) {
      return this.opts.externalDatabaseUrl;
    }
    return `postgresql://${encodeURIComponent(this.dbUser)}:${encodeURIComponent(this.password)}@127.0.0.1:${this.opts.port}/${encodeURIComponent(this.dbName)}?sslmode=disable`;
  }

  async start(): Promise<EmbeddedPostgresStartResult> {
    if (this.opts.externalDatabaseUrl) {
      return {
        mode: 'external',
        databaseUrl: this.opts.externalDatabaseUrl,
        port: null,
        pgDataDir: this.opts.pgDataDir,
        startedByUs: false,
      };
    }

    const bins = this.opts.findBinariesFn
      ? this.opts.findBinariesFn()
      : findPostgresBinaries(this.opts.binarySearchDirs);
    if (!bins) {
      throw new Error(
        'PostgreSQL lokal (initdb, pg_ctl, postgres) tidak ditemukan di sistem. ' +
          'Instal PostgreSQL 16 (tanpa Docker) atau arahkan CARMEN_DESKTOP_DATABASE_URL / DATABASE_URL ke PostgreSQL/Supabase eksternal.'
      );
    }

    const dataDir = path.resolve(this.opts.pgDataDir);
    fs.mkdirSync(dataDir, { recursive: true });
    const logFile = path.join(path.dirname(dataDir), 'embedded-postgres.log');
    const platform = this.opts.platform ?? process.platform;

    const pgVersionFile = path.join(dataDir, 'PG_VERSION');
    if (!fs.existsSync(pgVersionFile)) {
      const initRes = this.spawnSyncFn(
        bins.initdb,
        ['-D', dataDir, '-U', this.dbUser, '--auth=trust', '--encoding=UTF8', '--locale=C'],
        { timeout: 60_000 }
      );
      if (initRes.error || initRes.status !== 0) {
        throw new Error(
          `Gagal menginisialisasi klaster PostgreSQL lokal: ${initRes.stderr || initRes.error?.message || `exit ${initRes.status}`}`
        );
      }
    }

    const pidFile = path.join(dataDir, 'postmaster.pid');
    if (fs.existsSync(pidFile)) {
      const statusRes = this.spawnSyncFn(bins.pgCtl, ['-D', dataDir, 'status'], {
        timeout: 5_000,
        stdio: 'ignore',
      });
      if (!statusRes.error && statusRes.status === 0) {
        this.spawnSyncFn(bins.pgCtl, ['-D', dataDir, '-m', 'fast', 'stop'], {
          timeout: 10_000,
          stdio: 'ignore',
        });
      } else {
        try {
          fs.unlinkSync(pidFile);
        } catch {
          // Best-effort stale PID cleanup
        }
      }
    }

    ensureLoopbackTrustPgHba(dataDir, platform);

    const pgOpts = buildEmbeddedPostgresOptions(this.opts.port, dataDir, platform);
    const startRes = this.spawnSyncFn(
      bins.pgCtl,
      ['-D', dataDir, '-l', logFile, '-o', pgOpts, '-w', 'start'],
      { timeout: 30_000, stdio: 'ignore' }
    );
    if (startRes.error || startRes.status !== 0) {
      const detail = startRes.stderr || startRes.error?.message || `exit ${startRes.status}`;
      const logTail = readLogTail(logFile, 20);
      throw new Error(
        `Gagal menjalankan PostgreSQL lokal: ${detail}${logTail ? `\nLog PostgreSQL:\n${logTail}` : ''}`
      );
    }

    const probe = this.opts.readinessProbeFn ?? ((p: number) => defaultWaitForTcpPort(p));
    const ready = await probe(this.opts.port);
    if (!ready) {
      this.spawnSyncFn(bins.pgCtl, ['-D', dataDir, '-m', 'immediate', 'stop'], {
        timeout: 10_000,
        stdio: 'ignore',
      });
      const logTail = readLogTail(logFile, 20);
      throw new Error(
        `Timeout menunggu PostgreSQL lokal siap pada 127.0.0.1:${this.opts.port}.${logTail ? `\nLog PostgreSQL:\n${logTail}` : ''}`
      );
    }

    this.activeBinaries = bins;
    this.running = true;
    return {
      mode: 'embedded',
      databaseUrl: this.getConnectionUrl(),
      port: this.opts.port,
      pgDataDir: dataDir,
      startedByUs: true,
    };
  }

  private killPostmasterPidFile(dataDir: string): void {
    const pidFile = path.join(dataDir, 'postmaster.pid');
    try {
      if (!fs.existsSync(pidFile)) return;
      const firstLine = fs.readFileSync(pidFile, 'utf8').split(/\r?\n/)[0]?.trim();
      const pid = Number(firstLine);
      if (Number.isInteger(pid) && pid > 0) {
        if (process.platform === 'win32') {
          this.spawnSyncFn('taskkill', ['/PID', String(pid), '/T', '/F'], {
            stdio: 'ignore',
            windowsHide: true,
            timeout: 5_000,
          });
        } else {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // Already gone
          }
        }
      }
      fs.unlinkSync(pidFile);
    } catch {
      // Best effort cleanup
    }
  }

  forceStopSync(): void {
    const dataDir = path.resolve(this.opts.pgDataDir);
    const bins = this.activeBinaries;
    if (bins) {
      try {
        this.spawnSyncFn(bins.pgCtl, ['-D', dataDir, '-m', 'immediate', 'stop'], {
          timeout: 5_000,
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {
        // Fallback to pid kill below
      }
    }
    this.killPostmasterPidFile(dataDir);
    this.running = false;
    this.activeBinaries = null;
  }

  async stop(): Promise<boolean> {
    const dataDir = path.resolve(this.opts.pgDataDir);
    const pidFile = path.join(dataDir, 'postmaster.pid');
    if ((!this.running || !this.activeBinaries) && !fs.existsSync(pidFile)) {
      return false;
    }
    const bins = this.activeBinaries;
    let stopped = false;
    if (bins) {
      const res = this.spawnSyncFn(bins.pgCtl, ['-D', dataDir, '-m', 'fast', 'stop'], {
        timeout: 10_000,
        stdio: 'ignore',
        windowsHide: true,
      });
      stopped = !res.error && res.status === 0;
      if (!stopped) {
        const immRes = this.spawnSyncFn(bins.pgCtl, ['-D', dataDir, '-m', 'immediate', 'stop'], {
          timeout: 8_000,
          stdio: 'ignore',
          windowsHide: true,
        });
        stopped = !immRes.error && immRes.status === 0;
      }
    }
    if (!stopped && fs.existsSync(pidFile)) {
      this.killPostmasterPidFile(dataDir);
      stopped = !fs.existsSync(pidFile);
    }
    this.running = false;
    this.activeBinaries = null;
    return stopped;
  }
}
