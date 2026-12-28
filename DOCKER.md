# CARMEN Docker Architecture and Security Guide

This document describes CARMEN's Docker Compose layout, network boundaries, volumes, container hardening, and optional public free-container stack (`docker-compose.free.yml`) across Linux, macOS, and Windows (Docker Desktop + WSL 2).

---

## Service Architecture (`docker-compose.yml`)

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
│  001–025     │ │  • remote-runner          │
└──────────────┘ └───────────────────────────┘
```

---

## Network Isolation and Proxy Trust

`docker-compose.yml` defines two bridge networks:

1. `carmen_edge` connects `caddy` and `app`, and provides outbound routing for AI providers, GitHub, MCP/OAuth endpoints, the allowlisted npm proxy during installs, and deployment targets.
2. `carmen_internal` (`internal: true`) is private to `app`, `postgres`, `pgbouncer`, `redis`, and `remote-runner`. Database and cache services publish no host ports and have no internet route, and `caddy` is excluded from this network.

`CARMEN_TRUST_PROXY` defaults to `0` in `.env.example` so direct deployments ignore spoofed `X-Forwarded-For` headers. `docker-compose.yml` overrides the default to `1` behind the single Caddy hop.

---

## Persistent Volumes

Data in these volumes persists across restarts, updates, and non-destructive uninstalls:

| Volume | Mount Path | Contents |
| --- | --- | --- |
| `postgres_data` | `/var/lib/postgresql/data` | PostgreSQL 16 platform tables (migrations `001`–`025`) and per-project `tenant_<id>` schemas |
| `carmen_data` | `/app/data` | Workspace sandboxes (`/app/data/sandboxes`), build artifacts (`/app/data/artifacts`), and synced built-in skills |
| `redis_data` | `/data` | Redis AOF state when `--with-redis` is enabled |
| `caddy_data` | `/data` | Let's Encrypt TLS certificates |
| `caddy_config` | `/config` | Caddy runtime state |

---

## Multi-Stage Image (`Dockerfile`)

1. `builder` (`node:22-bookworm-slim`) installs dependencies (`npm ci --ignore-scripts`) and compiles the Vite SPA bundle into `dist/`.
2. `prod-deps` (`node:22-bookworm-slim`) installs production dependencies (`npm ci --omit=dev --ignore-scripts`), including `tsx` for `./node_modules/.bin/tsx server.ts`.
3. `runner` (`node:22-bookworm-slim`) installs `ca-certificates`, `util-linux` (`unshare`, `setpriv`, `prlimit`), `git`, `chromium`, and `fonts-liberation`. It copies `/app/scripts/create-admin.ts` (used by `./carmen.sh admin` / `.\carmen.ps1 admin`), `server/db/runMigrations.ts`, and an empty `/app/skills` mount point, strips `*.test.ts`, and runs as non-root `USER node` (UID 1000).

---

## Built-In Skills in Docker

The official [`CARMEN-skills`](https://github.com/randyponampi73-cpu/CARMEN-skills) repository (branch `main`) is **public** and needs no token. `docker-compose.free.yml` connects to it automatically. For standard `docker-compose.yml`, add these variables to `.env` if you want Git sync on startup:

```env
CARMEN_BUILTIN_SKILLS_REPO_URL=https://github.com/randyponampi73-cpu/CARMEN-skills.git
CARMEN_BUILTIN_SKILLS_REPO_BRANCH=main
```

`CARMEN_BUILTIN_SKILLS_GIT_TOKEN` is only needed if you replace the URL with a private repository of your own. If you prefer a local read-only directory instead of Git sync, mount it at `/app/skills` and set `CARMEN_BUILTIN_SKILLS_DIR=/app/skills`.

---

## Sandbox and Browser Automation Hardening

The `app` container runs as non-root `USER node` with `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true, seccomp=./docker/seccomp-unshare.json]`, `init: true`, and `stop_grace_period: 30s`.

Inside the workspace sandbox (`linux-namespace`):

- Unprivileged user, mount, network, and PID namespaces (`unshare -Urnm -pf --kill-child`) isolate each execution with a private `/tmp` `tmpfs`, overmounted `/app` and `/app/data`, read-only `/proc` (verified fail-closed with `test ! -e /proc/1`), `prlimit` CPU/FSIZE/NOFILE quotas, and `setpriv --no-new-privs`.
- V8 heap size (`NODE_OPTIONS=--max-old-space-size`) is calculated dynamically from `SANDBOX_MAX_MEMORY_MB` (~70% for ≥512 MB caps, floor 384 MB, at least 128 MB native headroom). Project `env_vars` cannot override `NODE_OPTIONS` or platform secrets.
- Non-install commands and project backends receive a per-project Unix domain socket (`.s.PGSQL.5432` / `pg.sock`, mounted at `/run/carmen` in OCI containers or its `0700` temp path in `linux-namespace`) and a loopback `127.0.0.1:5432` bridge with `options=-c search_path=tenant_<projectId>` (plus `-c role=<CARMEN_PG_TENANT_ROLE>` when configured). Tenant `DATABASE_URL` values and passwords are scrubbed from logs and terminal output.

For `verify_browser`, `shm_size: "512m"` prevents Chromium shared-memory crashes caused by Docker's default 64 MB `/dev/shm`.

---

## Host Support Matrix

- **Linux** (live-tested on Ubuntu 24.04; installer fixtures for Debian 11+, Fedora 39+, Arch): Docker Engine + Compose v2 via `./carmen.sh`.
- **macOS 13+ (Intel & Apple Silicon):** Bash 3.2-compatible `./carmen.sh` with Docker Desktop 4.25+. Live Docker Desktop on hosted runners is `UNTESTED_ON_HOSTED_RUNNER`.
- **Windows 10 Build 19041+ / Windows 11 (Home & Pro):** PowerShell 5.1+ `.\carmen.ps1` with Docker Desktop 4.25+ and WSL 2. Live Docker Desktop on hosted runners is `UNTESTED_ON_HOSTED_RUNNER`.

---

## CLI Commands and Optional Compose Profiles

| Command | Linux / macOS | Windows (PowerShell) |
| --- | --- | --- |
| Diagnostics | `./carmen.sh doctor` | `.\carmen.ps1 doctor` |
| Admin bootstrap / promote | `./carmen.sh admin` | `.\carmen.ps1 admin` |
| Backup and safe update | `./carmen.sh backup` / `update` | `.\carmen.ps1 backup` / `update` |
| Uninstall (keep volumes) | `./carmen.sh uninstall` | `.\carmen.ps1 uninstall` |

| Profile | Enable Flag | Purpose |
| --- | --- | --- |
| `redis` | `--with-redis` / `-WithRedis` | Shared rate limiting and key quotas across multiple replicas |
| `pgbouncer` | `--with-pgbouncer` / `-WithPgBouncer` | Transaction-mode PostgreSQL pooling (`DIRECT_URL` kept for migrations) |
| `remote-runner` | `--with-remote-runner` / `-WithRemoteRunner` | Separate authenticated execution runner (`server/runtime/remoteRunnerServer.ts`) |

---

## Public Multi-User Free Container Mode (`docker-compose.free.yml`)

When hosting CARMEN for multiple users who need unrestricted shell commands (`node -e`, `python3 -c`, `curl`, pipes, redirection) without giving the web app container access to a Docker socket, use the separate [`docker-compose.free.yml`](docker-compose.free.yml) file. The standard `docker-compose.yml` remains unchanged.

```bash
docker compose -f docker-compose.free.yml up -d --build
```

How this stack isolates workloads:

- The `app` service runs with `CARMEN_RUNTIME_ADAPTER=remote-runner`, mounts no Docker socket, and calls `remote-runner` over `carmen_internal` using `CARMEN_REMOTE_RUNTIME_TOKEN`.
- Only `remote-runner` connects to `docker-rootless` (`docker:27-dind-rootless`) over TLS (`DOCKER_HOST=tcp://docker-rootless:2376`, `DOCKER_TLS_VERIFY=1`).
- Setting `CARMEN_PG_PER_PROJECT_ROLES=1` creates a dedicated login role per project (`carmen_proj_<safe48>`) with `REVOKE ALL ON SCHEMA public` and `search_path` pinned to `tenant_<projectId>`. If the database account lacks `CREATEROLE` (`42501`), CARMEN prints an explicit `[postgres][role-fallback]` warning instead of failing silently and falls back to `CARMEN_PG_TENANT_ROLE` or schema-only isolation unless `CARMEN_PG_REQUIRE_TENANT_ROLE=1`.
- Network-enabled free containers run on a dedicated `--internal` Docker network routed through `startPublicInternetEgressProxy`. Public destinations (Supabase, npm, Git, external APIs) stay reachable, while loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local and cloud metadata (`169.254.0.0/16`, `fe80::/10`), host interface IPs, internal hostnames, and internal CARMEN ports (`PORT` / `CARMEN_REMOTE_RUNNER_PORT`) return HTTP `403` with post-DNS IP pinning.
- `CARMEN_BUILTIN_SKILLS_REPO_URL` and `CARMEN_BUILTIN_SKILLS_REPO_BRANCH` default to the public `CARMEN-skills` repository (`main`) with no token required; `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` remains empty and optional for private custom repos.

For single-user local usage without Docker, see [docs/DESKTOP.md](docs/DESKTOP.md).
