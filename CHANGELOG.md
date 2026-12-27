# Changelog

All notable changes to CARMEN are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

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
