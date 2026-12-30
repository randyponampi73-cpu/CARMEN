<p align="center">
  <img src="desktop/build/icon.png" alt="Carmen" width="104" />
</p>

# Carmen

Web app builder full-stack berbasis AI yang di-host sendiri, dengan PostgreSQL 16+ dan sandbox terisolasi per proyek.

[![CI](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/ci.yml/badge.svg)](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/ci.yml)
[![CodeQL](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/codeql.yml/badge.svg)](https://github.com/randyponampi73-cpu/CARMEN/actions/workflows/codeql.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-8F1D36.svg)](LICENSE)
![Version 0.2.0](https://img.shields.io/badge/Version-0.2.0-1e293b)
![Node.js >=22](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white)
![PostgreSQL 16+](https://img.shields.io/badge/PostgreSQL-16%2B-4169E1?logo=postgresql&logoColor=white)

[Instalasi](INSTALLATION.md) · [Desktop](docs/DESKTOP.md) · [Arsitektur](docs/ARCHITECTURE.md) · [Konfigurasi](docs/CONFIGURATION.md) · [Changelog](CHANGELOG.md)

<p align="center">
  <img src="docs/assets/onboarding-providers.png" alt="Hubungkan Provider AI Kamu" width="860" />
</p>

## Mode Menjalankan

- **Docker Compose (standar):** `docker-compose.yml`, untuk server pribadi atau tim.
- **Public Free Mode:** `docker-compose.free.yml`, untuk instans publik dengan batas penggunaan.
- **Carmen Desktop (Electron):** aplikasi Windows, macOS, dan Linux dengan PostgreSQL tertanam. Lihat [docs/DESKTOP.md](docs/DESKTOP.md).

## Mulai Cepat

```bash
git clone https://github.com/randyponampi73-cpu/CARMEN.git
cd CARMEN
./install.sh        # Windows: .\install.ps1
```

Akun admin dibuat saat instalasi (`./carmen.sh install --admin-email ... --admin-password ...`), lewat `./carmen.sh admin`, `npm run admin:create`, atau variabel `ADMIN_EMAIL` dan `ADMIN_PASSWORD`. Detail variabel ada di [docs/CONFIGURATION.md](docs/CONFIGURATION.md).

Variabel runtime opsional (selengkapnya di [docs/CONFIGURATION.md](docs/CONFIGURATION.md)): `PORT`, `ARTIFACT_DIR`, `CARMEN_DISABLE_AUTO_START`, `CARMEN_WRITE_FILE_GUARD_MODE`, `CARMEN_WORKFLOW_LEASE_TTL_MS`, `CARMEN_PG_TENANT_ROLE`, `CARMEN_BROWSER_NO_SANDBOX`, `CARMEN_BROWSER_REQUIRE_SANDBOX`, `CARMEN_SANDBOX_PULL_TIMEOUT_MS`.

## Perintah Harian

| Tujuan | Linux / macOS | Windows |
| --- | --- | --- |
| Diagnosis | `./carmen.sh doctor` | `.\carmen.ps1 doctor` |
| Kelola admin | `./carmen.sh admin` | `.\carmen.ps1 admin` |
| Backup / restore | `./carmen.sh backup` / `restore` | `.\carmen.ps1 backup` / `restore` |
| Pembaruan | `./carmen.sh update` | `.\carmen.ps1 update` |
| Copot | `./carmen.sh uninstall` | `.\carmen.ps1 uninstall` |

## Fitur Utama

- **Agent & Workspace:** chat, editor kode, terminal, database, dan pratinjau langsung Desktop/Tablet/Mobile.
- **Provider BYOK:** 12 provider plus Ollama dan LM Studio; kunci dienkripsi AES-256-GCM.
- **Runtime:** 11 adapter runtime untuk menjalankan dan memverifikasi proyek.
- **Ekstensi:** Plugin, Skill, dan MCP.
- **Keamanan:** sandbox OS, skema PostgreSQL 16 terisolasi per tenant, redaksi secret.
- **Deploy:** Vercel, Netlify, Cloudflare Pages, Render, dan Docker mandiri.

## Dokumentasi

[INSTALLATION.md](INSTALLATION.md) · [docs/DESKTOP.md](docs/DESKTOP.md) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) · [docs/CONFIGURATION.md](docs/CONFIGURATION.md) · [docs/CARMEN_DESIGN_SYSTEM.md](docs/CARMEN_DESIGN_SYSTEM.md) · [CHANGELOG.md](CHANGELOG.md) · [CONTRIBUTING.md](CONTRIBUTING.md)

## Lisensi

MIT. Lihat [LICENSE](LICENSE) dan [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
