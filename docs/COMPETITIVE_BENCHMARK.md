# CARMEN — Competitive Capability Benchmark Report

> **Testing Methodology & Honesty Policy**:
> - **Component & Runtime Capability Harness** (`npm run test:competitive` → [`server/agent/competitiveBenchmark.test.ts`](../server/agent/competitiveBenchmark.test.ts), `benchmarkType: 'component_and_runtime_harness'`, `usedRealLlm: false`) tests CARMEN's **real** local engineering subsystems: orchestrator tool execution + persisted `locked_paths` guard (Scenarios 1 & 9 with deterministic scripted tool calls), TypeScript Compiler API AST indexer & incremental re-indexing, isolated per-project PostgreSQL 16+ tenant schemas (`tenant_<projectId>`), OS-isolated sandbox test runner (`npm test`), preview bridge HTML injection + Visual Inspector nonce binding, confined Git CLI + pre-commit diff review, 5-state verification gates, self-healing error delta + repeated-signature breaker, task-intent model routing, workflow checkpoint/resume, and 12-role engineering policies.
> - **Real Headless Browser Verification** (`server/runtime/browserVerifier.ts` + `server/runtime/browserVerifier.test.ts` + `npm run test:e2e` → [`scripts/e2e.playwright.test.ts`](../scripts/e2e.playwright.test.ts)) runs against real Playwright + Chromium locally, including isolated ephemeral loopback preview rendering, SSRF/external network blocking, console/page error detection, layout overflow checks, and full end-to-end UI workflows.
> - **Fase 8 Real-LLM 15-Task Benchmark** (`npm run bench:fase8` → [`benchmarks/fase8/results/LATEST_REPORT.md`](../benchmarks/fase8/results/LATEST_REPORT.md), `usedRealLlm: true`) executed all 15 tasks against **`deepseek-v4.1-flash`** (`https://api.modeluxai.com/v1`): **8/15 passed (53.3%)**, 23/33 hidden checks passed, `very_large` (>300 files) **3/3 (10/10)** including `XL1` checkpoint restart/resume. External tools (`Antigravity`, `Claude Code`, `Codex`, `OpenCode`) remain **`BELUM_DIJALANKAN_MANUAL`** because those CLIs are not installed in this VM. **No claim of parity or superiority is made.**
> - **Direct Competitor Execution** (Replit Agent, Google AI Studio, Bolt.new, v0 by Vercel, Lovable) is **NOT TESTED** live; this benchmark reports verified CARMEN subsystem capabilities without speculating on live competitor outputs.

---

## 1. CARMEN 20-Scenario Component & Runtime Harness Results

Executed via `npm run test:competitive` (`tsx --test server/agent/competitiveBenchmark.test.ts`):
- **Benchmark Type**: `component_and_runtime_harness` (`usedRealLlm: false`)
- **Total Scenarios**: `20 / 20 PASSED` (`21 / 21` assertions including structured telemetry summary)
- **Exit Code**: `0`

| # | Scenario | Verified Subsystem(s) | Result |
| --- | --- | --- | --- |
| 1 | **Landing Page** | Scripted agent `write_file` + preview bridge + Visual Inspector nonce binding | **PASS** |
| 2 | **SaaS Dashboard** | TypeScript Compiler API AST symbol indexing + preview bridge | **PASS** |
| 3 | **CRUD App + PostgreSQL Tenant Schema** | Isolated PostgreSQL tenant schema + table inspection + AST routes | **PASS** |
| 4 | **Auth + RBAC App** | Isolated PostgreSQL tenant schema + sandbox `npm test` least-privilege guards | **PASS** |
| 5 | **E-Commerce App + Backend** | `products`/`orders` PostgreSQL tenant schema + sandbox pricing unit tests | **PASS** |
| 6 | **Analytics App** | Event PostgreSQL tenant schema + sandbox p95 aggregation tests | **PASS** |
| 7 | **Import & Understand Existing Project** | Real Git CLI + AST + intelligent context retrieval | **PASS** |
| 8 | **Debug Existing Project** | Real sandbox `fail -> repair -> pass` verification loop | **PASS** |
| 9 | **Add Feature Without Regression** | Scripted agent + `locked_paths` guard + sandbox `npm test` | **PASS** |
| 10 | **Multi-Page Interconnected Modules** | TS AST cross-file import graph + preview bridge | **PASS** |
| 11 | **Advanced Planning & Dynamic Replanning** | Ambiguity/risk detection + dynamic replanning preserving completed steps | **PASS** |
| 12 | **5-State Verification Gates** | `PASS`/`FAIL`/`BLOCKED`/`NOT_RUN`/`NOT_APPLICABLE` strict aggregation | **PASS** |
| 13 | **Self-Healing Diagnostics** | Root-cause classification, error delta comparison & repeated-signature breaker | **PASS** |
| 14 | **Pre-Commit Intelligent Git Review** | Merge conflict, regression impact & security diff scan (`eval` detection) | **PASS** |
| 15 | **Task-Intent Model Routing** | Vision, large-context, debugging routing respecting primary & local providers | **PASS** |
| 16 | **Safe Refactoring Without Regression** | AST symbol verification + real sandbox unit tests | **PASS** |
| 17 | **Database Migration Idempotency** | Schema integrity & idempotent tenant migration verification | **PASS** |
| 18 | **Interrupted Autonomous Workflow Resume** | Checkpoint persistence & crash-resume without losing completed steps | **PASS** |
| 19 | **Large Multi-Module Project (200 Files)** | Cold vs incremental AST re-indexing performance benchmark | **PASS** |
| 20 | **Real-Time SSE & Multi-Role Team** | SSE event stream + 12-role specialized engineering policy enforcement | **PASS** |

### Additional Enterprise Workflow & Headless Browser Verification
- **Enterprise Workflow Acceptance (`npm run test:acceptance`)**: Multi-module 10-task workflow with parallel DAG batches, crash-resume, `taskCompletionRate: 1.0`, `buildSuccessRate: 1.0`, `testSuccessRate: 1.0`, `regressionRate: 0`.
- **Autonomous Headless Browser Verification (`server/runtime/browserVerifier.test.ts` in `npm run test:unit`)**: `3 / 3` Playwright/Chromium unit tests verifying healthy app PASS, runtime `pageerror`/`console.error` + blank-root FAIL detection, and SSRF/external request blocking.
- **Full-Stack Real-Browser E2E (`npm run test:e2e`)**: Playwright Chromium scenarios covering Auth fail-closed + Dark Glass/Maroon tokens, WebCrypto AES-256-GCM per-user scoped IndexedDB vault, workspace/editor/preview/Visual Inspector/backend logs/DB inspection, self-hosted Docker export + ZIP download, Git branch/commit/diff/rollback, multi-tenant isolation + CSRF protection, and responsive mobile layout.

---

## 2. Capability Comparison Matrix (Factual & Non-Speculative)

| Capability Area | CARMEN Verified Status | Live Competitor Comparison | Notes & Evidence |
| --- | --- | --- | --- |
| Full-Stack Web App Generation (React/Vite/TS/Express/PostgreSQL) | **VERIFIED (Engine)** / **NOT TESTED (Live LLM)** | **NOT TESTED** | 23 canonical tools, 9 BYOK/local providers, 7 starter templates; output quality depends on user's chosen model |
| Autonomous Isolated Headless Browser Verification (`verify_browser`) | **VERIFIED (Playwright Chromium)** | **NOT TESTED** | `server/runtime/browserVerifier.ts`, `POST /api/projects/:id/verify-browser`, `PreviewPane.tsx` "Verify App" + 1-click "Fix with AI" |
| AST Project Intelligence & Impact Context Retrieval | **VERIFIED** | **NOT TESTED** | TypeScript Compiler API AST indexer (`codeMemory.ts`, `astIndexer.ts`, `astGraph.ts`), including `ExportAssignment` (`export default`) |
| Multi-Stage Engineering Workflows + Checkpoints + Rollback | **VERIFIED** | **NOT TESTED** | DAG workflow engine + HMAC-signed CAS state machine + `WorkflowModal.tsx` telemetry & stage display |
| Auto-Verify + Auto-Repair + Rollback-on-Regression | **VERIFIED** | **NOT TESTED** | `orchestrator.ts` error delta, repeated-signature breaker, and `preRepairSnapshot` rollback on regression |
| Persisted File Locking (`locked_paths_json`) | **VERIFIED** | **NOT TESTED** | DB migration `011` + orchestrator `FILE_LOCKED` enforcement + `CodePane.tsx` Lock/Unlock UI |
| Real Workspace Git & GitHub + Pre-Commit Diff Review | **VERIFIED (Local Git + PAT Vault + Pre-Commit Review)** / **NOT TESTED (Live GitHub.com Network)** | **NOT TESTED** | `gitService.ts` + `GitModal.tsx` Changes pre-commit review (security/regression alerts + suggested commit message) |
| Visual Element Inspector & Source-Synced Visual Edit | **VERIFIED (Bridge + UI + Computed Styles + Sync)** | **NOT TESTED** | Nonce-authenticated `preview.ts` inspector + `PreviewPane.tsx` computed style chips + `WorkspaceView.tsx` AI handoff |
| Managed Backend Runtime & Dependency Diagnostics | **VERIFIED (API + UI + Tests)** | **NOT TESTED** | `TerminalPane.tsx` backend Start/Restart/Stop controls + missing package diagnostics with 1-click `$ npm install` |
| Monaco Editor + Global Find-and-Replace + Multi-File Explorer | **VERIFIED** | **NOT TESTED** | `CodePane.tsx` with Monaco, rename, delete, lock, search, and global replace skipping locked files |
| Local-First Privacy (WebCrypto AES-256-GCM Per-User Vault + Browser-Direct Ollama/LM Studio) | **VERIFIED** | **NOT TESTED** | `localKeyVault.ts` per-user scoped IndexedDB vault + `browserLocalOllama.ts` vision & tool-call streaming |
| Production Deployment (Vercel / Netlify / Cloudflare Pages / Render / Self-Hosted Docker) | **VERIFIED (Adapters + Persisted Docker Artifacts + Static Guard)** / **NOT TESTED (Live Cloud Tokens)** | **NOT TESTED** | `server/deploy/adapters.ts` supports Render REST API v1 and persists `Dockerfile`/`docker-compose.yml`/`.dockerignore` into project files & ZIP exports |
| Real-Time Multi-User Collaborative Editing (CRDT) | **UNAVAILABLE** | **NOT TESTED** | Single-owner workspace model; out of current release scope |
| Android APK Builder | **EXCLUDED (Out of Scope)** | **N/A** | Permanently excluded per product directive |

---

## 3. Fase 8 Real-LLM 15-Task Benchmark (`usedRealLlm: true`)

Executed via `npm run bench:fase8` against **`deepseek-v4.1-flash`** (`https://api.modeluxai.com/v1`) using isolated hidden acceptance evaluators outside the agent workspace. Raw data: [`benchmarks/fase8/results/fase8-deepseek-v4.1-flash.json`](../benchmarks/fase8/results/fase8-deepseek-v4.1-flash.json) · [`LATEST_REPORT.md`](../benchmarks/fase8/results/LATEST_REPORT.md).

- **Overall:** **8/15 passed (53.3%)**, 23/33 hidden checks passed, 1 intervention (simulated restart on `XL1`), 3,393.3s elapsed, 3,456,517 in / 182,822 out tokens, estimated cost **$2.0025**.
- **By Tier:**
  - `small`: **3/4** (8/11 checks) — `S2`, `S3`, `S4` passed; `S1` stalled upstream at step 2.
  - `medium`: **2/4** (5/8 checks) — `M3`, `M4` passed; `M1` stalled upstream, `M2` hit 240s cap.
  - `heavy`: **0/4** (0/4 checks) — `H1`/`H4` early upstream timeout; `H2` return-shape mismatch (`rec.status` undefined); `H3` `nextRunAt` vs synthetic `nowMs: 1000`.
  - `very_large` (>300 files): **3/3** (10/10 checks) — `XL1` passed after simulated server restart and PostgreSQL checkpoint resume (`chk_73dbb5ed-a5d`); `XL2` migrated all 24 module formatters; `XL3` located and patched all 6 planted security defects across 316 files.
- **External Comparisons (`Antigravity`, `Claude Code`, `Codex`, `OpenCode`):** **`BELUM_DIJALANKAN_MANUAL`** (CLIs not installed in VM). Identical 15-prompt bundle: [`benchmarks/fase8/manual_comparison/PROMPTS_FOR_MANUAL_COMPARISON.md`](../benchmarks/fase8/manual_comparison/PROMPTS_FOR_MANUAL_COMPARISON.md).
- **Honesty Statement:** No parity ("setara") or superiority ("melampaui") claim is made against external tools until comparative runs are executed with identical prompts.

