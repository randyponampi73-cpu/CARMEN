# CARMEN Troubleshooting Guide

Common fixes for installation, PostgreSQL TLS, networking, rate limits, sandbox policies, plugins/MCP, and desktop or free-container modes across Linux, macOS, and Windows (Docker Desktop + WSL 2).

Start with the built-in diagnostics on any platform:

- Linux / macOS: `./carmen.sh doctor` (add `--json` for structured output)
- Windows (PowerShell): `.\carmen.ps1 doctor` (add `-Json` for structured output)

---

## 1. Docker Is Not Installed or Daemon Is Not Running

Symptoms include `Docker daemon is not running` or `permission denied while trying to connect to the Docker daemon socket`.

- **Windows 10/11 (Home & Pro):** confirm WSL 2 is active (`wsl --status`; run `wsl --install` or pass `-InstallPrereqs` to `.\install.ps1`), open Docker Desktop until the engine shows running, then re-run `.\install.ps1`.
- **macOS (Intel & Apple Silicon):** open Docker Desktop (4.25+) and wait for the engine to finish starting, then re-run `./install.sh`.
- **Linux (Ubuntu / Debian / Fedora / Arch):**
  ```bash
  sudo systemctl enable --now docker
  sudo usermod -aG docker "$USER"
  newgrp docker
  ./install.sh
  ```

---

## 2. Windows PowerShell Execution Policy Error

If PowerShell prints `install.ps1 cannot be loaded because running scripts is disabled on this system`, run the script with a process-only bypass (leaves system policy unchanged):

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

---

## 3. PostgreSQL SSL / TLS Connection Errors

For errors like `SELF_SIGNED_CERT_IN_CHAIN`, `unable to verify the first certificate`, or production rejection when `PGSSLMODE` is below `verify-ca`:

- Keep `PGSSLMODE=verify-full` in production and provide your CA file with `PGSSLROOTCERT=/path/to/ca.pem` (or inline PEM via `PGSSLROOTCERT_PEM`).
- For local non-TLS development PostgreSQL only, set `PGSSLMODE=disable` explicitly.
- Do not set `PGSSL_ALLOW_INSECURE_IN_PROD=1` on public or untrusted networks.

---

## 4. `DEPENDENCIES_MISSING` When Building a New Project

A new project with a `package.json` but no installed `node_modules` returns `DEPENDENCIES_MISSING` instead of `vite: Permission denied`. Approve `install_dependencies` in `ask` mode (or let `auto` mode install automatically), then re-run the build or test. This is not counted as a security denial.

---

## 5. Login Rate Limit and Progressive Challenge Backoff

Repeated login attempts return HTTP `429` or trigger progressive delay/challenge backoff.

- Keep `CARMEN_TRUST_PROXY=0` (default in `.env.example`) for direct access so spoofed `X-Forwarded-For` headers cannot bypass rate limits.
- Behind Caddy in `docker-compose.yml`, `CARMEN_TRUST_PROXY=1` is enabled automatically so real client IPs are tracked.
- Hard account lockouts were replaced with progressive delay/challenge backoff; wait briefly and sign in with the right password (common weak passwords are rejected on registration and password changes).

---

## 6. Port 80, 443, or 8443 Already in Use

On fresh local installs, the installer selects a free fallback port (such as `8080`). On existing installs, pass explicit ports:

- Linux / macOS: `./carmen.sh install --http-port 8080 --https-port 8444 --preview-port 8445`
- Windows (PowerShell): `.\carmen.ps1 install -HttpPort 8080 -HttpsPort 8444 -PreviewPort 8445`

---

## 7. `doctor` Reports Capability Limitations

CARMEN does not silently lower isolation or runtime settings. When `doctor` flags a gap:

- If `osSandbox` is unavailable or reports `restricted-host`, check `/proc/sys/kernel/apparmor_restrict_unprivileged_userns` on Ubuntu 24.04+ and verify `docker/seccomp-unshare.json` is allowed (never switch the container to `privileged: true`).
- If `chromiumVerifier` is unavailable, confirm `shm_size: "512m"` and `CHROMIUM_PATH`. Set `CARMEN_BROWSER_NO_SANDBOX=1` only inside an already-isolated container when the host kernel blocks Chromium user namespaces.

---

## 8. Plugins, MCP OAuth, and Built-In Skills

- Rejected plugin ZIP archives fail Central Directory header checks for path traversal (`../`), absolute paths, or symlink entries. Re-package the ZIP cleanly before retrying.
- Newly installed plugins and MCP servers stay disabled until their permissions are explicitly approved in the **Plugins** tab or **MCP** modal.
- MCP endpoints and OAuth URLs must use valid HTTPS (or allowed local settings) and cannot target loopback, RFC1918, or cloud metadata (`169.254.169.254`) addresses.
- Built-in skills remain admin-only in the UI and API (non-admin accounts start with an empty personal Skill Library). The official [`CARMEN-skills`](https://github.com/randyponampi73-cpu/CARMEN-skills) repository is **public** and needs no token; Carmen Desktop bundles it offline and `docker-compose.free.yml` connects to it automatically. Set `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` only if you override `CARMEN_BUILTIN_SKILLS_REPO_URL` with a private repository.

---

## 9. Cannot Connect to Local Ollama or LM Studio from Docker

Inside a container, `localhost` refers to the container rather than your host machine.

1. Bind the local provider on all interfaces on the host (for example, `OLLAMA_HOST=0.0.0.0:11434`).
2. Add the allowlist to `.env`:
   ```env
   CARMEN_LOCAL_PROVIDER_ALLOWLIST=host.docker.internal:11434,host.docker.internal:1234
   ```
3. Restart with `./carmen.sh restart` or `.\carmen.ps1 restart`.
4. Configure `http://host.docker.internal:11434` under **Settings → AI Providers**.

---

## 10. Backup, Restore, and Encryption Key Errors

- Do not bypass `SHA256SUMS` mismatches during restore; they indicate a modified or truncated archive.
- If saved API keys cannot be decrypted after migrating servers, verify the original `ENCRYPTION_SECRET` was copied or provide the old key in `ENCRYPTION_SECRET_PREVIOUS`.

---

## 11. Preview Bridge Error: `Redirect pada bridge API pratinjau tidak diizinkan`

`src/components/workspace/PreviewPane.tsx` intentionally sets `redirect: 'manual'` and blocks HTTP `300–399` responses on the preview API bridge. Return JSON (`200`, `201`, or `4xx`) from project backend API routes and handle navigation with client-side routing in the frontend instead of `res.redirect()` or HTTP `301`/`302`.

---

## 12. Sandbox Command Blocked (`exitCode: 126`), `[AUTO-FALLBACK]`, or Anti-Loop Stop

Simple safe patterns are normalized automatically without invoking a shell (`[AUTO-FALLBACK]`): `2>/dev/null`, `2>&1`, `;` or `||` chains (up to 5 validated segments, not mixed), and a single `| head -n <N>` or `| tail -n <N>` sliced in Node.js.

Riskier patterns stay hard-blocked with `exitCode: 126` and an `[ALTERNATIF WAJIB]` hint: `curl`, `wget`, `node -e`, `python3 -c`, subshells (`$(...)`, backticks), file write redirections (`>`, `>>`), `.env` (only `.env.example` is allowed), `/etc`, `/proc`, `/sys`, `docker.sock`, `../`, general pipes, and chains over 5 segments. Switch to built-in tools (`write_file` + `run_command("node <file>.mjs")` / `run_tests`, built-in file tools, or `verify_browser`). Repeating the same denial pattern (`<tool>:<category>`) twice or more in one turn stops the loop automatically.

---

## 13. Sandbox Heap Memory (`NODE_OPTIONS`) and Tenant `DATABASE_URL`

- If a large build or test runs out of heap memory, raise `SANDBOX_MAX_MEMORY_MB` (for example `1024` or `2048`). V8 `--max-old-space-size` scales dynamically from that limit (~70% for ≥512 MB caps, floor 384 MB, at least 128 MB native headroom; `75%` bounded by `mem - 32` with a 96 MB floor below 512 MB). Setting `NODE_OPTIONS` in project `env_vars` is blocked.
- Non-install sandbox commands and project backends automatically receive a tenant-scoped `DATABASE_URL` (`options=-c search_path=tenant_<projectId>`, plus `-c role=<CARMEN_PG_TENANT_ROLE>` when configured) over a per-project Unix socket or loopback bridge, with credentials scrubbed (`[REDACTED_KEY]`). Use `CARMEN_PG_TENANT_DATABASE_URL` if PostgreSQL serves tenants via a separate DSN. Store project secrets in `env_vars` rather than `.env`.

---

## 14. `schema.sql` Sequence `START WITH` and Deduplicated `[dev]` Logs

Standard PostgreSQL DDL such as `CREATE SEQUENCE ... START WITH 1`, `START 100`, `GENERATED ALWAYS AS IDENTITY (START WITH 1)`, and `ALTER SEQUENCE ... RESTART WITH` is permitted inside tenant `schema.sql` files.

Transaction and session escapes stay blocked (`safe: false`): `START TRANSACTION` (at statement start or after `;`), `BEGIN`, `COMMIT`, `ROLLBACK`, `ABORT`, `SAVEPOINT`, `RELEASE`, `DO`, `SET`/`RESET`, and cross-schema or core-table references.

If you only see a single `[dev]` error line while editing other files, repeated failures with the exact same `schema.sql` content hash and error message are deduplicated while still returning `{ ok: false, error }`. Edit, empty, or delete `schema.sql` (or run `db:sync` manually) to reset the deduplication signature.

---

## 15. Inspecting `node_modules` and `dist` with `ls` in the Sandbox

`ls node_modules`, `ls node_modules/@types`, and `ls dist` fall back to reading the real workspace directory on disk when those paths are not in `project_files`. Sensitive files (`.env` / `.env.*` other than `.env.example`) are hidden, output is capped at 200 entries with a truncation summary, and absolute paths (`/`), `~`, `..`, `.env`, and symlinks escaping the workspace are blocked with `exitCode: 126`.

---

## 16. Backend Resolver Errors and Deduplicated `[backend]` Compile Logs

`carmen-confined-backend-resolver` separates missing local imports (`"Import lokal ... tidak ditemukan di workspace proyek."`) from path traversal or symlink escapes (`"Import lokal ... di luar workspace proyek ditolak."`).

Repeated identical TypeScript compile errors in `backendRuntime.ts` are deduplicated using a SHA-256 hash of backend/config source files plus the error message. The backend status stays `error` until a backend/config file changes or compilation succeeds.

---

## 17. Free Mode Egress Blocking, Per-Project PG Role Fallback, and Carmen Desktop

- **HTTP `403` inside `docker-compose.free.yml` containers:** the egress proxy blocks loopback (`127.0.0.0/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), link-local and cloud metadata (`169.254/16`, `fe80::/10`), host interface IPs, internal hostnames (`localhost`, `host.docker.internal`, `metadata.google.internal`), and internal CARMEN ports (`PORT` / `CARMEN_REMOTE_RUNNER_PORT`) with post-DNS IP pinning.
- **`[postgres][role-fallback]` warning:** when `CARMEN_PG_PER_PROJECT_ROLES=1` runs against a PostgreSQL account lacking `CREATEROLE` (`42501`), Carmen logs this warning explicitly and falls back to `CARMEN_PG_TENANT_ROLE` or schema-only isolation unless `CARMEN_PG_REQUIRE_TENANT_ROLE=1`.
- **Carmen Desktop cannot locate PostgreSQL:** install PostgreSQL 16+ locally so `initdb`, `pg_ctl`, and `postgres` are reachable on `PATH` or standard OS paths, or set `CARMEN_DESKTOP_DATABASE_URL` / `DATABASE_URL` to an external PostgreSQL or Supabase database. Local embedded clusters use loopback-only `trust` auth (`127.0.0.1/32` and `::1/128`) and auto-heal legacy `pg_hba.conf` files before startup; external URLs always keep full credential and TLS checks. See [docs/DESKTOP.md](docs/DESKTOP.md).
