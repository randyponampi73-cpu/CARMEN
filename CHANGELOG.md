# Changelog

All notable changes to CARMEN are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased] - 2026-12-28

### Fixed
- **Audit Hardening (4 Perbaikan Utama tanpa Melonggarkan Keamanan Sandbox / `.env` / *No Silent Downgrade*):**
  1. **Dynamic `NODE_OPTIONS` di Sandbox ([`server/runtime/sandbox.ts`](server/runtime/sandbox.ts)):**
     - Mengganti batas statis `--max-old-space-size=256` dengan perhitungan dinamis [`computeSandboxNodeMaxOldSpaceMb()`](server/runtime/sandbox.ts) berdasarkan `SANDBOX_MAX_MEMORY_MB` (~70% untuk batas ≥512 MB dengan batas bawah 384 MB dan ruang native minimal 128 MB; 75% dibatasi `mem - 32` dengan floor 96 MB untuk batas <512 MB).
     - Mempertahankan `NODE_OPTIONS`, `ENCRYPTION_SECRET`, `SESSION_SECRET`, `ADMIN_PASSWORD`, `DIRECT_URL`, `DATABASE_DIRECT_URL`, dan `PG_TENANT_SCHEMA` sebagai kunci runtime terproteksi agar tidak dapat ditimpa melalui `env_vars` proyek.
  2. **Akses Terisolasi `DATABASE_URL` untuk Skema Tenant Proyek ([`server/runtime/sandbox.ts`](server/runtime/sandbox.ts), [`server/runtime/backendRuntime.ts`](server/runtime/backendRuntime.ts)):**
     - Menyediakan jembatan Unix domain socket PostgreSQL per proyek (`pg.sock` / `.s.PGSQL.5432`) serta jembatan loopback TCP→Unix (`127.0.0.1:5432`) di `launcher.mjs` agar proses sandbox `linux-namespace`/Docker dan backend proyek menerima `DATABASE_URL` yang dibatasi ke skema `tenant_<projectId>` (`options=-c search_path=tenant_<projectId>` dan opsional `-c role=<CARMEN_PG_TENANT_ROLE>`).
     - Mendukung override opsional `CARMEN_PG_TENANT_DATABASE_URL`, memasukkan `DATABASE_URL` tenant (dan password ≥8 karakter / pola URL ber-kredensial) ke `secretValues` agar disensor otomatis (`[REDACTED_KEY]`), mencegah kebocoran rahasia host/platform, dan tetap memblokir file `.env` (hanya `.env.example` yang diizinkan di `server/security/paths.ts`).
  3. **Safe Command Auto-Fallback, `[ALTERNATIF WAJIB]`, & Anti-Loop ([`server/runtime/sandbox.ts`](server/runtime/sandbox.ts), [`server/runtime/runtimeAdapter.ts`](server/runtime/runtimeAdapter.ts), [`server/agent/toolExecutor.ts`](server/agent/toolExecutor.ts), [`server/agent/turnCheckpoint.ts`](server/agent/turnCheckpoint.ts), [`server/agent/orchestrator.ts`](server/agent/orchestrator.ts)):**
     - Menambahkan jalur auto-fallback tanpa shell (`[AUTO-FALLBACK]`) yang seluruh segmennya tetap melewati validator allowlist sandbox: normalisasi `2>/dev/null` / `2>&1`, rantai `;` atau `||` (maksimal 5 segmen, tidak dicampur), serta pipe tunggal `| head -n <N>` / `| tail -n <N>` yang dipotong di sisi Node.js (termasuk normalisasi trailing newline ala POSIX).
     - Mempertahankan blokir keras `exitCode: 126` tanpa eksekusi untuk perintah berisiko (`curl`, `wget`, `node -e`, `python3 -c`, subshell `$(...)`/backtick, redirection tulis file `>`/`>>`, `.env`, `/etc`, `/proc`, `/sys`, `docker.sock`, `../`, pipe umum, dan rantai >5 segmen).
     - Memperluas deteksi `isPolicyDenial` (`diblokir|tidak termasuk`), menambahkan blok `[ALTERNATIF WAJIB]` yang spesifik sesuai kategori penolakan, serta memutus loop otomatis bila pola penolakan keamanan yang sama (`<tool>:<kategori>`) berulang ≥2 kali dalam satu giliran (terpersistensi di checkpoint).
  4. **Aturan No-Redirect Preview Bridge & Higienitas Sandbox di System Prompt ([`server/agent/parser.ts`](server/agent/parser.ts)):**
     - Menginstruksikan agen secara eksplisit agar endpoint API backend membalas JSON (`200`/`201`/`4xx`) dan memakai *client-side routing* (tanpa `res.redirect()` / HTTP `300–399` karena `PreviewPane.tsx` tetap mempertahankan `redirect: 'manual'`), serta mengutamakan tool file bawaan, perintah tunggal, `npm test` / skrip Node, dan larangan membuat file `.env` selain `.env.example`.
- **Perbaikan Bug Uji Live Terminal (3 Perbaikan Terfokus):**
  1. **False Positive Keyword `START` di Validator SQL Tenant ([`server/db/postgres.ts`](server/db/postgres.ts), [`server/db/postgres.test.ts`](server/db/postgres.test.ts)):**
     - Memindahkan `'START'` dari `BLOCKED_TENANT_COMMANDS` ke `BLOCKED_STATEMENT_START_COMMANDS` serta menambahkan guard berpasangan `START TRANSACTION` agar sintaks PostgreSQL standar (`CREATE SEQUENCE ... START WITH 1`, `START 100`, `GENERATED ALWAYS AS IDENTITY (START WITH 1)`, `ALTER SEQUENCE ... RESTART WITH`) lolos, sementara `START TRANSACTION`, `BEGIN`, `COMMIT`, `ROLLBACK`, `ABORT`, `SAVEPOINT`, `RELEASE`, `DO`, `SET`/`RESET`, dan proteksi lintas skema tetap diblokir keras.
  2. **Deduplikasi Spam Log Error `schema.sql` di Terminal `[dev]` ([`server/runtime/sandbox.ts`](server/runtime/sandbox.ts), [`server/runtime/auditFixes.test.ts`](server/runtime/auditFixes.test.ts)):**
     - Menambahkan `lastSchemaErrorSignature` berbasis hash konten `schema.sql` dan pesan error di `applySchemaContentAsync()` sehingga error identik hanya dicetak **1 kali** ke `[dev]` sembari tetap mengembalikan `{ ok: false, error }` dan mempertahankan `lastRuntimeErrors`; jejak deduplikasi dibersihkan saat `schema.sql` berhasil, berubah, kosong/dihapus, saat `db:sync` manual, atau saat cleanup/shutdown.
  3. **Dukungan `ls` untuk Direktori Disk Workspace (`node_modules` & `dist`) ([`server/runtime/sandbox.ts`](server/runtime/sandbox.ts), [`server/runtime/auditFixes.test.ts`](server/runtime/auditFixes.test.ts)):**
     - Menambahkan fallback baca direktori disk nyata (`resolveSafeWorkspaceDiskPath`) pada handler `ls` ketika `project_files` kosong untuk target seperti `node_modules`, `node_modules/@types`, atau `dist`, dengan validasi `realpathSync` anti-symlink escape (`exitCode: 126`), penyembunyian file sensitif (`.env` / `.env.*` kecuali `.env.example`), dan batas aman 200 entri dengan ringkasan pemotongan.
- **Verifikasi Penuh Terbaru (2 Run Berturut-turut Identik, tanpa perubahan kode di antara Run 1 & Run 2):**
  - **Run 1:** `typecheck` lulus, `lint` lulus (0 error), `build` lulus (`7.04s`), `test:all` **581/581 lulus** (`0` gagal, `0` skipped, `0` dibatalkan).
  - **Run 2:** `typecheck` lulus, `lint` lulus (0 error), `build` lulus (`7.05s`), `test:all` **581/581 lulus** (`0` gagal, `0` skipped, `0` dibatalkan).
  - Rincian per suite pada kedua run: `test:unit` 364/364, `test:skills` 25/25, `test:runtime` 31/31 (termasuk `server/runtime/auditFixes.test.ts` 7/7), `test:security` 34/34, `test:git` 10/10, `test:benchmark` 5/5, `test:competitive` 21/21, `test:reliability` 3/3, `test:concurrency` 7/7, `test:integration` 47/47, `test:acceptance` 2/2, `test:postgres` 24/24 (live PostgreSQL 16+), `test:e2e` 8/8 (Playwright Chromium).
  - Catatan jujur lingkungan lokal: `server/security/paths.ts`, `src/components/workspace/PreviewPane.tsx`, dan `server/security/redaction.ts` tidak diubah; `test:skills` dijalankan menggunakan fixture sintetis lokal apabila repo privat `CARMEN-skills` tidak ter-mount.

## [0.2.0] - 2026-12-27

### Added
- **Fase 1 — Admin-Only Access Control & Private Skills Repository:**
  - Restricted Coarena provider strictly to admin accounts across backend API, chat, workflow, failover, status, quotas, and UI. Added migration `021_admin_only_coarena_and_builtin_skills` disabling stored non-admin Coarena keys.
  - Moved built-in skills to a separate private repository (`CARMEN-skills`, loaded via `CARMEN_BUILTIN_SKILLS_REPO_URL` / `CARMEN_BUILTIN_SKILLS_DIR`) while keeping non-admin Skill Library empty by default and isolated per user. Built-in skills remain usable by the agent internally without exposing raw `SKILL.md` contents in API/SSE/logs/exports. Added exfiltration refusal checks (note: LLM output cannot be guaranteed 100% leak-proof).
- **Fase 2 — Agent Core Upgrade (`022_fase2_agent_core`):**
  - Adaptive workflow orchestration (simple prompts bypass heavy planning; complex prompts run plan approval, task dependencies, execution, verification, review, and report).
  - Isolated subagents (`explorer`, `planner`, `frontend`, `backend`, `database`, `tester`, `reviewer`) with parallel git worktree / file-lock coordination.
  - Very-large repo tooling: architecture map, LSP/AST symbol index, context compaction, persistent project memory, resumable turn checkpoints across restarts, configurable cost/step budgets with loop detection.
  - Full tool suite, lifecycle hooks (`hooksEngine`), slash commands, `AGENTS.md` / `CARMEN.md` hierarchy, model resilience (truncated output continuation, malformed tool-call repair, non-tool-calling fallback), and requirement checklist verification.
- **Fase 2B — Built-In Skills Refinement:**
  - Aligned skill parser with the Agent Skills specification, audited and upgraded built-in skills to 78 skills (stored in private `CARMEN-skills`), and added trigger/quality tests.
- **Fase 3 — Multi-Runtime Project Coverage & Standalone Export:**
  - Added 11 runtime adapters (Node/React/API/Worker/Cron/WS/Queue, Python FastAPI/Django, Go, PHP Laravel, Java, Rust, .NET, CLI/library, Expo mobile web preview) and 10 offline-runnable templates.
  - Backend sandbox provisioning (per-project ports/DB/Redis/resource limits) and standalone local ZIP/Git export kit containing lockfile, `.env.example`, migrations, seed, `docker-compose.yml`, `setup.sh`, `setup.ps1`, and `README`.
- **Fase 4 — Clean Chat Responses & Strict Localization:**
  - Separated collapsible plan/tool/log activity card from concise final summary answers.
  - Clean markdown rendering with code-block copy buttons and zero raw JSON leaks.
  - Strict Indonesian (`id`) and English (`en`) localization across UI, server errors, status, plans, subagents, notifications, and post-failover responses with automated i18n parity tests.
- **Fase 5 — Dark-Only Solid Professional UI (`023_dark_only_theme_migration`):**
  - Removed light theme completely and migrated stored user themes to `dark`.
  - Removed all glassmorphism (`backdrop-blur`, `backdrop-filter`, `.carmen-glass*`) in favor of solid surfaces, thin hairlines, and preserved brand maroon/charcoal colors.
  - Thin consistent scrollbars, auto-scroll pause with scroll-to-bottom button, list virtualization, streaming render throttling, lazy Monaco loading, `prefers-reduced-motion` compliance, ≥32 px touch targets, zero overflow at 375/768/1366/1920 px, verified in Chromium E2E Scenario 8.
- **Fase 6 — Unified Plugins & Easy MCP Integration (`024_unified_plugins_and_mcp_oauth`):**
  - Unified plugin format (skills, subagents, commands, hooks, MCP servers) supporting Git, ZIP, and folder install with Claude Code / Codex manifest compatibility.
  - Raw ZIP-slip Central Directory header validation (`assertNoUnsafeRawZipEntries`), explicit permission approval & revocation, AES-256-GCM encrypted secrets, rug-pull tool hash pinning, and SSRF protection.
  - Streamlined MCP UI with form entry, `.mcp.json` import, SSRF-safe OAuth 2.0 PKCE (`S256`) with single-use state and exact-origin `postMessage`, connection test, and tool listing.
- **Fase 7 — Cross-Platform Installer, `doctor`, & Admin Bootstrap:**
  - Added standalone idempotent admin bootstrap CLI (`scripts/create-admin.ts`, `npm run admin:create`, `./carmen.sh admin`, `.\carmen.ps1 admin`).
  - Added Bash 3.2-compatible `carmen.sh` and PowerShell 5.1+ `carmen.ps1` platform detection (Ubuntu 20.04+, Debian 11+, Fedora 39+, Arch, macOS 13+ Intel/Apple Silicon, Windows 10 Build 19041+ / 11 Home & Pro + Docker Desktop 4.25+ & WSL 2), prerequisite installation offers, `doctor` (`--json` / `-Json`), transparent capability report without silent downgrade, browser auto-open, and CI matrix (`ubuntu-24.04`, `macos-15`, `macos-15-intel`, `windows-latest`).
  - Untested live platforms (flagged honestly): Windows 10/11 live Docker Desktop + WSL 2, Fedora, Arch, and macOS Intel/Apple Silicon live Docker Desktop hosts (`UNTESTED_ON_HOSTED_RUNNER` on hosted runners).
- **Fase 8 — 15-Task Real-LLM Benchmark Suite & Honest Raw Results:**
  - Added `benchmarks/fase8/` (4 small, 4 medium, 4 heavy, 3 very large >300 files including `XL1` cross-session checkpoint pause/restart/resume), isolated hidden acceptance evaluators, and identical manual comparison prompt bundle (`PROMPTS_FOR_MANUAL_COMPARISON.md`).
  - Executed against real `deepseek-v4.1-flash` (`https://api.modeluxai.com/v1`): **8/15 passed (53.3%)**, 23/33 hidden checks passed, 1 intervention (simulated restart on `XL1`), 3,393.3s elapsed, 3,456,517 in / 182,822 out tokens, est. cost **$2.0025**.
  - Tier results: Small 3/4 (8/11), Medium 2/4 (5/8), Heavy 0/4 (0/4), Very Large (>300 files) **3/3 (10/10)** including `XL1` real checkpoint resume.
  - External tool comparisons (`Antigravity`, `Claude Code`, `Codex`, `OpenCode`): **`BELUM_DIJALANKAN_MANUAL`** (CLIs not installed in VM). No parity/superiority claim is made.
- **Fase 9 — Complete Documentation Refresh:**
  - Updated root docs, `docs/*`, `.env.example`, `docs/CONFIGURATION.md` (removed stale line-number references and documented all 8 missing env vars), migration counts (`001`–`024`), admin creation guides, and dark-only screenshots.

### Fixed
- **Post-Release Full Audit & CI Remediation:**
  - Replaced retired GitHub Actions runner `macos-14` with `macos-15` (Apple Silicon arm64) in `.github/workflows/ci.yml`, `scripts/fase7.installer.test.ts`, `INSTALLATION.md`, and `CHANGELOG.md`.
  - Added optional workspace-scoped private `CARMEN-skills` checkout in `.github/workflows/ci.yml` gated by repository secret `CARMEN_SKILLS_READ_TOKEN`.
  - Added non-proprietary synthetic fixture helper (`server/testing/builtinSkillsFixture.ts`) wired into `server/fase1.adminAccess.test.ts`, `server/agent/skillOptional.test.ts`, `server/skills/skills.test.ts`, and `server/skills/fase2b.skillsQuality.test.ts` so clean public clones and CI pass 100% of RBAC, DAG, leak-defense, and skill-optional tests while preserving exact 78-skill & 36-tool assertions whenever private `CARMEN-skills` is mounted.
  - Fixed broken documentation links referencing `server/skills/privateRepo.ts` → `server/skills/builtinSource.ts` in `docs/CONFIGURATION.md` and `docs/ARCHITECTURE.md`.
- **Fase 0 Bug Fixes:**
  - Build-before-install now returns structured `DEPENDENCIES_MISSING` guidance / auto-install instead of counting `vite: Permission denied` as repeated security denials.
  - Hardened login rate limiting against spoofed `X-Forwarded-For` headers (`CARMEN_TRUST_PROXY=0` default for direct access; `1` behind Caddy in Docker Compose).
  - Replaced hard owner account lockout with progressive delay/challenge backoff and rejected common weak passwords.
  - Fixed zombie PID detection in `persistentShell.test.ts`.
  - PostgreSQL SSL/TLS errors now explicitly reference `PGSSLMODE` and `PGSSLROOTCERT`.

## [0.1.0] - 2026-12-26
- Initial self-hosted PostgreSQL 16+ platform release (migrations `001`–`020`).
