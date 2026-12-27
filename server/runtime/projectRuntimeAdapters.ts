import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

export type ProjectRuntimeAdapterId =
  | 'node-web'
  | 'node-api-worker'
  | 'python-fastapi'
  | 'python-django'
  | 'go-service'
  | 'php-laravel'
  | 'java-service'
  | 'rust-service'
  | 'dotnet-service'
  | 'cli-library'
  | 'mobile-expo';

export type ProjectRuntimeCategory = 'web' | 'backend' | 'worker' | 'cli' | 'mobile';

export interface ToolchainProbeResult {
  binary: string;
  available: boolean;
  version: string | null;
  path: string | null;
}

export interface ApkBuildCapability {
  available: boolean;
  reason: string;
  androidHome: string | null;
  sdkmanagerFound: boolean;
  gradleFound: boolean;
  javaFound: boolean;
  easFound: boolean;
}

export interface RuntimeCommands {
  install: string | null;
  build: string | null;
  test: string | null;
  start: string | null;
  dev: string | null;
  lint: string | null;
}

export interface ProjectRuntimeValidationResult {
  ok: boolean;
  checks: string[];
  issues: string[];
}

export interface ProjectRuntimeAdapter {
  id: ProjectRuntimeAdapterId;
  displayName: string;
  category: ProjectRuntimeCategory;
  language: string;
  defaultPort: number;
  containerImage: string;
  supportsWebPreview: boolean;
  supportsHttpHealthPreview: boolean;
  requiredBinaries: readonly string[];
  optionalServices: readonly ('postgres' | 'redis')[];
  lockfiles: readonly string[];
  detect(paths: readonly string[], stack?: string): number;
  getCommands(paths: readonly string[]): RuntimeCommands;
  validateFiles(files: ReadonlyArray<{ path: string; content: string }>): ProjectRuntimeValidationResult;
}

export interface RuntimeAdapterSummary {
  id: ProjectRuntimeAdapterId;
  displayName: string;
  category: ProjectRuntimeCategory;
  language: string;
  defaultPort: number;
  containerImage: string;
  supportsWebPreview: boolean;
  supportsHttpHealthPreview: boolean;
  requiredBinaries: readonly string[];
  optionalServices: readonly ('postgres' | 'redis')[];
  toolchainReady: boolean;
  toolchains: ToolchainProbeResult[];
}

const probeCache = new Map<string, ToolchainProbeResult>();

export function probeBinaryToolchain(binary: string, forceRefresh = false): ToolchainProbeResult {
  if (!forceRefresh && probeCache.has(binary)) {
    return probeCache.get(binary)!;
  }
  const versionFlag = binary === 'go' ? 'version' : binary === 'java' || binary === 'javac' ? '-version' : '--version';
  let result: ToolchainProbeResult = {
    binary,
    available: false,
    version: null,
    path: null,
  };
  try {
    const whichCmd = process.platform === 'win32' ? 'where' : 'which';
    const whichRes = spawnSync(whichCmd, [binary], { encoding: 'utf8', timeout: 2500 });
    const resolvedPath = whichRes.status === 0 ? (whichRes.stdout || '').split(/\r?\n/)[0]?.trim() || null : null;
    if (resolvedPath) {
      const verRes = spawnSync(binary, [versionFlag], { encoding: 'utf8', timeout: 3500 });
      const raw = `${verRes.stdout || ''}\n${verRes.stderr || ''}`.trim();
      const firstLine = raw.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim() || null;
      result = {
        binary,
        available: true,
        version: firstLine ? firstLine.slice(0, 120) : 'installed',
        path: resolvedPath,
      };
    }
  } catch {
    result = { binary, available: false, version: null, path: null };
  }
  probeCache.set(binary, result);
  return result;
}

export function probeApkBuildCapability(): ApkBuildCapability {
  const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || null;
  const sdkDirExists = Boolean(androidHome && existsSync(androidHome));
  const sdkmanager = probeBinaryToolchain('sdkmanager');
  const gradle = probeBinaryToolchain('gradle');
  const java = probeBinaryToolchain('java');
  const eas = probeBinaryToolchain('eas');

  const localAvailable = sdkDirExists && (sdkmanager.available || gradle.available) && java.available;
  if (localAvailable) {
    return {
      available: true,
      reason: 'Android SDK, Java, dan toolchain Gradle/sdkmanager terdeteksi.',
      androidHome,
      sdkmanagerFound: sdkmanager.available,
      gradleFound: gradle.available,
      javaFound: java.available,
      easFound: eas.available,
    };
  }
  if (eas.available) {
    return {
      available: false,
      reason: 'EAS CLI terdeteksi, tetapi build APK lokal membutuhkan Android SDK (ANDROID_HOME) atau kredensial cloud Expo.',
      androidHome,
      sdkmanagerFound: sdkmanager.available,
      gradleFound: gradle.available,
      javaFound: java.available,
      easFound: true,
    };
  }
  return {
    available: false,
    reason:
      'Build APK lokal tidak tersedia (ANDROID_HOME/Android SDK/Gradle tidak terpasang). Web preview Expo tetap tersedia; instal Android SDK atau gunakan EAS Build untuk menghasilkan APK.',
    androidHome,
    sdkmanagerFound: sdkmanager.available,
    gradleFound: gradle.available,
    javaFound: java.available,
    easFound: false,
  };
}

function lowerSet(paths: readonly string[]): Set<string> {
  return new Set(paths.map((p) => p.trim().replace(/\\/g, '/').toLowerCase()));
}

function hasFile(paths: readonly string[], name: string): boolean {
  const target = name.toLowerCase();
  return paths.some((p) => p.trim().replace(/\\/g, '/').toLowerCase() === target);
}

function hasSuffix(paths: readonly string[], suffix: string): boolean {
  const target = suffix.toLowerCase();
  return paths.some((p) => p.trim().toLowerCase().endsWith(target));
}

function hasIndexHtml(paths: readonly string[]): boolean {
  return paths.some((p) => /^(?:client\/|frontend\/|web\/|public\/)?index\.html$/i.test(p.trim()));
}

function hasPackageJson(paths: readonly string[]): boolean {
  return hasFile(paths, 'package.json');
}

function validateSecretLeaks(files: ReadonlyArray<{ path: string; content: string }>): string[] {
  const issues: string[] = [];
  const secretRe = /\b(sk-ant-[a-zA-Z0-9_-]{16,}|sk-or-v1-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z_-]{25,}|gsk_[a-zA-Z0-9]{20,}|coa_[a-f0-9]{24,})\b/;
  for (const f of files) {
    if (secretRe.test(f.content)) {
      issues.push(`Terdeteksi potensi API key plaintext di ${f.path} — segera hapus.`);
    }
  }
  return issues;
}

export const PROJECT_RUNTIME_ADAPTERS: readonly ProjectRuntimeAdapter[] = [
  {
    id: 'mobile-expo',
    displayName: 'Expo / React Native (Web Preview)',
    category: 'mobile',
    language: 'typescript',
    defaultPort: 8081,
    containerImage: 'node:22-alpine',
    supportsWebPreview: true,
    supportsHttpHealthPreview: false,
    requiredBinaries: ['node', 'npm'],
    optionalServices: [],
    lockfiles: ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      let score = 0;
      if (hasFile(paths, 'app.config.ts') || hasFile(paths, 'app.config.js')) score += 60;
      if (hasFile(paths, 'app.json') && (hasFile(paths, 'App.tsx') || hasFile(paths, 'app/_layout.tsx'))) score += 50;
      if (/\b(expo|react[- ]native)\b/.test(s)) score += 60;
      return score;
    },
    getCommands(paths) {
      return {
        install: hasFile(paths, 'package-lock.json') ? 'npm ci' : 'npm install',
        build: 'npm run build',
        test: 'npm test',
        start: 'npx expo start --web',
        dev: 'npx expo start --web',
        lint: 'npm run lint',
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      if (hasFile(paths, 'app.json') || hasFile(paths, 'app.config.ts') || hasFile(paths, 'app.config.js')) {
        checks.push('Manifest Expo terdeteksi');
      } else {
        issues.push('Manifest app.json / app.config.ts tidak ditemukan.');
      }
      if (hasIndexHtml(paths) || hasFile(paths, 'App.tsx') || hasFile(paths, 'app/_layout.tsx')) {
        checks.push('Entry point Expo/Web preview OK');
      } else {
        issues.push('Entry point App.tsx / app/_layout.tsx / index.html tidak ditemukan.');
      }
      const apk = probeApkBuildCapability();
      checks.push(apk.available ? 'Toolchain APK lokal tersedia' : 'Mode web preview aktif (APK lokal belum tersedia)');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'python-django',
    displayName: 'Python Django',
    category: 'backend',
    language: 'python',
    defaultPort: 8000,
    containerImage: 'python:3.12-slim',
    supportsWebPreview: false,
    supportsHttpHealthPreview: true,
    requiredBinaries: ['python3'],
    optionalServices: ['postgres', 'redis'],
    lockfiles: ['requirements.txt', 'poetry.lock', 'uv.lock'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      let score = 0;
      if (hasFile(paths, 'manage.py')) score += 85;
      if (/\bdjango\b/.test(s)) score += 65;
      if (hasSuffix(paths, '.py')) score += 10;
      return score;
    },
    getCommands() {
      return {
        install: null,
        build: 'python3 -m py_compile manage.py',
        test: 'python3 manage.py test',
        start: 'python3 manage.py runserver',
        dev: 'python3 manage.py runserver',
        lint: null,
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      if (hasFile(paths, 'manage.py')) checks.push('Entry point manage.py OK');
      else issues.push('File manage.py tidak ditemukan untuk proyek Django.');
      if (hasFile(paths, 'requirements.txt') || hasFile(paths, 'pyproject.toml')) checks.push('Manifest dependensi Python OK');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'python-fastapi',
    displayName: 'Python FastAPI / HTTP Service',
    category: 'backend',
    language: 'python',
    defaultPort: 8000,
    containerImage: 'python:3.12-slim',
    supportsWebPreview: false,
    supportsHttpHealthPreview: true,
    requiredBinaries: ['python3'],
    optionalServices: ['postgres', 'redis'],
    lockfiles: ['requirements.txt', 'poetry.lock', 'uv.lock'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      if (hasFile(paths, 'manage.py') || /\bdjango\b/.test(s)) return 0;
      let score = 0;
      if (/\bfastapi\b/.test(s)) score += 75;
      else if (/\bpython\b/.test(s)) score += 50;
      if (hasFile(paths, 'app/main.py') || hasFile(paths, 'main.py') || hasFile(paths, 'server.py')) score += 30;
      if (hasFile(paths, 'requirements.txt') || hasFile(paths, 'pyproject.toml')) score += 25;
      if (hasSuffix(paths, '.py')) score += 10;
      return score;
    },
    getCommands(paths) {
      const entry = hasFile(paths, 'app/main.py') ? 'app/main.py' : hasFile(paths, 'main.py') ? 'main.py' : 'server.py';
      return {
        install: null,
        build: `python3 -m py_compile ${entry}`,
        test: 'python3 -m unittest discover -s tests -p "test_*.py"',
        start: `python3 ${entry}`,
        dev: `python3 ${entry}`,
        lint: null,
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      const entry = paths.find((p) => /^(?:app\/)?(?:main|server|app)\.py$/i.test(p));
      if (entry) checks.push(`Entry point Python ${entry} OK`);
      else issues.push('Entry point Python (main.py / app/main.py / server.py) tidak ditemukan.');
      if (hasFile(paths, 'requirements.txt') || hasFile(paths, 'pyproject.toml')) checks.push('Manifest Python OK');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'go-service',
    displayName: 'Go HTTP Service',
    category: 'backend',
    language: 'go',
    defaultPort: 8080,
    containerImage: 'golang:1.23-alpine',
    supportsWebPreview: false,
    supportsHttpHealthPreview: true,
    requiredBinaries: ['go'],
    optionalServices: ['postgres', 'redis'],
    lockfiles: ['go.sum'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      let score = 0;
      if (hasFile(paths, 'go.mod')) score += 85;
      if (/\b(go|golang)\b/.test(s)) score += 60;
      if (hasSuffix(paths, '.go')) score += 15;
      return score;
    },
    getCommands() {
      return {
        install: null,
        build: 'go build ./...',
        test: 'go test -race ./...',
        start: 'go run .',
        dev: 'go run .',
        lint: 'go vet ./...',
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      if (hasFile(paths, 'go.mod')) checks.push('go.mod OK');
      else issues.push('File go.mod tidak ditemukan.');
      if (paths.some((p) => p.endsWith('.go'))) checks.push('Source file Go terdeteksi');
      else issues.push('Tidak ada file .go pada proyek.');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'php-laravel',
    displayName: 'PHP / Laravel Service',
    category: 'backend',
    language: 'php',
    defaultPort: 8000,
    containerImage: 'php:8.3-cli-alpine',
    supportsWebPreview: false,
    supportsHttpHealthPreview: true,
    requiredBinaries: ['php'],
    optionalServices: ['postgres', 'redis'],
    lockfiles: ['composer.lock'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      let score = 0;
      if (hasFile(paths, 'artisan')) score += 65;
      if (hasFile(paths, 'composer.json')) score += 45;
      if (/\b(php|laravel)\b/.test(s)) score += 65;
      if (hasSuffix(paths, '.php')) score += 15;
      return score;
    },
    getCommands(paths) {
      const hasApiTest = hasFile(paths, 'tests/ApiTest.php');
      return {
        install: hasFile(paths, 'composer.json') ? 'composer install' : null,
        build: hasFile(paths, 'public/index.php') ? 'php -l public/index.php' : 'php -v',
        test: hasApiTest ? 'php tests/ApiTest.php' : 'php -l public/index.php',
        start: hasFile(paths, 'public/index.php') ? 'php -S 127.0.0.1:8000 -t public' : 'php artisan serve',
        dev: hasFile(paths, 'public/index.php') ? 'php -S 127.0.0.1:8000 -t public' : 'php artisan serve',
        lint: hasFile(paths, 'public/index.php') ? 'php -l public/index.php' : null,
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      if (hasFile(paths, 'public/index.php') || hasFile(paths, 'artisan') || hasFile(paths, 'index.php')) {
        checks.push('Entry point PHP/Laravel OK');
      } else {
        issues.push('Entry point PHP (public/index.php atau artisan) tidak ditemukan.');
      }
      if (hasFile(paths, 'composer.json')) checks.push('composer.json OK');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'java-service',
    displayName: 'Java 21 HTTP Service',
    category: 'backend',
    language: 'java',
    defaultPort: 8080,
    containerImage: 'eclipse-temurin:21-jdk-alpine',
    supportsWebPreview: false,
    supportsHttpHealthPreview: true,
    requiredBinaries: ['java', 'javac'],
    optionalServices: ['postgres', 'redis'],
    lockfiles: ['pom.xml', 'build.gradle'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      let score = 0;
      if (hasFile(paths, 'pom.xml') || hasFile(paths, 'build.gradle') || hasFile(paths, 'build.gradle.kts')) score += 80;
      if (/\b(java|spring(?:\s*boot)?)\b/.test(s)) score += 60;
      if (hasSuffix(paths, '.java')) score += 15;
      return score;
    },
    getCommands(paths) {
      const hasMainJava = hasFile(paths, 'src/main/java/app/Main.java');
      const hasTestJava = hasFile(paths, 'src/test/java/app/MainTest.java');
      return {
        install: null,
        build: hasMainJava ? 'javac -d out src/main/java/app/Main.java' : 'mvn compile',
        test: hasTestJava ? 'javac -cp out -d out src/test/java/app/MainTest.java' : 'mvn test',
        start: hasMainJava ? 'java -cp out app.Main' : 'mvn test',
        dev: hasMainJava ? 'java -cp out app.Main' : 'mvn test',
        lint: null,
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      if (hasFile(paths, 'pom.xml') || hasFile(paths, 'build.gradle')) checks.push('Build manifest Java OK');
      else issues.push('Build manifest Java (pom.xml / build.gradle) tidak ditemukan.');
      if (hasSuffix(paths, '.java')) checks.push('Source file .java terdeteksi');
      else issues.push('Tidak ada file .java pada proyek.');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'rust-service',
    displayName: 'Rust Cargo Service',
    category: 'backend',
    language: 'rust',
    defaultPort: 8080,
    containerImage: 'rust:1.83-slim',
    supportsWebPreview: false,
    supportsHttpHealthPreview: true,
    requiredBinaries: ['cargo', 'rustc'],
    optionalServices: ['postgres', 'redis'],
    lockfiles: ['Cargo.lock'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      let score = 0;
      if (hasFile(paths, 'Cargo.toml')) score += 85;
      if (/\b(rust|axum|tokio|actix)\b/.test(s)) score += 60;
      if (hasSuffix(paths, '.rs')) score += 15;
      return score;
    },
    getCommands() {
      return {
        install: null,
        build: 'cargo build --offline',
        test: 'cargo test --offline',
        start: 'cargo run --offline',
        dev: 'cargo run --offline',
        lint: 'cargo check --offline',
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      if (hasFile(paths, 'Cargo.toml')) checks.push('Cargo.toml OK');
      else issues.push('File Cargo.toml tidak ditemukan.');
      if (hasFile(paths, 'src/main.rs') || hasFile(paths, 'src/lib.rs')) checks.push('Entry point Rust OK');
      else issues.push('Entry point Rust (src/main.rs atau src/lib.rs) tidak ditemukan.');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'dotnet-service',
    displayName: '.NET / C# Service',
    category: 'backend',
    language: 'csharp',
    defaultPort: 5000,
    containerImage: 'mcr.microsoft.com/dotnet/sdk:10.0',
    supportsWebPreview: false,
    supportsHttpHealthPreview: true,
    requiredBinaries: ['dotnet'],
    optionalServices: ['postgres', 'redis'],
    lockfiles: ['packages.lock.json'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      let score = 0;
      if (hasSuffix(paths, '.csproj') || hasSuffix(paths, '.sln')) score += 85;
      if (/\b(dotnet|\.net|csharp|c#|asp\.net)\b/.test(s)) score += 60;
      if (hasSuffix(paths, '.cs')) score += 15;
      return score;
    },
    getCommands() {
      return {
        install: null,
        build: 'dotnet build --no-restore',
        test: 'dotnet run --no-build -- --test',
        start: 'dotnet run --no-build',
        dev: 'dotnet run --no-build',
        lint: null,
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      if (hasSuffix(paths, '.csproj') || hasSuffix(paths, '.sln')) checks.push('Project file .csproj/.sln OK');
      else issues.push('File proyek .csproj atau .sln tidak ditemukan.');
      if (hasFile(paths, 'Program.cs') || hasSuffix(paths, '.cs')) checks.push('Source file C# terdeteksi');
      else issues.push('Tidak ada file .cs pada proyek.');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'cli-library',
    displayName: 'CLI & Library (Node/TS)',
    category: 'cli',
    language: 'typescript',
    defaultPort: 0,
    containerImage: 'node:22-alpine',
    supportsWebPreview: false,
    supportsHttpHealthPreview: false,
    requiredBinaries: ['node', 'npm'],
    optionalServices: [],
    lockfiles: ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      if (hasIndexHtml(paths)) return 0;
      let score = 0;
      if (paths.some((p) => /^bin\//i.test(p))) score += 70;
      if (/\b(cli|command[- ]line|library|sdk)\b/.test(s)) score += 60;
      if (hasPackageJson(paths)) score += 10;
      return score;
    },
    getCommands(paths) {
      return {
        install: hasFile(paths, 'package-lock.json') ? 'npm ci' : 'npm install',
        build: 'npm run build',
        test: 'npm test',
        start: hasFile(paths, 'bin/cli.mjs') ? 'node bin/cli.mjs --help' : 'npm start',
        dev: hasFile(paths, 'bin/cli.mjs') ? 'node bin/cli.mjs --help' : 'npm start',
        lint: 'npm run lint',
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      if (hasPackageJson(paths)) checks.push('package.json OK');
      else issues.push('package.json tidak ditemukan.');
      if (paths.some((p) => /^bin\/|^src\/lib\./i.test(p))) checks.push('Entry point CLI/library OK');
      else issues.push('Entry point CLI (bin/*) atau library (src/lib.*) tidak ditemukan.');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'node-api-worker',
    displayName: 'Node.js Headless API / Worker / Cron / WS / Queue',
    category: 'worker',
    language: 'typescript',
    defaultPort: 3000,
    containerImage: 'node:22-alpine',
    supportsWebPreview: false,
    supportsHttpHealthPreview: true,
    requiredBinaries: ['node', 'npm'],
    optionalServices: ['postgres', 'redis'],
    lockfiles: ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      if (hasIndexHtml(paths)) return 0;
      let score = 0;
      const set = lowerSet(paths);
      const hasServerEntry =
        set.has('server/index.ts') ||
        set.has('server/index.js') ||
        set.has('server/index.mjs') ||
        set.has('server.ts') ||
        set.has('server.js') ||
        set.has('src/server.ts') ||
        set.has('src/worker.ts') ||
        set.has('src/worker.mjs');
      if (hasServerEntry) score += 55;
      if (/\b(worker|cron|queue|websocket|headless|api[- ]only|express|fastify|node\.?js)\b/.test(s)) score += 35;
      if (hasPackageJson(paths)) score += 10;
      return score;
    },
    getCommands(paths) {
      return {
        install: hasFile(paths, 'package-lock.json') ? 'npm ci' : 'npm install',
        build: 'npm run build',
        test: 'npm test',
        start: hasFile(paths, 'server/index.mjs') ? 'node server/index.mjs' : 'npm start',
        dev: hasFile(paths, 'server/index.mjs') ? 'node server/index.mjs' : 'npm run dev',
        lint: 'npm run lint',
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      const hasEntry = paths.some((p) => /^(?:server|api|backend|src)\/(?:index|server|app|main|worker)\.[cm]?[tj]s$/i.test(p) || /^server\.[cm]?[tj]s$/i.test(p));
      if (hasEntry) checks.push('Backend/worker entrypoint OK');
      else issues.push('Entry point backend/worker tidak ditemukan.');
      if (hasPackageJson(paths)) checks.push('package.json OK');
      else issues.push('package.json tidak ditemukan.');
      return { ok: issues.length === 0, checks, issues };
    },
  },
  {
    id: 'node-web',
    displayName: 'Web App (HTML / React / Vite / PostgreSQL)',
    category: 'web',
    language: 'typescript',
    defaultPort: 5173,
    containerImage: 'node:22-alpine',
    supportsWebPreview: true,
    supportsHttpHealthPreview: false,
    requiredBinaries: ['node', 'npm'],
    optionalServices: ['postgres'],
    lockfiles: ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'],
    detect(paths, stack = '') {
      const s = stack.toLowerCase();
      let score = 1; // default fallback for web projects
      if (hasIndexHtml(paths)) score += 45;
      if (/\b(html|react|vite|tailwind|web)\b/.test(s)) score += 15;
      if (hasPackageJson(paths)) score += 10;
      return score;
    },
    getCommands(paths) {
      return {
        install: hasFile(paths, 'package-lock.json') ? 'npm ci' : 'npm install',
        build: 'npm run build',
        test: 'npm test',
        start: 'npm run start',
        dev: 'npm run dev',
        lint: 'npm run lint',
      };
    },
    validateFiles(files) {
      const paths = files.map((f) => f.path);
      const checks: string[] = [];
      const issues = validateSecretLeaks(files);
      const indexFile = files.find((f) => /^(?:client\/|frontend\/|web\/|public\/)?index\.html$/i.test(f.path));
      if (!indexFile) {
        issues.push('Entry point index.html tidak ditemukan.');
      } else if (indexFile.content.includes('<!-- carmen:blank-starter -->')) {
        issues.push(`${indexFile.path} masih berupa template kosong.`);
      } else {
        checks.push(`${indexFile.path} OK (${indexFile.content.length} byte)`);
      }
      if (paths.includes('package.json')) checks.push('package.json terdeteksi');
      return { ok: issues.length === 0, checks, issues };
    },
  },
];

export function detectProjectRuntimeAdapter(
  paths: readonly string[],
  stack = ''
): ProjectRuntimeAdapter {
  let best = PROJECT_RUNTIME_ADAPTERS[PROJECT_RUNTIME_ADAPTERS.length - 1];
  let bestScore = -1;
  for (const adapter of PROJECT_RUNTIME_ADAPTERS) {
    const score = adapter.detect(paths, stack);
    if (score > bestScore) {
      bestScore = score;
      best = adapter;
    }
  }
  return best;
}

export function getProjectRuntimeAdapterById(id: string): ProjectRuntimeAdapter | undefined {
  return PROJECT_RUNTIME_ADAPTERS.find((a) => a.id === id);
}

export function listProjectRuntimeAdapters(): RuntimeAdapterSummary[] {
  return PROJECT_RUNTIME_ADAPTERS.map((a) => {
    const toolchains = a.requiredBinaries.map((bin) => probeBinaryToolchain(bin));
    return {
      id: a.id,
      displayName: a.displayName,
      category: a.category,
      language: a.language,
      defaultPort: a.defaultPort,
      containerImage: a.containerImage,
      supportsWebPreview: a.supportsWebPreview,
      supportsHttpHealthPreview: a.supportsHttpHealthPreview,
      requiredBinaries: a.requiredBinaries,
      optionalServices: a.optionalServices,
      toolchainReady: toolchains.every((t) => t.available),
      toolchains,
    };
  });
}
