import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import { scrubSecrets, validateSandboxCommand } from '../security';
import { projectRuntime } from './sandbox';

export interface BackgroundProcessInfo {
  processId: string;
  projectId: string;
  cmd: string;
  pid: number | null;
  status: 'running' | 'exited' | 'stopped';
  exitCode: number | null;
  startedAt: string;
  stoppedAt: string | null;
}

interface BackgroundProcessEntry extends BackgroundProcessInfo {
  child: ChildProcess;
  logLines: string[];
  logBytes: number;
  lastActivityAt: number;
  idleTimer: ReturnType<typeof setTimeout>;
  activeSecrets: string[];
}

const MAX_CONCURRENT_PER_PROJECT = 3;
const MAX_LOG_BYTES = 64 * 1024;
const IDLE_TTL_MS = 10 * 60_000;
const ALLOWED_BG_BINARIES = new Set(['node', 'npm', 'npx', 'tsx']);

const processesById = new Map<string, BackgroundProcessEntry>();

function appendLog(entry: BackgroundProcessEntry, chunk: string): void {
  const scrubbed = scrubSecrets(chunk, entry.activeSecrets);
  const parts = scrubbed.split(/\r?\n/);
  for (const part of parts) {
    if (!part) continue;
    entry.logLines.push(part);
    entry.logBytes += part.length + 1;
  }
  while (entry.logBytes > MAX_LOG_BYTES && entry.logLines.length > 0) {
    const removed = entry.logLines.shift()!;
    entry.logBytes = Math.max(0, entry.logBytes - (removed.length + 1));
  }
  entry.lastActivityAt = Date.now();
}

function resetIdleTimer(entry: BackgroundProcessEntry): void {
  clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => {
    void stopBackgroundProcessAsync(entry.projectId, entry.processId);
  }, IDLE_TTL_MS);
  entry.idleTimer.unref?.();
}

function buildSafeProcessEnv(projectId: string): Record<string, string> {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: '/tmp',
    NODE_ENV: process.env.NODE_ENV || 'development',
    CI: 'true',
    NO_COLOR: '1',
    CARMEN_BG_PROJECT_ID: projectId,
  };
}

/**
 * Starts a sandboxed background process confined to the project's workspace directory.
 * Always validates the command with `validateSandboxCommand` (never bypasses sandbox allowlist)
 * and enforces max 3 concurrent processes per project, 64 KB log ring buffer, and 10-min idle TTL.
 */
export async function startBackgroundProcessAsync(params: {
  projectId: string;
  cmd: string;
  activeSecrets?: string[];
  allowFreeHost?: boolean;
}): Promise<{ ok: boolean; process?: BackgroundProcessInfo; error?: string }> {
  const cleanCmd = String(params.cmd || '').trim();
  if (!cleanCmd) {
    return { ok: false, error: 'Perintah proses latar tidak boleh kosong.' };
  }

  const activeForProject = listBackgroundProcesses(params.projectId).filter((p) => p.status === 'running');
  if (activeForProject.length >= MAX_CONCURRENT_PER_PROJECT) {
    return {
      ok: false,
      error: `Batas maksimal ${MAX_CONCURRENT_PER_PROJECT} proses latar aktif per proyek tercapai. Hentikan salah satu proses terlebih dahulu.`,
    };
  }

  const validation = validateSandboxCommand(cleanCmd);
  if (!validation.allowed) {
    return {
      ok: false,
      error: validation.reason || 'Perintah proses latar ditolak oleh kebijakan sandbox.',
    };
  }

  // Explicitly block background-escape shell chaining (`&`, `;`, `&&`, `||`, `|`, quotes) in background runner
  if (/[;&|`$<>'"]/.test(cleanCmd)) {
    return {
      ok: false,
      error: 'Perintah proses latar hanya mengizinkan satu perintah langsung tanpa chaining shell atau tanda kutip (;, &&, ||, |, &).',
    };
  }

  const tokens = cleanCmd.split(/\s+/).filter(Boolean);
  const binary = tokens[0] || '';
  const safeArgs = tokens.slice(1);
  if (!ALLOWED_BG_BINARIES.has(binary)) {
    return {
      ok: false,
      error: `Binary "${binary}" tidak diizinkan untuk proses latar. Gunakan: ${Array.from(ALLOWED_BG_BINARIES).join(', ')}.`,
    };
  }

  const workspaceDir = await projectRuntime.syncWorkspaceToDiskAsync(params.projectId);
  const processId = `bg_${crypto.randomUUID().slice(0, 10)}`;

  let child: ChildProcess;
  try {
    child = spawn(binary, safeArgs, {
      cwd: workspaceDir,
      env: buildSafeProcessEnv(params.projectId),
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      detached: true,
    });
  } catch (err) {
    return {
      ok: false,
      error: scrubSecrets(err instanceof Error ? err.message : String(err), params.activeSecrets ?? []),
    };
  }

  const entry: BackgroundProcessEntry = {
    processId,
    projectId: params.projectId,
    cmd: cleanCmd,
    pid: child.pid ?? null,
    status: 'running',
    exitCode: null,
    startedAt: new Date().toISOString(),
    stoppedAt: null,
    child,
    logLines: [],
    logBytes: 0,
    lastActivityAt: Date.now(),
    idleTimer: setTimeout(() => {
      void stopBackgroundProcessAsync(params.projectId, processId);
    }, IDLE_TTL_MS),
    activeSecrets: params.activeSecrets ?? [],
  };
  entry.idleTimer.unref?.();
  processesById.set(processId, entry);

  child.stdout?.on('data', (buf: Buffer) => {
    appendLog(entry, buf.toString('utf8'));
    resetIdleTimer(entry);
  });
  child.stderr?.on('data', (buf: Buffer) => {
    appendLog(entry, buf.toString('utf8'));
    resetIdleTimer(entry);
  });
  child.on('error', (err) => {
    appendLog(entry, `[error] ${err.message}`);
    entry.status = 'exited';
    entry.stoppedAt = new Date().toISOString();
    clearTimeout(entry.idleTimer);
  });
  child.on('close', (code) => {
    if (entry.status === 'running') {
      entry.status = 'exited';
    }
    entry.exitCode = code ?? null;
    entry.stoppedAt = entry.stoppedAt ?? new Date().toISOString();
    clearTimeout(entry.idleTimer);
  });
  child.unref?.();

  return {
    ok: true,
    process: {
      processId: entry.processId,
      projectId: entry.projectId,
      cmd: entry.cmd,
      pid: entry.pid,
      status: entry.status,
      exitCode: entry.exitCode,
      startedAt: entry.startedAt,
      stoppedAt: entry.stoppedAt,
    },
  };
}

export function listBackgroundProcesses(projectId: string): BackgroundProcessInfo[] {
  const items: BackgroundProcessInfo[] = [];
  for (const entry of processesById.values()) {
    if (entry.projectId !== projectId) continue;
    items.push({
      processId: entry.processId,
      projectId: entry.projectId,
      cmd: entry.cmd,
      pid: entry.pid,
      status: entry.status,
      exitCode: entry.exitCode,
      startedAt: entry.startedAt,
      stoppedAt: entry.stoppedAt,
    });
  }
  return items;
}

export function readBackgroundProcessLogs(
  projectId: string,
  processId: string,
  tailLines = 80
): { ok: boolean; status?: string; exitCode?: number | null; logs?: string; error?: string } {
  const entry = processesById.get(processId);
  if (!entry || entry.projectId !== projectId) {
    return { ok: false, error: `Proses latar "${processId}" tidak ditemukan di proyek ini.` };
  }
  entry.lastActivityAt = Date.now();
  const safeTail = Math.max(1, Math.min(300, Math.floor(tailLines)));
  const slice = entry.logLines.slice(-safeTail);
  return {
    ok: true,
    status: entry.status,
    exitCode: entry.exitCode,
    logs: slice.join('\n') || '(belum ada output log)',
  };
}

export async function stopBackgroundProcessAsync(
  projectId: string,
  processId: string
): Promise<{ ok: boolean; stopped: boolean; error?: string }> {
  const entry = processesById.get(processId);
  if (!entry || entry.projectId !== projectId) {
    return { ok: false, stopped: false, error: `Proses latar "${processId}" tidak ditemukan di proyek ini.` };
  }
  clearTimeout(entry.idleTimer);
  const wasRunning = entry.status === 'running';
  if (wasRunning && entry.pid) {
    try {
      process.kill(-entry.pid, 'SIGTERM');
    } catch {
      try {
        entry.child.kill('SIGTERM');
      } catch {
        // Already exited
      }
    }
    await new Promise<void>((resolve) => {
      const waitTimer = setTimeout(() => {
        if (entry.pid) {
          try {
            process.kill(-entry.pid, 'SIGKILL');
          } catch {
            try {
              entry.child.kill('SIGKILL');
            } catch {
              // Already gone
            }
          }
        }
        resolve();
      }, 1500);
      waitTimer.unref?.();
      if (entry.child.exitCode !== null) {
        clearTimeout(waitTimer);
        resolve();
        return;
      }
      entry.child.once('close', () => {
        clearTimeout(waitTimer);
        resolve();
      });
    });
  }
  entry.status = 'stopped';
  entry.stoppedAt = new Date().toISOString();
  processesById.delete(processId);
  return { ok: true, stopped: wasRunning };
}

export function stopAllBackgroundProcessesForProject(projectId: string): number {
  let count = 0;
  for (const [id, entry] of Array.from(processesById.entries())) {
    if (entry.projectId !== projectId) continue;
    clearTimeout(entry.idleTimer);
    if (entry.pid) {
      try {
        process.kill(-entry.pid, 'SIGKILL');
      } catch {
        try {
          entry.child.kill('SIGKILL');
        } catch {
          // Best effort
        }
      }
    }
    entry.status = 'stopped';
    entry.stoppedAt = new Date().toISOString();
    processesById.delete(id);
    count += 1;
  }
  return count;
}

export function stopAllBackgroundProcesses(): number {
  let count = 0;
  for (const [id, entry] of Array.from(processesById.entries())) {
    clearTimeout(entry.idleTimer);
    if (entry.pid) {
      try {
        process.kill(-entry.pid, 'SIGKILL');
      } catch {
        try {
          entry.child.kill('SIGKILL');
        } catch {
          // Best effort
        }
      }
    }
    processesById.delete(id);
    count += 1;
  }
  return count;
}
