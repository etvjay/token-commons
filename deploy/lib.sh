#!/usr/bin/env bash
# Shared helpers for the Token Commons deploy scripts.
# Sourced, never executed. Every caller sets `set -euo pipefail` first.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"
ENV_FILE="$REPO_DIR/.env"

log() { printf '\n==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf '    ! %s\n' "$*" >&2; }
die() {
  printf '\n!! %s\n' "$*" >&2
  exit 1
}

compose() { docker compose -f "$REPO_DIR/docker-compose.yml" "$@"; }

# Read one value from .env without sourcing it: a `.env` is data, not a script,
# and sourcing it would run whatever a stray line contains.
env_value() {
  local key="$1" def="${2-}" v=""
  if [ -f "$ENV_FILE" ]; then
    v="$(grep -E "^[[:space:]]*${key}=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- || true)"
    v="${v%"${v##*[![:space:]]}"}"
    v="${v#"${v%%[![:space:]]*}"}"
    case "$v" in
      \"*\") v="${v#\"}"; v="${v%\"}" ;;
      \'*\') v="${v#\'}"; v="${v%\'}" ;;
    esac
  fi
  if [ -n "$v" ]; then printf '%s' "$v"; else printf '%s' "$def"; fi
}

app_port() { env_value APP_PORT 3000; }
app_image() { env_value APP_IMAGE token-commons:current; }
app_url() { printf 'http://127.0.0.1:%s' "$(app_port)"; }

require_docker() {
  command -v docker >/dev/null 2>&1 || die "docker is not installed; run deploy/bootstrap.sh first"
  docker compose version >/dev/null 2>&1 || die "the docker compose plugin is missing (docker-compose-plugin)"
  docker info >/dev/null 2>&1 || die "cannot talk to the docker daemon; run as a user in the docker group, or with sudo"
}

# The variables the app cannot start without. Named, not enumerated by guesswork:
# `grep -rhoE "process.env.[A-Z_]+" app lib` is the authoritative list, and these
# are the ones with no safe default.
require_env() {
  [ -f "$ENV_FILE" ] || die ".env is missing; copy .env.example to .env and fill it in (bootstrap.sh does this)"
  local missing=()
  local key
  for key in "$@"; do
    [ -n "$(env_value "$key")" ] || missing+=("$key")
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    die "these variables are empty in .env: ${missing[*]}"
  fi
}

# The database's certificate is part of the deployment: docker-compose.yml starts
# PostgreSQL with `ssl=on` and a named key pair, so a host without them cannot
# bring the database up at all. Checked here, before `compose up -d db`, so the
# failure is one sentence with the command that fixes it rather than a container
# that exits on a missing file.
require_database_certificates() {
  local cert key missing=()
  cert="$(env_value DATABASE_SSL_CERT_FILE server.crt)"
  key="$(env_value DATABASE_SSL_KEY_FILE server.key)"
  [ -s "$REPO_DIR/certs/$cert" ] || missing+=("certs/$cert")
  [ -s "$REPO_DIR/certs/$key" ] || missing+=("certs/$key")
  if [ "${#missing[@]}" -gt 0 ]; then
    die "the database certificate is missing (${missing[*]}). PostgreSQL serves TLS from certs/ and refuses to start without it. Create it with: sudo DB_TLS_HOSTNAME=db.YOUR-DOMAIN bash deploy/certs.sh"
  fi
}

wait_for_health() {
  local deadline=$((SECONDS + ${1:-180}))
  while [ "$SECONDS" -lt "$deadline" ]; do
    if curl -fsS --max-time 5 "$(app_url)/api/health" >/dev/null 2>&1; then
      return 0
    fi
    sleep 3
  done
  # One last read so the caller can print why, rather than only "timed out".
  curl -sS --max-time 5 "$(app_url)/api/health" 2>&1 | head -c 400 || true
  return 1
}

# Prints the health body with nothing secret in it (the route never includes a
# credential), for the deploy log.
print_health() {
  log "health"
  curl -fsS --max-time 5 "$(app_url)/api/health" || die "the app did not answer /api/health"
  printf '\n'
}

wait_for_db() {
  local deadline=$((SECONDS + ${1:-180}))
  while [ "$SECONDS" -lt "$deadline" ]; do
    local status
    status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' \
      "$(compose ps -q db 2>/dev/null || true)" 2>/dev/null || true)"
    case "$status" in
      healthy) return 0 ;;
      none) return 0 ;; # no healthcheck configured; treat up as up
    esac
    sleep 3
  done
  compose logs --tail 30 db >&2 || true
  return 1
}

# --- image rotation --------------------------------------------------------
# Two tags, no registry: `current` is what compose runs, `previous` is the last
# image that passed its health check. A rollback is a retag plus a restart, so it
# needs no rebuild and no network.

previous_image() { env_value PREVIOUS_IMAGE token-commons:previous; }
current_image() { app_image; }

image_exists() { docker image inspect "$1" >/dev/null 2>&1; }

# Called before a build: the image that is running now becomes the fallback. A
# failed build leaves `current` untouched, so the fallback stays valid.
remember_current_image() {
  if image_exists "$(current_image)"; then
    docker tag "$(current_image)" "$(previous_image)"
    info "kept $(current_image) as $(previous_image) for rollback"
  else
    info "no previous image yet (first deploy)"
  fi
}
