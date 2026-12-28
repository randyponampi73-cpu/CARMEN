# CARMEN Troubleshooting Guide

This guide covers common installation, PostgreSQL SSL, networking, rate-limiting, sandbox, plugin/MCP, and runtime issues across Linux, macOS, and Windows (Docker Desktop + WSL 2).

First diagnostic step on any platform:
- **Linux / macOS:** `./carmen.sh doctor` *(add `--json` for machine-readable output)*
- **Windows (PowerShell):** `.\carmen.ps1 doctor` *(add `-Json` for machine-readable output)*

---

## 1. Docker Is Not Installed or Daemon Is Not Running

**Symptom:** `Docker daemon is not running` or `permission denied while trying to connect to the Docker daemon socket`.

- **Windows 10/11 (Home & Pro):**
  1. Ensure WSL 2 is installed (`wsl --status` in PowerShell; run `wsl --install` if missing, or pass `-InstallPrereqs` to `.\install.ps1`).
  2. Open **Docker Desktop** and wait for **Engine running** (green).
  3. Re-run `.\install.ps1`.
- **macOS (Intel & Apple Silicon):**
  1. Open **Docker Desktop** (4.25+) and wait until the engine icon stops animating.
  2. Re-run `./install.sh`.
- **Linux (Ubuntu / Debian / Fedora / Arch):**
  ```bash
  sudo systemctl enable --now docker
  sudo usermod -aG docker "$USER"
  newgrp docker
  ./install.sh
  ```

---

## 2. Windows PowerShell Execution Policy Error

**Symptom:** `install.ps1 cannot be loaded because running scripts is disabled on this system`.

**Fix:** Run with a one-time process bypass (does not weaken system-wide policy):

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

---

## 3. PostgreSQL SSL / TLS Connection Errors

**Symptom:** `SELF_SIGNED_CERT_IN_CHAIN`, `unable to verify the first certificate`, or production refusal when `PGSSLMODE` is below `verify-ca`.

**Fix:**
- Set `PGSSLMODE=verify-full` (recommended) and supply your CA bundle via `PGSSLROOTCERT=/path/to/ca.pem` (or inline PEM in `PGSSLROOTCERT_PEM`).
- For local non-TLS development PostgreSQL only, explicitly set `PGSSLMODE=disable`.
- Never set `PGSSL_ALLOW_INSECURE_IN_PROD=1` on public/untrusted networks.

---

## 4. `DEPENDENCIES_MISSING` When Building a New Project

**Symptom:** Agent receives `DEPENDENCIES_MISSING` (instead of `vite: Permission denied`).

**Cause:** A newly created project has a `package.json` but `node_modules` has not been installed yet.

**Fix:** Allow dependency installation (in `ask` mode, approve the `install_dependencies` prompt; in `auto` mode, CARMEN installs automatically) and re-run the build/test. This is never counted as a security denial.

---

## 5. Login Rate Limit & Progressive Challenge Backoff

**Symptom:** Repeated login attempts return `429` or require a progressive delay/challenge.

- **Direct access (no reverse proxy):** Keep `CARMEN_TRUST_PROXY=0` (default in `.env.example`) so spoofed `X-Forwarded-For` headers cannot bypass login limits.
- **Behind Caddy / reverse proxy (`docker-compose.yml`):** `CARMEN_TRUST_PROXY=1` is set automatically so real client IPs are tracked accurately.
- **Owner locked out?** Fase 0 replaced hard account lockouts with progressive delay/challenge backoff—wait briefly and sign in with the correct password (common weak passwords are rejected on signup/change).

---

## 6. Port 80, 443, or 8443 Already in Use

- On fresh local installs, the installer chooses a free fallback port (such as `8080`).
- On existing installs, pass explicit ports:
  - Linux / macOS: `./carmen.sh install --http-port 8080 --https-port 8444 --preview-port 8445`
  - Windows: `.\carmen.ps1 install -HttpPort 8080 -HttpsPort 8444 -PreviewPort 8445`

---

## 7. `doctor` Reports Capability Limitations (No Silent Downgrade)

CARMEN never silently lowers security or runtime capabilities. If `./carmen.sh doctor` reports:
- **`osSandbox` unavailable / `restricted-host`:** Check `/proc/sys/kernel/apparmor_restrict_unprivileged_userns` on Ubuntu 24.04+ and ensure `docker/seccomp-unshare.json` is permitted (never run with `privileged: true`).
- **`chromiumVerifier` unavailable:** Verify `shm_size: "512m"` and `CHROMIUM_PATH`. Only set `CARMEN_BROWSER_NO_SANDBOX=1` inside an already-isolated container when host kernels block Chromium's userns.

---

## 8. Plugins & MCP OAuth Errors

- **Plugin ZIP rejected:** CARMEN scans raw ZIP Central Directory headers before extraction and rejects path traversal (`../`), absolute paths, or symlink entries. Re-package the ZIP cleanly.
- **Plugin/MCP tools not active:** Newly installed plugins and MCP servers stay disabled until permissions are explicitly approved in the **Plugins** tab or **MCP** modal.
- **OAuth / SSRF rejection:** MCP endpoints and OAuth URLs must use valid public HTTPS (or allowed local settings) and cannot target loopback/RFC1918/cloud metadata (`169.254.169.254`) addresses.
- **Built-in skills missing / hidden for non-admin:** Built-in skills are admin-only by design and loaded from `CARMEN_BUILTIN_SKILLS_DIR` or private `CARMEN_BUILTIN_SKILLS_REPO_URL`. Non-admin users start with an empty personal Skill Library.

---

## 9. Cannot Connect to Local Ollama / LM Studio from Docker

Inside Docker, `localhost` points to the container—not your host machine.

1. Listen on all interfaces on the host (e.g. `OLLAMA_HOST=0.0.0.0:11434`).
2. Add the allowlist in `.env`:
   ```env
   CARMEN_LOCAL_PROVIDER_ALLOWLIST=host.docker.internal:11434,host.docker.internal:1234
   ```
3. Restart CARMEN (`./carmen.sh restart` / `.\carmen.ps1 restart`).
4. Use `http://host.docker.internal:11434` in **Settings → AI Providers**.

---

## 10. Backup / Restore & Encryption Key Errors

- **Checksum mismatch on restore:** Do not bypass `SHA256SUMS` verification—the archive was modified or truncated.
- **Cannot decrypt saved API keys/secrets after migration:** Ensure you copied the original `ENCRYPTION_SECRET` (or supplied the old key via `ENCRYPTION_SECRET_PREVIOUS`).

---

## 11. Preview Bridge Error: `Redirect pada bridge API pratinjau tidak diizinkan`

**Cause:** `src/components/workspace/PreviewPane.tsx` intentionally uses `redirect: 'manual'` and rejects HTTP `300–399` responses on the preview API bridge for security isolation.

**Fix:** Return JSON (`200`/`201`/`4xx`) from project backend API endpoints and perform navigation with client-side routing in the frontend instead of `res.redirect()` or HTTP `301`/`302`.

---

## 12. Sandbox Command Blocked (`exitCode: 126`), `[AUTO-FALLBACK]`, or Anti-Loop Stop

- **Safe patterns normalized automatically (`[AUTO-FALLBACK]`):** `2>/dev/null`, `2>&1`, `;` or `||` chains (up to 5 validated segments, not mixed), and a single `| head -n <N>` / `| tail -n <N>` (sliced in Node.js without invoking a shell).
- **Hard-blocked patterns (`exitCode: 126` + `[ALTERNATIF WAJIB]`):** `curl`, `wget`, `node -e`, `python3 -c`, subshells (`$(...)`, backticks), file write redirections (`>`, `>>`), `.env` (only `.env.example` is allowed), `/etc`, `/proc`, `/sys`, `docker.sock`, `../`, general pipes, and chains >5 segments. Follow the `[ALTERNATIF WAJIB]` tool guidance (`write_file` + `run_command("node <file>.mjs")` / `run_tests`, built-in file tools, `verify_browser`).
- **Anti-loop stop:** Repeating the same denial pattern (`<tool>:<category>`) ≥2 times in a single turn stops execution automatically so the agent switches to a safe built-in tool.

---

## 13. Sandbox Heap Memory (`NODE_OPTIONS`) & Tenant `DATABASE_URL`

- **Out-of-memory during large builds/tests:** V8 `--max-old-space-size` is computed dynamically from `SANDBOX_MAX_MEMORY_MB` (~70% for ≥512 MB caps, lower bound 384 MB, ≥128 MB native headroom; `75%` bounded by `mem - 32` with 96 MB floor below 512 MB). Raise `SANDBOX_MAX_MEMORY_MB` (e.g. `1024` or `2048`) instead of setting `NODE_OPTIONS` in project `env_vars` (which is protected and ignored).
- **Backend project fails reading `process.env.DATABASE_URL`:** Non-install sandbox commands and project backends automatically receive a tenant-scoped `DATABASE_URL` (`options=-c search_path=tenant_<projectId>`, plus `-c role=<CARMEN_PG_TENANT_ROLE>` when configured) over a per-project Unix socket / loopback bridge, with credentials scrubbed (`[REDACTED_KEY]`). If PostgreSQL uses a separate tenant DSN, set `CARMEN_PG_TENANT_DATABASE_URL`. Never commit secrets in `.env`—store project secrets in `env_vars`.

---

## 14. `schema.sql` Sequence/Identity `START WITH` & Deduplicated `[dev]` Error Logs

- **Standard PostgreSQL DDL allowed:** `CREATE SEQUENCE ... START WITH 1`, `START 100`, `GENERATED ALWAYS AS IDENTITY (START WITH 1)`, and `ALTER SEQUENCE ... RESTART WITH` are allowed inside `schema.sql` tenant schemas.
- **Transaction/session escapes still blocked:** `START TRANSACTION` (at statement start or after `;`), `BEGIN`, `COMMIT`, `ROLLBACK`, `ABORT`, `SAVEPOINT`, `RELEASE`, `DO`, `SET`/`RESET`, and cross-schema/core-table references remain strictly rejected (`safe: false`).
- **Only seeing one `[dev]` error line while editing other files:** Repeated identical failures for the exact same `schema.sql` content hash and error message are deduplicated in `[dev]` terminal logs while still returning `{ ok: false, error }` internally. Edit `schema.sql`, delete/empty it, or run `db:sync` manually to reset the log state and print a fresh result.

---

## 15. Inspecting `node_modules` and `dist` with `ls` in the Sandbox

- `ls node_modules`, `ls node_modules/@types`, and `ls dist` read directly from the real project workspace on disk when those paths are absent from `project_files`.
- **Safety limits:** Sensitive files (`.env` / `.env.*` except `.env.example`) are hidden, directory output is capped at **200 entries** (with a truncation summary), and absolute paths (`/`), `~`, `..`, `.env`, and symlinks escaping the project workspace are strictly blocked with `exitCode: 126`.
