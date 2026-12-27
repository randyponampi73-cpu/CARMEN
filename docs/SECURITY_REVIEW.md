# CARMEN — Security Review & Controls Matrix

> **Audit Basis**: Direct source code inspection + automated security regression suites (`server/security.test.ts`, `server/security.adversarial.test.ts`, `server/runtime/isolation.test.ts`, `server/git/gitService.test.ts`, `server/masterAudit.regression.test.ts`, `server/api.integration.test.ts`).

---

## 1. Threat Model & Implemented Defenses

| Threat Category | Attack Vector | Control & Implementation Evidence | Verification Status |
| --- | --- | --- | --- |
| **Secret Exposure** | Plaintext API keys, GitHub PATs, Base64 Basic credentials, or env vars in DB, `argv`/`ps`, logs, ZIP exports, or shared browser storage | AES-256-GCM server vault (`server/security.ts`) for `provider_keys`, `project_env_vars`, `project_mcp_servers`, and `user_github_tokens`; GitHub PAT passed to `git` ONLY via `GIT_CONFIG_COUNT/KEY_0/VALUE_0` env vars (never `argv`); `getUserGitHubSecretsForScrubAsync` scrubs raw PAT + Base64 Basic digest globally via `getAllUserSecrets()`; per-user scoped WebCrypto AES-256-GCM IndexedDB vault (`src/lib/localKeyVault.ts`, purged on account delete & cleared on logout/401); `.env*` excluded from Git commits & ZIP exports | **PASS** (`test:unit`, `test:security`, `test:git`, `test:e2e`) |
| **Git / Subprocess Injection** | Shell metacharacters, `--upload-pack` flag injection, malicious `.git/hooks`, `file://` local clone, symlink escape | `execFile('git', ...)` without shell; strict regex allowlists (`parseGitHubRepoUrl`, `validateGitBranchName`, `validateGitCommitHash`); mandatory `-c core.hooksPath=/dev/null -c core.symlinks=false -c protocol.file.allow=never`; `--` separators; `GIT_CEILING_DIRECTORIES`; `GIT_TERMINAL_PROMPT=0`; `lstatSync` + `realpathSync` + `MAX_WALK_DEPTH=16` + `MAX_IMPORT_TOTAL_BYTES` confinement (`server/git/gitService.ts`) | **PASS** (`test:git`) |
| **SSRF & DNS Rebinding** | Private IP, loopback, IPv6 loopback/NAT64 bypass, link-local metadata (`169.254.169.254`), cross-origin redirect credential leak | `safeOutboundFetch()` with IP pinning, strict `parseIpv6Groups`-based `isLoopbackIp()` & NAT64-aware `isCloudMetadataOrLinkLocalIp()`, `isPrivateOrReservedIp()`, redirect validation, cross-origin header stripping (`server/security.ts`) used for AI providers, MCP HTTP, deploy APIs, and GitHub REST API | **PASS** (`test:unit`, `test:security`) |
| **Sandbox / Command Escape** | Host filesystem access, destructive commands, Tailwind `@plugin` RCE / `@import` host file read, unsafe MCP stdio flags | Docker/Podman/Linux-namespace OS isolation (`server/runtime/sandbox.ts`, `isolation.ts`), hardened `docker/seccomp-unshare.json`, workspace boundary checks (`validateTenantWorkspacePath`), sandboxed Tailwind CSS compilation (`compileTailwindCssSandboxed`), MCP stdio combined-flag rejection (`server/mcp/types.ts`) | **PASS** (`test:unit`, `test:security`, `test:acceptance`) |
| **Preview XSS, Browser Verifier & Cross-Origin Hijack** | Query-string token leak, spoofed `postMessage`, malicious CSP bypass, session cookie leak during generated-app verification | Opaque-origin iframe (`sandbox="allow-scripts allow-forms allow-downloads"`), HMAC-signed preview token (`X-Carmen-Preview-Token`) with separate signing key, per-render random `bridgeNonce`, strict `postMessage` origin & header allowlist (`server/runtime/preview.ts`, `PreviewPane.tsx`); isolated headless Chromium `verify_browser` (`server/runtime/browserVerifier.ts`) with zero `carmen_session` cookies and strict external-network blocking | **PASS** (`test:unit`, `test:integration`, `test:security`, `test:git`) |
| **Auth, CSRF, Quota & Race Conditions** | Cross-user project/workflow/Git access, weak passwords, brute-force login, CSRF on state mutations, shared-key/storage quota bypass, concurrent agent/Git races | Scrypt (`N=32768`) password hashing, login throttle, per-category rate limiters (`chatRateLimiter`, `importRateLimiter`, `gitNetworkRateLimiter`), `requireAuth` + `requireProjectOwner`, strict CSRF origin & trusted reverse-proxy validation (`CARMEN_TRUSTED_ORIGINS`), `hasActiveSession` `409` guards on workflow execute & mutating Git routes, `checkAndReserveSharedKeyQuota` on workflow execute, `checkUserStorageQuota` (`413`) on GitHub import, explicit `confirmed: true` on `git/push`, `skipVerify` restricted to `NODE_ENV=test` | **PASS** (`test:integration`, `test:acceptance`, `test:git`) |
| **ZIP Bomb / Path Traversal** | ZIP Slip (`../`), symlinks in archive, compression bombs, bidi/control characters | `normalizeProjectPath()`, symlink & DOS volume rejection, max depth (16), max compression ratio (100x), max decompressed bytes (100 MB), bounded export file reads (10 MB/file, 64 MB total), automatic `scrubSecrets()` on imported files (`server.ts`, `server/export/zipExporter.ts`) | **PASS** (`test:integration`, `test:security`) |
| **SQL Injection / Tenant Escape** | `ATTACH DATABASE`, `PRAGMA`, `load_extension`, cross-schema access, or `pg_*` catalog escape in generated app SQL | `validateSqlSchemaSafe()` & `validateTenantQuerySql()` (dialect-aware lexer in `server/db/sqlLexer.ts`); strict per-project isolated PostgreSQL 16+ tenant schemas (`tenant_<projectId>`) with `REVOKE ALL FROM PUBLIC`, `SET LOCAL search_path`, optional `SET LOCAL ROLE`, and query/lock timeouts (`server/db/postgres.ts`) | **PASS** (`test:unit`, `test:security`, `test:postgres`) |
| **AI Overwrite of Protected Files** | AI agent modifying or deleting user-locked files/configs | Persisted `projects.locked_paths_json` enforced in `server/agent/orchestrator.ts` (`write_file`, `edit_file`, `delete_file` return `FILE_LOCKED`) + `workflowEngine.ts` `FileLockCoordinator` | **PASS** (`test:git`, `test:competitive`) |

---

## 2. Known Security & Operational Boundaries (Honest Disclosure)

1. **GitHub Token Scope**: Users supply their own Personal Access Token (PAT). CARMEN stores it encrypted at rest and never returns it to the frontend, but users are responsible for scoping fine-grained PAT permissions to specific repositories.
2. **PostgreSQL 16+ Live Requirement**: Both CARMEN platform storage and per-project tenant schemas require PostgreSQL 16+ (`DATABASE_URL`, migrations `001`–`021_admin_only_coarena_and_builtin_skills`). All test suites run against live PostgreSQL 16 via `npm run db:test:up && npm test` and in GitHub Actions CI.
3. **Production Hosting Checklist**: Before public production deployment, set strong `ENCRYPTION_SECRET`, `SESSION_SECRET`, `PREVIEW_ORIGIN` (dedicated preview subdomain for true browser origin isolation), `CARMEN_TRUSTED_ORIGINS` (for custom reverse-proxy domains), `DATABASE_URL` (PostgreSQL 16+ with `PGSSLMODE=verify-full`), optional `REDIS_URL` (distributed rate limiting), and keep `CARMEN_ENABLE_DEMO=0`.

---

## 3. Admin-Only Coarena AI, Built-in Skills Isolation & Anti-Exfiltration (Fase 1)

1. **Admin-Only Coarena AI Provider**:
   - Server-enforced via `server/providers/accessPolicy.ts` across provider key CRUD, ephemeral test/discovery, `/api/providers/models`, `/api/models/identity`, `/api/system/provider-health`, `/api/auth/profile`, `/api/projects/:id/chat`, failover selection, and `/api/projects/:id/workflows/:workflowId/execute`.
   - Non-admin attempts to use `provider: 'coarena'`, `key_platform_coarena`, Coarena model IDs, or `provider: 'custom'` pointing at `coarena.ai` return HTTP `403` (`PROVIDER_ADMIN_ONLY`).
   - Migration `021_admin_only_coarena_and_builtin_skills` adds `is_disabled`, `disabled_at`, `disabled_reason` to `provider_keys`, disables legacy non-admin Coarena keys, clears non-admin Coarena default/fallback references, and deletes non-admin `user_skill_preferences` and `project_skill_configs` rows for system built-in skills.

2. **Private Built-in Skills Repository & Admin-Only Management**:
   - The `skills/` directory has been removed from CARMEN's tracked tree and placed in a separate local Git repository (`CARMEN-skills`). Production loads built-in skills via `CARMEN_BUILTIN_SKILLS_DIR` or `CARMEN_BUILTIN_SKILLS_REPO_URL` (+ `CARMEN_BUILTIN_SKILLS_REPO_BRANCH` and `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` passed via an ephemeral `0700` `GIT_ASKPASS` script deleted in `finally`, never embedded in URLs or `.git/config`).
   - **Public Git History Disclosure**: Removing `skills/` from `main` in the public repository does **not** erase historical commits that previously contained `skills/`. If full historical removal from the public GitHub remote is required, run `git filter-repo` or BFG Repo-Cleaner followed by a coordinated force-push — deferred until explicit user approval at Fase 9.
   - All `/api/skills*` routes enforce `isAdmin`: non-admins receive empty built-in listings/analytics/history and HTTP `403` (`BUILTIN_SKILL_ADMIN_ONLY`) when targeting any system built-in skill (while foreign private skills and unknown IDs continue returning `404`). Admin deletions record slug tombstones in `platform_settings` (`deleted_builtin_skill_slugs`) so subsequent syncs do not re-insert deleted skills.

3. **Invisible Built-in Execution & Exfiltration Defenses (Honest Disclaimer)**:
   - For non-admin agent turns, built-in engineering guidance is still applied silently inside `<internal_engineering_guidance>` tags without exposing slugs, versions, sources, counts, warnings, or `skill_selected`/`skill_execution` SSE/DB telemetry.
   - Layered defenses (`server/skills/skillConfidentiality.ts`, `server/agent/orchestrator.ts`, `server/agent/orchestratorFinalize.ts`, `server/export/zipExporter.ts`) include:
     - system-prompt confidentiality rules,
     - pre-model prompt-extraction guard (direct copy, enumeration, translation, encoding),
     - prompt-injection neutralization on untrusted project files (`CARMEN.md`, `read_file`, `search_files`),
     - write/edit/memory/shell tool-argument leak blocking,
     - step-end and final-response fingerprint/encoding leak detection (`Base64`, `Hex`, `URL-encoding`, `ROT13`) with `text_reset`,
     - ZIP export scrubbing of `<internal_engineering_guidance>` and `<skill_playbook>` blocks.
   - **Honest Limitation**: Because large language models are probabilistic, these controls provide **defense-in-depth** and **cannot guarantee 100% prevention** against novel indirect paraphrasing, semantic summarization, or multi-turn extraction attacks. Keeping built-in skill source code in a private repository and enforcing server-side RBAC on every API route remain the primary hard boundaries.


---

## v0.2.0 Security Enhancements (Fase 0–7)

- **Authentication & Rate Limiting (Fase 0):** Default `CARMEN_TRUST_PROXY=0` prevents spoofed `X-Forwarded-For` headers from bypassing login rate limits on direct access (`docker-compose.yml` sets `1` behind Caddy). Replaced hard owner lockout with progressive delay/challenge backoff, rejected common weak passwords, and added explicit `PGSSLMODE`/`PGSSLROOTCERT` guidance on PostgreSQL SSL errors.
- **Admin-Only Boundaries & Private Skills (Fase 1, migration `021`):** Coarena provider restricted strictly to admin accounts across all API/chat/workflow/failover paths. Built-in skills moved to private `CARMEN-skills` repo; non-admin Skill Library starts empty and isolated. Raw `SKILL.md` contents are redacted from API/SSE/logs/exports; exfiltration prompts are refused (*note: LLM output compliance cannot be guaranteed 100%*).
- **Unified Plugins & MCP OAuth Hardening (Fase 6, migration `024`):** Raw ZIP Central Directory scan (`assertNoUnsafeRawZipEntries`) blocks traversal before `JSZip` normalizes paths. Plugins and MCP servers remain inactive until explicit permission approval and can be revoked anytime. Secrets use AES-256-GCM encryption at rest; tool definitions are hash-pinned against rug-pull changes. OAuth 2.0 PKCE (`S256`) uses single-use state, SSRF validation via `validateCustomBaseUrl`, and exact-origin `postMessage`.
- **Cross-Platform Installer Security (Fase 7):** `.env` written with `0600` permissions, secrets never echoed or logged, non-root `USER node` Docker image, idempotent `scripts/create-admin.ts` without password logging.
