# Updating CARMEN Safely

CARMEN includes a built-in safe update workflow designed to protect your `.env` configuration, persistent Docker volumes, private built-in skills configuration, and PostgreSQL data during every upgrade.

---

## Standard Update Command

### Linux / macOS

```bash
./carmen.sh update
./carmen.sh doctor
```

### Windows (PowerShell)

```powershell
.\carmen.ps1 update
.\carmen.ps1 doctor
```

---

## What the Update Workflow Does Automatically

1. **Verifies installation & `.env`** — confirms Docker is running and required secrets/configuration are valid.
2. **Creates an automatic pre-update safety backup** — dumps PostgreSQL and archives `carmen_data` into `backups/carmen-backup-<timestamp>-pre-update` with SHA-256 verification before changing anything.
3. **Pulls the latest code** — runs `git pull --ff-only` if your repository is clean (skips pull safely if you have local edits or pass `--skip-pull` / `-SkipPull`).
4. **Preserves `.env` & secrets** — never overwrites your configuration, `CARMEN_BUILTIN_SKILLS_*`, or rotates `ENCRYPTION_SECRET` / `SESSION_SECRET` / `POSTGRES_PASSWORD`.
5. **Rebuilds the CARMEN application image** — updates frontend bundle (dark-only solid UI), server runtime, multi-runtime adapters, plugin/MCP OAuth engine, and `scripts/create-admin.ts`.
6. **Applies database migrations idempotently** — waits for PostgreSQL health and executes `server/db/runMigrations.ts` (`001`–`024_unified_plugins_and_mcp_oauth`) inside the updated container.
7. **Restarts services & verifies health** — recreates updated containers with graceful shutdown, removes orphan containers, and verifies `/api/health`.

> **Data Safety Guarantee:** `update` **never** deletes Docker volumes (`postgres_data`, `carmen_data`, `redis_data`, `caddy_data`) and **never** overwrites `.env`.

### Notes When Upgrading to v0.2.0
- Migration `021_admin_only_coarena_and_builtin_skills` automatically disables stored non-admin Coarena API keys.
- Migration `023_dark_only_theme_migration` migrates any stored `light` user theme preference to `dark`.
- Built-in skills now live in the separate private `CARMEN-skills` repository; confirm `CARMEN_BUILTIN_SKILLS_REPO_URL` (and read-only token) or `CARMEN_BUILTIN_SKILLS_DIR` is configured in `.env`.
- Run `./carmen.sh doctor` (or `.\carmen.ps1 doctor`) after upgrading to verify all host capabilities transparently.

---

## Useful Update Options

| Goal | Linux / macOS | Windows (PowerShell) |
|---|---|---|
| Rebuild local files without `git pull` | `./carmen.sh update --skip-pull` | `.\carmen.ps1 update -SkipPull` |
| Update with Redis profile active | `./carmen.sh update --with-redis` | `.\carmen.ps1 update -WithRedis` |
| Update without rebuilding app image | `./carmen.sh update --no-build` | `.\carmen.ps1 update -NoBuild` |

---

## Rolling Back a Failed Update

If an update fails or behaves unexpectedly:

1. Inspect the application logs:
   - Linux: `./carmen.sh logs app --tail 100`
   - Windows: `.\carmen.ps1 logs app -Tail 100`
2. If you pulled a new commit with Git, check out the previous commit recorded in `backups/carmen-backup-<timestamp>-pre-update/manifest.json`:
   ```bash
   git checkout <previous-git-commit>
   ```
3. Rebuild and restore from the automatic pre-update backup:
   - Linux:
     ```bash
     ./carmen.sh install --skip-network-check
     ./carmen.sh restore ./backups/carmen-backup-<timestamp>-pre-update --confirm
     ```
   - Windows:
     ```powershell
     .\carmen.ps1 install -SkipNetworkCheck
     .\carmen.ps1 restore .\backups\carmen-backup-<timestamp>-pre-update -ConfirmAction
     ```
