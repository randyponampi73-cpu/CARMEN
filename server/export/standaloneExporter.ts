import {
  detectProjectRuntimeAdapter,
  type ProjectRuntimeAdapter,
} from '../runtime/projectRuntimeAdapters';
import { scrubSecrets } from '../security';
import { scrubInternalSkillTagsFromExport } from '../skills/skillConfidentiality';
import type { CollectedProjectFile } from './zipExporter';

function sanitizeShellValue(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase() || 'carmen-app';
}

function buildDockerfile(adapter: ProjectRuntimeAdapter, paths: readonly string[]): string {
  switch (adapter.id) {
    case 'go-service':
      return `FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY . .
RUN go build -o /app/server .

FROM alpine:3.20
WORKDIR /app
COPY --from=builder /app/server /app/server
EXPOSE 8080
ENV HOST=0.0.0.0 PORT=8080
CMD ["/app/server"]
`;
    case 'python-fastapi':
    case 'python-django': {
      const entry = adapter.id === 'python-django'
        ? '["python3", "manage.py", "runserver"]'
        : paths.includes('app/main.py')
          ? '["python3", "app/main.py"]'
          : '["python3", "main.py"]';
      return `FROM python:3.12-slim
WORKDIR /app
COPY . .
RUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt || true; fi
EXPOSE 8000
ENV HOST=0.0.0.0 PORT=8000
CMD ${entry}
`;
    }
    case 'php-laravel':
      return `FROM php:8.3-cli-alpine
WORKDIR /app
COPY . .
EXPOSE 8000
CMD ["php", "-S", "0.0.0.0:8000", "-t", "public"]
`;
    case 'java-service':
      return `FROM eclipse-temurin:21-jdk-alpine AS builder
WORKDIR /app
COPY . .
RUN mkdir -p out && javac -d out src/main/java/app/Main.java

FROM eclipse-temurin:21-jre-alpine
WORKDIR /app
COPY --from=builder /app/out /app/out
EXPOSE 8080
ENV HOST=0.0.0.0 PORT=8080
CMD ["java", "-cp", "out", "app.Main"]
`;
    case 'rust-service':
      return `FROM rust:1.83-slim AS builder
WORKDIR /app
COPY . .
RUN cargo build --release --offline

FROM debian:bookworm-slim
WORKDIR /app
COPY --from=builder /app/target/release/* /app/server
EXPOSE 8080
ENV HOST=0.0.0.0 PORT=8080
CMD ["/app/server"]
`;
    case 'dotnet-service':
      return `FROM mcr.microsoft.com/dotnet/sdk:10.0 AS builder
WORKDIR /app
COPY . .
RUN dotnet build -c Release --no-restore -o /app/out

FROM mcr.microsoft.com/dotnet/runtime:10.0
WORKDIR /app
COPY --from=builder /app/out /app/out
EXPOSE 5000
ENV HOST=0.0.0.0 PORT=5000
CMD ["dotnet", "/app/out/App.dll"]
`;
    case 'node-api-worker':
      return `FROM node:22-alpine
WORKDIR /app
COPY . .
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; elif [ -f package.json ]; then npm install --omit=dev --no-audit --no-fund || true; fi
EXPOSE 3000
ENV HOST=0.0.0.0 PORT=3000
CMD ["node", "server/index.mjs"]
`;
    case 'cli-library':
      return `FROM node:22-alpine
WORKDIR /app
COPY . .
ENTRYPOINT ["node", "bin/cli.mjs"]
CMD ["--help"]
`;
    default:
      return `FROM node:22-alpine
WORKDIR /app
COPY . .
RUN if [ -f package-lock.json ]; then npm ci; elif [ -f package.json ]; then npm install --no-audit --no-fund || true; fi
EXPOSE 5173
CMD ["sh", "-c", "npm run build && npm run start || npx --yes serve dist"]
`;
  }
}

function buildDockerCompose(slug: string, adapter: ProjectRuntimeAdapter): string {
  const needsPg = adapter.optionalServices.includes('postgres');
  const needsRedis = adapter.optionalServices.includes('redis');
  const port = adapter.defaultPort || 3000;
  const lines = [
    'services:',
    '  app:',
    '    build: .',
    `    container_name: ${slug}-app`,
    '    env_file:',
    '      - .env',
  ];
  if (port > 0) {
    lines.push('    ports:', `      - "\${PORT:-${port}}:${port}"`);
  }
  const deps: string[] = [];
  if (needsPg) deps.push('postgres');
  if (needsRedis) deps.push('redis');
  if (deps.length > 0) {
    lines.push('    depends_on:');
    for (const d of deps) {
      lines.push(`      ${d}:`, '        condition: service_healthy');
    }
  }
  if (needsPg) {
    lines.push(
      '  postgres:',
      '    image: postgres:16-alpine',
      '    environment:',
      '      POSTGRES_USER: ${POSTGRES_USER:-postgres}',
      '      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-postgres}',
      '      POSTGRES_DB: ${POSTGRES_DB:-app}',
      '    volumes:',
      '      - pgdata:/var/lib/postgresql/data',
      '      - ./migrations:/docker-entrypoint-initdb.d:ro',
      '    healthcheck:',
      '      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER:-postgres}"]',
      '      interval: 5s',
      '      timeout: 3s',
      '      retries: 10'
    );
  }
  if (needsRedis) {
    lines.push(
      '  redis:',
      '    image: redis:7-alpine',
      '    healthcheck:',
      '      test: ["CMD", "redis-cli", "ping"]',
      '      interval: 5s',
      '      timeout: 3s',
      '      retries: 10'
    );
  }
  if (needsPg) {
    lines.push('volumes:', '  pgdata:');
  }
  return `${lines.join('\n')}\n`;
}

function buildEnvExample(
  adapter: ProjectRuntimeAdapter,
  existingEnvKeys: readonly string[]
): string {
  const keys = new Map<string, string>();
  keys.set('HOST', '127.0.0.1');
  if (adapter.defaultPort > 0) keys.set('PORT', String(adapter.defaultPort));
  if (adapter.optionalServices.includes('postgres')) {
    keys.set('DATABASE_URL', 'postgresql://postgres:postgres@127.0.0.1:5432/app');
    keys.set('POSTGRES_USER', 'postgres');
    keys.set('POSTGRES_PASSWORD', 'postgres');
    keys.set('POSTGRES_DB', 'app');
  }
  if (adapter.optionalServices.includes('redis')) {
    keys.set('REDIS_URL', 'redis://127.0.0.1:6379');
  }
  for (const k of existingEnvKeys) {
    const clean = k.trim();
    if (clean && !keys.has(clean)) keys.set(clean, '');
  }
  return `${Array.from(keys.entries()).map(([k, v]) => `${k}=${v}`).join('\n')}\n`;
}

function buildSetupSh(adapter: ProjectRuntimeAdapter, paths: readonly string[]): string {
  const cmds = adapter.getCommands(paths);
  const reqBins = adapter.requiredBinaries.map((b) => `command -v ${b} >/dev/null 2>&1 || { echo "Missing required binary: ${b}" >&2; exit 1; }`).join('\n');
  const buildLine = cmds.build ? `echo "Running build: ${cmds.build}"\n${cmds.build}` : 'echo "No separate build step required."';
  const testLine = cmds.test ? `echo "Running tests: ${cmds.test}"\n${cmds.test}` : 'echo "No test script configured."';
  const startHint = cmds.start || 'npm start';

  return `#!/usr/bin/env sh
set -eu

${reqBins}

if [ ! -f .env ] && [ -f .env.example ]; then
  cp .env.example .env
  echo "Created .env from .env.example"
fi

${buildLine}
${testLine}

echo "Setup complete (standalone, no CARMEN required)."
echo "Start command: ${startHint}"
`;
}

function buildSetupPs1(adapter: ProjectRuntimeAdapter, paths: readonly string[]): string {
  const cmds = adapter.getCommands(paths);
  const checks = adapter.requiredBinaries
    .map((b) => `if (-not (Get-Command ${b} -ErrorAction SilentlyContinue)) { Write-Error "Missing required binary: ${b}"; exit 1 }`)
    .join('\n');
  const buildLine = cmds.build ? `Write-Host "Running build: ${cmds.build}"\n${cmds.build}` : 'Write-Host "No separate build step required."';
  const testLine = cmds.test ? `Write-Host "Running tests: ${cmds.test}"\n${cmds.test}` : 'Write-Host "No test script configured."';
  const startHint = cmds.start || 'npm start';

  return `$ErrorActionPreference = "Stop"

${checks}

if (-not (Test-Path ".env") -and (Test-Path ".env.example")) {
  Copy-Item ".env.example" ".env"
  Write-Host "Created .env from .env.example"
}

${buildLine}
${testLine}

Write-Host "Setup complete (standalone, no CARMEN required)."
Write-Host "Start command: ${startHint}"
`;
}

function buildReadme(
  projectName: string,
  adapter: ProjectRuntimeAdapter,
  paths: readonly string[]
): string {
  const cmds = adapter.getCommands(paths);
  return `# ${projectName}

Standalone local project exported from CARMEN (runs locally **without CARMEN**).

- **Runtime adapter:** ${adapter.displayName} (\`${adapter.id}\`)
- **Required binaries:** ${adapter.requiredBinaries.join(', ')}
- **Optional backing services:** ${adapter.optionalServices.length > 0 ? adapter.optionalServices.join(', ') : 'none'}
- **Default port:** ${adapter.defaultPort > 0 ? adapter.defaultPort : 'N/A (CLI/library)'}

## Quick Start (Local)

### Linux / macOS
\`\`\`bash
cp .env.example .env
sh setup.sh
${cmds.start || 'npm start'}
\`\`\`

### Windows (PowerShell)
\`\`\`powershell
Copy-Item .env.example .env
.\\setup.ps1
${cmds.start || 'npm start'}
\`\`\`

## Quick Start (Docker Compose)
\`\`\`bash
cp .env.example .env
docker compose up --build
\`\`\`

## Database Migrations & Seed
- Initial schema: \`migrations/001_init.sql\`
- Idempotent seed: \`migrations/seed.sql\`

## Verification
- Build: \`${cmds.build || 'N/A'}\`
- Test: \`${cmds.test || 'N/A'}\`
${adapter.supportsHttpHealthPreview ? '- Health endpoint: `GET /health`' : ''}
`;
}

/**
 * Augments exported ZIP project files with standalone local artifacts
 * (.env.example, migrations/001_init.sql, migrations/seed.sql, Dockerfile, docker-compose.yml,
 * setup.sh, setup.ps1, README.md) without ever overwriting user-authored files.
 */
export function augmentWithStandaloneExportFiles(params: {
  project: { name: string; type: string; stack: string };
  files: CollectedProjectFile[];
  envKeys?: readonly string[];
  activeUserSecrets?: readonly string[];
}): CollectedProjectFile[] {
  const result = [...params.files];
  const existing = new Set(result.map((f) => f.path));
  const paths = result.map((f) => f.path);
  const adapter = detectProjectRuntimeAdapter(paths, params.project.stack || '');
  const slug = sanitizeShellValue(params.project.name);

  const pushIfMissing = (relPath: string, rawContent: string) => {
    if (existing.has(relPath)) return;
    const cleaned = scrubInternalSkillTagsFromExport(
      scrubSecrets(rawContent, [...(params.activeUserSecrets || [])])
    ).content;
    result.push({
      path: relPath,
      isBinary: false,
      textContent: cleaned,
      buffer: Buffer.from(cleaned, 'utf8'),
    });
    existing.add(relPath);
  };

  const schemaFile = result.find((f) => f.path === 'schema.sql');
  const defaultSchema = `CREATE TABLE IF NOT EXISTS items (
  id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);\n`;
  const initSql = schemaFile?.textContent ? `${schemaFile.textContent.trim()}\n` : defaultSchema;
  const seedSql = `-- Idempotent local seed data (no CARMEN dependency required)
SELECT 1;\n`;

  const hasNodeLockfile =
    existing.has('package-lock.json') || existing.has('pnpm-lock.yaml') || existing.has('yarn.lock');
  const pkgJsonFile = result.find((f) => f.path === 'package.json');
  if (pkgJsonFile && !hasNodeLockfile) {
    try {
      const parsedPkg = JSON.parse(pkgJsonFile.textContent || '{}') as { name?: string; version?: string };
      const pkgName = typeof parsedPkg.name === 'string' && parsedPkg.name.trim() ? parsedPkg.name.trim() : slug;
      const pkgVersion = typeof parsedPkg.version === 'string' && parsedPkg.version.trim() ? parsedPkg.version.trim() : '1.0.0';
      const minimalLock = JSON.stringify(
        {
          name: pkgName,
          version: pkgVersion,
          lockfileVersion: 3,
          requires: true,
          packages: {
            '': {
              name: pkgName,
              version: pkgVersion,
            },
          },
        },
        null,
        2
      ) + '\n';
      pushIfMissing('package-lock.json', minimalLock);
    } catch {
      // Leave invalid package.json untouched
    }
  }

  pushIfMissing('.env.example', buildEnvExample(adapter, params.envKeys || []));
  pushIfMissing('migrations/001_init.sql', initSql);
  pushIfMissing('migrations/seed.sql', seedSql);
  pushIfMissing('Dockerfile', buildDockerfile(adapter, paths));
  pushIfMissing('docker-compose.yml', buildDockerCompose(slug, adapter));
  pushIfMissing('setup.sh', buildSetupSh(adapter, paths));
  pushIfMissing('setup.ps1', buildSetupPs1(adapter, paths));
  pushIfMissing('README.md', buildReadme(params.project.name, adapter, paths));

  result.sort((a, b) => a.path.localeCompare(b.path));
  return result;
}
