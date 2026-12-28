# CARMEN Docker Architecture & Security Guide

This document explains how CARMEN's multi-container Docker Compose deployment preserves full application capabilities while enforcing least-privilege isolation across Linux, macOS, and Windows (Docker Desktop + WSL 2).

---

## Service Architecture

```text
Browser / Client
       │
       │ HTTP/HTTPS (CARMEN_HTTP_PORT / CARMEN_HTTPS_PORT / PREVIEW_HTTPS_PORT)
       ▼
┌────────────────────────────┐
│  caddy (caddy:2-alpine)    │  Network: carmen_edge ONLY
│  Reverse proxy + TLS + SSE │  cap_drop: ALL, cap_add: NET_BIND_SERVICE
└─────────────┬──────────────┘
              │ http://app:8080 (CARMEN_TRUST_PROXY=1)
              ▼
┌────────────────────────────┐
│  app (Dockerfile / Node22) │  Networks: carmen_edge + carmen_internal
│  Express API + Vite SPA    │  USER node (UID 1000), cap_drop: ALL
│  Plugins + MCP + OAuth     │  no-new-privileges, seccomp-unshare.json
│  Linux Namespace Sandbox   │  init: true, shm_size: 512m
│  Headless Chromium (512MB) │  extra_hosts: host.docker.internal
└──────┬──────────────┬──────┘
       │              │  Network: carmen_internal (internal: true, NO internet, NO host ports)
       ▼              ▼
┌──────────────┐ ┌───────────────────────────┐
│  postgres    │ │  Optional Profiles        │
│  PG 16 Alpine│ │  • redis (redis:7-alpine) │
│  Migrations  │ │  • pgbouncer              │
│  001–024     │ │  • remote-runner          │
└──────────────┘ └───────────────────────────┘
```

---

## Network Isolation & Proxy Trust

`docker-compose.yml` defines two isolated Docker bridge networks:

1. **`carmen_edge`** — connects `caddy` and `app` (and gives `app` controlled outbound access for AI providers, GitHub, MCP/OAuth endpoints, npm allowlist proxy during installs, and deployment targets).
2. **`carmen_internal` (`internal: true`)** — completely private internal network connecting `app` to `postgres`, `pgbouncer`, `redis`, and `remote-runner`.
   - `postgres`, `pgbouncer`, and `redis` publish **zero host ports** and have **zero public internet route**.
   - `caddy` is **not** attached to `carmen_internal` and cannot connect directly to PostgreSQL or Redis.

`CARMEN_TRUST_PROXY` defaults to `0` in `.env.example` (safe for direct access without spoofable `X-Forwarded-For` headers), while `docker-compose.yml` defaults `CARMEN_TRUST_PROXY=${CARMEN_TRUST_PROXY:-1}` behind the single Caddy hop.

---

## Persistent Volumes

All user data survives container restarts, upgrades, and non-destructive uninstalls:

| Volume | Mounted At | Purpose |
|---|---|---|
| `postgres_data` | `/var/lib/postgresql/data` | PostgreSQL 16 platform tables (migrations `001`–`024`) & per-project `tenant_<id>` schemas |
| `carmen_data` | `/app/data` | Workspace sandboxes (`/app/data/sandboxes`), build artifacts (`/app/data/artifacts`), and optional cloned built-in skills |
| `redis_data` | `/data` | Optional Redis AOF persistence when `--with-redis` is enabled |
| `caddy_data` | `/data` | Automatic Let's Encrypt TLS certificates |
| `caddy_config` | `/config` | Caddy runtime configuration state |

---

## Multi-Stage Image (`Dockerfile`)

1. **`builder` (`node:22-bookworm-slim`)**: Installs full dependencies (`npm ci --ignore-scripts`) and compiles the production Vite SPA bundle (`dist/`).
2. **`prod-deps` (`node:22-bookworm-slim`)**: Installs production-only dependencies (`npm ci --omit=dev --ignore-scripts`), including `tsx` so the runtime entrypoint `./node_modules/.bin/tsx server.ts` is always present.
3. **`runner` (`node:22-bookworm-slim`)**:
   - Installs `ca-certificates`, `util-linux` (`unshare`, `setpriv`, `prlimit`), `git`, `chromium`, and `fonts-liberation`.
   - Copies `/app/scripts/create-admin.ts` (for `./carmen.sh admin` / `.\carmen.ps1 admin`), `server/db/runMigrations.ts`, and `/app/skills` (empty placeholder directory when built-in skills are loaded from private `CARMEN-skills`).
   - Strips test files (`*.test.ts`) and runs strictly as non-root **`USER node`** (UID 1000).

---

## Private Built-In Skills in Docker

Configure any of these in `.env` so built-in skills remain outside the public repo while staying available to the agent internally:

```env
CARMEN_BUILTIN_SKILLS_REPO_URL=https://github.com/<owner>/CARMEN-skills.git
CARMEN_BUILTIN_SKILLS_REPO_BRANCH=main
CARMEN_BUILTIN_SKILLS_GIT_TOKEN=<read-only-fine-grained-token>
```

Or mount a read-only host folder to `/app/skills` and set `CARMEN_BUILTIN_SKILLS_DIR=/app/skills`.

---

## Sandbox & Browser Automation Security Inside Docker

- **`app` container hardening**:
  - `USER node` (non-root), `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true, seccomp=./docker/seccomp-unshare.json]`, `init: true`, `stop_grace_period: 30s`.
- **Workspace Sandbox (`linux-namespace`):**
  - Uses unprivileged user + mount + network + PID namespaces (`unshare -Urnm -pf --kill-child`), private `/tmp` `tmpfs`, overmounts `/app` and `/app/data`, overmounts `/proc` read-only (fail-closed verified with `test ! -e /proc/1`), applies `prlimit` CPU/FSIZE/NOFILE quotas, and drops capabilities via `setpriv --no-new-privs`.
  - **Dynamic `NODE_OPTIONS`:** Computes V8 `--max-old-space-size` dynamically from `SANDBOX_MAX_MEMORY_MB` (~70% for ≥512 MB caps, lower bound 384 MB, ≥128 MB native headroom) while blocking project `env_vars` overrides of `NODE_OPTIONS` and platform secrets.
  - **Isolated Tenant PG Socket Bridge:** For non-install commands and project backends, CARMEN mounts a per-project Unix domain socket (`.s.PGSQL.5432` / `pg.sock`, mapped to `/run/carmen` in OCI containers or its `0700` temp path in `linux-namespace`) and bridges backend traffic via loopback `127.0.0.1:5432` with `options=-c search_path=tenant_<projectId>` (plus optional `-c role=<CARMEN_PG_TENANT_ROLE>`). All tenant `DATABASE_URL` values and passwords are scrubbed from logs/output.
- **Headless Chromium Browser Verification (`verify_browser`):**
  - `shm_size: "512m"` prevents Chromium shared-memory crashes in Docker's default 64 MB `/dev/shm`.

---

## Cross-Platform Host Matrix

- **Linux (verified live on Ubuntu 24.04; fixtures for Debian 11+, Fedora 39+, Arch):** Docker Engine + Compose v2 via `./carmen.sh`.
- **macOS 13+ (Intel & Apple Silicon):** Bash 3.2-compatible `./carmen.sh` + Docker Desktop 4.25+. Live Docker Desktop on hosted macOS runners is marked `UNTESTED_ON_HOSTED_RUNNER`.
- **Windows 10 Build 19041+ / Windows 11 (Home & Pro):** PowerShell 5.1+ `.\carmen.ps1` + Docker Desktop 4.25+ with WSL 2. Live Docker Desktop on hosted Windows runners is marked `UNTESTED_ON_HOSTED_RUNNER`.

---

## CLI Management & Optional Compose Profiles

| Command | Linux / macOS | Windows (PowerShell) |
|---|---|---|
| Diagnostics (no silent downgrade) | `./carmen.sh doctor` | `.\carmen.ps1 doctor` |
| Admin bootstrap / promote | `./carmen.sh admin` | `.\carmen.ps1 admin` |
| Backup & safe update | `./carmen.sh backup` / `update` | `.\carmen.ps1 backup` / `update` |
| Uninstall (keep data volumes) | `./carmen.sh uninstall` | `.\carmen.ps1 uninstall` |

| Profile | Enable Flag | Purpose |
|---|---|---|
| `redis` | `--with-redis` / `-WithRedis` | Distributed rate limiting & shared-key quotas across multiple replicas. |
| `pgbouncer` | `--with-pgbouncer` / `-WithPgBouncer` | Transaction-mode PostgreSQL connection pooling (`DIRECT_URL` retained for migrations). |
| `remote-runner` | `--with-remote-runner` / `-WithRemoteRunner` | Separate authenticated execution runner container (`server/runtime/remoteRunnerServer.ts`). |
