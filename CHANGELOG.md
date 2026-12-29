# Changelog

All notable changes to CARMEN are documented in this file.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased] - 2026-12-29

### Changed
- **Branding dan Logo Transparan `Carmen` (Desktop & Web):**
  - Mengganti ikon aplikasi Desktop ke [`desktop/assets/icon.png`](desktop/assets/icon.png) (`1024×1024` RGBA transparan) dan menghapus `desktop/assets/icon.svg`.
  - Mengubah `productName: Carmen` dan `nsis.shortcutName: Carmen` di [`desktop/electron-builder.yml`](desktop/electron-builder.yml), judul jendela `Carmen` di [`desktop/src/ipcHandlers.ts`](desktop/src/ipcHandlers.ts), serta judul dialog error `Carmen gagal dimulai` di [`desktop/src/main.ts`](desktop/src/main.ts).
  - Menambahkan [`public/carmen-logo.png`](public/carmen-logo.png) (`1024×1024` RGBA transparan), memperbarui `<link rel="icon" type="image/png" href="/carmen-logo.png" />` di [`index.html`](index.html), dan menghapus `public/favicon.svg`.
  - Memperbarui `CarmenBrandMark` di [`src/components/AppHeader.tsx`](src/components/AppHeader.tsx) agar menampilkan `/carmen-logo.png` tanpa bingkai kotak pada ukuran `sm`/`md`/`lg`, serta menyeragamkan tampilan nama dan `document.title` menjadi `Carmen` di `AppHeader.tsx`, `AuthView.tsx`, `index.html`, `src/App.tsx`, `src/components/WorkspaceView.tsx`, dan `src/i18n.ts` (`id`/`en`).
- **Screenshot & Dokumentasi:**
  - Memperbarui tangkapan layar aktual [`docs/assets/dashboard-home.png`](docs/assets/dashboard-home.png) menggunakan Playwright terhadap build terbaru (tema gelap, `1440×900`, tanpa kredensial nyata).
  - Memperbarui [`README.md`](README.md) (logo `Carmen` di header, screenshot aktual, dan tabel verifikasi terbaru), [`docs/DESKTOP.md`](docs/DESKTOP.md) (ikon `1024×1024`, loopback `trust` + auto-heal `pg_hba.conf`, cleanup `pgManager.stop()`, perbaikan `pg_ctl` Windows, dan panduan akun admin via `ADMIN_EMAIL`/`ADMIN_PASSWORD`/`ADMIN_NAME`), serta referensi `Carmen Desktop` di `docs/CONFIGURATION.md`, `INSTALLATION.md`, dan `TROUBLESHOOTING.md`.

### Fixed
- **Carmen Desktop Lintas OS (`desktop/`):**
  - Mengisolasi tes binary PostgreSQL absen lewat opsi `findBinariesFn` di `desktop/src/embeddedPostgres.ts` serta retry cleanup di `desktop/tests/desktop.test.ts` agar tidak terpengaruh PostgreSQL bawaan runner CI.
  - Menambahkan `homepage` dan `author` di `desktop/package.json` untuk build `.deb` Linux, serta memblokir `/private/etc`, `/private/var/run`, dan `/system` di `desktop/src/ipcHandlers.ts` untuk `realpath` macOS.
  - Memperbaiki startup `pg_ctl` Windows (`-w start`, `stdio: 'ignore'`, tanpa `-k` pada `win32`, pembersihan `postmaster.pid` basi, tail `embedded-postgres.log` saat gagal, dan database default `postgres`).
  - Mengganti `initdb` klaster embedded loopback lokal ke `--auth=trust` (tanpa file password sementara) dan menambahkan `ensureLoopbackTrustPgHba()` untuk auto-heal `pg_hba.conf` lama ke loopback-only (`127.0.0.1/32` dan `::1/128` `trust`, plus `local all all trust` pada POSIX). Koneksi eksternal (`CARMEN_DESKTOP_DATABASE_URL`) tetap mewajibkan kredensial dan TLS penuh.
  - Membungkus alur startup backend di `desktop/src/lifecycle.ts` agar `pgManager.stop()` selalu dieksekusi tepat sekali pada early crash, spawn error, pembatalan, maupun timeout.
- **Deteksi Proses Zombie di `server/runtime/hostSandbox.test.ts`:**
  - Menambahkan helper `isProcessAlive(pid)` yang membaca `/proc/<pid>/status` pada Linux dan menganggap status `State: Z` sebagai proses sudah mati (sambil mempertahankan perilaku `process.kill(pid, 0)` di OS non-Linux).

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
- **Perbaikan Backend Runtime (`server/runtime/backendRuntime.ts`):**
  1. **Pesan Error Import Lokal Lebih Akurat (`carmen-confined-backend-resolver`):** Membedakan hasil `resolveInsideWorkspaceNode()` menjadi `ok`, `outside_workspace` (`"Import lokal ... di luar workspace proyek ditolak."`, termasuk path traversal & symlink escape), dan `not_found` (`"Import lokal ... tidak ditemukan di workspace proyek."`).
  2. **Deduplikasi Spam Log Error Kompilasi `[backend]`:** Menambahkan `lastBackendCompileErrorSignature` berbasis hash SHA-256 sumber backend/config + pesan error sehingga error kompilasi TypeScript identik tidak membanjiri log `[dev]` berulang kali (dibersihkan saat kompilasi berhasil atau proyek dihapus via `removeProject`).
- **Perbaikan Isolasi Modul Murni (`server/agent/permissionPolicy.ts`):**
  - Menghapus import top-level `hostSandbox.ts` dari `permissionPolicy.ts` dan mengevaluasi `CARMEN_DESKTOP_MODE` secara inline agar `permissionPolicy.ts` tetap murni (mencegah pemuatan awal `server/db` sebelum test harness mengatur `CARMEN_DATA_DIR`).
- **Perbaikan Overload `dialog.showOpenDialog` untuk Electron 35 ([`desktop/src/main.ts`](desktop/src/main.ts), [`desktop/src/electron-types.d.ts`](desktop/src/electron-types.d.ts)):**
  - Memperbaiki kegagalan `npm run typecheck` di `.github/workflows/desktop-release.yml` (`ubuntu-24.04`, `windows-latest`, `macos-15`) akibat argumen `BrowserWindow | null` diteruskan ke parameter `BaseWindow`.
  - Di `desktop/src/main.ts`, `mainWindow` hanya diteruskan saat `mainWindow && !mainWindow.isDestroyed()`; selain itu memanggil overload `dialog.showOpenDialog(options)` tanpa `null`.
  - Di `desktop/src/electron-types.d.ts`, signature `Dialog.showOpenDialog` disamakan dengan definisi asli Electron 35 (`(window: BrowserWindow, options: OpenDialogOptions)` dan `(options: OpenDialogOptions)`, tanpa `| null`) agar typecheck lokal sejalan dengan CI.
- **Bundle Backend Mandiri (`server.cjs`) & Auto-Deteksi Browser OS untuk CARMEN Desktop:**
  - Menambahkan skrip `build:desktop-server` di `package.json` (`esbuild server.ts --bundle --platform=node --format=cjs --target=node22 --outfile=desktop/bundled-server/server.cjs`, dengan `vite`, `@vitejs/plugin-react`, `@tailwindcss/vite`, `playwright-core`, `esbuild`, dan `pg-native` sebagai `--external`) serta menambahkannya ke `.github/workflows/desktop-release.yml`, `.gitignore`, dan `.dockerignore`.
  - Mengubah `vite` di `server.ts` menjadi `import type { ViteDevServer }` + dynamic `import('vite')` hanya pada mode non-produksi, menjaga `createRequire` di `server/runtime/previewResolver.ts` saat `import.meta.url` kosong di CJS, dan memperbaiki `pgPackageInstalled` di `server/db/postgres.ts` agar mendeteksi `PgPool` yang sudah terbundel di `server.cjs` (selain `node_modules/pg/package.json`).
  - Memperbarui `desktop/electron-builder.yml` untuk menyertakan `bundled-server/server.cjs` (`app/server.cjs`), `server/db/postgres-schema.sql`, `node_modules/playwright-core` (klien JS tanpa Chromium 300 MB), `node_modules/esbuild`, dan `node_modules/@esbuild`.
  - Memperbarui `desktop/src/lifecycle.ts` agar otomatis memilih `server.cjs` bila tersedia dan menjalankannya dengan `ELECTRON_RUN_AS_NODE=1` lewat `process.execPath`.
  - Menambahkan `resolveDesktopChromiumPath()` di `desktop/src/config.ts` untuk mendeteksi browser Edge/Chrome/Brave/Chromium bawaan OS ke `CHROMIUM_PATH` secara otomatis bila pengguna belum mengisinya, serta mengizinkan `PGSSL_ALLOW_INSECURE_IN_PROD=1` hanya untuk URL PostgreSQL loopback (`127.0.0.1`, `localhost`, `::1`) dengan `sslmode=disable`.
  - Menambahkan 2 unit test baru di `desktop/tests/desktop.test.ts` (total 10/10) serta memverifikasi smoke test nyata `server.cjs` (`16.3mb`) di direktori temporer tanpa `express`/`pg`/`cookie-parser`/`tsx`/`vite` (`GET /api/health` HTTP `200 {"ok":true}`, `GET /` HTTP `200`).

### Added
- **Mode Perintah Bebas Aman — Desktop Lokal (`CARMEN_DESKTOP_MODE=1`):**
  - [`server/runtime/hostSandbox.ts`](server/runtime/hostSandbox.ts), [`server/runtime/freeContainer.ts`](server/runtime/freeContainer.ts), [`server/agent/permissionPolicy.ts`](server/agent/permissionPolicy.ts): Mengintegrasikan mode host 1-pengguna (`hostSandbox.ts` + `persistentShell.ts`) otomatis pada mode desktop sambil mempertahankan gate `offline`, `demo`, `bash`, dan *single-user*, serta tetap mewajibkan konfirmasi interaktif untuk perintah destruktif di luar folder proyek meski mode izin `auto` aktif.
  - Migrasi `025_desktop_local_folder` ([`server/db/postgresMigrations.ts`](server/db/postgresMigrations.ts), [`server/db/postgres-schema.sql`](server/db/postgres-schema.sql)), dukungan sinkronisasi aman folder lokal di [`server/runtime/sandbox.ts`](server/runtime/sandbox.ts) (`resolveProjectLocalFolderPathAsync`, `resolveSafeLocalFolderTarget`, dan dukungan `lockedPaths` di luar `SANDBOX_DIR`), endpoint `POST /api/projects/open-local-folder` ([`server/routes/projectRoutes.ts`](server/routes/projectRoutes.ts), terkunci `403` saat `!isDesktopMode()`, memblokir root/direktori sistem OS, melewati symlink & `.env*` selain `.env.example`), serta UI **Open Local Folder** dan badge **Lokal** (`ProjectsView.tsx`, `App.tsx`, `api.ts`, `types.ts`, `i18n.ts` ID/EN).
- **Mode Kontainer Bebas Host Publik Multi-Pengguna ([`docker-compose.free.yml`](docker-compose.free.yml)):**
  - File terpisah (`docker-compose.yml` standar tidak diubah) yang menjalankan `postgres`, `docker-rootless` (`docker:27-dind-rootless` TLS), `remote-runner` (`CARMEN_SANDBOX_FREE=1`, `CARMEN_PG_PER_PROJECT_ROLES=1`), `app` (`CARMEN_RUNTIME_ADAPTER=remote-runner`, tanpa Docker socket), dan `caddy`.
  - **Role PostgreSQL Otomatis per Proyek (`CARMEN_PG_PER_PROJECT_ROLES=1`)** ([`server/db/postgres.ts`](server/db/postgres.ts), [`server/db/client.ts`](server/db/client.ts), [`server/runtime/sandbox.ts`](server/runtime/sandbox.ts)): Membuat role login terisolasi per proyek (`carmen_proj_<safe48>`) dengan `REVOKE ALL ON SCHEMA public`, `search_path` terkunci ke `tenant_<projectId>`, password deterministik HMAC-SHA256 yang selalu masuk `secretValues`, serta fallback jujur (peringatan `[postgres][role-fallback]` & status eksplisit, tanpa *silent downgrade*) bila `CREATEROLE` tidak tersedia (`42501`).
  - **Public Internet Egress Proxy Anti-SSRF / Anti-DNS-Rebinding** ([`server/runtime/egressProxy.ts`](server/runtime/egressProxy.ts), [`server/runtime/freeContainer.ts`](server/runtime/freeContainer.ts)): Mode `full` pada kontainer bebas dipindahkan dari raw `bridge` ke jaringan Docker `--internal` khusus + `startPublicInternetEgressProxy` yang selalu memblokir loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local / cloud metadata (`169.254/16`, `fe80::/10`), host interface IPs, hostname internal, dan port internal CARMEN (`PORT`/`CARMEN_REMOTE_RUNNER_PORT`) dengan IP pinning pasca-DNS.
- **Aplikasi CARMEN Desktop (`desktop/` — Electron, Tanpa Docker & Tanpa Sewa DB):**
  - Paket terpisah `desktop/` (`package.json`, `tsconfig.json` `Node16`, `electron-builder.yml`, ikon `icon.svg` + `icon.png`, `main.ts`, `preload.ts`, `config.ts`, `secretStore.ts`, `embeddedPostgres.ts`, `ipcHandlers.ts`, `lifecycle.ts`, `tests/desktop.test.ts`), diisolasi dari `tsconfig.json` root, `.dockerignore`, dan `.gitignore`.
  - Mendukung PostgreSQL 16 lokal tanpa Docker (atau override `CARMEN_DESKTOP_DATABASE_URL` / `DATABASE_URL`), penyimpanan rahasia Electron `safeStorage` (dengan fallback `0600` berstatus `encrypted: false` yang jujur), IPC terisolasi (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`), dan workflow rilis lintas OS [`.github/workflows/desktop-release.yml`](.github/workflows/desktop-release.yml) (`ubuntu-24.04`, `windows-latest`, `macos-15`). Panduan lengkap di [`docs/DESKTOP.md`](docs/DESKTOP.md).
- **Integrasi Otomatis Repo Publik `CARMEN-skills` (`https://github.com/randyponampi73-cpu/CARMEN-skills.git`, branch `main`, tanpa token):**
  - **Offline Bundle di Installer Desktop ([`.github/workflows/desktop-release.yml`](.github/workflows/desktop-release.yml), [`desktop/electron-builder.yml`](desktop/electron-builder.yml), `.gitignore`, `.dockerignore`):** Step `shell: bash` melakukan shallow clone `CARMEN-skills` ke `desktop/bundled-skills` dan menghapus `.git` sebelum packaging ke `resources/builtin-skills` (diabaikan di git & Docker build context).
  - **Resolusi Otomatis 3 Tingkat di CARMEN Desktop ([`desktop/src/config.ts`](desktop/src/config.ts), [`desktop/src/main.ts`](desktop/src/main.ts), [`desktop/src/lifecycle.ts`](desktop/src/lifecycle.ts)):** (1) hormati override `CARMEN_BUILTIN_SKILLS_DIR`, (2) gunakan `<resourcesPath>/builtin-skills` secara otomatis saat *packaged* (offline, tanpa sync Git), atau (3) fallback ke URL repo publik `CARMEN-skills` (`main`, tanpa token) saat folder bundled absen/kosong.
  - **Default Otomatis Host Publik Mode Bebas ([`docker-compose.free.yml`](docker-compose.free.yml)):** Menetapkan default `CARMEN_BUILTIN_SKILLS_REPO_URL` ke repo publik `CARMEN-skills`, branch `main`, dan `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` opsional/kosong.
  - **Dokumentasi & Tes:** Menambahkan 3 unit test offline di [`desktop/tests/desktop.test.ts`](desktop/tests/desktop.test.ts) dan memperbarui `.env.example`, `docs/DESKTOP.md`, `docs/CONFIGURATION.md`, dan `README.md`.

- **Verifikasi Penuh Terbaru (2 Run Berturut-turut Identik, tanpa perubahan kode di antara Run 1 & Run 2):**
  - **Run 1:** `typecheck` lulus, `lint` lulus (0 error, 0 warning), `build` lulus (`7.74s`), `test:all` **587/587 lulus** (`0` gagal, `0` skipped, `0` dibatalkan), `desktop` typecheck/build/test **8/8 lulus** (**Total 595/595 lulus**).
  - **Run 2:** `typecheck` lulus, `lint` lulus (0 error, 0 warning), `build` lulus (`7.73s`), `test:all` **587/587 lulus** (`0` gagal, `0` skipped, `0` dibatalkan), `desktop` typecheck/build/test **8/8 lulus** (**Total 595/595 lulus**).
  - Rincian per suite pada kedua run: `test:unit` 365/365, `test:skills` 25/25, `test:runtime` 34/34 (termasuk `server/runtime/auditFixes.test.ts` 10/10 dan live Docker `freeContainer.test.ts` SSRF 403), `test:security` 34/34, `test:git` 10/10, `test:benchmark` 5/5, `test:competitive` 21/21, `test:reliability` 3/3, `test:concurrency` 7/7, `test:integration` 47/47, `test:acceptance` 2/2, `test:postgres` 26/26 (live PostgreSQL 16+ termasuk isolasi role per proyek A vs B dan `public.users`), `test:e2e` 8/8 (Playwright Chromium), `desktop` 8/8 (termasuk 3 unit test resolusi `CARMEN-skills` offline).
  - Verifikasi lanjutan pasca-perbaikan overload `dialog.showOpenDialog` Electron 35: `npm run typecheck`, `npm run lint`, `tsc -p desktop/tsconfig.json --noEmit`, `tsc -p desktop/tsconfig.json`, dan `desktop/tests/desktop.test.ts` (8/8) lulus 2 putaran berturut-turut tanpa perubahan kode di antaranya.
  - Catatan jujur lingkungan lokal: `server/security/paths.ts`, `src/components/workspace/PreviewPane.tsx`, `server/security/redaction.ts`, dan `docker-compose.yml` tidak diubah; binary PostgreSQL host (`initdb`/`pg_ctl`/`postgres`) tidak terpasang di devbox Linux (uji PostgreSQL 16 live dijalankan via Docker container, sedangkan lifecycle binary desktop diuji via mock & external URL override); packaging installer native `.exe`/`.dmg`/`.AppImage`/`.deb` belum dianggap lulus sampai workflow `.github/workflows/desktop-release.yml` selesai hijau di runner native.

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
