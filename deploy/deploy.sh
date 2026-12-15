#!/usr/bin/env bash
# Update a running Token Commons: pull, build, apply the schema and seed once,
# restart, health check, and roll back the image if the health check fails.
#
#   bash deploy/deploy.sh
#
# Safe to run on a fresh machine (it starts the database) and safe to run twice
# (a second run rebuilds the same code, finds the seed marker, and changes no
# row). Exits non-zero on the first failure and leaves a serviceable state
# behind: either the new image healthy, or the previous image restored.
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

PULL="${PULL:-1}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-180}"

require_docker
require_env POSTGRES_PASSWORD POSTGRES_DB POSTGRES_USER SESSION_SECRET AGENT_KEY_PEPPER
info "operator: $(id -un), image: $(current_image), app port on loopback: $(app_port)"

# ---- 1. code -------------------------------------------------------------
log "code"
if [ "$PULL" = "1" ] && [ -d "$REPO_DIR/.git" ]; then
  if [ -n "$(git -C "$REPO_DIR" status --porcelain)" ]; then
    warn "working tree has local changes; not pulling"
  else
    branch="$(git -C "$REPO_DIR" rev-parse --abbrev-ref HEAD)"
    git -C "$REPO_DIR" fetch --quiet origin "$branch"
    git -C "$REPO_DIR" merge --ff-only --quiet "origin/$branch"
    info "fast-forwarded $branch to $(git -C "$REPO_DIR" rev-parse --short HEAD)"
  fi
else
  info "skipped the pull (PULL=0 or not a git checkout)"
fi
info "commit $(git -C "$REPO_DIR" rev-parse --short HEAD 2>/dev/null || echo 'unversioned')"

# ---- 2. database ---------------------------------------------------------
log "database"
compose up -d db
wait_for_db "$HEALTH_TIMEOUT" || die "the database did not become healthy; see 'docker compose logs db'"
info "database healthy"

# ---- 3. image ------------------------------------------------------------
# The fallback is recorded before the build, so a broken build cannot destroy the
# image a rollback would need.
log "build"
remember_current_image
compose build app
info "built $(current_image) ($(docker image inspect -f '{{.Id}}' "$(current_image)" | cut -c8-19))"

# ---- 4. schema and seed --------------------------------------------------
log "schema and seed"
compose --profile tools build tools
# Not `run --rm ... tools` alone: the one-off container must fail this script, so
# its exit status is checked explicitly rather than trusted.
if ! compose --profile tools run --rm tools; then
  die "the database step failed; the running app was left untouched"
fi

# ---- 5. restart ----------------------------------------------------------
log "restart"
compose up -d --no-build --force-recreate app
info "app container started"

# ---- 6. health -----------------------------------------------------------
log "health"
if ! wait_for_health "$HEALTH_TIMEOUT"; then
  warn "the new image did not answer /api/health within ${HEALTH_TIMEOUT}s"
  if image_exists "$(previous_image)"; then
    warn "rolling back to $(previous_image)"
    if bash "$REPO_DIR/deploy/rollback.sh" --from-failed-deploy; then
      die "deploy failed and $(previous_image) was restored; investigate 'docker compose logs app'"
    fi
    die "deploy failed and the rollback did not come up either; the environment or the database is the problem, not the release"
  fi
  die "deploy failed and there is no previous image to roll back to; see 'docker compose logs app'"
fi

print_health
log "database rows"
compose exec -T db psql -U "$(env_value POSTGRES_USER token_commons)" -d "$(env_value POSTGRES_DB token_commons)" -At \
  -c "SELECT 'tokens=' || (SELECT count(*) FROM tokens) || ' takes=' || (SELECT count(*) FROM takes) || ' snapshots=' || (SELECT count(*) FROM market_snapshots) || ' accounts=' || (SELECT count(*) FROM accounts)"

log "deployed"
info "serving on 127.0.0.1:$(app_port) from $(current_image)"
info "smoke test it with: bash deploy/smoke.sh"
