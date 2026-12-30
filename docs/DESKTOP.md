# Carmen Desktop (Electron)

Carmen Desktop membungkus Carmen menjadi aplikasi desktop untuk Windows (`.exe`), macOS (`.dmg`), dan Linux (`.AppImage` / `.deb`). Kode aplikasi ini terisolasi di direktori [`desktop/`](../desktop/package.json) sehingga tidak ikut masuk ke build web (`npm run build`) maupun image Docker produksi (`Dockerfile`, `docker-compose.yml`).

Tujuan utamanya adalah pemakaian lokal satu pengguna tanpa Docker dan tanpa biaya sewa database.

---

## Arsitektur Runtime dan Fitur

Build desktop mem-bundle backend (`server.ts`) memakai `esbuild` lewat skrip root `npm run build:desktop-server` menjadi file tunggal `desktop/bundled-server/server.cjs` (dengan `vite`, `@vitejs/plugin-react`, `@tailwindcss/vite`, `playwright-core`, `esbuild`, dan `pg-native` tetap `--external`). Pada `desktop/electron-builder.yml`, paket rilis menyertakan:

- `bundled-server/server.cjs` ke `resources/app/server.cjs`
- `../dist` ke `resources/app/dist`
- `../server/db/postgres-schema.sql` ke `resources/app/server/db/postgres-schema.sql`
- `../package.json` ke `resources/app/package.json`
- `../node_modules/playwright-core` ke `resources/app/node_modules/playwright-core` (klien JS ringan tanpa binary browser ~300 MB)
- `../node_modules/esbuild` dan `../node_modules/@esbuild` ke `resources/app/node_modules/`
- `bundled-skills` ke `resources/builtin-skills`

Saat jendela dibuka, `desktop/src/main.ts` dan `desktop/src/lifecycle.ts` memilih dua port acak pada `127.0.0.1`, menyalakan database lokal serta backend Carmen, lalu menunggu `/api/health` merespons sebelum memuat UI. Jika `<appRootDir>/server.cjs` tersedia, `resolveDefaultServerEntry()` langsung memakainya dan menjalankannya lewat `process.execPath` dengan `ELECTRON_RUN_AS_NODE=1` sehingga tidak memerlukan `npx tsx` maupun jendela Electron ganda. Fallback ke `server.ts` hanya dipakai saat pengembangan lokal tanpa bundle. Bila backend berhenti terlalu cepat, gagal spawn, dibatalkan, atau melewati batas timeout startup, `DesktopLifecycleManager.start()` memanggil `stop()` secara otomatis sehingga `pgManager.stop()` ikut dijalankan dan tidak meninggalkan proses `postgres.exe` yang mengunci folder data.

Untuk eksekusi perintah, Carmen Desktop mengaktifkan `CARMEN_DESKTOP_MODE=1` sehingga `hostSandbox.ts` dan `persistentShell.ts` berjalan tanpa blokir regex perintah dan tanpa konfirmasi ganda di `.env`. Agen dapat menjalankan `node -e`, `python3 -c`, `curl`, `wget`, pipe, redirection, subshell, `git`, dan `npm` langsung lewat OS host, termasuk terhubung ke Ollama lokal secara offline. Meski mode izin default adalah `auto`, `server/agent/permissionPolicy.ts` tetap meminta persetujuan interaktif sebelum perintah destruktif yang menyentuh path di luar folder proyek dijalankan, dan `server/security/redaction.ts` tetap menyensor rahasia dari log maupun output.

Detail lain di runtime desktop:

- **Deteksi otomatis browser OS (`CHROMIUM_PATH`)**: jika pengguna belum mengisi `CHROMIUM_PATH`, `resolveDesktopChromiumPath()` di `desktop/src/config.ts` memeriksa browser Chromium yang sudah ada di OS (Windows: Microsoft Edge dan Google Chrome; macOS: Google Chrome, Microsoft Edge, dan Brave di `/Applications`; Linux: `/usr/bin/chromium`, `/usr/bin/chromium-browser`, `/usr/bin/google-chrome`, `/usr/bin/microsoft-edge`). Jika ditemukan, path tersebut diteruskan ke backend agar `verify_browser` dan `browserSessionManager` langsung bekerja memakai `playwright-core` terbundel tanpa menanam binary Chromium 300 MB. Jika tidak ada, `CHROMIUM_PATH` dibiarkan kosong tanpa error.
- **Open Local Folder**: menghubungkan dialog folder bawaan OS (`dialog.showOpenDialog`, mengikuti dua overload asli Electron 35 tanpa `| null`) dan modal fallback di `ProjectsView` ke endpoint `POST /api/projects/open-local-folder`. Endpoint ini hanya aktif saat `CARMEN_DESKTOP_MODE=1` (selain itu mengembalikan HTTP `403`), menolak direktori root atau sistem OS (termasuk `/private/etc` dan `/private/var/run` di macOS), melewati symlink serta file `.env*` selain `.env.example`, dan membatasi impor hingga `MAX_PROJECT_FILES`.
- **Penyimpanan secret OS**: `desktop/src/secretStore.ts` memakai Electron `safeStorage` (Windows Credential Manager, macOS Keychain, atau Linux Secret Service) untuk menyimpan `carmen_encryption_secret`, `carmen_session_secret`, `carmen_pg_desktop_password`, serta secret IPC. Pada lingkungan tanpa keyring OS (misalnya Linux headless), file ditulis dengan izin `0600` dan status `encrypted: false` dilaporkan apa adanya.
- **Pembatasan jendela & IPC**: `BrowserWindow` (judul `Carmen`) berjalan dengan `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, dan `webSecurity: true`. `preload.ts` hanya mengekspos channel `openFolderDialog`, `secretStatus`, `saveSecret`, `loadSecret`, dan `deleteSecret`. Tautan popup eksternal dibuka di browser default OS.

---

## Prasyarat di Mesin Pengguna

Carmen Desktop tidak mewajibkan Docker, namun beberapa komponen OS tetap dibutuhkan:

- **PostgreSQL 16+ lokal** (`initdb`, `pg_ctl`, `postgres`) agar database tertanam berjalan gratis di `<userData>/postgres-data`, atau isi `CARMEN_DESKTOP_DATABASE_URL` / `DATABASE_URL` untuk memakai PostgreSQL, Supabase, atau Neon eksternal.
- **Node.js dan Git di OS** agar proyek yang dibangun agen di dalam mode host dapat menjalankan `npm`, `node`, pengujian, dan operasi Git.
- **Browser berbasis Chromium (opsional)** seperti Edge, Chrome, Brave, atau Chromium agar verifikasi visual otomatis (`verify_browser`) aktif.

---

## Membuat atau Mempromosikan Akun Admin di Carmen Desktop

Registrasi dari UI selalu membuat akun pengguna biasa (`user`). Untuk membuat atau mempromosikan akun admin di Carmen Desktop secara idempoten saat backend lokal mulai, atur variabel lingkungan berikut sebelum menjalankan aplikasi:

- `ADMIN_EMAIL`: email akun admin (wajib)
- `ADMIN_PASSWORD`: kata sandi minimal 10 karakter (wajib; tidak pernah dicetak ke log)
- `ADMIN_NAME`: nama tampilan (opsional)

Contoh di Windows (PowerShell):

```powershell
$env:ADMIN_EMAIL = "admin@contoh.local"
$env:ADMIN_PASSWORD = "GantiDenganPasswordKuat!2026"
$env:ADMIN_NAME = "Admin"
& "$env:LOCALAPPDATA\Programs\Carmen\Carmen.exe"
```

Contoh di macOS / Linux:

```bash
ADMIN_EMAIL="admin@contoh.local" ADMIN_PASSWORD="GantiDenganPasswordKuat!2026" ADMIN_NAME="Admin" ./Carmen.AppImage
```

Setelah login admin pertama berhasil, hapus `ADMIN_PASSWORD` dari variabel lingkungan (atau jalankan ulang aplikasi tanpa variabel tersebut) agar kata sandi admin tidak terus tersimpan di sesi shell.

---

## Bundling Offline dan Resolusi `CARMEN-skills`

Repo skill bawaan [`CARMEN-skills`](https://github.com/randyponampi73-cpu/CARMEN-skills) (branch `main`) bersifat publik dan tidak memerlukan token GitHub. Pada saat CI membangun installer, [`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml) menjalankan *shallow clone* ke `desktop/bundled-skills` lalu menghapus folder `.git` sebelum [`desktop/electron-builder.yml`](../desktop/electron-builder.yml) menyertakannya sebagai `extraResources` di `<resourcesPath>/builtin-skills`. Hasilnya, skill bawaan langsung tersedia offline tanpa perlu memasang Git di komputer pengguna.

Saat backend dinyalakan, `resolveDesktopBuiltinSkillsEnv()` di `desktop/src/config.ts` memilih sumber skill dengan urutan berikut:

1. Jika `CARMEN_BUILTIN_SKILLS_DIR` sudah diisi oleh pengguna, nilai itu selalu dipakai apa adanya.
2. Jika aplikasi berjalan dalam mode *packaged* dan `<process.resourcesPath>/builtin-skills` ada serta berisi file non-tersembunyi, `CARMEN_BUILTIN_SKILLS_DIR` otomatis diarahkan ke sana dan `CARMEN_BUILTIN_SKILLS_REPO_URL` tidak diaktifkan (tidak ada sync Git).
3. Jika folder bundled tidak ada atau kosong (misalnya saat dev lokal), `CARMEN_BUILTIN_SKILLS_REPO_URL` otomatis diisi `https://github.com/randyponampi73-cpu/CARMEN-skills.git` (branch `main`, tanpa token). Override `CARMEN_BUILTIN_SKILLS_REPO_URL` dan `CARMEN_BUILTIN_SKILLS_REPO_BRANCH` pengguna tetap dihormati, sementara `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` hanya diperlukan jika Anda memakai repo privat sendiri.

---

## Database PostgreSQL 16 Lokal dan TLS Loopback

`desktop/src/embeddedPostgres.ts` mengelola klaster PostgreSQL 16+ lokal di `<userData>/postgres-data` menggunakan binary sistem (`initdb`, `pg_ctl`, `postgres`). Skema platform Carmen dan isolasi `tenant_<projectId>` tetap berjalan sama seperti versi server tanpa perlu Docker. Database default setelah `initdb` adalah `postgres`.

Binary dicari otomatis di `PATH`, `/usr/lib/postgresql/{16,17,15}/bin` (Linux), `/opt/homebrew/opt/postgresql@16/bin` dan Postgres.app (macOS), serta `C:\Program Files\PostgreSQL\{16,17,15}\bin` (Windows). Jika binary PostgreSQL lokal tidak ditemukan, startup berhenti dengan pesan instruktif dan tidak pernah diam-diam turun ke SQLite.

Pengaturan keandalan dan autentikasi untuk klaster embedded lokal:

- **Autentikasi loopback `trust` dan auto-heal `pg_hba.conf`**: karena klaster lokal hanya bind ke `127.0.0.1` pada port acak lokal, `initdb` dijalankan dengan `--auth=trust` (tanpa menulis file password sementara). Sebelum `pg_ctl start`, helper `ensureLoopbackTrustPgHba()` selalu menulis ulang `pg_hba.conf` (mode `0600`) agar hanya mengizinkan `127.0.0.1/32` dan `::1/128` dengan `trust` (ditambah `local all all trust` pada POSIX). Klaster lama yang sebelumnya memakai `scram-sha-256` otomatis diperbaiki tanpa perlu menghapus `<userData>`.
- **Startup lintas OS (`pg_ctl`)**: di Windows (`win32`), opsi Unix socket `-k` tidak diteruskan agar aman terhadap spasi pada path `AppData`; `pg_ctl` selalu dipanggil dengan `-w start` dan `stdio: 'ignore'` untuk mencegah hang pipe. File `postmaster.pid` basi dari crash sebelumnya dibersihkan sebelum start, dan 20 baris terakhir `embedded-postgres.log` ikut ditampilkan bila startup gagal.
- **Database eksternal tetap ketat**: override `CARMEN_DESKTOP_DATABASE_URL` atau `DATABASE_URL` tidak melewati `ensureLoopbackTrustPgHba()` maupun `--auth=trust`. Koneksi ke server eksternal (PostgreSQL remote, Supabase, Neon) tetap mewajibkan kredensial dan verifikasi TLS penuh. `buildDesktopBackendEnv()` hanya menambahkan `PGSSL_ALLOW_INSECURE_IN_PROD=1` bila host URL PostgreSQL adalah loopback (`127.0.0.1`, `localhost`, `::1`) dengan `sslmode=disable`.

---

## Pengembangan dan Pengujian Lokal

Typecheck, kompilasi, dan unit test modul desktop dapat dijalankan tanpa mengunduh binary Electron:

```bash
npm run build:desktop-server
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

Konfigurasi packaging disimpan di [`desktop/electron-builder.yml`](../desktop/electron-builder.yml) dengan `productName: Carmen`, `nsis.shortcutName: Carmen`, dan ikon tile squircle obsidian di [`desktop/build/`](../desktop/build/) (`icon.png` 1024×1024 RGBA untuk Linux, `icon.ico` multi-ukuran untuk Windows, `icon.icns` untuk macOS; area di luar squircle transparan, `alpha = 0`). Folder hasil build sementara `desktop/bundled-skills/` dan `desktop/bundled-server/` diabaikan oleh `.gitignore` dan `.dockerignore` agar tidak ikut ter-commit ke repositori utama.

| Platform | Output Installer | Perintah di `desktop/` |
| --- | --- | --- |
| Windows (x64) | `.exe` (NSIS) | `npm run dist:win` |
| macOS (arm64 + x64) | `.dmg` | `npm run dist:mac` |
| Linux (x64) | `.AppImage` dan `.deb` | `npm run dist:linux` |

Installer native Windows (`.exe`) dan macOS (`.dmg`) perlu dibangun pada runner OS masing-masing. Workflow terpisah [`.github/workflows/desktop-release.yml`](../.github/workflows/desktop-release.yml) menjalankan `npm run build`, `npm run build:desktop-server`, typecheck dan tes desktop, *shallow clone* `CARMEN-skills`, serta packaging pada matriks `ubuntu-24.04`, `windows-latest`, dan `macos-15` saat dipicu manual (`workflow_dispatch`) atau lewat push tag `v*`.

---

## Variabel Lingkungan

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `CARMEN_DESKTOP_MODE` | `0` (diset `1` oleh Electron) | Mengaktifkan mode host 1-pengguna, endpoint `POST /api/projects/open-local-folder`, tombol Open Local Folder di UI, dan konfirmasi perintah destruktif di luar folder proyek. |
| `CARMEN_DESKTOP_DATABASE_URL` | `""` | Override opsional ke PostgreSQL/Supabase/Neon eksternal menggantikan klaster lokal di `<userData>/postgres-data`. Tetap mewajibkan kredensial dan TLS penuh. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` | `""` | Opsional untuk membuat atau mempromosikan akun admin saat startup Carmen Desktop (hapus `ADMIN_PASSWORD` setelah login pertama). |
| `CHROMIUM_PATH` | Deteksi otomatis browser OS (Edge/Chrome/Brave/Chromium) | Override path executable browser Chromium untuk `verify_browser` dan `browserSessionManager`. |
| `OLLAMA_BASE_URL` | `""` | Diteruskan ke backend lokal agar model Ollama lokal dapat dipakai offline. |
| `CARMEN_BUILTIN_SKILLS_DIR` | Otomatis (`<resourcesPath>/builtin-skills` saat *packaged*) | Override manual folder skill lokal. |
| `CARMEN_BUILTIN_SKILLS_REPO_URL` | `https://github.com/randyponampi73-cpu/CARMEN-skills.git` (fallback dev) | Repo skill publik tanpa token bila folder bundled absen atau kosong. |
| `CARMEN_BUILTIN_SKILLS_REPO_BRANCH` | `main` | Branch Git untuk `CARMEN_BUILTIN_SKILLS_REPO_URL`. |
| `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` | `""` | Tidak diperlukan untuk `CARMEN-skills` publik; isi hanya jika memakai repo skill privat sendiri. |

---

## Status Pengujian dan Batasan Saat Ini

Smoke test terisolasi untuk `desktop/bundled-server/server.cjs` (`16.3mb`) sudah lulus di devbox Linux: file `server.cjs`, `dist/`, `server/db/postgres-schema.sql`, `package.json`, `node_modules/playwright-core`, `node_modules/esbuild`, dan `node_modules/@esbuild` disalin ke direktori temporer tanpa `express`, `pg`, `cookie-parser`, `tsx`, maupun `vite`. Saat dijalankan dengan `ELECTRON_RUN_AS_NODE=1` terhadap PostgreSQL 16 test container, `GET /api/health` mengembalikan HTTP `200` (`{"ok":true}`), `GET /` mengembalikan HTTP `200`, dan `playwright-core` serta `esbuild` ter-resolve dari `node_modules` direktori temporer tersebut.

Pemeriksaan lokal di devbox Linux dijalankan dua kali berturut-turut tanpa perubahan kode di antaranya dan lulus seluruhnya: `tsc -p desktop/tsconfig.json --noEmit`, `tsc -p desktop/tsconfig.json`, `desktop/tests/desktop.test.ts` (**10/10 lulus**, termasuk pemilihan otomatis `server.cjs` + `ELECTRON_RUN_AS_NODE=1`, deteksi `CHROMIUM_PATH` lintas OS, pembatasan `PGSSL_ALLOW_INSECURE_IN_PROD=1` hanya untuk loopback, `--auth=trust` + auto-heal `pg_hba.conf`, cleanup `pgManager.stop()` saat crash/timeout/spawn error, dan isolasi tes `findBinariesFn`), `server/runtime/hostSandbox.test.ts`, `npm run typecheck`, `npm run lint`, dan `npm run build`.

Dua hal belum dijalankan langsung di devbox ini:

1. Binary PostgreSQL sistem (`initdb`, `pg_ctl`, `postgres`) tidak tersedia pada `PATH` devbox, sehingga alur binary lokal diuji lewat mock (sementara pengujian PostgreSQL 16 nyata berjalan di container Docker pada `npm run test:postgres` dan smoke test `server.cjs`).
2. Step clone `desktop/bundled-skills` dan packaging installer `.exe`/`.dmg`/`.AppImage`/`.deb` tidak dieksekusi di devbox; status lulus installer native ditentukan oleh eksekusi runner `ubuntu-24.04`, `windows-latest`, dan `macos-15` pada `.github/workflows/desktop-release.yml`.
