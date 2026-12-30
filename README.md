<div align="center">

<img src="docs/assets/onboarding-providers.png" alt="Hubungkan Provider AI Kamu di Carmen — 12 pilihan provider cloud dan lokal dalam grid 4x3" width="100%" />

Self-hosted AI web app builder berbasis PostgreSQL 16+ dengan isolasi sandbox tingkat OS. Kode proyek, riwayat percakapan, dan API key LLM tetap berada di mesin atau server Anda sendiri.

[![CI](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/ci.yml/badge.svg)](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/ci.yml)
[![CodeQL](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/codeql.yml/badge.svg)](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-8F1D36.svg)](LICENSE)
![Version 0.2.0](https://img.shields.io/badge/Version-0.2.0-1e293b)
![Node.js >=22](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white)
![PostgreSQL 16+](https://img.shields.io/badge/PostgreSQL-16%2B-4169E1?logo=postgresql&logoColor=white)

<br />

<img src="docs/assets/dashboard-home.png" alt="Beranda Carmen dengan provider Anthropic aktif (Claude Opus 5.6), prompt composer, Proyek Terakhir, dan Status Studio & Aktivitas" width="100%" />

<br />

<img src="docs/assets/login-view.png" alt="Halaman Login Carmen 2 kolom dengan autentikasi email dan kata sandi" width="100%" />

<p>
  <a href="#memulai-cepat">Memulai Cepat</a> ·
  <a href="#akun-admin-dan-operasional">Admin &amp; Operasional</a> ·
  <a href="#gambaran-fitur">Fitur</a> ·
  <a href="#galeri-antarmuka">Galeri</a> ·
  <a href="#arsitektur-dan-keamanan">Keamanan</a> ·
  <a href="#benchmark-fase-8-model-asli">Benchmark</a> ·
  <a href="#dokumentasi">Dokumentasi</a>
</p>

</div>

---

## Ringkasan

CARMEN menjalankan alur kerja pengembangan aplikasi full-stack dari prompt, editor kode, database tenant, hingga preview terisolasi. Tersedia tiga mode eksekusi sesuai lingkungan host:

- **Docker Compose standar (`docker-compose.yml`)** untuk server self-hosted atau pengembangan lokal dengan isolasi sandbox ketat.
- **Public Free Mode (`docker-compose.free.yml`)** untuk server multi-pengguna yang membutuhkan perintah shell bebas di dalam kontainer terpisah (`docker-rootless` + `remote-runner`) tanpa mengekspos Docker socket ke aplikasi utama.
- **Carmen Desktop (`desktop/`)** berbasis Electron untuk Windows, macOS, dan Linux tanpa kewajiban Docker, lengkap dengan mode lokal 1-pengguna, Open Local Folder, dan manajemen PostgreSQL 16 lokal. Panduan lengkap tersedia di [docs/DESKTOP.md](docs/DESKTOP.md).

---

## Memulai Cepat

### Self-hosted dengan Docker

Pastikan **Docker** dan **Docker Compose v2** sudah terpasang (Docker Desktop 4.25+ dengan WSL 2 di Windows, Docker Desktop di macOS, atau Docker Engine di Linux).

```bash
git clone https://github.com/randyponampi73-cpu/CARMEN.git
cd CARMEN
```

Jalankan installer sesuai OS. Skrip akan memeriksa prasyarat, membuat `.env` berisi secret acak, menyiapkan akun admin, menjalankan container, memeriksa kesehatan layanan, lalu membuka browser.

- Linux / macOS: `./install.sh` (tambahkan `--doctor` atau jalankan `./carmen.sh doctor` untuk diagnostik host)
- Windows (PowerShell): `powershell -ExecutionPolicy Bypass -File .\install.ps1`

Setelah berjalan, buka URL yang ditampilkan installer (default lokal: `http://localhost`), masuk dengan akun admin, lalu tambahkan API key provider LLM atau endpoint Ollama/LM Studio melalui **Pengaturan → Provider**.

Rincian versi OS minimum dan catatan uji per platform ada di [INSTALLATION.md](INSTALLATION.md).

### Tanpa Docker (Desktop) atau mode bebas publik

Pengguna perorangan bisa memakai aplikasi Electron di folder `desktop/` (lihat [docs/DESKTOP.md](docs/DESKTOP.md)). Untuk deployment publik dengan kontainer perintah bebas, jalankan stack terpisah:

```bash
docker compose -f docker-compose.free.yml up -d --build
```

---

## Akun Admin dan Operasional

Registrasi publik tidak pernah memberikan hak admin. Gunakan salah satu cara idempoten berikut:

1. **Saat instalasi awal**
   - Linux / macOS: `./carmen.sh install --admin-email admin@contoh.com --admin-password "PasswordKuat!2026"`
   - Windows: `.\carmen.ps1 install -AdminEmail admin@contoh.com -AdminPassword "PasswordKuat!2026"`
2. **Setelah instalasi lewat CLI**
   - Linux / macOS: `./carmen.sh admin`
   - Windows: `.\carmen.ps1 admin`
3. **Dari source saat pengembangan lokal**
   ```bash
   ADMIN_EMAIL=admin@contoh.com ADMIN_PASSWORD="PasswordKuat!2026" ADMIN_NAME="Admin" npm run admin:create
   ```
4. **Bootstrap otomatis saat server mulai** dengan mengisi `ADMIN_EMAIL`, `ADMIN_PASSWORD` (minimal 10 karakter), dan opsional `ADMIN_NAME` di `.env`. Password tidak dicetak ke log.

### Perintah harian

| Tugas | Linux / macOS | Windows (PowerShell) |
| --- | --- | --- |
| Diagnostik kemampuan host | `./carmen.sh doctor` (`--json`) | `.\carmen.ps1 doctor` (`-Json`) |
| Buat atau promosikan admin | `./carmen.sh admin` | `.\carmen.ps1 admin` |
| Backup dan restore PostgreSQL | `./carmen.sh backup` / `restore` | `.\carmen.ps1 backup` / `restore` |
| Pembaruan aman | `./carmen.sh update` | `.\carmen.ps1 update` |
| Uninstall tanpa hapus volume | `./carmen.sh uninstall` | `.\carmen.ps1 uninstall` |

---

## Gambaran Fitur

### Agen, workflow, dan kode

Permintaan ringan dieksekusi langsung tanpa tahap perencanaan panjang. Tugas yang lebih besar melalui rencana kerja, subagent paralel terisolasi (`explorer`, `planner`, `frontend`, `backend`, `database`, `tester`, `reviewer`), indeks simbol AST/LSP, pemadatan konteks, hooks, slash command, hierarki instruksi `AGENTS.md`/`CARMEN.md`, dan checkpoint PostgreSQL yang dapat dilanjutkan setelah restart.

### Provider LLM dan runtime proyek

Onboarding pengguna umum menyediakan 12 opsi provider dalam grid 4×3: Google Gemini, Anthropic, OpenAI, OpenRouter, Groq, Hugging Face, DeepSeek, Mistral AI, xAI (Grok), Ollama (Lokal), LM Studio (Lokal), dan Custom API (OpenAI-compatible). Preset `Hugging Face`, `DeepSeek`, `Mistral AI`, dan `xAI (Grok)` didefinisikan di [`shared/customProviderPresets.ts`](shared/customProviderPresets.ts). Platform mendukung BYOK dengan failover otomatis dan fallback bagi model tanpa tool calling.

Di sisi proyek hasil generate, tersedia 11 adapter runtime (Node/React/API/Worker/Cron/WebSocket/Queue, Python FastAPI/Django, Go, PHP Laravel, Java, Rust, .NET, CLI/library, serta Expo web preview), 10 template yang bisa berjalan offline, dan ekspor paket mandiri ZIP/Git berisi lockfile, `.env.example`, migrasi, seed, `docker-compose.yml`, `setup.sh`, `setup.ps1`, dan README.

### Editor, database, plugin, dan antarmuka

Antarmuka memakai tema gelap solid **Obsidian & Crimson Studio** (`#0A0B0F`, `#13151C`, aksen `#8F1D36`) tanpa glassmorphism/blur, di atas latar tekstur CSS murni `.carmen-canvas-bg` (micro-dot, grid tipis, dan pendaran ambient). Navigasi atas diseragamkan (`Beranda`, `Proyek`, `Skill`, `Pengaturan`, serta `Admin` khusus admin). Rincian token dan aturan komponen tersedia di [docs/CARMEN_DESIGN_SYSTEM.md](docs/CARMEN_DESIGN_SYSTEM.md).

- **Workspace:** Panel chat terpisah dari kartu aktivitas agen (tanpa header `AI CHAT` berlebih, dengan indikator 5 busur `.carmen-c-loader` dan logo provider transparan), tab **Kode** dengan ikon file berwarna gaya VS Code dan Monaco Editor lazy-load (terminal terpisah di tab **Terminal**), tab **Terminal** multi-sesi (hingga 4 sesi + kontrol backend), dan tab **Database** untuk penjelajahan skema serta snapshot kueri PostgreSQL tenant.
- **Preview & Deploy:** Tab **Preview** membungkus `PreviewPane.tsx` dengan bingkai perangkat CSS murni (Desktop macOS, Tablet iPadOS, Mobile iOS). **Modal Deploy** mendukung 5 target (`Vercel`, `Netlify`, `Cloudflare Pages`, `Render`, dan `Self-Hosted` dengan `Dockerfile` + ZIP bersih). Tersedia pula **Command Palette** (`Ctrl+K` / `Cmd+K`).
- **Manajemen Proyek, Skill, Pengaturan, dan Admin:** Halaman **Proyek** memakai grid 4 kolom dengan menu aksi `⋯` (`Ubah Nama`, `Duplikat`, `Hapus`). Halaman **Skill** memiliki 5 tab (`Terpasang`, `Buat Skill`, `Marketplace`, `Plugin`, `Analitik`). Halaman **Pengaturan** memakai sub-menu kiri 4 tab (`Provider`, `Model`, `Tampilan`, `Akun`). Halaman **Admin** merangkum 4 seksi (`Pendaftaran Publik`, `API Key Platform Terenkripsi`, `Akun Pengguna`, `Log Audit`).
- **Lokalisasi & Streaming:** Dukungan bahasa Indonesia (`id`) dan Inggris (`en`) yang ditegakkan sejak token pertama (termasuk pasca-failover), deduplikasi delta streaming chat, virtualisasi daftar, dan throttle render.
- **Plugin & MCP:** Satu format terpadu (skill, subagent, command, hooks, MCP) dengan kompatibilitas manifest Claude Code/Codex, pemasangan dari Git/ZIP/folder dengan persetujuan izin eksplisit, impor `.mcp.json`, dan OAuth 2.0 PKCE (`S256`).

---

## Galeri Antarmuka

Seluruh tangkapan layar diambil langsung melalui Playwright + Chromium (`1440×900`, `deviceScaleFactor: 2`) dari build aktual Carmen dengan PostgreSQL 16 dan data contoh bersih tanpa API key nyata.

### Workspace & Preview Terisolasi

<img src="docs/assets/hero-workspace.png" alt="Workspace Carmen menampilkan panel chat kiri tanpa header AI CHAT dan preview aplikasi Dompetku dalam bingkai desktop macOS" width="100%" />

### Editor Kode & Explorer

<img src="docs/assets/code-editor.png" alt="Tab Kode Carmen dengan File Explorer berikon warna dan editor Monaco menampilkan server/index.ts" width="100%" />

### Live Preview (Frame Desktop macOS)

<img src="docs/assets/live-preview.png" alt="Tab Preview Carmen dalam mode layar penuh dengan bingkai desktop macOS di atas latar mikro-dot" width="100%" />

### Langkah Agen & Snapshot Database PostgreSQL 16

<img src="docs/assets/agent-workflow.png" alt="Kartu langkah agen terbuka bersama tab Database menampilkan tabel dan data aktual PostgreSQL 16" width="100%" />

### Modal Deploy (5 Target)

<img src="docs/assets/deployment-modal.png" alt="Modal Deploy Carmen menampilkan 5 target: Vercel, Netlify, Cloudflare Pages, Render, dan Self-Hosted" width="100%" />

### Halaman Proyek (Grid 4 Kolom)

<img src="docs/assets/projects-grid.png" alt="Halaman Proyek Carmen dalam tata letak grid 4 kolom dengan menu aksi titik tiga" width="100%" />

---

## Arsitektur dan Keamanan

### Isolasi sandbox dan database tenant

Build, pengujian, dan backend proyek berjalan di sandbox OS (Docker, Podman, atau Linux namespace) dengan kuota CPU, RAM, PID, dan `/tmp` tmpfs terpisah. Nilai `NODE_OPTIONS` `--max-old-space-size` dihitung dinamis dari `SANDBOX_MAX_MEMORY_MB`. Pada mode ketat, pola perintah aman tertentu (`2>/dev/null`, `2>&1`, rantai `;`/`||` maksimal 5 segmen tervalidasi, dan `| head/tail -n`) dinormalisasi otomatis tanpa shell (`[AUTO-FALLBACK]`), sedangkan perintah berisiko tetap ditolak (`exitCode: 126`) bersama arahan `[ALTERNATIF WAJIB]` dan penghenti loop.

Setiap aplikasi yang dibangun memperoleh skema PostgreSQL 16+ tersendiri (`tenant_<projectId>`) dengan `REVOKE ALL ... FROM PUBLIC`, `SET LOCAL search_path`, serialisasi sinkronisasi skema konkuren, jembatan socket per proyek untuk `DATABASE_URL` tenant terisolasi (termasuk opsi `-c role=<CARMEN_PG_TENANT_ROLE>` bila diatur), serta penyensoran kredensial di output dan log (`[REDACTED_KEY]`). Kebijakan blokir file `.env` (`server/security/paths.ts`), `redirect: 'manual'` pada Preview Bridge (`PreviewPane.tsx`), urutan redaksi terpanjang (`server/security/redaction.ts`), dan konfigurasi `docker-compose.yml` standar tetap utuh.

### Repo skill bawaan publik (`CARMEN-skills`)

Isi skill bawaan dipisahkan dari repo utama ke [`CARMEN-skills`](https://github.com/randyponampi73-cpu/CARMEN-skills) agar ukuran repositori tetap ringan. Repositori tersebut bersifat **publik** (branch `main`), menjadi default pada `.env.example`, `carmen.sh`, `docker-compose.free.yml`, dan Carmen Desktop, serta tidak memerlukan `CARMEN_BUILTIN_SKILLS_GIT_TOKEN`.

- Pada **Carmen Desktop**, workflow rilis melakukan *shallow clone* `CARMEN-skills` ke dalam installer (`resources/builtin-skills`) sehingga siap dipakai secara offline tanpa Git di komputer pengguna.
- Pada **Web & Free Mode** (`.env.example`, `carmen.sh`, `docker-compose.free.yml`), `CARMEN_BUILTIN_SKILLS_REPO_URL` dan `CARMEN_BUILTIN_SKILLS_REPO_BRANCH` otomatis mengarah ke repo publik tersebut tanpa token.
- Token `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` hanya opsional jika admin mengarahkan sumber skill ke fork atau repo privat sendiri. Mount direktori lokal tetap bisa diatur lewat `CARMEN_BUILTIN_SKILLS_DIR`.
- Di server multi-pengguna, akses manajemen dan isi mentah `SKILL.md` tetap dibatasi untuk admin dan tidak diekspos lewat API, SSE, log, maupun ekspor proyek.

### Host publik mode bebas (`docker-compose.free.yml`)

Stack terpisah ini memisahkan web app dari Docker daemon dengan `remote-runner` dan `docker:27-dind-rootless` (TLS). Setiap proyek dapat memperoleh role login PostgreSQL sendiri (`CARMEN_PG_PER_PROJECT_ROLES=1`), dengan fallback eksplisit tanpa penurunan diam-diam jika `CREATEROLE` tidak tersedia (`42501`). Kontainer yang mengaktifkan akses jaringan diarahkan melalui egress proxy yang memblokir IP loopback, RFC1918, link-local/cloud metadata (`169.254.0.0/16`), hostname internal, dan port internal CARMEN dengan IP pinning pasca-DNS.

### CI dan status verifikasi terakhir

Pipeline GitHub Actions menjalankan `typecheck`, `lint`, `build`, tes keamanan/RBAC, skills, runtime, concurrency, integration, PostgreSQL 16, Playwright E2E, smoke test Docker, dan matriks installer (`ubuntu-24.04`, `macos-15`, `macos-15-intel`, `windows-latest`). Clone publik tanpa koneksi ke `CARMEN-skills` tetap bisa menguji seluruh logika skill memakai fixture sintetis non-rahasia ([`server/testing/builtinSkillsFixture.ts`](server/testing/builtinSkillsFixture.ts)). Pemindaian CodeQL dan Trivy ikut berjalan pada alur keamanan repositori.

Hasil verifikasi penuh terbaru pasca-audit 23 layar & pembaruan indikator Beranda pada devbox Linux:

| Pemeriksaan | Hasil | Gagal / Dilewati / Batal |
| --- | :---: | :---: |
| `npm run typecheck` | Lulus | 0 |
| `npm run lint` | Lulus | 0 |
| `npm run build` | Lulus (`10.33s`) | 0 |
| `npm run build:desktop-server` | Lulus | 0 |
| `npm run test:all` (`test:unit` 370, `test:skills` 25, `test:runtime` 34, `test:security` 34, `test:git` 10, `test:benchmark` 5, `test:competitive` 21, `test:reliability` 3, `test:concurrency` 7, `test:integration` 48, `test:acceptance` 2, PG16 26, Playwright E2E 8) | 593/593 | 0 / 0 / 0 |
| `desktop/` (`tsc -p desktop/tsconfig.json --noEmit && tsx --test desktop/tests/desktop.test.ts`) | 10/10 | 0 / 0 / 0 |
| **Total gabungan** | **603/603** | **0 / 0 / 0** |

Catatan teknis: packaging installer native Carmen Desktop (`.exe`, `.dmg`, `.AppImage`, `.deb`) dijalankan terpisah melalui runner OS native di `.github/workflows/desktop-release.yml`. Suite backend `server.cjs` mandiri (`ELECTRON_RUN_AS_NODE=1`) sudah diverifikasi lulus smoke test lokal (`GET /api/health` dan `GET /` HTTP `200`).

---

## Benchmark Fase 8 (Model Asli)

Pengujian 15 tugas (`4 small`, `4 medium`, `4 heavy`, `3 very_large` >300 file) dijalankan dengan model `deepseek-v4.1-flash` (`https://api.modeluxai.com/v1`) terhadap evaluator penerimaan tersembunyi yang terisolasi:

| Tier | Tugas Lulus | Cek Lulus | Catatan |
| --- | ---: | ---: | --- |
| Small (`S1–S4`) | 3/4 | 8/11 | `S2`, `S3`, `S4` lulus; `S1` timeout upstream di langkah 2 |
| Medium (`M1–M4`) | 2/4 | 5/8 | `M3`, `M4` lulus; `M1` stall upstream, `M2` kena batas 240s |
| Heavy (`H1–H4`) | 0/4 | 0/4 | `H1`/`H4` timeout awal upstream; `H2` beda kontrak return; `H3` `nextRunAt` vs synthetic clock |
| Very Large (`XL1–XL3`, >300 file) | 3/3 | 10/10 | `XL1` lulus dengan pause/restart/resume checkpoint PG (`chk_73dbb5ed-a5d`); `XL2` migrasi 24 modul; `XL3` patch 6 cacat keamanan |
| **Total** | **8/15 (53,3%)** | **23/33** | 1 intervensi (simulasi restart `XL1`), 3.393,3s, 3.456.517/182.822 token, est. \$2,0025 |

Perbandingan terhadap Antigravity, Claude Code, Codex, dan OpenCode berstatus `BELUM_DIJALANKAN_MANUAL` karena CLI alat tersebut tidak terpasang di VM pengujian. Tidak ada klaim setara atau melampaui sebelum uji manual dijalankan memakai bundle prompt identik.

- Laporan mentah: [LATEST_REPORT.md](benchmarks/fase8/results/LATEST_REPORT.md) · [fase8-deepseek-v4.1-flash.json](benchmarks/fase8/results/fase8-deepseek-v4.1-flash.json)
- Bundle prompt uji manual: [PROMPTS_FOR_MANUAL_COMPARISON.md](benchmarks/fase8/manual_comparison/PROMPTS_FOR_MANUAL_COMPARISON.md)

---

## Dokumentasi

- [docs/DESKTOP.md](docs/DESKTOP.md) — Aplikasi Electron tanpa Docker, bundle `CARMEN-skills` offline, DB lokal, `safeStorage`, dan build installer
- [INSTALLATION.md](INSTALLATION.md) — Platform yang didukung, versi minimum, installer, `doctor`, dan pembuatan akun admin
- [DOCKER.md](DOCKER.md) — Arsitektur Docker standar dan `docker-compose.free.yml`
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md) — Referensi seluruh variabel lingkungan dan aturan rotasi secret
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — Penanganan kendala instalasi, SSL PostgreSQL, sandbox, MCP/OAuth, dan mode bebas
- [UPDATE.md](UPDATE.md) · [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) — Prosedur pembaruan aman, rollback, dan backup PostgreSQL
- [CONTRIBUTING.md](CONTRIBUTING.md) · [CHANGELOG.md](CHANGELOG.md) — Setup pengembangan, suite pengujian, konvensi commit, dan riwayat perubahan
- Dokumentasi teknis lanjutan: [ARCHITECTURE.md](docs/ARCHITECTURE.md), [SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md), [CARMEN_DESIGN_SYSTEM.md](docs/CARMEN_DESIGN_SYSTEM.md), [COMPETITIVE_BENCHMARK.md](docs/COMPETITIVE_BENCHMARK.md), [CARMEN_RUNTIME_COMPARISON.md](docs/CARMEN_RUNTIME_COMPARISON.md), dan [CARMEN_DATABASE_MIGRATION.md](docs/CARMEN_DATABASE_MIGRATION.md)

<details>
<summary><strong>Ringkasan Variabel Lingkungan Utama</strong> (daftar lengkap di <a href="docs/CONFIGURATION.md">docs/CONFIGURATION.md</a> dan <a href=".env.example">.env.example</a>)</summary>

| Variabel | Fungsi |
| --- | --- |
| `DATABASE_URL` *(wajib)* | Connection string PostgreSQL 16+ (timeout diatur melalui `PG_CONNECT_TIMEOUT_MS`, `PG_STATEMENT_TIMEOUT_MS`, `PG_QUERY_TIMEOUT_MS`). |
| `ENCRYPTION_SECRET`, `SESSION_SECRET` | Kunci master AES-256-GCM (minimal 32 karakter acak) dan secret HMAC untuk token preview. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Bootstrap akun admin awal secara idempoten tanpa mencetak password ke log. |
| `PORT`, `HOST`, `CARMEN_TRUST_PROXY` | Port HTTP (`3000` lokal, `8080` di Docker di belakang Caddy) dan kebijakan trust proxy (`0` langsung, `1` di Docker Compose). |
| `CARMEN_SANDBOX_DRIVER`, `CARMEN_SANDBOX_PULL_TIMEOUT_MS`, `ARTIFACT_DIR` | Driver isolasi (`auto`\|`docker`\|`podman`\|`linux-namespace`), timeout pull image OCI, dan direktori artefak. |
| `CARMEN_PG_TENANT_ROLE`, `CARMEN_PG_PER_PROJECT_ROLES`, `CARMEN_LOCAL_PROVIDER_ALLOWLIST` | Role PostgreSQL tenant, provisioning role per proyek untuk mode bebas publik, dan allowlist opt-in Ollama/LM Studio sisi server. |
| `CARMEN_BUILTIN_SKILLS_DIR`, `CARMEN_BUILTIN_SKILLS_REPO_URL`, `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` | Sumber built-in skills dari repo publik `CARMEN-skills` (branch `main`, tanpa token; token opsional hanya untuk repo privat kustom). |
| `CARMEN_BROWSER_NO_SANDBOX`, `CARMEN_BROWSER_REQUIRE_SANDBOX` | Kebijakan sandbox Headless Chromium untuk `verify_browser`. |
| `CARMEN_WRITE_FILE_GUARD_MODE`, `CARMEN_WORKFLOW_LEASE_TTL_MS`, `CARMEN_PERMISSION_APPROVAL_TIMEOUT_MS`, `CARMEN_DISABLE_AUTO_START` | Guard overwrite file besar, TTL lease workflow di DB, timeout persetujuan izin, dan flag nonaktifkan auto-start server saat test. |

</details>

---

## Lisensi

Dirilis di bawah lisensi MIT. Lihat [LICENSE](LICENSE) dan [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
