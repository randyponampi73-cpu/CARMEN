import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ensureProjectGitRepoAsync } from './gitService';

const execFileAsync = promisify(execFile);

export interface SubagentWorktreeHandle {
  projectId: string;
  subagentId: string;
  repoDir: string;
  worktreeDir: string;
  branchName: string;
}

const CONFINED_GIT_FLAGS = [
  '-c', 'extensions.worktreeConfig=false',
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.symlinks=false',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.quotePath=false',
  '-c', 'core.pager=cat',
  '-c', 'core.editor=false',
  '-c', 'core.sshCommand=false',
  '-c', 'core.askPass=',
  '-c', 'core.bare=false',
  '-c', 'core.gitProxy=false',
  '-c', 'core.attributesFile=',
  '-c', 'core.excludesFile=',
  '-c', 'user.name=CARMEN Subagent',
  '-c', 'user.email=subagent@carmen.local',
];

function safeWorktreeRoot(projectId: string): string {
  const safeProject = projectId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return path.join(os.tmpdir(), 'carmen-worktrees', safeProject);
}

function safeGitEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: '/tmp',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1',
  };
}

async function runConfinedGit(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return await execFileAsync('git', [...CONFINED_GIT_FLAGS, ...args], {
    cwd,
    env: safeGitEnv(),
    timeout: 20_000,
    maxBuffer: 2 * 1024 * 1024,
  });
}

/**
 * Creates a CARMEN-managed linked Git worktree under `/tmp/carmen-worktrees/<projectId>/<subagentId>`
 * with strict confinement flags, without relaxing `assertSafeWorkspaceGitConfig` on user repositories.
 */
export async function createSubagentWorktreeAsync(
  projectId: string,
  subagentId: string
): Promise<{ ok: boolean; handle?: SubagentWorktreeHandle; reason?: string }> {
  const safeSubId = subagentId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48);
  const branchName = `carmen-sub-${safeSubId}`;
  let repoDir: string;
  try {
    repoDir = await ensureProjectGitRepoAsync(projectId);
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Gagal menyiapkan repositori Git proyek.',
    };
  }

  // Ensure repo has at least one commit before creating a linked worktree
  try {
    await runConfinedGit(repoDir, ['rev-parse', '--verify', 'HEAD']);
  } catch {
    return {
      ok: false,
      reason: 'Repositori Git proyek belum memiliki commit awal sehingga worktree belum dapat dibuat.',
    };
  }

  const rootDir = safeWorktreeRoot(projectId);
  fs.mkdirSync(rootDir, { recursive: true });
  const worktreeDir = path.join(rootDir, safeSubId);
  fs.rmSync(worktreeDir, { recursive: true, force: true });

  try {
    await runConfinedGit(repoDir, ['worktree', 'add', '-B', branchName, worktreeDir, 'HEAD']);
    return {
      ok: true,
      handle: { projectId, subagentId: safeSubId, repoDir, worktreeDir, branchName },
    };
  } catch (err) {
    fs.rmSync(worktreeDir, { recursive: true, force: true });
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'Gagal membuat git worktree terisolasi.',
    };
  }
}

export async function collectWorktreeModifiedFilesAsync(
  handle: SubagentWorktreeHandle
): Promise<string[]> {
  try {
    const { stdout } = await runConfinedGit(handle.worktreeDir, ['status', '--porcelain', '-uall']);
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => line.slice(3).replace(/^"|"$/g, '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Commits any changes inside the subagent's worktree branch and merges them back into `repoDir`.
 * On conflict, cleanly aborts the merge and returns the list of conflicted files.
 */
export async function mergeSubagentWorktreeAsync(
  handle: SubagentWorktreeHandle,
  commitMessage?: string
): Promise<{
  ok: boolean;
  merged: boolean;
  modifiedFiles: string[];
  conflictFiles: string[];
  error?: string;
}> {
  const modifiedFiles = await collectWorktreeModifiedFilesAsync(handle);
  if (modifiedFiles.length === 0) {
    return { ok: true, merged: false, modifiedFiles: [], conflictFiles: [] };
  }
  const msg = (commitMessage || `subagent: ${handle.subagentId}`).slice(0, 200);
  try {
    await runConfinedGit(handle.worktreeDir, ['add', '-A']);
    await runConfinedGit(handle.worktreeDir, ['commit', '-m', msg]);
  } catch (err) {
    return {
      ok: false,
      merged: false,
      modifiedFiles,
      conflictFiles: [],
      error: err instanceof Error ? err.message : 'Gagal commit perubahan pada worktree subagent.',
    };
  }

  try {
    await runConfinedGit(handle.repoDir, ['merge', '--no-ff', '--no-edit', handle.branchName]);
    return { ok: true, merged: true, modifiedFiles, conflictFiles: [] };
  } catch (err) {
    let conflictFiles: string[];
    try {
      const { stdout } = await runConfinedGit(handle.repoDir, ['diff', '--name-only', '--diff-filter=U']);
      conflictFiles = stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      conflictFiles = [];
    }
    await runConfinedGit(handle.repoDir, ['merge', '--abort']).catch(() => {});
    return {
      ok: false,
      merged: false,
      modifiedFiles,
      conflictFiles,
      error:
        conflictFiles.length > 0
          ? `Konflik merge pada worktree subagent (${conflictFiles.join(', ')}).`
          : err instanceof Error
            ? err.message
            : 'Gagal menggabungkan branch worktree subagent.',
    };
  }
}

export async function cleanupSubagentWorktreeAsync(handle: SubagentWorktreeHandle): Promise<void> {
  await runConfinedGit(handle.repoDir, ['worktree', 'remove', '--force', handle.worktreeDir]).catch(() => {});
  fs.rmSync(handle.worktreeDir, { recursive: true, force: true });
  await runConfinedGit(handle.repoDir, ['worktree', 'prune']).catch(() => {});
  await runConfinedGit(handle.repoDir, ['branch', '-D', handle.branchName]).catch(() => {});
}
