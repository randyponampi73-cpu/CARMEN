# CARMEN Desktop (Electron)

CARMEN Desktop membungkus CARMEN menjadi aplikasi desktop untuk Windows (`.exe`), macOS (`.dmg`), dan Linux (`.AppImage` / `.deb`). Kode aplikasi ini terisolasi di direktori [`desktop/`](../desktop/package.json) sehingga tidak ikut masuk ke build web (`npm run build`) maupun image Docker produksi (`Dockerfile`, `docker-compose.yml`).

Tujuan utamanya adalah pemakaian lokal satu pengguna tanpa Docker dan tanpa biaya sewa database.

---

## Cara Kerja dan Fitur

Saat jendela dibuka, `desktop/src/main.ts` dan `desktop/src/lifecycle.ts` memilih dua port acak pada `127.0.0.1`, menyalakan database lokal serta backend CARMEN, lalu menunggu `/api/health` merespons sebelum memuat UI. Jika backend berhenti di tengah startup, proses langsung gagal cepat dengan pesan error stderr. Ketika aplikasi ditutup, proses backend dan database lokal dihentikan secara bersih.

Untuk eksekusi perintah, CARMEN Desktop mengaktifkan `CARMEN_DESKTOP_MODE=1` sehingga `hostSandbox.ts` dan `persistentShell.ts` berjalan tanpa blokir regex perintah dan tanpa konfirmasi ganda di `.env`. Agen dapat menjalankan `node -e`, `python3 -c`, `curl`, `wget`, pipe, redirection, subshell, `git`, dan `npm` langsung lewat OS host, termasuk terhubung ke Ollama lokal secara offline. Meski mode izin default adalah `auto`, `server/agent/permissionPolicy.ts` tetap meminta persetujuan interaktif sebelum perintah destruktif yang menyentuh path di luar folder proyek dijalankan, dan `server/security/redaction.ts` tetap menyensor rahasia dari log maupun output.

Fitur tambahan di desktop:

- **Open Local Folder** menghubungkan dialog folder bawaan OS (`dialog.showOpenDialog`) dan modal fallback di `ProjectsView` ke endpoint `POST /api/projects/open-local-folder`. Endpoint ini hanya aktif saat `CARMEN_DESKTOP_MODE=1` (selain itu mengembalikan HTTP `403`), menolak direktori root atau sistem OS, melewati symlink serta file `.env*` selain `.env.example`, dan membatasi impor hingga `MAX_PROJECT_FILES`.
- **Penyimpanan secret OS** melalui `desktop/src/secretStore.ts` memakai Electron `safeStorage` (Windows Credential Manager, macOS Keychain, atau Linux Secret Service) untuk menyimpan `carmen_encryption_secret`, `carmen_session_secret`, `carmen_pg_desktop_password`, serta secret IPC. Pada lingkungan tanpa keyring OS (misalnya Linux headless), file ditulis dengan izin `0600` dan status `encrypted: false` dilaporkan apa adanya.
- **Pembatasan jendela & IPC**: `BrowserWindow` berjalan dengan `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, dan `webSecurity: true`. `preload.ts` hanya mengekspos channel `openFolderDialog`, `secretStatus`, `saveSecret`, `loadSecret`, dan `deleteSecret`. Tautan popup eksternal dibuka di browser default OS.

---

## Bundling Offline dan Resolusi `CARMEN-skills`

Repo skill bawaan [`CARMEN-skills`](https://github.com/randyponampi73-cpu/CARMEN-skills) (branch `main`) bersifat publik dan tidak memerlukan token GitHub. Pada saat CI membangun installer, [`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml) menjalankan *shallow clone* ke `desktop/bundled-skills` lalu menghapus folder `.git` sebelum [`desktop/electron-builder.yml`](../desktop/electron-builder.yml) menyertakannya sebagai `extraResources` di `<resourcesPath>/builtin-skills`. Hasilnya, skill bawaan langsung tersedia offline tanpa perlu memasang Git di komputer pengguna.

Saat backend dinyalakan, `resolveDesktopBuiltinSkillsEnv()` di `desktop/src/config.ts` memilih sumber skill dengan urutan berikut:

1. Jika `CARMEN_BUILTIN_SKILLS_DIR` sudah diisi oleh pengguna, nilai itu selalu dipakai apa adanya.
2. Jika aplikasi berjalan dalam mode *packaged* dan `<process.resourcesPath>/builtin-skills` ada serta berisi file non-tersembunyi, `CARMEN_BUILTIN_SKILLS_DIR` otomatis diarahkan ke sana dan `CARMEN_BUILTIN_SKILLS_REPO_URL` tidak diaktifkan (tidak ada sync Git).
3. Jika folder bundled tidak ada atau kosong (misalnya saat dev lokal), `CARMEN_BUILTIN_SKILLS_REPO_URL` otomatis diisi `https://github.com/randyponampi73-cpu/CARMEN-skills.git` (branch `main`, tanpa token). Override `CARMEN_BUILTIN_SKILLS_REPO_URL` dan `CARMEN_BUILTIN_SKILLS_REPO_BRANCH` pengguna tetap dihormati, sementara `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` hanya diperlukan jika Anda memakai repo privat sendiri.

---

## Database PostgreSQL 16 Lokal

`desktop/src/embeddedPostgres.ts` mengelola klaster PostgreSQL 16+ lokal di `<userData>/postgres-data` menggunakan binary sistem (`initdb`, `pg_ctl`, `postgres`). Skema platform CARMEN dan isolasi `tenant_<projectId>` tetap berjalan sama seperti versi server tanpa perlu Docker.

Binary dicari secara otomatis di `PATH`, `/usr/lib/postgresql/{16,17,15}/bin` (Linux), `/opt/homebrew/opt/postgresql@16/bin` dan Postgres.app (macOS), serta `C:\Program Files\PostgreSQL\{16,17,15}\bin` (Windows). Jika binary PostgreSQL lokal tidak ditemukan, startup berhenti dengan pesan instruktif dan tidak pernah diam-diam turun ke SQLite.

Untuk memakai database eksternal (PostgreSQL self-hosted, Supabase, atau Neon), cukup atur `CARMEN_DESKTOP_DATABASE_URL` atau `DATABASE_URL`.

---

## Pengembangan dan Pengujian Lokal

Typecheck, kompilasi, dan unit test modul desktop dapat dijalankan tanpa mengunduh binary Electron:

```bash
npx tsc -p desktop/tsconfig.json --noEmit
npx tsc -p desktop/tsconfig.json
npx tsx --test desktop/tests/desktop.test.ts
```

Untuk membuka jendela Electron dalam mode pengembangan:

```bash
cd desktop
npm install
npm start
```

---

## Build Installer Lintas OS

Konfigurasi packaging disimpan di [`desktop/electron-builder.yml`](../desktop/electron-builder.yml) dengan aset ikon di `desktop/assets/icon.svg` dan `desktop/assets/icon.png` (`512x512`). Folder sementara `desktop/bundled-skills/` sudah dimasukkan ke `.gitignore` dan `.dockerignore` agar tidak ikut ter-commit ke repositori utama.

| Platform | Output Installer | Perintah di `desktop/` |
| --- | --- | --- |
| Windows (x64) | `.exe` (NSIS) | `npm run dist:win` |
| macOS (arm64 + x64) | `.dmg` | `npm run dist:mac` |
| Linux (x64) | `.AppImage` dan `.deb` | `npm run dist:linux` |

Installer native Windows (`.exe`) dan macOS (`.dmg`) perlu dibangun pada runner OS masing-masing. Workflow terpisah [`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml) menangani matriks `ubuntu-24.04`, `windows-latest`, dan `macos-15` saat dipicu manual (`workflow_dispatch`) atau lewat push tag `v*`, tanpa menambah beban waktu pada `ci.yml`.

---

## Variabel Lingkungan

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `CARMEN_DESKTOP_MODE` | `0` (diset `1` oleh Electron) | Mengaktifkan mode host 1-pengguna, endpoint `POST /api/projects/open-local-folder`, tombol Open Local Folder di UI, dan konfirmasi perintah destruktif di luar folder proyek. |
| `CARMEN_DESKTOP_DATABASE_URL` | `""` | Override opsional ke PostgreSQL/Supabase/Neon eksternal menggantikan klaster lokal di `<userData>/postgres-data`. |
| `OLLAMA_BASE_URL` | `""` | Diteruskan ke backend lokal agar model Ollama lokal dapat dipakai offline. |
| `CARMEN_BUILTIN_SKILLS_DIR` | Otomatis (`<resourcesPath>/builtin-skills` saat *packaged*) | Override manual folder skill lokal. |
| `CARMEN_BUILTIN_SKILLS_REPO_URL` | `https://github.com/randyponampi73-cpu/CARMEN-skills.git` (fallback dev) | Repo skill publik tanpa token bila folder bundled absen atau kosong. |
| `CARMEN_BUILTIN_SKILLS_REPO_BRANCH` | `main` | Branch Git untuk `CARMEN_BUILTIN_SKILLS_REPO_URL`. |
| `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` | `""` | Tidak diperlukan untuk `CARMEN-skills` publik; isi hanya jika memakai repo skill privat sendiri. |

---

## Status Pengujian dan Batasan Saat Ini

Pengujian di devbox Linux dijalankan dua kali berturut-turut dan lulus seluruhnya: `npm run typecheck`, `npm run lint`, `tsc -p desktop/tsconfig.json --noEmit`, kompilasi `desktop/tsconfig.json`, serta 8/8 pengujian di `desktop/tests/desktop.test.ts` (konfigurasi loopback, `DesktopSecretStore`, hardening `BrowserWindow` dan IPC Open Folder, `EmbeddedPostgresManager` mode override/missing-binary/mock lifecycle, `DesktopLifecycleManager` HTTP spawn/health/crash/shutdown, serta 3 skenario resolusi `CARMEN-skills` termasuk propagasi env ke child process).

Pemanggilan `dialog.showOpenDialog` di `desktop/src/main.ts` dan deklarasi `Dialog.showOpenDialog` di `desktop/src/electron-types.d.ts` sudah disesuaikan dengan dua overload asli Electron 35 (`(window: BrowserWindow, options)` dan `(options)`, tanpa `| null`) agar tidak gagal saat `typecheck` di CI lintas OS.

Dua hal belum dijalankan langsung di devbox ini:

1. Binary PostgreSQL sistem (`initdb`, `pg_ctl`, `postgres`) tidak tersedia pada `PATH` devbox, sehingga alur binary lokal diuji lewat mock (sementara pengujian PostgreSQL 16 nyata tetap berjalan di container Docker pada `npm run test:postgres`).
2. Step clone `desktop/bundled-skills` dan packaging installer `.exe`/`.dmg`/`.AppImage`/`.deb` tidak dieksekusi di devbox; status lulus installer native ditentukan oleh eksekusi runner `ubuntu-24.04`, `windows-latest`, dan `macos-15` pada `.github/workflows/desktop-release.yml`.
