<div align="center">

# CARMEN

**Self-hosted AI full-stack web app & software builder untuk developer dan tim yang ingin membangun aplikasi dari prompt sambil memegang kendali penuh atas kode, API key, dan infrastruktur sendiri.**

[![CI](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/ci.yml/badge.svg)](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/ci.yml)
[![CodeQL](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/codeql.yml/badge.svg)](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-8F1D36.svg)](LICENSE)
![Version 0.2.0](https://img.shields.io/badge/Version-0.2.0-1e293b)
![Node.js >=22](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white)
![PostgreSQL 16+](https://img.shields.io/badge/PostgreSQL-16%2B-4169E1?logo=postgresql&logoColor=white)

<br />

<img src="docs/assets/dashboard-home.png" alt="Dashboard Beranda CARMEN dark-only solid UI menampilkan prompt composer, proyek terakhir, grafik aktivitas, dan template starter" width="100%" />

<p>
  <a href="#quick-start">Quick Start</a> ·
  <a href="#membuat-akun-admin">Admin &amp; Operasional</a> ·
  <a href="#fitur-utama">Fitur Utama</a> ·
  <a href="#keamanan--arsitektur">Keamanan</a> ·
  <a href="#ringkasan-benchmark-fase-8-model-asli">Benchmark</a> ·
  <a href="#dokumentasi">Dokumentasi</a>
</p>

</div>

---

## Mengapa CARMEN

- **Self-Hosted & Kendali Penuh atas Data** — Semua source code proyek, riwayat chat, dan API key provider LLM berjalan di server milik sendiri (enkripsi AES-256-GCM di PostgreSQL atau opsi vault lokal browser WebCrypto/IndexedDB) tanpa dikirim ke layanan perantara pihak ketiga.
- **Isolasi Sandbox OS-Level Nyata** — Setiap proyek menjalankan build, test, dan proses backend di sandbox terisolasi tingkat OS (Docker, Podman, atau Linux namespace + batas CPU/RAM/PID, `NODE_OPTIONS` `--max-old-space-size` dinamis dari `SANDBOX_MAX_MEMORY_MB`, serta `/tmp` tmpfs terpisah). Perintah aman tertentu (`2>/dev/null`, `2>&1`, rantai `;`/`||` ≤5 segmen tervalidasi, `| head/tail -n`) dinormalisasi otomatis tanpa shell (`[AUTO-FALLBACK]`), sedangkan perintah berisiko tetap diblokir keras (`exitCode: 126`) disertai `[ALTERNATIF WAJIB]` dan pengaman anti-loop.
- **Isolasi Database Multi-Tenant per Skema PostgreSQL** — Setiap aplikasi yang dibangun mendapatkan skema PostgreSQL 16+ tersendiri (`tenant_<projectId>`) dengan `REVOKE ALL ... FROM PUBLIC`, `SET LOCAL search_path`, jembatan socket per proyek untuk `DATABASE_URL` tenant terisolasi (termasuk opsi `-c role=<CARMEN_PG_TENANT_ROLE>` dan penyensoran kredensial `[REDACTED_KEY]`), serta batas waktu koneksi/query/statement.
- **Inti Agen Adaptif, Subagent, LSP & Checkpoint** — Permintaan sederhana dieksekusi langsung; tugas kompleks melalui rencana, subagent terisolasi paralel (`explorer`, `planner`, `frontend`, `backend`, `database`, `tester`, `reviewer`), indeks simbol AST/LSP, pemadatan konteks, hooks, slash command, hierarki `AGENTS.md`/`CARMEN.md`, dan checkpoint yang bisa dilanjutkan lintas restart.
- **UI Gelap Solid & Respon Chat Bersih** — Hanya tema gelap profesional tanpa glassmorphism/blur, scrollbar tipis, virtualisasi daftar, throttle streaming, lazy Monaco, aktivitas agen terlipat terpisah dari jawaban akhir, serta lokalisasi ketat Indonesia (`id`) dan Inggris (`en`) termasuk pasca-failover model.
- **Plugin Terpadu & MCP Mudah** — Satu format plugin (skill, subagent, command, hooks, MCP) kompatibel dengan manifest Claude Code/Codex sejauh didukung, instalasi Git/ZIP/folder dengan izin eksplisit & pencabutan, serta integrasi MCP dengan impor `.mcp.json` dan OAuth 2.0 PKCE (`S256`).
- **Akses Admin Ketat & Repo Skill Privat** — Provider Coarena dan isi skill bawaan (78 skill di repo privat `CARMEN-skills`, dimuat melalui [`server/skills/builtinSource.ts`](server/skills/builtinSource.ts)) dibatasi khusus akun admin di level server; skill bawaan tetap dipakai agen secara internal tanpa membocorkan `SKILL.md` ke API/SSE/log/ekspor.

---

## Quick Start

Prasyarat: **Docker + Docker Compose v2** (Docker Desktop 4.25+ dengan WSL 2 di Windows, Docker Desktop di macOS, atau Docker Engine di Linux).

1. **Clone repositori:**
   ```bash
   git clone https://github.com/randyponampi73-cpu/CARMEN.git
   cd CARMEN
   ```
2. **Jalankan installer satu perintah** (cek prasyarat, tawarkan instalasi yang kurang, buat secret, buat admin, jalankan container, cek kesehatan, buka browser):
   - **Linux / macOS:** `./install.sh` *(atau `./carmen.sh doctor` untuk diagnostik kemampuan host)*
   - **Windows (PowerShell):** `powershell -ExecutionPolicy Bypass -File .\install.ps1`
3. **Buka browser** ke URL yang ditampilkan installer (default lokal: `http://localhost`).
4. **Masuk dengan akun admin** dan hubungkan API key provider LLM (cloud BYOK atau Ollama/LM Studio lokal) melalui **Pengaturan → Provider**.

Panduan platform lengkap & versi minimum jujur tersedia di **[INSTALLATION.md](INSTALLATION.md)**.

---

## Membuat Akun Admin

CARMEN tidak membuka promosi admin lewat registrasi publik. Gunakan salah satu cara idempoten berikut:

1. **Saat menjalankan installer:**
   - Linux / macOS: `./carmen.sh install --admin-email admin@contoh.com --admin-password "PasswordKuat!2026"`
   - Windows: `.\carmen.ps1 install -AdminEmail admin@contoh.com -AdminPassword "PasswordKuat!2026"`
2. **Setelah instalasi (CLI Docker / PowerShell):**
   - Linux / macOS: `./carmen.sh admin`
   - Windows: `.\carmen.ps1 admin`
3. **Pengembangan lokal dari source:**
   ```bash
   ADMIN_EMAIL=admin@contoh.com ADMIN_PASSWORD="PasswordKuat!2026" ADMIN_NAME="Admin" npm run admin:create
   ```
4. **Bootstrap otomatis saat startup server:** isi `ADMIN_EMAIL`, `ADMIN_PASSWORD` (≥10 karakter), dan opsional `ADMIN_NAME` di `.env` (password tidak pernah dicetak ke log).

### Perintah Operasional Harian

| Tugas | Linux / macOS | Windows (PowerShell) |
| --- | --- | --- |
| Diagnostik kemampuan host | `./carmen.sh doctor` (`--json`) | `.\carmen.ps1 doctor` (`-Json`) |
| Buat / promosikan admin | `./carmen.sh admin` | `.\carmen.ps1 admin` |
| Backup & restore PostgreSQL | `./carmen.sh backup` / `restore` | `.\carmen.ps1 backup` / `restore` |
| Pembaruan aman | `./carmen.sh update` | `.\carmen.ps1 update` |
| Uninstall | `./carmen.sh uninstall` | `.\carmen.ps1 uninstall` |

---

## Fitur Utama

- **Multi-Provider LLM (BYOK & Lokal)** — Gemini, Anthropic, OpenAI, OpenRouter, Groq, Coarena AI *(khusus admin)*, Ollama, LM Studio, dan endpoint OpenAI-compatible kustom lengkap dengan failover otomatis dan penanganan model tanpa tool calling.
- **11 Adapter Runtime & Ekspor Mandiri** — Mendukung Node/React/API/Worker/Cron/WebSocket/Queue, Python (FastAPI/Django), Go, PHP (Laravel), Java, Rust, .NET, CLI/library, dan Mobile Expo (web preview), plus 10 template offline-runnable dan paket ekspor ZIP/Git siap jalan lokal (`docker-compose.yml`, `setup.sh`, `setup.ps1`, lockfile, `.env.example`, migrasi, seed, README).
- **Editor Kode (Monaco), Live Preview & Verifikasi Browser** — Edit multi-tab, diff, file lock, preview opaque-origin terisolasi, dan verifikasi otomatis Headless Chromium.
- **Database Viewer, Terminal, Git & Plugin/MCP** — Inspeksi skema PostgreSQL tenant, terminal sandbox multi-sesi, Git/GitHub terisolasi, tab **Plugins** & modal **MCP** (`.mcp.json` import, tes koneksi, daftar tool, OAuth PKCE).
- **Operasional Lintas Platform** — Perintah terpadu `doctor` (`--json` / `-Json`), `admin`, `update`, `backup`, `restore`, dan `uninstall` di `carmen.sh` (Bash 3.2+) dan `carmen.ps1` (PowerShell 5.1+) tanpa penurunan kemampuan diam-diam.

---

## Keamanan & Arsitektur

- **Pemisahan Repo Skill Privat** — Repositori publik `CARMEN` tidak menyimpan isi `SKILL.md` privat. Pada instalasi produksi, hubungkan repo privat `CARMEN-skills` melalui `CARMEN_BUILTIN_SKILLS_REPO_URL` + token read-only `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` (atau mount lokal `CARMEN_BUILTIN_SKILLS_DIR`).
- **CI Lintas Platform & Pengujian Clone Bersih** — Pipeline GitHub Actions menjalankan `typecheck`, `lint`, `build`, security/RBAC, skills, runtime, concurrency, integration, PostgreSQL 16, Playwright E2E, Docker smoke test, dan matriks installer (`ubuntu-24.04`, `macos-15`, `macos-15-intel`, `windows-latest`). Clone publik dan fork tanpa secret `CARMEN_SKILLS_READ_TOKEN` otomatis teruji dengan fixture sintetis non-rahasia ([`server/testing/builtinSkillsFixture.ts`](server/testing/builtinSkillsFixture.ts)).
- **Audit Keamanan Otomatis** — Pemindaian statis **CodeQL**, container/dependency scan **Trivy**, dan `npm audit` rutin (0 kerentanan pada audit v0.2.0).
- **Status Verifikasi Audit Terbaru** — Lulus 2 run penuh berturut-turut identik (`typecheck`, `lint`, `build`, dan `test:all` **581/581 lulus**, 0 gagal, 0 skipped, 0 cancelled, termasuk `test:unit` `364/364`, `test:runtime` `31/31`, live PostgreSQL `24/24`, dan Playwright Chromium `8/8`), dengan kebijakan blokir `.env` (`server/security/paths.ts`), `redirect: 'manual'` pada Preview Bridge (`PreviewPane.tsx`), serta urutan redaksi terpanjang (`server/security/redaction.ts`) tetap dipertahankan utuh.

---

## Ringkasan Benchmark Fase 8 (Model Asli)

Benchmark 15 tugas (`4 small`, `4 medium`, `4 heavy`, `3 very_large` >300 file) dijalankan dengan model asli **`deepseek-v4.1-flash`** (`https://api.modeluxai.com/v1`) terhadap evaluator tes penerimaan tersembunyi terisolasi:

| Tier | Tugas Lulus | Cek Lulus | Catatan |
| --- | ---: | ---: | --- |
| **Small (`S1–S4`)** | 3/4 | 8/11 | `S2`, `S3`, `S4` lulus; `S1` timeout upstream di langkah 2 |
| **Medium (`M1–M4`)** | 2/4 | 5/8 | `M3`, `M4` lulus; `M1` stall upstream, `M2` kena batas 240s |
| **Heavy (`H1–H4`)** | 0/4 | 0/4 | `H1`/`H4` timeout awal upstream; `H2` beda kontrak return; `H3` `nextRunAt` vs synthetic clock |
| **Very Large (`XL1–XL3`, >300 file)** | **3/3** | **10/10** | `XL1` lulus dengan pause/restart/resume checkpoint PG (`chk_73dbb5ed-a5d`); `XL2` migrasi 24 modul; `XL3` patch 6 cacat keamanan |
| **Total** | **8/15 (53,3%)** | **23/33** | 1 intervensi (simulasi restart `XL1`), 3.393,3s, 3.456.517/182.822 token, est. **$2,0025** |

Perbandingan terhadap **Antigravity, Claude Code, Codex, dan OpenCode** berstatus **`BELUM_DIJALANKAN_MANUAL`** karena CLI alat tersebut tidak terpasang di VM ini. **Tidak ada klaim "setara" atau "melampaui"** sebelum perbandingan manual dilakukan dengan bundle prompt identik.

- Laporan mentah: [LATEST_REPORT.md](benchmarks/fase8/results/LATEST_REPORT.md) · [fase8-deepseek-v4.1-flash.json](benchmarks/fase8/results/fase8-deepseek-v4.1-flash.json)
- Bundle prompt identik untuk uji manual: [PROMPTS_FOR_MANUAL_COMPARISON.md](benchmarks/fase8/manual_comparison/PROMPTS_FOR_MANUAL_COMPARISON.md)

---

## Dokumentasi

- **[INSTALLATION.md](INSTALLATION.md)** — Platform yang didukung, versi minimum, installer, `doctor`, dan panduan membuat admin
- **[TROUBLESHOOTING.md](TROUBLESHOOTING.md)** — Solusi kendala instalasi, PG SSL, `DEPENDENCIES_MISSING`, rate limit, WSL2, dan MCP/OAuth
- **[CONTRIBUTING.md](CONTRIBUTING.md)** — Setup development, seluruh suite test, dan konvensi commit
- **[DOCKER.md](DOCKER.md)** · **[BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md)** · **[UPDATE.md](UPDATE.md)** — Operasional Docker, backup PostgreSQL, dan pembaruan aman
- **[CHANGELOG.md](CHANGELOG.md)** — Riwayat rilis `0.2.0` (Fase 0–9 + audit pasca-rilis)
- **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** · **[docs/CONFIGURATION.md](docs/CONFIGURATION.md)** · **[docs/SECURITY_REVIEW.md](docs/SECURITY_REVIEW.md)** · **[docs/CARMEN_DESIGN_SYSTEM.md](docs/CARMEN_DESIGN_SYSTEM.md)** · **[docs/COMPETITIVE_BENCHMARK.md](docs/COMPETITIVE_BENCHMARK.md)** · **[docs/CARMEN_RUNTIME_COMPARISON.md](docs/CARMEN_RUNTIME_COMPARISON.md)** · **[docs/CARMEN_DATABASE_MIGRATION.md](docs/CARMEN_DATABASE_MIGRATION.md)**

<details>
<summary><strong>Referensi Singkat Variabel Lingkungan Utama</strong> (daftar lengkap di <a href="docs/CONFIGURATION.md">docs/CONFIGURATION.md</a> &amp; <a href=".env.example">.env.example</a>)</summary>

| Variabel | Keterangan |
| --- | --- |
| `DATABASE_URL` *(wajib)* | Connection string PostgreSQL 16+ (timeout via `PG_CONNECT_TIMEOUT_MS`, `PG_STATEMENT_TIMEOUT_MS`, `PG_QUERY_TIMEOUT_MS`). |
| `ENCRYPTION_SECRET`, `SESSION_SECRET` | Kunci master AES-256-GCM (minimal 32 karakter acak) & secret HMAC token preview. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | Bootstrap akun admin awal secara idempoten (password tidak pernah dicetak ke log). |
| `PORT`, `HOST`, `CARMEN_TRUST_PROXY` | Port HTTP (`3000` lokal / `8080` Docker di belakang Caddy); `CARMEN_TRUST_PROXY=0` default akses langsung (`1` di Docker Compose). |
| `CARMEN_SANDBOX_DRIVER`, `CARMEN_SANDBOX_PULL_TIMEOUT_MS`, `ARTIFACT_DIR` | Driver isolasi (`auto`\|`docker`\|`podman`\|`linux-namespace`), timeout pull image OCI, dan direktori artefak. |
| `CARMEN_PG_TENANT_ROLE`, `CARMEN_LOCAL_PROVIDER_ALLOWLIST` | Role PostgreSQL opsional untuk query tenant dan allowlist opt-in Ollama/LM Studio sisi server. |
| `CARMEN_BUILTIN_SKILLS_DIR`, `CARMEN_BUILTIN_SKILLS_REPO_URL`, `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` | Sumber built-in skills (78 skill di repo privat `CARMEN-skills`). |
| `CARMEN_BROWSER_NO_SANDBOX`, `CARMEN_BROWSER_REQUIRE_SANDBOX` | Kebijakan sandbox Headless Chromium untuk `verify_browser`. |
| `CARMEN_WRITE_FILE_GUARD_MODE`, `CARMEN_WORKFLOW_LEASE_TTL_MS`, `CARMEN_PERMISSION_APPROVAL_TIMEOUT_MS`, `CARMEN_DISABLE_AUTO_START` | Guard overwrite file besar, TTL lease workflow di DB, timeout persetujuan izin, dan flag nonaktifkan auto-start server saat test. |

</details>

---

## Lisensi

Dirilis di bawah lisensi **MIT** — lihat **[LICENSE](LICENSE)** dan **[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)**.
