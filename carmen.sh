#!/usr/bin/env bash
# ==============================================================================
# CARMEN — Full Capability Docker Management & Installer CLI (Linux / macOS)
# ==============================================================================
# Usage:
#   ./carmen.sh <command> [options]
#
# Commands:
#   install     Automated idempotent Docker installation & initialization
#   start       Start CARMEN services and verify health
#   stop        Stop CARMEN services gracefully
#   restart     Restart CARMEN services and verify health
#   update      Safely back up, rebuild, migrate, and restart CARMEN
#   status      Display container status, health, volumes, and /api/health
#   logs        Show service logs (optional service name, --follow, --tail N)
#   backup      Create verified PostgreSQL + carmen_data backup with SHA-256
#   restore     Restore PostgreSQL + carmen_data from a verified backup
#   uninstall   Remove containers/networks (preserves data unless confirmed)
# ==============================================================================

set -euo pipefail
umask 077

ORIG_PWD="$PWD"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Defaults (may be overridden via CLI flags or environment)
ENV_FILE="${CARMEN_ENV_FILE:-$SCRIPT_DIR/.env}"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-}"
WITH_REDIS=0
WITH_PGBOUNCER=0
WITH_REMOTE_RUNNER=0
SKIP_NETWORK_CHECK=0
SKIP_RESOURCE_CHECK=0
SKIP_PULL=0
NO_BUILD=0
CUSTOM_HTTP_PORT=""
CUSTOM_HTTPS_PORT=""
CUSTOM_PREVIEW_PORT=""
CUSTOM_DOMAIN=""
BACKUP_DIR=""
BACKUP_LABEL=""
CONFIRM_ACTION=0
PURGE_DATA=0
CONFIRM_PURGE_DATA=0
LOG_FOLLOW=0
LOG_TAIL="100"
DOCKER_BIN="${CARMEN_DOCKER_BIN:-docker}"
INSTALL_PREREQS=0
SKIP_ADMIN=0
NO_BROWSER=0
NON_INTERACTIVE=0
DOCTOR_JSON=0
ADMIN_EMAIL_ARG=""
ADMIN_PASSWORD_ARG=""
ADMIN_NAME_ARG=""
EXTRA_ARGS=()

# ── Formatting helpers ────────────────────────────────────────────────────────
if [ -t 1 ]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_RED=$'\033[31m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_BLUE=$'\033[34m'
  C_CYAN=$'\033[36m'
else
  C_RESET="" C_BOLD="" C_RED="" C_GREEN="" C_YELLOW="" C_BLUE="" C_CYAN=""
fi

info()    { printf "%s[CARMEN]%s %s\n" "$C_BLUE" "$C_RESET" "$*"; }
ok()      { printf "%s[  OK  ]%s %s\n" "$C_GREEN" "$C_RESET" "$*"; }
warn()    { printf "%s[ WARN ]%s %s\n" "$C_YELLOW" "$C_RESET" "$*" >&2; }
err()     { printf "%s[ERROR ]%s %s\n" "$C_RED" "$C_RESET" "$*" >&2; }
step()    { printf "\n%s==> %s%s\n" "$C_BOLD$C_CYAN" "$*" "$C_RESET"; }

die() {
  err "$1"
  if [ -n "${2:-}" ]; then
    printf "Recovery: %s\n" "$2" >&2
  fi
  exit 1
}

print_help() {
  cat <<'EOF'
CARMEN — Full Capability Docker Management CLI

Usage:
  ./carmen.sh <command> [options]

Commands:
  install                     Full automated, idempotent installation (6-stage workflow)
  doctor                      Inspect OS/distro/arch, Docker, resources & capability report (no silent downgrade)
  admin                       Create or promote an administrator account idempotently
  start                       Start CARMEN services and wait until healthy
  stop                        Gracefully stop CARMEN services
  restart                     Gracefully restart CARMEN services and verify health
  update                      Back up data, optionally pull updates, rebuild, migrate, and restart
  status                      Show service health, ports, volumes, and /api/health status
  logs [service]              Show logs (default: all services; use --follow / --tail N)
  backup                      Create verified PostgreSQL + carmen_data backup with SHA-256
  restore <backup_dir>        Restore from a verified backup directory (requires --confirm)
  uninstall                   Remove containers & networks (data preserved unless --purge-data)

Options:
  --env-file <path>           Path to environment file (default: ./.env)
  --project-name <name>       Docker Compose project name override
  --domain <domain>           Public domain for automatic HTTPS (e.g. carmen.example.com)
  --http-port <port>          Host HTTP port mapped to Caddy :80 (default: 80)
  --https-port <port>         Host HTTPS port mapped to Caddy :443 (default: 443)
  --preview-port <port>       Host Preview port mapped to Caddy :8443 (default: 8443)
  --with-redis                Enable optional Redis profile (distributed rate limiting/quotas)
  --with-pgbouncer            Enable optional PgBouncer connection pooler profile
  --with-remote-runner        Enable optional isolated RemoteRunner profile
  --install-prereqs           Attempt to install missing Docker prerequisites automatically
  --admin-email <email>       Admin email for initial bootstrap or 'admin' command
  --admin-password <pass>     Admin password (min 8 chars; prefer ADMIN_PASSWORD env var)
  --admin-name <name>         Admin display name (default: Administrator)
  --skip-admin                Skip interactive admin prompt during install
  --no-browser                Do not open browser automatically after install
  --non-interactive           Disable interactive prompts (for CI / headless servers)
  --json                      Print JSON report for 'doctor' command
  --skip-network-check        Skip outbound registry connectivity check during install
  --skip-resource-check       Skip minimum RAM/disk check during install
  --skip-pull                 Skip 'git pull' during update (rebuild current checkout)
  --no-build                  Skip rebuilding the app Docker image during install/update
  --dir <path>                Backup output root directory (default: ./backups)
  --label <name>              Optional label appended to backup folder name
  --follow, -f                Follow log output (for 'logs' command)
  --tail <N>                  Number of log lines to display (default: 100)
  --confirm                   Confirm destructive restore operation
  --purge-data                Also remove persistent Docker volumes on uninstall
  --confirm-purge-data        Non-interactive confirmation for --purge-data
  -h, --help                  Show this help message

Examples:
  ./install.sh
  ./carmen.sh doctor
  ./carmen.sh doctor --json
  ./carmen.sh admin --admin-email admin@example.com
  ./carmen.sh install --with-redis --non-interactive --skip-admin --no-browser
  ./carmen.sh status
  ./carmen.sh backup
  ./carmen.sh restore ./backups/carmen-backup-20260101-120000 --confirm
  ./carmen.sh update
EOF
}

# ── Argument parsing ──────────────────────────────────────────────────────────
if [ $# -lt 1 ]; then
  print_help
  exit 1
fi

COMMAND="$1"
shift

case "$COMMAND" in
  -h|--help|help)
    print_help
    exit 0
    ;;
esac

while [ $# -gt 0 ]; do
  case "$1" in
    --env-file)
      [ $# -ge 2 ] || die "--env-file requires a path."
      ENV_FILE="$2"; shift 2 ;;
    --project-name)
      [ $# -ge 2 ] || die "--project-name requires a value."
      PROJECT_NAME="$2"; shift 2 ;;
    --domain)
      [ $# -ge 2 ] || die "--domain requires a hostname."
      CUSTOM_DOMAIN="$2"; shift 2 ;;
    --http-port)
      [ $# -ge 2 ] || die "--http-port requires a port number."
      CUSTOM_HTTP_PORT="$2"; shift 2 ;;
    --https-port)
      [ $# -ge 2 ] || die "--https-port requires a port number."
      CUSTOM_HTTPS_PORT="$2"; shift 2 ;;
    --preview-port)
      [ $# -ge 2 ] || die "--preview-port requires a port number."
      CUSTOM_PREVIEW_PORT="$2"; shift 2 ;;
    --with-redis)
      WITH_REDIS=1; shift ;;
    --with-pgbouncer)
      WITH_PGBOUNCER=1; shift ;;
    --with-remote-runner)
      WITH_REMOTE_RUNNER=1; shift ;;
    --install-prereqs)
      INSTALL_PREREQS=1; shift ;;
    --admin-email)
      [ $# -ge 2 ] || die "--admin-email requires an email address."
      ADMIN_EMAIL_ARG="$2"; shift 2 ;;
    --admin-password)
      [ $# -ge 2 ] || die "--admin-password requires a password."
      ADMIN_PASSWORD_ARG="$2"; shift 2 ;;
    --admin-name)
      [ $# -ge 2 ] || die "--admin-name requires a name."
      ADMIN_NAME_ARG="$2"; shift 2 ;;
    --skip-admin)
      SKIP_ADMIN=1; shift ;;
    --no-browser)
      NO_BROWSER=1; shift ;;
    --non-interactive)
      NON_INTERACTIVE=1; shift ;;
    --json)
      DOCTOR_JSON=1; shift ;;
    --skip-network-check)
      SKIP_NETWORK_CHECK=1; shift ;;
    --skip-resource-check)
      SKIP_RESOURCE_CHECK=1; shift ;;
    --skip-pull)
      SKIP_PULL=1; shift ;;
    --no-build)
      NO_BUILD=1; shift ;;
    --dir)
      [ $# -ge 2 ] || die "--dir requires a directory path."
      BACKUP_DIR="$2"; shift 2 ;;
    --label)
      [ $# -ge 2 ] || die "--label requires a label."
      BACKUP_LABEL="$2"; shift 2 ;;
    --follow|-f)
      LOG_FOLLOW=1; shift ;;
    --tail)
      [ $# -ge 2 ] || die "--tail requires a number."
      LOG_TAIL="$2"; shift 2 ;;
    --confirm)
      CONFIRM_ACTION=1; shift ;;
    --purge-data)
      PURGE_DATA=1; shift ;;
    --confirm-purge-data)
      CONFIRM_PURGE_DATA=1; shift ;;
    -h|--help)
      print_help; exit 0 ;;
    *)
      EXTRA_ARGS+=("$1"); shift ;;
  esac
done

# Resolve relative paths against the caller's original working directory
case "$ENV_FILE" in
  /*) ;;
  *)  ENV_FILE="$ORIG_PWD/$ENV_FILE" ;;
esac
if [ -n "$BACKUP_DIR" ]; then
  case "$BACKUP_DIR" in
    /*) ;;
    *)  BACKUP_DIR="$ORIG_PWD/$BACKUP_DIR" ;;
  esac
fi

# ── Secret & .env Helpers (NEVER print secret values) ─────────────────────────
generate_hex_secret() {
  local bytes="${1:-32}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
    return
  fi
  if command -v python3 >/dev/null 2>&1; then
    python3 -c "import secrets; print(secrets.token_hex($bytes))"
    return
  fi
  if [ -r /dev/urandom ]; then
    od -An -tx1 -N "$bytes" /dev/urandom | tr -d ' \n'
    printf '\n'
    return
  fi
  die "Cannot generate cryptographically secure secrets (openssl, python3, and /dev/urandom unavailable)." \
      "Install openssl (e.g. 'sudo apt-get install -y openssl') and retry."
}

read_env_value() {
  local key="$1"
  local file="$2"
  [ -f "$file" ] || return 0
  local line
  line="$(grep -E "^[[:space:]]*${key}=" "$file" | tail -n 1 || true)"
  [ -n "$line" ] || return 0
  local val="${line#*=}"
  # Trim trailing CR and surrounding matching quotes
  val="${val%$'\r'}"
  if [[ "$val" == \"*\" && "$val" == *\" && ${#val} -ge 2 ]]; then
    val="${val:1:${#val}-2}"
  elif [[ "$val" == \'*\' && "$val" == *\' && ${#val} -ge 2 ]]; then
    val="${val:1:${#val}-2}"
  fi
  printf '%s' "$val"
}

upsert_env_value() {
  local key="$1"
  local val="$2"
  local file="$3"
  local tmp="${file}.tmp.$$"
  if [ -f "$file" ] && grep -Eq "^[[:space:]]*${key}=" "$file"; then
    K="$key" V="$val" awk '
      BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"]; replaced = 0 }
      {
        if ($0 ~ "^[[:space:]]*" k "=") {
          if (!replaced) {
            print k "=" v
            replaced = 1
          }
          next
        }
        print $0
      }
    ' "$file" > "$tmp"
  else
    if [ -f "$file" ]; then
      cp "$file" "$tmp"
    else
      : > "$tmp"
    fi
    printf '%s=%s\n' "$key" "$val" >> "$tmp"
  fi
  chmod 600 "$tmp" 2>/dev/null || true
  mv "$tmp" "$file"
  chmod 600 "$file" 2>/dev/null || true
}

is_placeholder_secret() {
  local val="$1"
  [ -n "$val" ] || return 0
  local lower
  lower="$(printf '%s' "$val" | tr '[:upper:]' '[:lower:]')"
  case "$lower" in
    *change-me*|*change_me*|*changeme*|*replace-me*|*replace_me*|*your-secret*|*your_secret*|*your-key*|*your_key*|*your-password*|*your_password*|*ganti-dengan*|*ganti_dengan*)
      return 0 ;;
    example*|secret*|password*|test*|dummy*|default*|123456*)
      return 0 ;;
  esac
  # Reject low-diversity strings (< 6 distinct characters)
  local distinct
  distinct="$(printf '%s' "$val" | fold -w1 | sort -u | wc -l | tr -d ' ')"
  if [ "${distinct:-0}" -lt 6 ]; then
    return 0
  fi
  return 1
}

is_valid_port() {
  local p="$1"
  [[ "$p" =~ ^[0-9]+$ ]] && [ "$p" -ge 1 ] && [ "$p" -le 65535 ]
}

is_port_in_use() {
  local port="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "(^|:)${port}$" && return 0
    return 1
  elif command -v lsof >/dev/null 2>&1; then
    lsof -iTCP:"$port" -sTCP:LISTEN -Pn >/dev/null 2>&1 && return 0
    return 1
  elif command -v netstat >/dev/null 2>&1; then
    netstat -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "(^|:)${port}$" && return 0
    return 1
  fi
  return 1
}

is_port_owned_by_carmen() {
  local port="$1"
  local cid
  cid="$(compose_cmd ps -q caddy 2>/dev/null || true)"
  [ -n "$cid" ] || return 1
  docker port "$cid" 2>/dev/null | grep -Eq ":${port}$"
}

find_free_port() {
  local candidate
  for candidate in "$@"; do
    if ! is_port_in_use "$candidate"; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  return 1
}

# ── Docker & Compose Helpers ──────────────────────────────────────────────────
check_docker_prereqs() {
  if ! command -v docker >/dev/null 2>&1; then
    die "Docker is not installed or not on PATH." \
        "Install Docker Engine / Docker Desktop (https://docs.docker.com/get-docker/) and re-run ./install.sh."
  fi

  if ! docker info >/dev/null 2>&1; then
    die "Docker daemon is not running or current user lacks permission to access Docker." \
        "Start Docker ('sudo systemctl start docker' on Ubuntu/Linux or start Docker Desktop), ensure your user is in the 'docker' group ('sudo usermod -aG docker \$USER' then re-login), and retry."
  fi

  if ! docker compose version >/dev/null 2>&1; then
    die "Docker Compose v2 plugin ('docker compose') is not installed." \
        "Install the Docker Compose plugin ('sudo apt-get install -y docker-compose-plugin' on Ubuntu) and retry."
  fi
  ok "Docker and Docker Compose are available ($(docker --version | head -n 1); $(docker compose version | head -n 1))."
}

check_system_resources() {
  if [ "$SKIP_RESOURCE_CHECK" -eq 1 ]; then
    warn "Skipping RAM and disk resource checks (--skip-resource-check)."
    return 0
  fi

  # Check RAM (Linux /proc/meminfo or macOS sysctl)
  local mem_mb=0
  if [ -r /proc/meminfo ]; then
    local mem_kb
    mem_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
    mem_mb=$(( ${mem_kb:-0} / 1024 ))
  elif command -v sysctl >/dev/null 2>&1; then
    local mem_bytes
    mem_bytes="$(sysctl -n hw.memsize 2>/dev/null || echo 0)"
    mem_mb=$(( ${mem_bytes:-0} / 1024 / 1024 ))
  fi

  if [ "$mem_mb" -gt 0 ]; then
    if [ "$mem_mb" -lt 1024 ]; then
      die "Detected only ${mem_mb} MB of RAM (minimum 1024 MB required; 4096 MB+ recommended for Chromium & sandboxes)." \
          "Free memory or allocate at least 2-4 GB RAM to Docker, or pass --skip-resource-check to override."
    elif [ "$mem_mb" -lt 2048 ]; then
      warn "Detected ${mem_mb} MB of RAM. CARMEN works best with at least 4 GB RAM when running browser verification and sandboxes."
    else
      ok "Available system memory: ${mem_mb} MB."
    fi
  fi

  # Check free disk space in repo directory
  local avail_mb
  avail_mb="$(df -Pm "$SCRIPT_DIR" 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
  if [ "${avail_mb:-0}" -gt 0 ]; then
    if [ "$avail_mb" -lt 2048 ]; then
      die "Only ${avail_mb} MB free disk space on $(pwd) (minimum 2048 MB required; 5 GB+ recommended for Docker images and volumes)." \
          "Free disk space (e.g. 'docker system prune') or pass --skip-resource-check to override."
    elif [ "$avail_mb" -lt 5120 ]; then
      warn "Free disk space is ${avail_mb} MB (5 GB+ recommended for smooth image builds and database growth)."
    else
      ok "Available disk space: ${avail_mb} MB."
    fi
  fi
}

check_network_connectivity() {
  if [ "$SKIP_NETWORK_CHECK" -eq 1 ]; then
    warn "Skipping outbound network check (--skip-network-check)."
    return 0
  fi

  # If base images are already present locally, offline installs can succeed
  if docker image inspect postgres:16-alpine >/dev/null 2>&1 \
     && docker image inspect caddy:2-alpine >/dev/null 2>&1 \
     && docker image inspect node:22-bookworm-slim >/dev/null 2>&1; then
    ok "Required Docker base images are already cached locally."
    return 0
  fi

  if command -v curl >/dev/null 2>&1; then
    if curl -fsSIL --connect-timeout 5 --max-time 10 https://registry-1.docker.io/v2/ >/dev/null 2>&1 \
       || curl -sSI --connect-timeout 5 --max-time 10 https://registry-1.docker.io/v2/ | grep -Eq "HTTP/.* (200|401)"; then
      ok "Network connectivity to Docker Hub verified."
      return 0
    fi
    warn "Could not reach https://registry-1.docker.io/v2/ directly. Continuing in case a mirror/proxy or local cache is configured."
  else
    info "curl not found; skipping preflight registry connectivity probe."
  fi
}

get_active_profiles() {
  local profiles=()
  local env_redis_url=""
  local env_pgbouncer=""
  local env_runtime_adapter=""
  if [ -f "$ENV_FILE" ]; then
    env_redis_url="$(read_env_value REDIS_URL "$ENV_FILE")"
    env_pgbouncer="$(read_env_value PGBOUNCER_ENABLED "$ENV_FILE")"
    env_runtime_adapter="$(read_env_value CARMEN_RUNTIME_ADAPTER "$ENV_FILE")"
  fi

  if [ "$WITH_REDIS" -eq 1 ] || [[ "$env_redis_url" == *"://redis:"* || "$env_redis_url" == *"@redis:"* ]]; then
    profiles+=(--profile redis)
  fi
  if [ "$WITH_PGBOUNCER" -eq 1 ] || [ "$env_pgbouncer" = "1" ] || [ "$env_pgbouncer" = "true" ]; then
    profiles+=(--profile pgbouncer)
  fi
  if [ "$WITH_REMOTE_RUNNER" -eq 1 ] || [ "$env_runtime_adapter" = "remote-runner" ]; then
    profiles+=(--profile remote-runner)
  fi
  if [ ${#profiles[@]} -gt 0 ]; then
    printf '%s\n' "${profiles[@]}"
  fi
}

compose_cmd() {
  local args=(docker compose)
  if [ -n "$PROJECT_NAME" ]; then
    args+=(-p "$PROJECT_NAME")
  fi
  if [ -f "$ENV_FILE" ]; then
    args+=(--env-file "$ENV_FILE")
  fi
  local p
  while IFS= read -r p; do
    [ -n "$p" ] && args+=("$p")
  done < <(get_active_profiles)
  CARMEN_ENV_FILE="$ENV_FILE" "${args[@]}" "$@"
}

get_compose_project_name() {
  if [ -n "$PROJECT_NAME" ]; then
    printf '%s' "$PROJECT_NAME"
    return
  fi
  # Match Docker Compose default project name (lowercased alphanumeric basename)
  basename "$SCRIPT_DIR" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9_-]//g'
}

get_volume_name() {
  local logical="$1"
  local proj
  proj="$(get_compose_project_name)"
  # Prefer actual volume inspected from running/created compose container if available
  local inspected=""
  if [ "$logical" = "carmen_data" ]; then
    local cid
    cid="$(compose_cmd ps -aq app 2>/dev/null | head -n 1 || true)"
    if [ -n "$cid" ]; then
      inspected="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' "$cid" 2>/dev/null || true)"
    fi
  fi
  if [ -n "$inspected" ]; then
    printf '%s' "$inspected"
  else
    printf '%s_%s' "$proj" "$logical"
  fi
}

# ── Environment Initialization & Validation ───────────────────────────────────
prepare_env_file() {
  local created_fresh=0
  if [ ! -f "$ENV_FILE" ]; then
    [ -f "$SCRIPT_DIR/.env.example" ] || die ".env.example is missing in $SCRIPT_DIR."
    mkdir -p "$(dirname "$ENV_FILE")"
    cp "$SCRIPT_DIR/.env.example" "$ENV_FILE"
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    created_fresh=1
    ok "Created $(basename "$ENV_FILE") from .env.example with restrictive permissions (0600)."
  else
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    ok "Preserving existing environment file: $ENV_FILE (existing user settings and secrets will not be overwritten)."
  fi

  # Fill required secrets ONLY when missing or empty (idempotent!)
  local pg_user pg_db pg_pass enc_secret sess_secret prev_secret db_url
  pg_user="$(read_env_value POSTGRES_USER "$ENV_FILE")"
  [ -n "$pg_user" ] || { pg_user="carmen"; upsert_env_value POSTGRES_USER "$pg_user" "$ENV_FILE"; }

  pg_db="$(read_env_value POSTGRES_DB "$ENV_FILE")"
  [ -n "$pg_db" ] || { pg_db="carmen"; upsert_env_value POSTGRES_DB "$pg_db" "$ENV_FILE"; }

  pg_pass="$(read_env_value POSTGRES_PASSWORD "$ENV_FILE")"
  if [ -z "$pg_pass" ]; then
    pg_pass="$(generate_hex_secret 24)"
    upsert_env_value POSTGRES_PASSWORD "$pg_pass" "$ENV_FILE"
    ok "Generated strong random POSTGRES_PASSWORD (stored in env file, not displayed)."
  fi

  enc_secret="$(read_env_value ENCRYPTION_SECRET "$ENV_FILE")"
  if [ -z "$enc_secret" ]; then
    enc_secret="$(generate_hex_secret 32)"
    upsert_env_value ENCRYPTION_SECRET "$enc_secret" "$ENV_FILE"
    ok "Generated strong random ENCRYPTION_SECRET (stored in env file, not displayed)."
  fi

  sess_secret="$(read_env_value SESSION_SECRET "$ENV_FILE")"
  if [ -z "$sess_secret" ]; then
    sess_secret="$(generate_hex_secret 32)"
    upsert_env_value SESSION_SECRET "$sess_secret" "$ENV_FILE"
    ok "Generated strong random SESSION_SECRET (stored in env file, not displayed)."
  fi

  prev_secret="$(read_env_value PREVIEW_TOKEN_SECRET "$ENV_FILE")"
  if [ -z "$prev_secret" ]; then
    prev_secret="$(generate_hex_secret 32)"
    upsert_env_value PREVIEW_TOKEN_SECRET "$prev_secret" "$ENV_FILE"
    ok "Generated strong random PREVIEW_TOKEN_SECRET (stored in env file, not displayed)."
  fi

  # Ensure PostgreSQL driver & DATABASE_URL are wired for Docker Compose unless user configured external DB
  upsert_env_value CARMEN_DB_DRIVER "postgres" "$ENV_FILE"
  db_url="$(read_env_value DATABASE_URL "$ENV_FILE")"
  if [ -z "$db_url" ]; then
    db_url="postgresql://${pg_user}:${pg_pass}@postgres:5432/${pg_db}"
    upsert_env_value DATABASE_URL "$db_url" "$ENV_FILE"
    ok "Configured DATABASE_URL for internal PostgreSQL 16 container."
  fi

  # For internal Docker Compose postgres container, default PGSSLMODE=disable + PGSSL_ALLOW_INSECURE_IN_PROD=1
  if [[ "$db_url" == *"@postgres:"* || "$db_url" == *"@pgbouncer:"* ]]; then
    local pg_ssl pg_allow
    pg_ssl="$(read_env_value PGSSLMODE "$ENV_FILE")"
    pg_allow="$(read_env_value PGSSL_ALLOW_INSECURE_IN_PROD "$ENV_FILE")"
    [ -n "$pg_ssl" ] || upsert_env_value PGSSLMODE "disable" "$ENV_FILE"
    [ -n "$pg_allow" ] || upsert_env_value PGSSL_ALLOW_INSECURE_IN_PROD "1" "$ENV_FILE"
  fi

  # Docker Compose runs the app behind Caddy reverse proxy (1 trusted hop)
  if [ "$created_fresh" -eq 1 ]; then
    upsert_env_value CARMEN_TRUST_PROXY "1" "$ENV_FILE"
  fi

  # Optional Redis profile wiring
  if [ "$WITH_REDIS" -eq 1 ]; then
    local redis_url
    redis_url="$(read_env_value REDIS_URL "$ENV_FILE")"
    if [ -z "$redis_url" ]; then
      upsert_env_value REDIS_URL "redis://redis:6379" "$ENV_FILE"
      ok "Configured REDIS_URL=redis://redis:6379 for Redis profile."
    fi
  fi

  # Optional PgBouncer profile wiring
  if [ "$WITH_PGBOUNCER" -eq 1 ]; then
    upsert_env_value PGBOUNCER_ENABLED "1" "$ENV_FILE"
    local direct_url
    direct_url="$(read_env_value DIRECT_URL "$ENV_FILE")"
    [ -n "$direct_url" ] || upsert_env_value DIRECT_URL "postgresql://${pg_user}:${pg_pass}@postgres:5432/${pg_db}" "$ENV_FILE"
    if [[ "$db_url" == *"@postgres:5432/"* ]]; then
      upsert_env_value DATABASE_URL "postgresql://${pg_user}:${pg_pass}@pgbouncer:5432/${pg_db}" "$ENV_FILE"
    fi
  fi

  # Optional RemoteRunner profile wiring
  if [ "$WITH_REMOTE_RUNNER" -eq 1 ]; then
    local rr_tok rr_url
    rr_tok="$(read_env_value CARMEN_REMOTE_RUNTIME_TOKEN "$ENV_FILE")"
    if [ -z "$rr_tok" ]; then
      rr_tok="$(generate_hex_secret 24)"
      upsert_env_value CARMEN_REMOTE_RUNTIME_TOKEN "$rr_tok" "$ENV_FILE"
      ok "Generated strong random CARMEN_REMOTE_RUNTIME_TOKEN."
    fi
    rr_url="$(read_env_value CARMEN_REMOTE_RUNTIME_URL "$ENV_FILE")"
    if [ -z "$rr_url" ]; then
      upsert_env_value CARMEN_REMOTE_RUNTIME_URL "http://remote-runner:8787" "$ENV_FILE"
      upsert_env_value CARMEN_REMOTE_RUNTIME_ALLOW_INTERNAL_HTTP "1" "$ENV_FILE"
    elif [[ "$rr_url" == http://remote-runner:* || "$rr_url" == "http://remote-runner" ]]; then
      upsert_env_value CARMEN_REMOTE_RUNTIME_ALLOW_INTERNAL_HTTP "1" "$ENV_FILE"
    fi
    upsert_env_value CARMEN_RUNTIME_ADAPTER "remote-runner" "$ENV_FILE"
  fi

  # Domain & Port configuration + automatic local conflict resolution
  if [ -n "$CUSTOM_DOMAIN" ]; then
    upsert_env_value CARMEN_DOMAIN "$CUSTOM_DOMAIN" "$ENV_FILE"
  fi
  if [ -n "$CUSTOM_HTTP_PORT" ]; then
    is_valid_port "$CUSTOM_HTTP_PORT" || die "Invalid --http-port: $CUSTOM_HTTP_PORT"
    upsert_env_value CARMEN_HTTP_PORT "$CUSTOM_HTTP_PORT" "$ENV_FILE"
  fi
  if [ -n "$CUSTOM_HTTPS_PORT" ]; then
    is_valid_port "$CUSTOM_HTTPS_PORT" || die "Invalid --https-port: $CUSTOM_HTTPS_PORT"
    upsert_env_value CARMEN_HTTPS_PORT "$CUSTOM_HTTPS_PORT" "$ENV_FILE"
  fi
  if [ -n "$CUSTOM_PREVIEW_PORT" ]; then
    is_valid_port "$CUSTOM_PREVIEW_PORT" || die "Invalid --preview-port: $CUSTOM_PREVIEW_PORT"
    upsert_env_value PREVIEW_HTTPS_PORT "$CUSTOM_PREVIEW_PORT" "$ENV_FILE"
  fi

  local domain http_port https_port preview_port
  domain="$(read_env_value CARMEN_DOMAIN "$ENV_FILE")"
  http_port="$(read_env_value CARMEN_HTTP_PORT "$ENV_FILE")"
  https_port="$(read_env_value CARMEN_HTTPS_PORT "$ENV_FILE")"
  preview_port="$(read_env_value PREVIEW_HTTPS_PORT "$ENV_FILE")"
  [ -n "$http_port" ] || http_port="80"
  [ -n "$https_port" ] || https_port="443"
  [ -n "$preview_port" ] || preview_port="8443"

  # Check port conflicts (auto-select safe fallback on fresh local install)
  if is_port_in_use "$http_port" && ! is_port_owned_by_carmen "$http_port"; then
    if [ "$created_fresh" -eq 1 ] && [ -z "$domain" ] && [ -z "$CUSTOM_HTTP_PORT" ]; then
      local free_http
      free_http="$(find_free_port 8080 8081 8088 8090 3000 3080)" || die "Ports 80 and fallback HTTP ports are all in use." "Specify a free port with --http-port <port>."
      warn "Port $http_port is already in use on this machine. Automatically using HTTP port $free_http."
      http_port="$free_http"
      upsert_env_value CARMEN_HTTP_PORT "$http_port" "$ENV_FILE"
    else
      die "Port $http_port (CARMEN_HTTP_PORT) is already in use by another process." \
          "Stop the conflicting service or set CARMEN_HTTP_PORT=<free-port> in $ENV_FILE (or pass --http-port <port>)."
    fi
  fi

  if is_port_in_use "$https_port" && ! is_port_owned_by_carmen "$https_port"; then
    if [ "$created_fresh" -eq 1 ] && [ -z "$domain" ] && [ -z "$CUSTOM_HTTPS_PORT" ]; then
      local free_https
      free_https="$(find_free_port 8444 8445 9443 10443)" || die "Port 443 and fallback HTTPS ports are all in use." "Specify a free port with --https-port <port>."
      warn "Port $https_port is already in use. Automatically using HTTPS port $free_https."
      https_port="$free_https"
      upsert_env_value CARMEN_HTTPS_PORT "$https_port" "$ENV_FILE"
    else
      die "Port $https_port (CARMEN_HTTPS_PORT) is already in use by another process." \
          "Stop the conflicting service or set CARMEN_HTTPS_PORT=<free-port> in $ENV_FILE."
    fi
  fi

  if is_port_in_use "$preview_port" && ! is_port_owned_by_carmen "$preview_port"; then
    if [ "$created_fresh" -eq 1 ] && [ -z "$domain" ] && [ -z "$CUSTOM_PREVIEW_PORT" ]; then
      local free_prev
      free_prev="$(find_free_port 8446 8447 8448 9444)" || die "Port 8443 and fallback preview ports are all in use." "Specify a free port with --preview-port <port>."
      warn "Port $preview_port is already in use. Automatically using preview port $free_prev."
      preview_port="$free_prev"
      upsert_env_value PREVIEW_HTTPS_PORT "$preview_port" "$ENV_FILE"
    else
      die "Port $preview_port (PREVIEW_HTTPS_PORT) is already in use by another process." \
          "Stop the conflicting service or set PREVIEW_HTTPS_PORT=<free-port> in $ENV_FILE."
    fi
  fi

  # Compute default APP_URL if blank or when --domain / --http-port was explicitly supplied
  local app_url
  app_url="$(read_env_value APP_URL "$ENV_FILE")"
  if [ -z "$app_url" ] || [ -n "$CUSTOM_DOMAIN" ] || [ -n "$CUSTOM_HTTP_PORT" ]; then
    if [ -n "$domain" ] && [ "$domain" != "localhost" ]; then
      if [[ "$domain" == http://* || "$domain" == https://* ]]; then
        app_url="$domain"
      else
        app_url="https://${domain}"
      fi
    else
      if [ "$http_port" = "80" ]; then
        app_url="http://localhost"
      else
        app_url="http://localhost:${http_port}"
      fi
    fi
    upsert_env_value APP_URL "$app_url" "$ENV_FILE"
  fi
}

validate_env_file() {
  [ -f "$ENV_FILE" ] || die "Environment file not found: $ENV_FILE" "Run './install.sh' first."

  local errors=0
  local pg_pass enc_secret sess_secret db_url db_driver http_port https_port preview_port

  db_driver="$(read_env_value CARMEN_DB_DRIVER "$ENV_FILE")"
  if [ -n "$db_driver" ] && [ "$db_driver" != "postgres" ]; then
    err "CARMEN_DB_DRIVER must be 'postgres' (PostgreSQL 16+ is CARMEN's sole platform database)."
    errors=$((errors + 1))
  fi

  db_url="$(read_env_value DATABASE_URL "$ENV_FILE")"
  if [ -z "$db_url" ] || [[ ! "$db_url" =~ ^postgres(ql)?:// ]]; then
    err "DATABASE_URL is missing or not a valid postgresql:// connection string."
    errors=$((errors + 1))
  fi

  pg_pass="$(read_env_value POSTGRES_PASSWORD "$ENV_FILE")"
  if [ ${#pg_pass} -lt 12 ] || is_placeholder_secret "$pg_pass"; then
    err "POSTGRES_PASSWORD is missing, shorter than 12 characters, or looks like a placeholder."
    errors=$((errors + 1))
  fi

  enc_secret="$(read_env_value ENCRYPTION_SECRET "$ENV_FILE")"
  if [ ${#enc_secret} -lt 32 ] || is_placeholder_secret "$enc_secret"; then
    err "ENCRYPTION_SECRET must be at least 32 cryptographically random characters."
    errors=$((errors + 1))
  fi

  sess_secret="$(read_env_value SESSION_SECRET "$ENV_FILE")"
  if [ ${#sess_secret} -lt 32 ] || is_placeholder_secret "$sess_secret"; then
    err "SESSION_SECRET must be at least 32 cryptographically random characters."
    errors=$((errors + 1))
  fi

  http_port="$(read_env_value CARMEN_HTTP_PORT "$ENV_FILE")"
  https_port="$(read_env_value CARMEN_HTTPS_PORT "$ENV_FILE")"
  preview_port="$(read_env_value PREVIEW_HTTPS_PORT "$ENV_FILE")"
  for pair in "CARMEN_HTTP_PORT:${http_port:-80}" "CARMEN_HTTPS_PORT:${https_port:-443}" "PREVIEW_HTTPS_PORT:${preview_port:-8443}"; do
    local k="${pair%%:*}"
    local p="${pair#*:}"
    if ! is_valid_port "$p"; then
      err "$k has an invalid port value."
      errors=$((errors + 1))
    fi
  done

  if [ "$errors" -gt 0 ]; then
    die "Environment validation failed with $errors error(s) in $ENV_FILE." \
        "Fix the reported keys in $ENV_FILE or remove weak placeholder values and re-run ./install.sh."
  fi
  ok "Environment validation passed ($ENV_FILE)."
}

# ── Health Wait Helpers ───────────────────────────────────────────────────────
wait_for_service_healthy() {
  local service="$1"
  local timeout_sec="${2:-120}"
  local elapsed=0
  while [ "$elapsed" -lt "$timeout_sec" ]; do
    local cid status
    cid="$(compose_cmd ps -q "$service" 2>/dev/null | head -n 1 || true)"
    if [ -n "$cid" ]; then
      status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo "unknown")"
      if [ "$status" = "healthy" ]; then
        ok "Service '$service' is healthy."
        return 0
      fi
      if [ "$status" = "exited" ] || [ "$status" = "dead" ]; then
        err "Service '$service' exited unexpectedly."
        compose_cmd logs --tail 40 "$service" >&2 || true
        return 1
      fi
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done
  err "Timed out waiting for service '$service' to become healthy after ${timeout_sec}s."
  compose_cmd logs --tail 40 "$service" >&2 || true
  return 1
}

verify_http_health() {
  local http_port domain
  http_port="$(read_env_value CARMEN_HTTP_PORT "$ENV_FILE")"
  [ -n "$http_port" ] || http_port="80"
  domain="$(read_env_value CARMEN_DOMAIN "$ENV_FILE")"

  # Always verify internal app health inside container (works regardless of TLS/DNS)
  if ! compose_cmd exec -T app node -e "fetch('http://127.0.0.1:8080/api/health').then(async r=>{const t=await r.text(); if(!r.ok) process.exit(1); console.log(t);}).catch(()=>process.exit(1))" >/dev/null 2>&1; then
    die "CARMEN app health endpoint (/api/health) did not respond with HTTP 200." \
        "Inspect logs with './carmen.sh logs app'."
  fi
  ok "Application /api/health endpoint verified inside container."

  # Also verify through Caddy reverse proxy on local HTTP installs
  if [ -z "$domain" ] && command -v curl >/dev/null 2>&1; then
    local url="http://127.0.0.1:${http_port}/api/health"
    local attempts=0
    while [ "$attempts" -lt 15 ]; do
      if curl -fsS --max-time 5 "$url" >/dev/null 2>&1; then
        ok "Reverse proxy HTTP health check passed ($url)."
        return 0
      fi
      sleep 1
      attempts=$((attempts + 1))
    done
    warn "Direct container health passed, but proxy probe $url did not respond within 15s. Check './carmen.sh logs caddy'."
  fi
}

get_access_url() {
  local app_url domain http_port
  app_url="$(read_env_value APP_URL "$ENV_FILE")"
  if [ -n "$app_url" ]; then
    printf '%s' "$app_url"
    return
  fi
  domain="$(read_env_value CARMEN_DOMAIN "$ENV_FILE")"
  http_port="$(read_env_value CARMEN_HTTP_PORT "$ENV_FILE")"
  [ -n "$http_port" ] || http_port="80"
  if [ -n "$domain" ] && [ "$domain" != "localhost" ]; then
    printf 'https://%s' "$domain"
  elif [ "$http_port" = "80" ]; then
    printf 'http://localhost'
  else
    printf 'http://localhost:%s' "$http_port"
  fi
}

run_db_migrations() {
  info "Applying idempotent PostgreSQL schema and migrations..."
  compose_cmd run --rm --no-deps app ./node_modules/.bin/tsx server/db/runMigrations.ts
  ok "PostgreSQL schema and migrations verified."
}

is_profile_enabled_pgbouncer() {
  local v
  v="$(read_env_value PGBOUNCER_ENABLED "$ENV_FILE")"
  [ "$WITH_PGBOUNCER" -eq 1 ] || [ "$v" = "1" ] || [ "$v" = "true" ]
}

is_profile_enabled_remote_runner() {
  local v
  v="$(read_env_value CARMEN_RUNTIME_ADAPTER "$ENV_FILE")"
  [ "$WITH_REMOTE_RUNNER" -eq 1 ] || [ "$v" = "remote-runner" ]
}

build_app_images() {
  if is_profile_enabled_remote_runner; then
    compose_cmd build app remote-runner
  else
    compose_cmd build app
  fi
}

wait_for_optional_profiles() {
  if [ "$WITH_REDIS" -eq 1 ] || [[ "$(read_env_value REDIS_URL "$ENV_FILE")" == *"://redis:"* ]]; then
    wait_for_service_healthy redis 60 || warn "Redis service health check did not pass within 60s."
  fi
  if is_profile_enabled_pgbouncer; then
    wait_for_service_healthy pgbouncer 60 || die "PgBouncer service failed to become healthy." "Check './carmen.sh logs pgbouncer'."
  fi
  if is_profile_enabled_remote_runner; then
    wait_for_service_healthy remote-runner 90 || die "RemoteRunner service failed to become healthy." "Check './carmen.sh logs remote-runner'."
  fi
}

# ── Platform Detection, Doctor, Admin & Browser Helpers (Bash 3.2 safe) ───────
HOST_OS=""
HOST_DISTRO=""
HOST_VERSION=""
HOST_ARCH=""
HOST_MIN_VERSION_OK="unknown"
HOST_SUPPORTED_NOTE=""
HOST_INSTALL_DOCKER_CMD=""

to_lower_ascii() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

json_escape() {
  printf '%s' "$1" | tr '\t\n\r' '   ' | sed 's/\\/\\\\/g; s/"/\\"/g'
}

detect_host_platform() {
  local raw_os raw_arch os_release_file raw_id raw_id_like raw_ver major minor
  raw_os="${CARMEN_UNAME_S:-$(uname -s 2>/dev/null || echo unknown)}"
  raw_arch="${CARMEN_UNAME_M:-$(uname -m 2>/dev/null || echo unknown)}"
  os_release_file="${CARMEN_OS_RELEASE_FILE:-/etc/os-release}"

  case "$(to_lower_ascii "$raw_arch")" in
    x86_64|amd64) HOST_ARCH="x86_64" ;;
    arm64|aarch64) HOST_ARCH="arm64" ;;
    *) HOST_ARCH="$raw_arch" ;;
  esac

  case "$(to_lower_ascii "$raw_os")" in
    darwin)
      HOST_OS="macos"
      HOST_DISTRO="macos"
      HOST_VERSION="${CARMEN_MACOS_VERSION:-$(sw_vers -productVersion 2>/dev/null || echo unknown)}"
      HOST_INSTALL_DOCKER_CMD="brew install --cask docker"
      HOST_SUPPORTED_NOTE="Minimum: macOS 13 (Ventura)+ (${HOST_ARCH}), Docker Desktop 4.25+, Docker Compose v2.20+"
      major="${HOST_VERSION%%.*}"
      if printf '%s' "$major" | grep -Eq '^[0-9]+$'; then
        if [ "$major" -ge 13 ]; then HOST_MIN_VERSION_OK="true"; else HOST_MIN_VERSION_OK="false"; fi
      else
        HOST_MIN_VERSION_OK="unknown"
      fi
      ;;
    linux)
      HOST_OS="linux"
      raw_id=""
      raw_id_like=""
      raw_ver=""
      if [ -r "$os_release_file" ]; then
        raw_id="$(grep -E '^ID=' "$os_release_file" | head -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'" || true)"
        raw_id_like="$(grep -E '^ID_LIKE=' "$os_release_file" | head -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'" || true)"
        raw_ver="$(grep -E '^VERSION_ID=' "$os_release_file" | head -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'" || true)"
      fi
      raw_id="$(to_lower_ascii "$raw_id")"
      raw_id_like="$(to_lower_ascii "$raw_id_like")"
      HOST_VERSION="${raw_ver:-rolling}"
      major="${raw_ver%%.*}"
      minor=""
      case "$raw_ver" in
        *.*) minor="${raw_ver#*.}"; minor="${minor%%.*}" ;;
      esac

      case "$raw_id" in
        ubuntu)
          HOST_DISTRO="ubuntu"
          HOST_INSTALL_DOCKER_CMD='sudo apt-get update && sudo apt-get install -y ca-certificates curl gnupg && curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker "$USER"'
          HOST_SUPPORTED_NOTE="Minimum: Ubuntu 20.04 LTS+, Docker Engine 24+, Docker Compose v2.20+"
          if printf '%s' "$major" | grep -Eq '^[0-9]+$' && [ "$major" -ge 20 ]; then
            HOST_MIN_VERSION_OK="true"
          elif printf '%s' "$major" | grep -Eq '^[0-9]+$'; then
            HOST_MIN_VERSION_OK="false"
          fi
          ;;
        debian)
          HOST_DISTRO="debian"
          HOST_INSTALL_DOCKER_CMD='sudo apt-get update && sudo apt-get install -y ca-certificates curl gnupg && curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker "$USER"'
          HOST_SUPPORTED_NOTE="Minimum: Debian 11 (Bullseye)+, Docker Engine 24+, Docker Compose v2.20+"
          if printf '%s' "$major" | grep -Eq '^[0-9]+$' && [ "$major" -ge 11 ]; then
            HOST_MIN_VERSION_OK="true"
          elif printf '%s' "$major" | grep -Eq '^[0-9]+$'; then
            HOST_MIN_VERSION_OK="false"
          fi
          ;;
        fedora)
          HOST_DISTRO="fedora"
          HOST_INSTALL_DOCKER_CMD='sudo dnf -y install dnf-plugins-core && sudo dnf config-manager --add-repo https://download.docker.com/linux/fedora/docker-ce.repo && sudo dnf -y install docker-ce docker-ce-cli containerd.io docker-compose-plugin && sudo systemctl enable --now docker && sudo usermod -aG docker "$USER"'
          HOST_SUPPORTED_NOTE="Minimum: Fedora 39+, Docker Engine 24+, Docker Compose v2.20+"
          if printf '%s' "$major" | grep -Eq '^[0-9]+$' && [ "$major" -ge 39 ]; then
            HOST_MIN_VERSION_OK="true"
          elif printf '%s' "$major" | grep -Eq '^[0-9]+$'; then
            HOST_MIN_VERSION_OK="false"
          fi
          ;;
        arch|archarm|manjaro|endeavouros)
          HOST_DISTRO="arch"
          HOST_INSTALL_DOCKER_CMD='sudo pacman -Sy --noconfirm docker docker-compose && sudo systemctl enable --now docker && sudo usermod -aG docker "$USER"'
          HOST_SUPPORTED_NOTE="Minimum: Arch Linux (rolling), Docker Engine 24+, Docker Compose v2.20+"
          HOST_MIN_VERSION_OK="true"
          ;;
        *)
          case " $raw_id_like " in
            *" debian "*|*" ubuntu "*)
              HOST_DISTRO="debian"
              HOST_INSTALL_DOCKER_CMD='sudo apt-get update && sudo apt-get install -y ca-certificates curl gnupg && curl -fsSL https://get.docker.com | sh && sudo usermod -aG docker "$USER"'
              HOST_SUPPORTED_NOTE="Debian/Ubuntu derivative; minimum equivalent Debian 11+ / Ubuntu 20.04+"
              ;;
            *" fedora "*|*" rhel "*)
              HOST_DISTRO="fedora"
              HOST_INSTALL_DOCKER_CMD='sudo dnf -y install dnf-plugins-core && sudo dnf config-manager --add-repo https://download.docker.com/linux/fedora/docker-ce.repo && sudo dnf -y install docker-ce docker-ce-cli containerd.io docker-compose-plugin && sudo systemctl enable --now docker && sudo usermod -aG docker "$USER"'
              HOST_SUPPORTED_NOTE="Fedora/RHEL derivative; minimum equivalent Fedora 39+"
              ;;
            *" arch "*)
              HOST_DISTRO="arch"
              HOST_INSTALL_DOCKER_CMD='sudo pacman -Sy --noconfirm docker docker-compose && sudo systemctl enable --now docker && sudo usermod -aG docker "$USER"'
              HOST_SUPPORTED_NOTE="Arch derivative; Docker Engine 24+, Docker Compose v2.20+"
              ;;
            *)
              HOST_DISTRO="linux-other"
              HOST_INSTALL_DOCKER_CMD="curl -fsSL https://get.docker.com | sh"
              HOST_SUPPORTED_NOTE="Generic Linux (${raw_id:-unknown}); Docker Engine 24+, Docker Compose v2.20+ required"
              ;;
          esac
          ;;
      esac
      ;;
    *)
      HOST_OS="unknown"
      HOST_DISTRO="unknown"
      HOST_VERSION="unknown"
      HOST_INSTALL_DOCKER_CMD="https://docs.docker.com/get-docker/"
      HOST_SUPPORTED_NOTE="Supported: Ubuntu 20.04+, Debian 11+, Fedora 39+, Arch Linux, macOS 13+ (Intel/Apple Silicon), Windows 10/11 (use install.ps1)"
      ;;
  esac
}

get_cpu_cores() {
  if command -v nproc >/dev/null 2>&1; then
    nproc 2>/dev/null || echo 0
  elif command -v sysctl >/dev/null 2>&1; then
    sysctl -n hw.ncpu 2>/dev/null || echo 0
  else
    echo 0
  fi
}

get_system_ram_mb() {
  if [ -r /proc/meminfo ]; then
    local mem_kb
    mem_kb="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo)"
    echo $(( ${mem_kb:-0} / 1024 ))
  elif command -v sysctl >/dev/null 2>&1; then
    local mem_bytes
    mem_bytes="$(sysctl -n hw.memsize 2>/dev/null || echo 0)"
    echo $(( ${mem_bytes:-0} / 1024 / 1024 ))
  else
    echo 0
  fi
}

get_free_disk_mb() {
  df -Pm "$SCRIPT_DIR" 2>/dev/null | awk 'NR==2 {print $4}' || echo 0
}

offer_install_missing_prereq() {
  local reason="$1"
  detect_host_platform
  warn "$reason"
  info "Detected platform: ${HOST_OS} / ${HOST_DISTRO} ${HOST_VERSION} (${HOST_ARCH})"
  info "$HOST_SUPPORTED_NOTE"
  info "Recommended install command:"
  info "  $HOST_INSTALL_DOCKER_CMD"

  local should_install=0
  if [ "$INSTALL_PREREQS" -eq 1 ]; then
    should_install=1
  elif [ -t 0 ] && [ "$NON_INTERACTIVE" -eq 0 ]; then
    local reply=""
    printf "Install missing Docker prerequisites now using the command above? [y/N]: "
    read -r reply || true
    case "$(to_lower_ascii "$reply")" in
      y|yes) should_install=1 ;;
    esac
  fi

  if [ "$should_install" -eq 1 ]; then
    step "Installing missing prerequisites for ${HOST_DISTRO} (${HOST_ARCH})"
    if [ "$HOST_OS" = "macos" ]; then
      if command -v brew >/dev/null 2>&1; then
        brew install --cask docker || die "Homebrew Docker Desktop installation failed." "Download Docker Desktop from https://docs.docker.com/desktop/install/mac-install/ and launch it."
        ok "Docker Desktop installed. Launch Docker Desktop from Applications, wait until running, then re-run ./install.sh."
        exit 0
      else
        die "Homebrew is not installed on macOS." "Install Homebrew (https://brew.sh) or download Docker Desktop for macOS (${HOST_ARCH}): https://docs.docker.com/desktop/install/mac-install/"
      fi
    elif [ "$HOST_DISTRO" = "ubuntu" ] || [ "$HOST_DISTRO" = "debian" ] || [ "$HOST_DISTRO" = "fedora" ] || [ "$HOST_DISTRO" = "arch" ]; then
      sh -c "$HOST_INSTALL_DOCKER_CMD" || die "Automatic Docker installation failed on ${HOST_DISTRO}." "Run manually: $HOST_INSTALL_DOCKER_CMD"
    else
      die "Unsupported automatic installer distro: ${HOST_DISTRO}." "Install Docker manually from https://docs.docker.com/get-docker/ and re-run ./install.sh."
    fi
  else
    die "$reason" "Run: $HOST_INSTALL_DOCKER_CMD (or re-run with --install-prereqs)."
  fi
}

print_capability_report() {
  detect_host_platform
  local ram_mb cpu_cores disk_mb docker_ok compose_ok sandbox_status sandbox_reason chromium_status chromium_reason skills_status skills_reason
  ram_mb="$(get_system_ram_mb)"
  cpu_cores="$(get_cpu_cores)"
  disk_mb="$(get_free_disk_mb)"
  docker_ok="no"
  compose_ok="no"
  if command -v "$DOCKER_BIN" >/dev/null 2>&1 && "$DOCKER_BIN" info >/dev/null 2>&1; then docker_ok="yes"; fi
  if [ "$docker_ok" = "yes" ] && "$DOCKER_BIN" compose version >/dev/null 2>&1; then compose_ok="yes"; fi

  if [ "$HOST_OS" = "macos" ]; then
    sandbox_status="VM_ISOLATED"
    sandbox_reason="On macOS (${HOST_ARCH}), Linux namespace isolation (unshare/seccomp) runs inside Docker Desktop's Linux VM rather than directly on the host kernel."
  elif [ "$docker_ok" = "yes" ]; then
    sandbox_status="FULL"
    sandbox_reason="Linux Docker Engine supports unshare/seccomp namespace isolation directly."
  else
    sandbox_status="BLOCKED"
    sandbox_reason="Docker Engine/daemon is not available or not running."
  fi

  if [ "${ram_mb:-0}" -ge 4096 ]; then
    chromium_status="FULL"
    chromium_reason="RAM ${ram_mb} MB meets recommended 4 GB+ for Headless Chromium verification."
  elif [ "${ram_mb:-0}" -ge 1024 ]; then
    chromium_status="WARN_LOW_RAM"
    chromium_reason="RAM ${ram_mb} MB is below the recommended 4096 MB; Chromium verifier stays enabled (no silent downgrade) but heavy builds may be slow. Solution: allocate 4 GB+ RAM."
  else
    chromium_status="BLOCKED"
    chromium_reason="RAM ${ram_mb} MB is below the 1024 MB hard floor."
  fi

  local bdir="" brepo=""
  if [ -f "$ENV_FILE" ]; then
    bdir="$(read_env_value CARMEN_BUILTIN_SKILLS_DIR "$ENV_FILE")"
    brepo="$(read_env_value CARMEN_BUILTIN_SKILLS_REPO_URL "$ENV_FILE")"
  fi
  if [ -n "$bdir" ] || [ -n "$brepo" ]; then
    skills_status="CONFIGURED"
    skills_reason="Built-in skills source configured (public CARMEN-skills repo requires no token; CARMEN_BUILTIN_SKILLS_GIT_TOKEN is only needed for a custom private fork)."
  else
    skills_status="OPTIONAL_NOT_CONFIGURED"
    skills_reason="Default public CARMEN-skills repo (https://github.com/randyponampi73-cpu/CARMEN-skills.git) can be enabled in .env without a token; set CARMEN_BUILTIN_SKILLS_GIT_TOKEN only for a custom private fork."
  fi

  printf "\n  Capability Report (no silent downgrade):\n"
  printf "    Platform           : %s / %s %s (%s) — %s CPU, %s MB RAM, %s MB disk free\n" \
    "$HOST_OS" "$HOST_DISTRO" "$HOST_VERSION" "$HOST_ARCH" "$cpu_cores" "$ram_mb" "$disk_mb"
  printf "    Minimum Spec       : %s\n" "$HOST_SUPPORTED_NOTE"
  printf "    Docker & Compose   : docker=%s, compose_v2=%s\n" "$docker_ok" "$compose_ok"
  printf "    OS Sandbox         : [%s] %s\n" "$sandbox_status" "$sandbox_reason"
  printf "    Chromium Verifier  : [%s] %s\n" "$chromium_status" "$chromium_reason"
  printf "    Built-in Skills    : [%s] %s\n" "$skills_status" "$skills_reason"
}

cmd_doctor() {
  detect_host_platform
  local ram_mb cpu_cores disk_mb docker_installed docker_running compose_v2 docker_ver compose_ver env_exists env_perm
  local issues=0
  local reasons=""

  ram_mb="$(get_system_ram_mb)"
  cpu_cores="$(get_cpu_cores)"
  disk_mb="$(get_free_disk_mb)"
  docker_installed="false"
  docker_running="false"
  compose_v2="false"
  docker_ver=""
  compose_ver=""

  if command -v "$DOCKER_BIN" >/dev/null 2>&1; then
    docker_installed="true"
    docker_ver="$("$DOCKER_BIN" --version 2>/dev/null | head -n 1 || true)"
    if "$DOCKER_BIN" info >/dev/null 2>&1; then
      docker_running="true"
      if "$DOCKER_BIN" compose version >/dev/null 2>&1; then
        compose_v2="true"
        compose_ver="$("$DOCKER_BIN" compose version 2>/dev/null | head -n 1 || true)"
      else
        issues=$((issues + 1))
        reasons="${reasons}Docker Compose v2 plugin missing; "
      fi
    else
      issues=$((issues + 1))
      reasons="${reasons}Docker daemon not running or permission denied; "
    fi
  else
    issues=$((issues + 1))
    reasons="${reasons}Docker not installed; "
  fi

  if [ "${ram_mb:-0}" -gt 0 ] && [ "$ram_mb" -lt 1024 ]; then
    issues=$((issues + 1))
    reasons="${reasons}RAM ${ram_mb} MB below 1024 MB minimum; "
  fi
  if [ "${disk_mb:-0}" -gt 0 ] && [ "$disk_mb" -lt 2048 ]; then
    issues=$((issues + 1))
    reasons="${reasons}Disk ${disk_mb} MB below 2048 MB minimum; "
  fi

  env_exists="false"
  env_perm="none"
  if [ -f "$ENV_FILE" ]; then
    env_exists="true"
    if stat -c '%a' "$ENV_FILE" >/dev/null 2>&1; then
      env_perm="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || echo unknown)"
    else
      env_perm="$(stat -f '%Lp' "$ENV_FILE" 2>/dev/null || echo unknown)"
    fi
  fi

  local sandbox_status="FULL"
  local chromium_status="FULL"
  if [ "$docker_running" != "true" ]; then
    sandbox_status="BLOCKED"
  elif [ "$HOST_OS" = "macos" ]; then
    sandbox_status="VM_ISOLATED"
  fi
  if [ "${ram_mb:-0}" -gt 0 ] && [ "$ram_mb" -lt 1024 ]; then
    chromium_status="BLOCKED"
  elif [ "${ram_mb:-0}" -gt 0 ] && [ "$ram_mb" -lt 4096 ]; then
    chromium_status="WARN_LOW_RAM"
  fi

  local ok_bool="true"
  if [ "$issues" -gt 0 ]; then ok_bool="false"; fi

  if [ "$DOCTOR_JSON" -eq 1 ]; then
    printf '{\n'
    printf '  "ok": %s,\n' "$ok_bool"
    printf '  "noSilentDowngrade": true,\n'
    printf '  "platform": {\n'
    printf '    "os": "%s",\n' "$(json_escape "$HOST_OS")"
    printf '    "distro": "%s",\n' "$(json_escape "$HOST_DISTRO")"
    printf '    "version": "%s",\n' "$(json_escape "$HOST_VERSION")"
    printf '    "arch": "%s",\n' "$(json_escape "$HOST_ARCH")"
    printf '    "minVersionOk": "%s",\n' "$(json_escape "$HOST_MIN_VERSION_OK")"
    printf '    "supportedNote": "%s",\n' "$(json_escape "$HOST_SUPPORTED_NOTE")"
    printf '    "installCommand": "%s"\n' "$(json_escape "$HOST_INSTALL_DOCKER_CMD")"
    printf '  },\n'
    printf '  "resources": { "cpuCores": %s, "ramMb": %s, "diskFreeMb": %s },\n' "${cpu_cores:-0}" "${ram_mb:-0}" "${disk_mb:-0}"
    printf '  "docker": { "installed": %s, "running": %s, "composeV2": %s, "version": "%s", "composeVersion": "%s" },\n' \
      "$docker_installed" "$docker_running" "$compose_v2" "$(json_escape "$docker_ver")" "$(json_escape "$compose_ver")"
    printf '  "env": { "path": "%s", "exists": %s, "mode": "%s" },\n' \
      "$(json_escape "$ENV_FILE")" "$env_exists" "$(json_escape "$env_perm")"
    printf '  "capabilities": { "osSandbox": "%s", "chromiumVerifier": "%s", "postgres16": %s },\n' \
      "$sandbox_status" "$chromium_status" "$docker_running"
    printf '  "issues": "%s"\n' "$(json_escape "$reasons")"
    printf '}\n'
  else
    step "CARMEN System Doctor"
    print_capability_report
    printf "    Env File           : exists=%s, mode=%s (%s)\n" "$env_exists" "$env_perm" "$ENV_FILE"
    if [ "$issues" -gt 0 ]; then
      err "Doctor found ${issues} blocking issue(s): ${reasons}"
      info "Remediation: $HOST_INSTALL_DOCKER_CMD"
    else
      ok "All required prerequisites are satisfied (no silent downgrade)."
    fi
  fi

  if [ "$issues" -gt 0 ]; then
    exit 1
  fi
}

bootstrap_admin_account() {
  if [ "$SKIP_ADMIN" -eq 1 ]; then
    info "Skipping admin bootstrap (--skip-admin)."
    return 0
  fi

  local email="${ADMIN_EMAIL_ARG:-${ADMIN_EMAIL:-}}"
  local pass="${ADMIN_PASSWORD_ARG:-${ADMIN_PASSWORD:-}}"
  local name="${ADMIN_NAME_ARG:-${ADMIN_NAME:-Administrator}}"

  if [ -z "$email" ] && [ -t 0 ] && [ "$NON_INTERACTIVE" -eq 0 ]; then
    printf "\nCreate or promote an initial admin account now? Enter email (or leave blank to skip): "
    read -r email || true
  fi
  if [ -z "$email" ]; then
    info "No admin email provided. You can create an admin later with: ./carmen.sh admin --admin-email you@example.com"
    return 0
  fi
  if [ -z "$pass" ] && [ -t 0 ] && [ "$NON_INTERACTIVE" -eq 0 ]; then
    printf "Admin password (min 8 chars, hidden input): "
    read -rs pass || true
    printf "\n"
  fi
  if [ "${#pass}" -lt 8 ]; then
    warn "Admin password must be at least 8 characters. Skipping admin creation; run './carmen.sh admin' later."
    return 0
  fi

  step "Creating or promoting admin account for ${email}"
  compose_cmd exec -T \
    -e "ADMIN_EMAIL=$email" \
    -e "ADMIN_PASSWORD=$pass" \
    -e "ADMIN_NAME=$name" \
    app ./node_modules/.bin/tsx scripts/create-admin.ts \
    || warn "Admin bootstrap command failed. You can retry with: ./carmen.sh admin --admin-email ${email}"
  unset pass
}

cmd_admin() {
  check_docker_prereqs
  validate_env_file
  SKIP_ADMIN=0
  NON_INTERACTIVE=0
  if [ -n "$ADMIN_EMAIL_ARG" ] || [ -n "${ADMIN_EMAIL:-}" ]; then
    bootstrap_admin_account
    return 0
  fi
  if [ ! -t 0 ]; then
    die "ADMIN_EMAIL and ADMIN_PASSWORD are required in non-interactive mode." \
        "Usage: ADMIN_PASSWORD='...' ./carmen.sh admin --admin-email admin@example.com"
  fi
  bootstrap_admin_account
}

open_browser_if_possible() {
  local url="$1"
  if [ "$NO_BROWSER" -eq 1 ] || [ "$NON_INTERACTIVE" -eq 1 ] || [ "${CI:-}" = "true" ] || [ -n "${SSH_CONNECTION:-}" ]; then
    return 0
  fi
  detect_host_platform
  if [ "$HOST_OS" = "macos" ] && command -v open >/dev/null 2>&1; then
    open "$url" >/dev/null 2>&1 || true
  elif [ "$HOST_OS" = "linux" ] && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; } && command -v xdg-open >/dev/null 2>&1; then
    xdg-open "$url" >/dev/null 2>&1 &
  fi
}

# ── Commands ──────────────────────────────────────────────────────────────────
cmd_install() {
  step "1/6 Checking prerequisites (OS/distro/arch, Docker, Compose, RAM, disk, network)"
  detect_host_platform
  info "Platform: ${HOST_OS} / ${HOST_DISTRO} ${HOST_VERSION} (${HOST_ARCH})"
  if ! command -v "$DOCKER_BIN" >/dev/null 2>&1; then
    offer_install_missing_prereq "Docker is not installed or not on PATH."
  fi
  check_docker_prereqs
  check_system_resources
  check_network_connectivity
  print_capability_report

  step "2/6 Preparing and validating secure environment configuration"
  prepare_env_file
  validate_env_file

  step "3/6 Pulling infrastructure images and building CARMEN"
  compose_cmd pull --ignore-buildable || warn "Image pull returned a warning; continuing with available local images."
  if [ "$NO_BUILD" -eq 0 ]; then
    build_app_images
    ok "CARMEN application Docker image built successfully."
  else
    warn "Skipping image build (--no-build)."
  fi

  step "4/6 Starting PostgreSQL and waiting for readiness"
  compose_cmd up -d postgres
  wait_for_service_healthy postgres 90 || die "PostgreSQL did not become ready." "Check './carmen.sh logs postgres'."
  if is_profile_enabled_pgbouncer; then
    compose_cmd up -d pgbouncer
    wait_for_service_healthy pgbouncer 60 || die "PgBouncer did not become ready." "Check './carmen.sh logs pgbouncer'."
  fi

  step "5/6 Running idempotent database bootstrap and migrations"
  run_db_migrations

  step "6/6 Starting all CARMEN services and verifying health"
  compose_cmd up -d
  wait_for_service_healthy app 120 || die "CARMEN application failed to start." "Check './carmen.sh logs app'."
  wait_for_service_healthy caddy 60 || die "Caddy reverse proxy failed to start." "Check './carmen.sh logs caddy'."
  wait_for_optional_profiles
  verify_http_health
  bootstrap_admin_account

  local access_url
  access_url="$(get_access_url)"
  printf "\n%s======================================================================%s\n" "$C_GREEN" "$C_RESET"
  printf "%s  CARMEN installation complete!%s\n" "$C_BOLD$C_GREEN" "$C_RESET"
  printf "%s======================================================================%s\n" "$C_GREEN" "$C_RESET"
  printf "  Access URL : %s%s%s\n" "$C_BOLD" "$access_url" "$C_RESET"
  printf "  Env File   : %s (permissions 0600; secrets are never printed)\n" "$ENV_FILE"
  printf "\n  Useful commands:\n"
  printf "    ./carmen.sh doctor     Inspect platform & capability report\n"
  printf "    ./carmen.sh admin      Create or promote an admin account\n"
  printf "    ./carmen.sh status     Check service health & URLs\n"
  printf "    ./carmen.sh logs -f    Follow live logs\n"
  printf "    ./carmen.sh backup     Create a verified backup\n"
  printf "    ./carmen.sh update     Safely back up, rebuild, migrate & restart\n"
  printf "    ./carmen.sh stop       Stop CARMEN safely\n"
  printf "%s======================================================================%s\n\n" "$C_GREEN" "$C_RESET"
  open_browser_if_possible "$access_url"
}

cmd_start() {
  check_docker_prereqs
  validate_env_file
  step "Starting CARMEN services"
  compose_cmd up -d
  wait_for_service_healthy postgres 90 || die "PostgreSQL failed to start."
  wait_for_service_healthy app 120 || die "CARMEN app failed to start."
  wait_for_service_healthy caddy 60 || die "Caddy failed to start."
  verify_http_health
  ok "CARMEN is running at $(get_access_url)"
}

cmd_stop() {
  check_docker_prereqs
  step "Stopping CARMEN services gracefully"
  compose_cmd stop
  ok "All CARMEN services stopped safely (persistent volumes preserved)."
}

cmd_restart() {
  check_docker_prereqs
  validate_env_file
  step "Restarting CARMEN services gracefully"
  compose_cmd stop
  compose_cmd up -d
  wait_for_service_healthy postgres 90 || die "PostgreSQL failed to restart."
  wait_for_service_healthy app 120 || die "CARMEN app failed to restart."
  wait_for_service_healthy caddy 60 || die "Caddy failed to restart."
  verify_http_health
  ok "CARMEN restarted and healthy at $(get_access_url)"
}

cmd_status() {
  check_docker_prereqs
  step "CARMEN Service Status"
  compose_cmd ps
  printf "\n"
  if [ -f "$ENV_FILE" ]; then
    info "Access URL : $(get_access_url)"
    info "Env File   : $ENV_FILE"
    local health_json
    health_json="$(compose_cmd exec -T app node -e "fetch('http://127.0.0.1:8080/api/health').then(r=>r.text()).then(t=>console.log(t)).catch(()=>process.exit(1))" 2>/dev/null || true)"
    if [ -n "$health_json" ]; then
      ok "Live /api/health: $health_json"
    else
      warn "Could not reach live /api/health (app container may be stopped)."
    fi
  else
    warn "No .env file found at $ENV_FILE. Run './install.sh' to install CARMEN."
  fi
}

cmd_logs() {
  check_docker_prereqs
  local log_args=(logs --tail "$LOG_TAIL")
  if [ "$LOG_FOLLOW" -eq 1 ]; then
    log_args+=(-f)
  fi
  if [ ${#EXTRA_ARGS[@]} -gt 0 ]; then
    log_args+=("${EXTRA_ARGS[@]}")
  fi
  compose_cmd "${log_args[@]}"
}

cmd_backup() {
  check_docker_prereqs
  validate_env_file

  local root_dir="${BACKUP_DIR:-$SCRIPT_DIR/backups}"
  local stamp
  stamp="$(date -u +%Y%m%d-%H%M%S)"
  local suffix=""
  if [ -n "$BACKUP_LABEL" ]; then
    suffix="-$(printf '%s' "$BACKUP_LABEL" | tr -cd 'a-zA-Z0-9._-')"
  fi
  local out_dir="${root_dir}/carmen-backup-${stamp}${suffix}"
  mkdir -p "$out_dir"
  chmod 700 "$out_dir" 2>/dev/null || true

  step "Creating verified CARMEN backup in $out_dir"

  # Ensure PostgreSQL is running so pg_dump succeeds cleanly
  compose_cmd up -d postgres >/dev/null
  wait_for_service_healthy postgres 60 || die "PostgreSQL must be healthy to create a backup."

  local pg_user pg_db
  pg_user="$(read_env_value POSTGRES_USER "$ENV_FILE")"
  pg_db="$(read_env_value POSTGRES_DB "$ENV_FILE")"
  [ -n "$pg_user" ] || pg_user="carmen"
  [ -n "$pg_db" ] || pg_db="carmen"

  info "Dumping PostgreSQL database '$pg_db' (custom compressed format)..."
  compose_cmd exec -T postgres pg_dump -U "$pg_user" -d "$pg_db" --format=custom --no-owner --no-privileges > "$out_dir/postgres.dump"
  chmod 600 "$out_dir/postgres.dump" 2>/dev/null || true

  # Verify dump archive integrity immediately via pg_restore --list
  if ! compose_cmd exec -T postgres pg_restore --list < "$out_dir/postgres.dump" >/dev/null 2>&1; then
    die "Backup verification failed: postgres.dump failed pg_restore --list check."
  fi
  ok "PostgreSQL dump created and verified."

  # Archive persistent carmen_data volume using already-cached postgres:16-alpine (works offline)
  local data_vol
  data_vol="$(get_volume_name carmen_data)"
  if docker volume inspect "$data_vol" >/dev/null 2>&1; then
    info "Archiving persistent data volume '$data_vol'..."
    docker run --rm --entrypoint sh -v "${data_vol}:/data:ro" postgres:16-alpine \
      -c 'tar -czf - -C /data .' > "$out_dir/carmen_data.tar.gz"
    chmod 600 "$out_dir/carmen_data.tar.gz" 2>/dev/null || true
    ok "Data volume archive created."
  else
    warn "Docker volume '$data_vol' does not exist yet; creating empty placeholder archive."
    local empty_dir
    empty_dir="$(mktemp -d)"
    tar -czf "$out_dir/carmen_data.tar.gz" -C "$empty_dir" .
    rmdir "$empty_dir" 2>/dev/null || true
    chmod 600 "$out_dir/carmen_data.tar.gz" 2>/dev/null || true
  fi

  # Generate SHA-256 checksums
  (
    cd "$out_dir"
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum postgres.dump carmen_data.tar.gz > SHA256SUMS
    elif command -v shasum >/dev/null 2>&1; then
      shasum -a 256 postgres.dump carmen_data.tar.gz > SHA256SUMS
    fi
  )
  chmod 600 "$out_dir/SHA256SUMS" 2>/dev/null || true

  # Write zero-secret manifest
  local git_sha="unknown"
  if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    git_sha="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  fi
  local pg_size data_size
  pg_size="$(wc -c < "$out_dir/postgres.dump" | tr -d ' ')"
  data_size="$(wc -c < "$out_dir/carmen_data.tar.gz" | tr -d ' ')"
  cat > "$out_dir/manifest.json" <<EOF
{
  "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "projectName": "$(get_compose_project_name)",
  "gitCommit": "${git_sha}",
  "postgresDb": "${pg_db}",
  "postgresUser": "${pg_user}",
  "postgresDumpBytes": ${pg_size},
  "dataArchiveBytes": ${data_size}
}
EOF
  chmod 600 "$out_dir/manifest.json" 2>/dev/null || true

  ok "Backup complete and verified: $out_dir"
  info "Keep a separate secure copy of $ENV_FILE (required to decrypt stored BYOK secrets)."
}

cmd_restore() {
  check_docker_prereqs
  validate_env_file

  [ ${#EXTRA_ARGS[@]} -ge 1 ] || die "Missing backup directory argument." "Usage: ./carmen.sh restore <backup_dir> --confirm"
  local src_dir="${EXTRA_ARGS[0]}"
  case "$src_dir" in
    /*) ;;
    *)  src_dir="$ORIG_PWD/$src_dir" ;;
  esac

  [ -d "$src_dir" ] || die "Backup directory does not exist: $src_dir"
  [ -f "$src_dir/postgres.dump" ] || die "Missing postgres.dump inside $src_dir"
  [ -f "$src_dir/carmen_data.tar.gz" ] || die "Missing carmen_data.tar.gz inside $src_dir"

  if [ "$CONFIRM_ACTION" -ne 1 ]; then
    die "Restore replaces the current PostgreSQL database and carmen_data volume. Pass --confirm to proceed." \
        "Run: ./carmen.sh restore \"$src_dir\" --confirm"
  fi

  step "1/5 Verifying backup integrity before modifying live data"
  if [ -f "$src_dir/SHA256SUMS" ]; then
    (
      cd "$src_dir"
      if command -v sha256sum >/dev/null 2>&1; then
        sha256sum -c SHA256SUMS >/dev/null
      elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 -c SHA256SUMS >/dev/null
      else
        err "SHA256SUMS exists but neither sha256sum nor shasum is installed; refusing to skip integrity verification."
        exit 1
      fi
    ) || die "SHA-256 checksum verification FAILED for $src_dir. Aborting restore before touching live data."
    ok "SHA-256 checksums verified."
  else
    warn "No SHA256SUMS file found; verifying archive structures directly."
  fi

  compose_cmd up -d postgres >/dev/null
  wait_for_service_healthy postgres 60 || die "PostgreSQL must be healthy before restoring."

  compose_cmd exec -T postgres pg_restore --list < "$src_dir/postgres.dump" >/dev/null 2>&1 \
    || die "postgres.dump failed pg_restore --list validation. Aborting restore."
  tar -tzf "$src_dir/carmen_data.tar.gz" >/dev/null 2>&1 \
    || die "carmen_data.tar.gz is not a valid gzip tar archive. Aborting restore."
  ok "Backup archives verified."

  step "2/5 Stopping application writers cleanly"
  compose_cmd stop app caddy remote-runner pgbouncer 2>/dev/null || compose_cmd stop app caddy || true

  step "3/5 Restoring PostgreSQL database"
  local pg_user pg_db
  pg_user="$(read_env_value POSTGRES_USER "$ENV_FILE")"
  pg_db="$(read_env_value POSTGRES_DB "$ENV_FILE")"
  [ -n "$pg_user" ] || pg_user="carmen"
  [ -n "$pg_db" ] || pg_db="carmen"

  # Validate safe SQL identifier characters before DROP/CREATE DATABASE
  [[ "$pg_db" =~ ^[a-zA-Z0-9_]+$ ]] || die "Unsafe POSTGRES_DB identifier: $pg_db"
  [[ "$pg_user" =~ ^[a-zA-Z0-9_]+$ ]] || die "Unsafe POSTGRES_USER identifier: $pg_user"

  # Terminate residual non-self sessions and recreate target DB cleanly (avoids stale tenant schemas)
  compose_cmd exec -T postgres psql -U "$pg_user" -d postgres -v ON_ERROR_STOP=1 \
    -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${pg_db}' AND pid <> pg_backend_pid();" >/dev/null || true
  compose_cmd exec -T postgres psql -U "$pg_user" -d postgres -v ON_ERROR_STOP=1 \
    -c "DROP DATABASE IF EXISTS \"${pg_db}\";" \
    -c "CREATE DATABASE \"${pg_db}\" OWNER \"${pg_user}\";" >/dev/null

  compose_cmd exec -T postgres pg_restore -U "$pg_user" -d "$pg_db" \
    --no-owner --no-privileges --exit-on-error < "$src_dir/postgres.dump"
  ok "PostgreSQL database restored."

  step "4/5 Restoring persistent carmen_data volume"
  local data_vol
  data_vol="$(get_volume_name carmen_data)"
  docker volume create "$data_vol" >/dev/null
  docker run --rm --entrypoint sh -v "${data_vol}:/data" -v "${src_dir}:/backup:ro" postgres:16-alpine \
    -c 'find /data -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar -xzf /backup/carmen_data.tar.gz -C /data'
  ok "Persistent data volume restored."

  step "5/5 Running migrations and restarting CARMEN"
  run_db_migrations
  compose_cmd up -d
  wait_for_service_healthy app 120 || die "CARMEN app failed to start after restore."
  wait_for_service_healthy caddy 60 || die "Caddy failed to start after restore."
  wait_for_optional_profiles
  verify_http_health
  ok "Restore completed and verified at $(get_access_url)"
}

cmd_update() {
  check_docker_prereqs
  validate_env_file

  step "1/6 Creating automatic pre-update safety backup"
  BACKUP_LABEL="pre-update"
  cmd_backup

  step "2/6 Checking repository updates"
  if [ "$SKIP_PULL" -eq 1 ]; then
    info "Skipping 'git pull' (--skip-pull); rebuilding from current working tree."
  elif command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    if [ -n "$(git status --porcelain)" ]; then
      warn "Local uncommitted changes detected; skipping 'git pull' to preserve your local edits."
    else
      git pull --ff-only || die "git pull --ff-only failed." "Resolve git branch state or run './carmen.sh update --skip-pull'."
      ok "Repository updated via fast-forward pull."
    fi
  else
    info "Not a git repository; rebuilding from local files."
  fi

  step "3/6 Preserving configuration and rebuilding application image"
  prepare_env_file
  validate_env_file
  if [ "$NO_BUILD" -eq 0 ]; then
    build_app_images
    ok "Updated CARMEN image built."
  else
    warn "Skipping image build (--no-build)."
  fi

  step "4/6 Ensuring PostgreSQL is ready and applying migrations"
  compose_cmd up -d postgres
  wait_for_service_healthy postgres 90 || die "PostgreSQL is not healthy."
  if is_profile_enabled_pgbouncer; then
    compose_cmd up -d pgbouncer
    wait_for_service_healthy pgbouncer 60 || die "PgBouncer is not healthy."
  fi
  run_db_migrations

  step "5/6 Restarting services with updated image"
  compose_cmd up -d --remove-orphans
  wait_for_service_healthy app 120 || die "Updated CARMEN app failed to start." "Inspect logs with './carmen.sh logs app' or restore from the pre-update backup."
  wait_for_service_healthy caddy 60 || die "Caddy failed to start after update."
  wait_for_optional_profiles

  step "6/6 Verifying post-update health"
  verify_http_health
  ok "CARMEN update completed safely! Access URL: $(get_access_url)"
}

cmd_uninstall() {
  check_docker_prereqs

  if [ "$PURGE_DATA" -eq 1 ]; then
    if [ "$CONFIRM_PURGE_DATA" -ne 1 ]; then
      if [ -t 0 ]; then
        warn "WARNING: --purge-data will PERMANENTLY DELETE all PostgreSQL databases, projects, sandboxes, and TLS state!"
        printf "Type DELETE to confirm permanent volume deletion: "
        local reply=""
        read -r reply
        if [ "$reply" != "DELETE" ]; then
          die "Uninstall aborted. User data and volumes were NOT deleted."
        fi
      else
        die "Refusing to purge persistent Docker volumes without explicit confirmation." \
            "Pass both --purge-data and --confirm-purge-data, or run without --purge-data to keep all user data."
      fi
    fi
    step "Removing CARMEN containers, networks, AND persistent volumes"
    compose_cmd down --volumes --remove-orphans
    ok "CARMEN containers, networks, and persistent volumes removed. Your $ENV_FILE and backups/ were left untouched."
  else
    step "Removing CARMEN containers and networks (PROTECTING all persistent data volumes)"
    compose_cmd down --remove-orphans
    ok "CARMEN containers stopped and removed."
    info "Protected and kept intact:"
    info "  - PostgreSQL & application Docker volumes (postgres_data, carmen_data, redis_data, caddy_data)"
    info "  - Environment configuration ($ENV_FILE)"
    info "  - Backups directory ($SCRIPT_DIR/backups)"
    info "To also permanently delete Docker volumes, re-run with: ./carmen.sh uninstall --purge-data"
  fi
}

# ── Dispatch ──────────────────────────────────────────────────────────────────
case "$COMMAND" in
  install)   cmd_install ;;
  doctor)    cmd_doctor ;;
  admin)     cmd_admin ;;
  start)     cmd_start ;;
  stop)      cmd_stop ;;
  restart)   cmd_restart ;;
  update)    cmd_update ;;
  status)    cmd_status ;;
  logs)      cmd_logs ;;
  backup)    cmd_backup ;;
  restore)   cmd_restore ;;
  uninstall) cmd_uninstall ;;
  *)
    err "Unknown command: $COMMAND"
    print_help
    exit 1
    ;;
esac
