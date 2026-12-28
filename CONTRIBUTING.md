# Contributing to CARMEN

This guide covers local development setup, running the test suites, and pull request conventions.

---

## 1. Local Development Setup

### Prerequisites

- Node.js 22+ (`>=22.0.0`, see [`package.json`](package.json))
- PostgreSQL 16+ for both platform tables and per-project tenant schemas (migrations `001`–`025`)
- OS-level sandbox isolation via Docker, Podman, or Linux user namespaces (`unshare`)
- Optional: Chromium or Google Chrome (`CHROMIUM_PATH`) for `verify_browser` and Playwright E2E tests

Built-in skills are maintained in the **public** [`CARMEN-skills`](https://github.com/randyponampi73-cpu/CARMEN-skills) repository (`main`, no token required). Tests never clone over the network; clean clones run offline using synthetic fixtures in [`server/testing/builtinSkillsFixture.ts`](server/testing/builtinSkillsFixture.ts). Set `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` (or CI secret `CARMEN_SKILLS_READ_TOKEN`) only if you point builds at a private skills repository of your own.

For Docker or production deployment details, see [INSTALLATION.md](INSTALLATION.md) and [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

### Getting Started

```bash
git clone https://github.com/randyponampi73-cpu/CARMEN.git
cd CARMEN
npm install
npm run setup        # Creates .env with random secrets, initializes PostgreSQL, runs migrations 001-025
npm run admin:create # Optional: create or promote an admin account (reads ADMIN_EMAIL / ADMIN_PASSWORD)
npm run dev          # Starts CARMEN at http://localhost:3000
```

Never commit real `.env` files, API keys, private keys (`*.key`, `*.pem`), or database dumps.

---

## 2. Running Tests and Checks

Most suites run against a live PostgreSQL 16 instance. `npm run db:test:up` starts an isolated Docker PostgreSQL container and writes `TEST_POSTGRES_URL` to gitignored `.env.test.local` (configurable via `CARMEN_TEST_PG_PORT`, default `5432`, and `CARMEN_TEST_PG_IMAGE`, default `postgres:16-alpine`).

```bash
# Start local PostgreSQL 16 test database
npm run db:test:up

# Static checks and production build
npm run typecheck
npm run lint
npm run build

# Individual suites
npm run test:unit          # Core unit tests (security, agent, runtime, providers, plugins, installer, i18n, UI)
npm run test:skills        # Skill parser, trigger quality, and optional-skills tests
npm run test:runtime       # RuntimeManager, multi-runtime adapters, free container, and audit fixes
npm run test:security      # Adversarial SSRF, preview bridge, MCP, local providers, and admin RBAC tests
npm run test:git           # Confined Git CLI and GitHub integration tests
npm run test:benchmark     # Scripted agent benchmark and Fase 8 harness sanity checks
npm run test:competitive   # 20-scenario capability harness (usedRealLlm: false)
npm run test:reliability   # Reliability and recovery tests
npm run test:concurrency   # Concurrency, lease, and quota race tests
npm run test:integration   # Express API, preview, security, admin, and password-reset suites
npm run test:acceptance    # Multi-stage workflow acceptance tests
npm run test:postgres      # Live PostgreSQL 16 integration and legacy SQLite importer tests
npm run test:e2e           # Playwright Chromium E2E tests (Scenarios 1-8)

# Combined runs
npm test                   # All suites except test:postgres and test:e2e
npm run test:all           # Everything including test:postgres and test:e2e

# Desktop module (does not require Electron binaries for unit tests)
npx tsc -p desktop/tsconfig.json --noEmit
npx tsc -p desktop/tsconfig.json
npx tsx --test desktop/tests/desktop.test.ts

# Optional: Fase 8 real-LLM benchmark (requires a live provider API key)
npm run bench:fase8 -- --export-bundle

# Stop test database container when finished
npm run db:test:down
```

---

## 3. Commit Convention

Use [Conventional Commits](https://www.conventionalcommits.org/) (`<type>(<optional-scope>): <short description>`):

- `feat` — new feature or capability
- `fix` — bug fix or security hardening
- `docs` — documentation changes only
- `refactor` — restructuring without behavior changes
- `perf` — performance work
- `test` — test additions or updates
- `chore` — build, dependency, CI, or maintenance tasks

---

## 4. Pull Request Checklist

1. Branch off `main` with a clear name (such as `fix/preview-csp` or `docs/setup-guide`).
2. Keep each PR focused on one change and avoid unrelated formatting churn.
3. Run `npm run typecheck`, `npm run lint`, `npm run build`, `npm run test:all`, and the `desktop/` check/tests before opening a PR.
4. For UI changes, keep the dark-only solid design (no glassmorphism or `backdrop-filter`, ≥32 px touch targets, no horizontal overflow at 375/768/1366/1920 px, ID/EN i18n parity) and confirm `src/lib/designSystem.test.ts`, `src/lib/fase5.performance.test.ts`, `src/i18n.test.ts`, and E2E Scenario 8 pass.
5. Exclude secrets, credentials, and live API tokens from commits, tests, and screenshots.

---

## 5. Reporting Security Issues

If you find a security issue (sandbox escape, SSRF, secret leakage, tenant isolation bypass, plugin ZIP-slip, XSS, or CSRF), avoid publishing exploit details before a fix is available. Report it privately through GitHub Security Advisories or directly to the repository maintainer.
