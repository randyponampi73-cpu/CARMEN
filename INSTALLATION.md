# Installing CARMEN with Docker

This guide covers installing, diagnosing, creating an admin account, and operating **CARMEN v0.2.0** with Docker and Docker Compose. Host Node.js and manual PostgreSQL setup are not required; Compose runs the web app, PostgreSQL 16, Caddy reverse proxy, execution sandbox, and Headless Chromium verifier inside containers.

For single-user desktop use without Docker, see [docs/DESKTOP.md](docs/DESKTOP.md).

---

## Supported Platforms and Minimum Versions

| Platform | Minimum Version | Verification Status |
| --- | --- | --- |
| Ubuntu | 20.04 LTS+ (22.04 / 24.04 recommended) | Verified live (`ubuntu-24.04`, Docker 29.x, Compose v2/v5, OS sandbox and Chromium) |
| Debian | 11 (Bullseye)+ | Fixture-tested in `scripts/fase7.installer.test.ts`; not live-tested on host |
| Fedora | 39+ | Fixture-tested; not live-tested on host |
| Arch Linux | Rolling (current) | Fixture-tested; not live-tested on host |
| macOS (Apple Silicon & Intel) | macOS 13 (Ventura)+, Docker Desktop 4.25+ | Bash 3.2 statically checked and included in CI matrix (`macos-15`, `macos-15-intel`); live Docker Desktop `UNTESTED_ON_HOSTED_RUNNER` |
| Windows (Home & Pro) | Windows 10 Build 19041+ / Windows 11, Docker Desktop 4.25+ + WSL 2 | PowerShell 5.1+ token-tested and included in CI matrix (`windows-latest`); live Docker Desktop + WSL 2 `UNTESTED_ON_HOSTED_RUNNER` |

| Resource | Minimum | Recommended |
| --- | --- | --- |
| RAM | 1 GB hard floor (2 GB+ for smoother builds) | 4 GB+ (Chromium and workspace sandboxes) |
| Free disk space | 2 GB hard floor | 5–10 GB+ |
| Software | Docker + Docker Compose v2 | Current Docker Desktop (Windows/macOS) or Docker Engine (Linux) |

If a host capability is unavailable (missing Docker, low RAM, or restricted user namespaces), `./carmen.sh doctor` and `.\carmen.ps1 doctor` report the exact reason and remediation instead of silently lowering security or runtime settings.

---

## One-Command Installer

Clone the repository and run the installer for your OS:

```bash
git clone https://github.com/randyponampi73-cpu/CARMEN.git
cd CARMEN
```

- Linux / macOS: `./install.sh`
- Windows (PowerShell): `powershell -ExecutionPolicy Bypass -File .\install.ps1`

The installer is idempotent and runs these steps in order:

1. Detects OS, version, architecture, CPU, RAM, and available disk space.
2. Checks prerequisites (Docker, Compose v2, WSL 2 on Windows) and offers to install missing ones (`--install-prereqs` / `-InstallPrereqs`).
3. Prints a capability report covering the OS sandbox, Chromium verifier, and PostgreSQL 16.
4. Checks ports `80`, `443`, and `8443`, choosing a free fallback port on fresh local installs if occupied.
5. Writes `.env` (`chmod 0600` on Unix) with generated secrets without overwriting existing values, and sets `CARMEN_TRUST_PROXY=1` behind Caddy for fresh Docker setups.
6. Pulls or builds images, waits for PostgreSQL 16 health, and runs migrations `001`–`025`.
7. Runs or offers idempotent admin bootstrap (skip with `--skip-admin` / `-SkipAdmin`).
8. Checks `/api/health` and opens the app URL in your browser (disable with `--no-browser` / `-NoBrowser`).

---

## Creating an Admin Account

Public signup never grants admin privileges (Coarena provider, built-in skills management, platform settings, `/api/admin/*`). Pick any of these idempotent options:

1. **During installation**
   - Linux / macOS:
     ```bash
     ./carmen.sh install --admin-email admin@example.com --admin-password "StrongPassword!2026" --admin-name "Admin"
     ```
   - Windows (PowerShell):
     ```powershell
     .\carmen.ps1 install -AdminEmail admin@example.com -AdminPassword "StrongPassword!2026" -AdminName "Admin"
     ```
2. **After installation via CLI**
   - Linux / macOS: `./carmen.sh admin`
   - Windows (PowerShell): `.\carmen.ps1 admin`
3. **Local source development (without Docker app container)**
   ```bash
   ADMIN_EMAIL=admin@example.com ADMIN_PASSWORD="StrongPassword!2026" ADMIN_NAME="Admin" npm run admin:create
   ```
4. **Automatic bootstrap on startup** by setting `ADMIN_EMAIL`, `ADMIN_PASSWORD` (at least 10 characters; common passwords are rejected), and optional `ADMIN_NAME` in `.env`, then restarting CARMEN. Passwords are never logged.

---

## Optional Installer Flags

| Goal | Linux / macOS | Windows (PowerShell) |
| --- | --- | --- |
| Diagnostics (text / JSON) | `./carmen.sh doctor` / `./carmen.sh doctor --json` | `.\carmen.ps1 doctor` / `.\carmen.ps1 doctor -Json` |
| Install missing prerequisites | `./install.sh --install-prereqs` | `.\install.ps1 -InstallPrereqs` |
| Non-interactive / CI install | `./install.sh --non-interactive --skip-admin --no-browser` | `.\install.ps1 -NonInteractive -SkipAdmin -NoBrowser` |
| Enable Redis (multi-replica rate limit) | `./install.sh --with-redis` | `.\install.ps1 -WithRedis` |
| Custom HTTPS domain (Let's Encrypt) | `./install.sh --domain carmen.example.com` | `.\install.ps1 -Domain carmen.example.com` |
| Custom host ports | `./install.sh --http-port 8080 --https-port 8444 --preview-port 8445` | `.\install.ps1 -HttpPort 8080 -HttpsPort 8444 -PreviewPort 8445` |

---

## Built-In Skills Repository (Public by Default)

Built-in agent skills live in [`CARMEN-skills`](https://github.com/randyponampi73-cpu/CARMEN-skills) (branch `main`). The repository is **public**, so no GitHub token is required:

- In **CARMEN Desktop**, release installers bundle `CARMEN-skills` offline into `resources/builtin-skills` (see [docs/DESKTOP.md](docs/DESKTOP.md)).
- In **`docker-compose.free.yml`**, `CARMEN_BUILTIN_SKILLS_REPO_URL` and `CARMEN_BUILTIN_SKILLS_REPO_BRANCH` default to the public repository automatically.
- In standard **`docker-compose.yml`**, add these lines to `.env` if you want automatic Git sync:

```env
CARMEN_BUILTIN_SKILLS_REPO_URL=https://github.com/randyponampi73-cpu/CARMEN-skills.git
CARMEN_BUILTIN_SKILLS_REPO_BRANCH=main
```

Set `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` only if you point `CARMEN_BUILTIN_SKILLS_REPO_URL` to your own private repository. To use a local read-only directory instead of Git sync, set `CARMEN_BUILTIN_SKILLS_DIR`.

---

## CARMEN Desktop (No Docker Required)

For single-user local usage without Docker, CARMEN provides an Electron desktop wrapper in [`desktop/`](desktop/package.json). Release installers bundle:

- A standalone `server.cjs` backend (built with `esbuild` via `npm run build:desktop-server`), executed using Electron's built-in Node runtime (`ELECTRON_RUN_AS_NODE=1`) without requiring `npx tsx`.
- `playwright-core` (JS client only, no bundled 300 MB Chromium binary) plus `esbuild` for preview and backend project builds, paired with automatic detection of existing OS Chromium browsers (Edge, Chrome, Brave, or Chromium) via `CHROMIUM_PATH`.
- Offline `CARMEN-skills` copied into `resources/builtin-skills` during CI builds.

Host prerequisites still required on the user's machine:

- **PostgreSQL 16+** installed locally (`initdb`, `pg_ctl`, `postgres`) for the local cluster under `<userData>/postgres-data`, or an external connection string in `CARMEN_DESKTOP_DATABASE_URL` / `DATABASE_URL`.
- **Node.js and Git** on the OS so projects created by the agent can run installs, builds, tests, and Git commands.
- **An installed Chromium-based browser** (Edge, Chrome, Brave, or Chromium) if you want automated visual checks (`verify_browser`).

See [docs/DESKTOP.md](docs/DESKTOP.md) for development, testing, and installer workflow details.

---

## Daily Operations

| Action | Linux / macOS | Windows (PowerShell) |
| --- | --- | --- |
| Install or repair | `./install.sh` | `.\install.ps1` |
| Host diagnostics | `./carmen.sh doctor` | `.\carmen.ps1 doctor` |
| Create or promote admin | `./carmen.sh admin` | `.\carmen.ps1 admin` |
| Start / stop / restart | `./carmen.sh start` / `stop` / `restart` | `.\carmen.ps1 start` / `stop` / `restart` |
| Status and active URL | `./carmen.sh status` | `.\carmen.ps1 status` |
| Follow logs | `./carmen.sh logs -f` | `.\carmen.ps1 logs -Follow` |
| Backup database and data | `./carmen.sh backup` | `.\carmen.ps1 backup` |
| Restore backup | `./carmen.sh restore <dir> --confirm` | `.\carmen.ps1 restore <dir> -ConfirmAction` |
| Safe update | `./carmen.sh update` | `.\carmen.ps1 update` |
| Uninstall (keep volumes) | `./carmen.sh uninstall` | `.\carmen.ps1 uninstall` |

---

## Related Guides

- [docs/DESKTOP.md](docs/DESKTOP.md) — CARMEN Desktop (Electron) without Docker
- [DOCKER.md](DOCKER.md) — Docker Compose architecture, networking, volumes, and `docker-compose.free.yml`
- [docs/CONFIGURATION.md](docs/CONFIGURATION.md) — Full environment variable reference
- [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md) — Verified backups and restore steps
- [UPDATE.md](UPDATE.md) — Upgrade and rollback procedures
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md) — Common errors and fixes
