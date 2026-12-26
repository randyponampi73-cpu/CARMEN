import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { DATA_DIR } from '../db';
import { scrubSecrets, validateCustomBaseUrl } from '../security';

const execFileAsync = promisify(execFile);

const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/-]{1,120}$/;

export interface PrivateSkillsSyncResult {
  configured: boolean;
  ok: boolean;
  targetDir: string;
  action: 'skipped' | 'cloned' | 'updated' | 'error';
  message?: string;
}

export function isValidGitBranchRef(branch: string): boolean {
  const clean = branch.trim();
  if (!clean || clean.startsWith('-') || clean.startsWith('/') || clean.endsWith('/') || clean.includes('..') || clean.includes('@{')) {
    return false;
  }
  return SAFE_GIT_REF_RE.test(clean);
}

/**
 * Resolves the active built-in skills root directory dynamically at runtime:
 * 1) Explicit CARMEN_BUILTIN_SKILLS_DIR override
 * 2) Local ./skills directory if present on disk (backward-compatible local mount)
 * 3) <DATA_DIR>/builtin-skills when private repo URL is configured or already synced
 * 4) Fallback <cwd>/skills (gracefully produces 0 skills when absent)
 */
export function resolveBuiltinSkillsRoot(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env.CARMEN_BUILTIN_SKILLS_DIR?.trim();
  if (configured) return path.resolve(configured);

  const localSkillsDir = path.resolve(process.cwd(), 'skills');
  if (fs.existsSync(localSkillsDir)) {
    return localSkillsDir;
  }

  const syncedSkillsDir = path.resolve(DATA_DIR, 'builtin-skills');
  if (env.CARMEN_BUILTIN_SKILLS_REPO_URL?.trim() || fs.existsSync(syncedSkillsDir)) {
    return syncedSkillsDir;
  }

  return localSkillsDir;
}

function validatePrivateSkillsRepoUrl(
  rawUrl: string,
  allowLocalRepo: boolean
): { ok: true; url: string; isLocal: boolean } | { ok: false; error: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('-') || /[\r\n\0]/.test(trimmed)) {
    return { ok: false, error: 'URL repo skill bawaan tidak valid.' };
  }

  // Allow local filesystem / file:// URLs strictly when explicitly opted in (unit tests)
  if (allowLocalRepo) {
    if (trimmed.startsWith('file://')) {
      return { ok: true, url: trimmed, isLocal: true };
    }
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) && path.isAbsolute(trimmed) && fs.existsSync(trimmed)) {
      return { ok: true, url: trimmed, isLocal: true };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'URL repo skill bawaan bukan URL HTTPS yang valid.' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'CARMEN_BUILTIN_SKILLS_REPO_URL wajib menggunakan HTTPS.' };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      error: 'Jangan menyematkan token/kredensial di dalam URL repo. Gunakan CARMEN_BUILTIN_SKILLS_GIT_TOKEN.',
    };
  }
  const ssrfCheck = validateCustomBaseUrl(trimmed);
  if (!ssrfCheck.valid) {
    return { ok: false, error: ssrfCheck.error || 'URL repo skill bawaan diblokir oleh kebijakan SSRF.' };
  }
  return { ok: true, url: parsed.toString(), isLocal: false };
}

function createAskPassScript(token: string): { scriptPath: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'carmen-skills-askpass-'));
  const scriptPath = path.join(dir, 'askpass.sh');
  const script = [
    '#!/usr/bin/env sh',
    'case "$1" in',
    '  *Username*|*username*) printf "%s\\n" "x-access-token" ;;',
    '  *) printf "%s\\n" "$CARMEN_SKILLS_ASKPASS_TOKEN" ;;',
    'esac',
    '',
  ].join('\n');
  fs.writeFileSync(scriptPath, script, { mode: 0o700 });
  void token;
  return {
    scriptPath,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup
      }
    },
  };
}

let inFlightSync: Promise<PrivateSkillsSyncResult> | null = null;

/**
 * Clones or updates the private built-in skills Git repository without ever embedding
 * the access token in remote URLs, .git/config, command arguments, or logs.
 */
export async function syncPrivateBuiltinSkillsRepoAsync(options?: {
  repoUrl?: string;
  branch?: string;
  gitToken?: string;
  targetDir?: string;
  allowLocalRepo?: boolean;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}): Promise<PrivateSkillsSyncResult> {
  const env = options?.env ?? process.env;
  const rawRepoUrl = (options?.repoUrl ?? env.CARMEN_BUILTIN_SKILLS_REPO_URL ?? '').trim();
  const targetDir = path.resolve(options?.targetDir ?? path.join(DATA_DIR, 'builtin-skills'));

  if (!rawRepoUrl) {
    return { configured: false, ok: true, targetDir, action: 'skipped' };
  }

  // Only coalesce default global sync calls
  const isDefaultCall = !options?.repoUrl && !options?.targetDir;
  if (isDefaultCall && inFlightSync) {
    return inFlightSync;
  }

  const run = async (): Promise<PrivateSkillsSyncResult> => {
    const branch = (options?.branch ?? env.CARMEN_BUILTIN_SKILLS_REPO_BRANCH ?? 'main').trim() || 'main';
    if (!isValidGitBranchRef(branch)) {
      return {
        configured: true,
        ok: false,
        targetDir,
        action: 'error',
        message: 'CARMEN_BUILTIN_SKILLS_REPO_BRANCH tidak valid.',
      };
    }

    const urlCheck = validatePrivateSkillsRepoUrl(rawRepoUrl, Boolean(options?.allowLocalRepo));
    if (!urlCheck.ok) {
      return {
        configured: true,
        ok: false,
        targetDir,
        action: 'error',
        message: urlCheck.error,
      };
    }

    const token = (options?.gitToken ?? env.CARMEN_BUILTIN_SKILLS_GIT_TOKEN ?? '').trim();
    const secretsToScrub = token ? [token] : [];
    const timeoutMs = options?.timeoutMs ?? 60_000;
    const askPass = token ? createAskPassScript(token) : null;

    const gitEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ALLOW_PROTOCOL: urlCheck.isLocal ? 'file:https' : 'https',
      ...(askPass
        ? {
            GIT_ASKPASS: askPass.scriptPath,
            CARMEN_SKILLS_ASKPASS_TOKEN: token,
          }
        : {}),
    };

    try {
      const gitMetaDir = path.join(targetDir, '.git');
      const parentDir = path.dirname(targetDir);
      fs.mkdirSync(parentDir, { recursive: true });

      if (fs.existsSync(gitMetaDir)) {
        await execFileAsync(
          'git',
          ['-C', targetDir, '-c', 'core.symlinks=false', 'fetch', '--depth', '1', 'origin', branch],
          { env: gitEnv, timeout: timeoutMs }
        );
        await execFileAsync(
          'git',
          ['-C', targetDir, '-c', 'core.symlinks=false', 'reset', '--hard', 'FETCH_HEAD'],
          { env: gitEnv, timeout: timeoutMs }
        );
        await execFileAsync(
          'git',
          ['-C', targetDir, 'clean', '-fd'],
          { env: gitEnv, timeout: timeoutMs }
        );
        return { configured: true, ok: true, targetDir, action: 'updated' };
      }

      if (fs.existsSync(targetDir)) {
        fs.rmSync(targetDir, { recursive: true, force: true });
      }
      await execFileAsync(
        'git',
        [
          'clone',
          '--depth',
          '1',
          '--single-branch',
          '--branch',
          branch,
          '-c',
          'core.symlinks=false',
          '--',
          urlCheck.url,
          targetDir,
        ],
        { env: gitEnv, timeout: timeoutMs }
      );
      return { configured: true, ok: true, targetDir, action: 'cloned' };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      return {
        configured: true,
        ok: false,
        targetDir,
        action: 'error',
        message: scrubSecrets(rawMsg, secretsToScrub).slice(0, 400),
      };
    } finally {
      askPass?.cleanup();
    }
  };

  if (isDefaultCall) {
    inFlightSync = run().finally(() => {
      inFlightSync = null;
    });
    return inFlightSync;
  }
  return run();
}
