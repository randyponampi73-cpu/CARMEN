# Updating CARMEN Safely

The built-in update command backs up your database and runtime data before rebuilding containers, leaves `.env` untouched, and applies new PostgreSQL migrations idempotently.

---

## Standard Update Commands

On Linux / macOS:

```bash
./carmen.sh update
./carmen.sh doctor
```

On Windows (PowerShell):

```powershell
.\carmen.ps1 update
.\carmen.ps1 doctor
```

---

## What `update` Does

1. Checks that Docker is running and `.env` passes validation.
2. Dumps PostgreSQL and archives `carmen_data` into `backups/carmen-backup-<timestamp>-pre-update` with SHA-256 verification.
3. Runs `git pull --ff-only` when the working tree is clean (skips pull if you have local edits or pass `--skip-pull` / `-SkipPull`).
4. Leaves `.env`, `CARMEN_BUILTIN_SKILLS_*`, `ENCRYPTION_SECRET`, `SESSION_SECRET`, and `POSTGRES_PASSWORD` untouched.
5. Rebuilds the CARMEN application image (frontend bundle, server runtime, multi-runtime adapters, plugin/MCP engine, and `scripts/create-admin.ts`).
6. Waits for PostgreSQL health and executes `server/db/runMigrations.ts` (`001`–`025_desktop_local_folder`).
7. Recreates updated services gracefully, removes orphan containers, and checks `/api/health`.

Docker volumes (`postgres_data`, `carmen_data`, `redis_data`, `caddy_data`) are never deleted by `update`.

### Upgrade Notes for v0.2.0+

- Migration `021_admin_only_coarena_and_builtin_skills` disables stored non-admin Coarena API keys.
- Migration `023_dark_only_theme_migration` migrates stored `light` theme preferences to `dark`.
- Migration `025_desktop_local_folder` adds the nullable `projects.local_folder_path` column used by CARMEN Desktop's Open Local Folder feature.
- Built-in skills live in the **public** [`CARMEN-skills`](https://github.com/randyponampi73-cpu/CARMEN-skills) repository (`main`, no token required). It is bundled offline in CARMEN Desktop installers and configured automatically in `docker-compose.free.yml`. For standard `docker-compose.yml`, only set `CARMEN_BUILTIN_SKILLS_GIT_TOKEN` if you use a private skills repository of your own.
- Run `./carmen.sh doctor` or `.\carmen.ps1 doctor` after updating to inspect host capabilities.

---

## Update Flags

| Goal | Linux / macOS | Windows (PowerShell) |
| --- | --- | --- |
| Rebuild local files without `git pull` | `./carmen.sh update --skip-pull` | `.\carmen.ps1 update -SkipPull` |
| Keep the Redis profile active | `./carmen.sh update --with-redis` | `.\carmen.ps1 update -WithRedis` |
| Skip rebuilding the app image | `./carmen.sh update --no-build` | `.\carmen.ps1 update -NoBuild` |

---

## Rolling Back a Failed Update

1. Inspect recent application logs:
   - Linux / macOS: `./carmen.sh logs app --tail 100`
   - Windows (PowerShell): `.\carmen.ps1 logs app -Tail 100`
2. If Git pulled a newer commit, check out the previous commit stored in `backups/carmen-backup-<timestamp>-pre-update/manifest.json`:
   ```bash
   git checkout <previous-git-commit>
   ```
3. Rebuild and restore the automatic pre-update backup:
   - Linux / macOS:
     ```bash
     ./carmen.sh install --skip-network-check
     ./carmen.sh restore ./backups/carmen-backup-<timestamp>-pre-update --confirm
     ```
   - Windows (PowerShell):
     ```powershell
     .\carmen.ps1 install -SkipNetworkCheck
     .\carmen.ps1 restore .\backups\carmen-backup-<timestamp>-pre-update -ConfirmAction
     ```
