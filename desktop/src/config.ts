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
  desktopAuthToken: string;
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

export function resolveDesktopBundledNodeDir(
  cfg: Pick<DesktopConfig, 'isPackaged' | 'resourcesPath'>,
  options?: { platform?: NodeJS.Platform; existsSyncFn?: (candidate: string) => boolean }
): string | null {
  if (!cfg.isPackaged || !cfg.resourcesPath) return null;
  const platform = options?.platform ?? process.platform;
  const checkExists = options?.existsSyncFn ?? isExistingFile;
  const baseDir = path.join(cfg.resourcesPath, 'bundled-node');
  if (platform === 'win32') {
    const nodeExe = path.win32.join(baseDir, 'node.exe');
    return checkExists(nodeExe) ? baseDir : null;
  }
  const binDir = path.posix.join(baseDir, 'bin');
  const nodeBin = path.posix.join(binDir, 'node');
  return checkExists(nodeBin) ? binDir : null;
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
  desktopAuthToken?: string;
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
    desktopAuthToken:
      params.desktopAuthToken || String(env.CARMEN_DESKTOP_AUTH_TOKEN || '').trim() || crypto.randomBytes(32).toString('hex'),
  };
}

export function getOsChromiumCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  if (platform === 'win32') {
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const candidates = [
      path.win32.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ];
    if (env.LOCALAPPDATA) {
      candidates.push(path.win32.join(env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
    return candidates;
  }
  if (platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    ];
  }
  if (platform === 'linux') {
    return [
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/usr/bin/google-chrome',
      '/usr/bin/microsoft-edge',
    ];
  }
  return [];
}

function isExistingFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function resolveDesktopChromiumPath(
  env: NodeJS.ProcessEnv = process.env,
  options?: {
    platform?: NodeJS.Platform;
    existsSyncFn?: (candidate: string) => boolean;
  }
): string | null {
  const explicit = String(env.CHROMIUM_PATH || '').trim();
  if (explicit) return explicit;
  const platform = options?.platform ?? process.platform;
  const checkExists = options?.existsSyncFn ?? isExistingFile;
  for (const candidate of getOsChromiumCandidates(platform, env)) {
    if (checkExists(candidate)) return candidate;
  }
  return null;
}

function isLoopbackPostgresUrlWithoutTls(databaseUrl: string, baseEnv: NodeJS.ProcessEnv): boolean {
  try {
    const parsed = new URL(databaseUrl);
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    if (!isLoopback) return false;
    const sslMode = String(parsed.searchParams.get('sslmode') || baseEnv.PGSSLMODE || '').trim().toLowerCase();
    return sslMode === 'disable';
  } catch {
    return false;
  }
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
    CARMEN_DESKTOP_AUTH_TOKEN: cfg.desktopAuthToken,
  };
  const bundledNodeDir = resolveDesktopBundledNodeDir(cfg);
  if (bundledNodeDir) {
    const pathKey = Object.keys(out).find((k) => k.toLowerCase() === 'path') || 'PATH';
    const currentPath = String(out[pathKey] || '');
    out[pathKey] = currentPath ? `${bundledNodeDir}${path.delimiter}${currentPath}` : bundledNodeDir;
  }
  if (cfg.ollamaBaseUrl) {
    out.OLLAMA_BASE_URL = cfg.ollamaBaseUrl;
  }
  if (!String(baseEnv.PGSSL_ALLOW_INSECURE_IN_PROD || '').trim() && isLoopbackPostgresUrlWithoutTls(databaseUrl, baseEnv)) {
    out.PGSSL_ALLOW_INSECURE_IN_PROD = '1';
  }

  const chromiumPath = resolveDesktopChromiumPath(baseEnv);
  if (chromiumPath) {
    out.CHROMIUM_PATH = chromiumPath;
  } else if (!String(baseEnv.CHROMIUM_PATH || '').trim()) {
    delete out.CHROMIUM_PATH;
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
