import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export const DEFAULT_PUBLIC_BUILTIN_SKILLS_REPO_URL =
  'https://github.com/randyponampi73-cpu/CARMEN-skills.git';
export const DEFAULT_PUBLIC_BUILTIN_SKILLS_REPO_BRANCH = 'main';

export interface DesktopConfig {
  userDataDir: string;
  dataDir: string;
  pgDataDir: string;
  appRootDir: string;
  isPackaged: boolean;
  resourcesPath: string | null;
  port: number;
  pgPort: number;
  externalDatabaseUrl: string | null;
  ollamaBaseUrl: string | null;
  encryptionSecret: string;
  sessionSecret: string;
}

export interface DesktopBuiltinSkillsResolution {
  mode: 'explicit-dir' | 'packaged-bundled' | 'public-repo-default' | 'explicit-repo';
  builtinSkillsDir?: string;
  builtinSkillsRepoUrl?: string;
  builtinSkillsRepoBranch?: string;
}

function isNonEmptyDirectory(dirPath: string): boolean {
  try {
    const stat = fs.statSync(dirPath);
    if (!stat.isDirectory()) return false;
    return fs.readdirSync(dirPath).some((entry) => !entry.startsWith('.'));
  } catch {
    return false;
  }
}

export function resolveDesktopBuiltinSkillsEnv(
  cfg: Pick<DesktopConfig, 'isPackaged' | 'resourcesPath'>,
  baseEnv: NodeJS.ProcessEnv = process.env
): DesktopBuiltinSkillsResolution {
  const explicitDir = String(baseEnv.CARMEN_BUILTIN_SKILLS_DIR || '').trim();
  if (explicitDir) {
    return {
      mode: 'explicit-dir',
      builtinSkillsDir: explicitDir,
    };
  }

  if (cfg.isPackaged && cfg.resourcesPath) {
    const bundledSkillsDir = path.join(cfg.resourcesPath, 'builtin-skills');
    if (isNonEmptyDirectory(bundledSkillsDir)) {
      return {
        mode: 'packaged-bundled',
        builtinSkillsDir: bundledSkillsDir,
      };
    }
  }

  const explicitRepoUrl = String(baseEnv.CARMEN_BUILTIN_SKILLS_REPO_URL || '').trim();
  const explicitBranch = String(baseEnv.CARMEN_BUILTIN_SKILLS_REPO_BRANCH || '').trim();
  if (explicitRepoUrl) {
    return {
      mode: 'explicit-repo',
      builtinSkillsRepoUrl: explicitRepoUrl,
      ...(explicitBranch ? { builtinSkillsRepoBranch: explicitBranch } : {}),
    };
  }

  return {
    mode: 'public-repo-default',
    builtinSkillsRepoUrl: DEFAULT_PUBLIC_BUILTIN_SKILLS_REPO_URL,
    builtinSkillsRepoBranch: explicitBranch || DEFAULT_PUBLIC_BUILTIN_SKILLS_REPO_BRANCH,
  };
}

export async function pickFreeLoopbackPort(host = '127.0.0.1'): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, host, () => {
      const addr = server.address();
      if (!addr || typeof addr !== 'object') {
        server.close(() => reject(new Error('Gagal mendapatkan port loopback acak.')));
        return;
      }
      const { port } = addr;
      server.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

export function buildDesktopConfig(params: {
  userDataDir: string;
  appRootDir: string;
  isPackaged?: boolean;
  resourcesPath?: string | null;
  port: number;
  pgPort: number;
  encryptionSecret?: string;
  sessionSecret?: string;
  env?: NodeJS.ProcessEnv;
}): DesktopConfig {
  const env = params.env ?? process.env;
  const userDataDir = path.resolve(params.userDataDir);
  const resourcesRaw = params.resourcesPath ? String(params.resourcesPath).trim() : '';
  const externalRaw = String(env.CARMEN_DESKTOP_DATABASE_URL || env.DATABASE_URL || '').trim();
  const ollamaRaw = String(env.OLLAMA_BASE_URL || '').trim();

  return {
    userDataDir,
    dataDir: path.join(userDataDir, 'data'),
    pgDataDir: path.join(userDataDir, 'postgres-data'),
    appRootDir: path.resolve(params.appRootDir),
    isPackaged: Boolean(params.isPackaged),
    resourcesPath: resourcesRaw ? path.resolve(resourcesRaw) : null,
    port: params.port,
    pgPort: params.pgPort,
    externalDatabaseUrl: externalRaw || null,
    ollamaBaseUrl: ollamaRaw || null,
    encryptionSecret:
      params.encryptionSecret || String(env.ENCRYPTION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex'),
    sessionSecret:
      params.sessionSecret || String(env.SESSION_SECRET || '').trim() || crypto.randomBytes(32).toString('hex'),
  };
}

export function buildDesktopBackendEnv(
  cfg: DesktopConfig,
  databaseUrl: string,
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const appUrl = `http://127.0.0.1:${cfg.port}`;
  const out: NodeJS.ProcessEnv = {
    ...baseEnv,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(cfg.port),
    APP_URL: appUrl,
    CARMEN_DOMAIN: `127.0.0.1:${cfg.port}`,
    CARMEN_DESKTOP_MODE: '1',
    CARMEN_EMBEDDED: '0',
    CARMEN_ENABLE_DEMO: '0',
    CARMEN_SANDBOX_FREE: 'host',
    CARMEN_SANDBOX_OFFLINE_ONLY: '0',
    CARMEN_TRUST_PROXY: '0',
    CARMEN_DATA_DIR: cfg.dataDir,
    CARMEN_DB_DRIVER: 'postgres',
    DATABASE_URL: databaseUrl,
    ENCRYPTION_SECRET: cfg.encryptionSecret,
    SESSION_SECRET: cfg.sessionSecret,
  };
  if (cfg.ollamaBaseUrl) {
    out.OLLAMA_BASE_URL = cfg.ollamaBaseUrl;
  }

  const skillsEnv = resolveDesktopBuiltinSkillsEnv(cfg, baseEnv);
  if (skillsEnv.mode === 'explicit-dir') {
    out.CARMEN_BUILTIN_SKILLS_DIR = skillsEnv.builtinSkillsDir;
  } else if (skillsEnv.mode === 'packaged-bundled') {
    out.CARMEN_BUILTIN_SKILLS_DIR = skillsEnv.builtinSkillsDir;
    if (!String(baseEnv.CARMEN_BUILTIN_SKILLS_REPO_URL || '').trim()) {
      delete out.CARMEN_BUILTIN_SKILLS_REPO_URL;
    }
  } else {
    if (!String(baseEnv.CARMEN_BUILTIN_SKILLS_DIR || '').trim()) {
      delete out.CARMEN_BUILTIN_SKILLS_DIR;
    }
    out.CARMEN_BUILTIN_SKILLS_REPO_URL = skillsEnv.builtinSkillsRepoUrl;
    if (skillsEnv.builtinSkillsRepoBranch) {
      out.CARMEN_BUILTIN_SKILLS_REPO_BRANCH = skillsEnv.builtinSkillsRepoBranch;
    }
  }

  return out;
}

export function buildLoopbackUrl(port: number): string {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Port desktop tidak valid: ${port}`);
  }
  return `http://127.0.0.1:${port}`;
}
