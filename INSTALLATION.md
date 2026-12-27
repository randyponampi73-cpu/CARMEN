# Installing CARMEN with Docker

This guide walks you through installing, diagnosing, creating an admin account, and running **CARMEN v0.2.0** using Docker and Docker Compose—no manual database administration or Node.js setup required on your host.

Docker runs the web application, PostgreSQL 16 database, Caddy reverse proxy, isolated execution sandbox, and Headless Chromium browser verifier.

---

## Supported Platforms & Minimum Versions

| Platform | Minimum Version | Notes / Verification Status |
|---|---|---|
| **Ubuntu** | 20.04 LTS+ (22.04 / 24.04 recommended) | **Verified live** (`ubuntu-24.04`, Docker 29.x, Compose v2/v5, full OS sandbox & Chromium) |
| **Debian** | 11 (Bullseye)+ | Fixture-tested in `scripts/fase7.installer.test.ts`; live host `BELUM DIUJI LANGSUNG` |
| **Fedora** | 39+ | Fixture-tested; live host `BELUM DIUJI LANGSUNG` |
| **Arch Linux** | Rolling (current) | Fixture-tested; live host `BELUM DIUJI LANGSUNG` |
| **macOS (Apple Silicon & Intel)** | macOS 13 (Ventura)+, Docker Desktop 4.25+ | Bash 3.2 statically guarded + CI matrix (`macos-14`, `macos-15-intel`); live Docker Desktop `UNTESTED_ON_HOSTED_RUNNER` |
| **Windows (Home & Pro)** | Windows 10 Build 19041+ / Windows 11, Docker Desktop 4.25+ + WSL 2 | PowerShell 5.1+ token-tested + CI matrix (`windows-latest`); live Docker Desktop + WSL 2 `UNTESTED_ON_HOSTED_RUNNER` |

| Resource | Minimum | Recommended |
|---|---|---|
| **RAM** | 1 GB (hard installer floor; 2 GB+ for smooth builds) | 4 GB+ (for Chromium & workspace sandboxes) |
| **Free Disk Space** | 2 GB (hard installer floor) | 5–10 GB+ |
| **Software** | Docker + Docker Compose v2 | Latest Docker Desktop (Windows/macOS) or Docker Engine (Linux) |

> **No Silent Downgrade Guarantee:** By default, CARMEN enables full host-appropriate capabilities. If any capability is unavailable (for example, Docker missing, insufficient RAM, or host user namespaces restricted), `./carmen.sh doctor` / `.\carmen.ps1 doctor` reports the exact reason and remediation instead of silently downgrading.

---

## One-Command Installer

1. **Clone the repository:**
   ```bash
   git clone https://github.com/randyponampi73-cpu/CARMEN.git
   cd CARMEN
   ```
2. **Run the installer:**
   - **Linux / macOS:** `./install.sh`
   - **Windows (PowerShell):** `powershell -ExecutionPolicy Bypass -File .\install.ps1`

The installer safely (and idempotently):
1. Detects host OS, version, architecture, CPU, RAM, and disk space.
2. Checks prerequisites (Docker, Compose v2, WSL 2 on Windows) and offers to install missing ones (`--install-prereqs` / `-InstallPrereqs`).
3. Prints a transparent capability report (OS sandbox, Chromium verifier, PostgreSQL 16, no silent downgrade).
4. Checks port conflicts on `80`, `443`, and `8443` (picks a free fallback port on fresh local installs).
5. Generates `.env` (`chmod 0600` on Unix) with strong random secrets **without overwriting existing secrets** and sets `CARMEN_TRUST_PROXY=1` behind Caddy for fresh Docker installs.
6. Pulls/builds images, waits for PostgreSQL 16 health, and applies migrations `001`–`024`.
7. Offers or runs idempotent admin bootstrap (unless `--skip-admin` / `-SkipAdmin`).
8. Verifies `/api/health` and opens your browser automatically (disable with `--no-browser` / `-NoBrowser`).

---

## Creating an Admin Account

Admin privileges (Coarena provider, built-in skills management, platform settings, `/api/admin/*`) are **never** granted via public signup. Use any of these idempotent methods:

### 1. During installation (recommended)
- **Linux / macOS:**
  ```bash
  ./carmen.sh install --admin-email admin@example.com --admin-password "StrongPassword!2026" --admin-name "Admin"
  ```
- **Windows (PowerShell):**
  ```powershell
  .\carmen.ps1 install -AdminEmail admin@example.com -AdminPassword "StrongPassword!2026" -AdminName "Admin"
  ```

### 2. After installation (interactive or scripted CLI)
- **Linux / macOS:** `./carmen.sh admin`
- **Windows (PowerShell):** `.\carmen.ps1 admin`

### 3. Local source development (no Docker app container)
```bash
ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD="StrongPassword!2026" ADMIN_NAME="Admin" npm run admin:create
```

### 4. Automatic bootstrap on server startup
Set `ADMIN_EMAIL`, `ADMIN_PASSWORD` (≥10 characters, common passwords rejected), and optional `ADMIN_NAME` in `.env` and restart CARMEN. Passwords are never echoed or logged.

---

## Optional Installation Modes & Flags

| Goal | Linux / macOS | Windows (PowerShell) |
|---|---|---|
| Diagnostics (text / JSON) | `./carmen.sh doctor` / `./carmen.sh doctor --json` | `.\carmen.ps1 doctor` / `.\carmen.ps1 doctor -Json` |
| Offer missing prerequisite installs | `./install.sh --install-prereqs` | `.\install.ps1 -InstallPrereqs` |
| Non-interactive CI/unattended install | `./install.sh --non-interactive --skip-admin --no-browser` | `.\install.ps1 -NonInteractive -SkipAdmin -NoBrowser` |
| Enable Redis (multi-replica rate limit) | `./install.sh --with-redis` | `.\install.ps1 -WithRedis` |
| Custom HTTPS domain (Let's Encrypt) | `./install.sh --domain carmen.example.com` | `.\install.ps1 -Domain carmen.example.com` |
| Custom host ports | `./install.sh --http-port 8080 --https-port 8444 --preview-port 8445` | `.\install.ps1 -HttpPort 8080 -HttpsPort 8444 -PreviewPort 8445` |

---

## Optional Private Built-In Skills Repository

In v0.2.0, built-in agent skills are hosted in a separate private repository (`CARMEN-skills`) so the public `CARMEN` repository stays clean while agents can still use built-in skills internally for all users. Configure in `.env` if needed:

```env
CARMEN_BUILTIN_SKILLS_REPO_URL=https://github.com/<owner>/CARMEN-skills.git
CARMEN_BUILTIN_SKILLS_REPO_BRANCH=main
CARMEN_BUILTIN_SKILLS_GIT_TOKEN=<read-only-fine-grained-token>
```

Or mount a local read-only directory via `CARMEN_BUILTIN_SKILLS_DIR`.

---

## Everyday Operations Reference

| Action | Linux / macOS | Windows (PowerShell) |
|---|---|---|
| Install / repair | `./install.sh` | `.\install.ps1` |
| Health & capability diagnostics | `./carmen.sh doctor` | `.\carmen.ps1 doctor` |
| Create or promote admin | `./carmen.sh admin` | `.\carmen.ps1 admin` |
| Start CARMEN | `./carmen.sh start` | `.\carmen.ps1 start` |
| Stop safely | `./carmen.sh stop` | `.\carmen.ps1 stop` |
| Restart safely | `./carmen.sh restart` | `.\carmen.ps1 restart` |
| Check status & URL | `./carmen.sh status` | `.\carmen.ps1 status` |
| Follow live logs | `./carmen.sh logs -f` | `.\carmen.ps1 logs -Follow` |
| Create backup | `./carmen.sh backup` | `.\carmen.ps1 backup` |
| Restore backup | `./carmen.sh restore <dir> --confirm` | `.\carmen.ps1 restore <dir> -ConfirmAction` |
| Safe update | `./carmen.sh update` | `.\carmen.ps1 update` |
| Uninstall (keep data) | `./carmen.sh uninstall` | `.\carmen.ps1 uninstall` |

---

## Related Guides

- [DOCKER.md](DOCKER.md) — Docker Compose architecture, networking, volumes, and security model
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md) — Full environment variable reference
- [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) — Verified backups and disaster recovery
- [UPDATE.md](UPDATE.md) — Safe upgrade and rollback procedures
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — Common errors and recovery steps
