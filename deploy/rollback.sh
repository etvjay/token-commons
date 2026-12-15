#!/usr/bin/env bash
# Restore the image that was running before the last deploy.
#
#   bash deploy/rollback.sh
#
# The retag is the whole operation: no rebuild, no network, no schema change. The
# database is not touched, so a rollback to code that predates a migration would
# still meet the newer schema; every migration in this repository is additive and
# `CREATE ... IF NOT EXISTS`, which is why that is acceptable and stated in the
# runbook rather than left implicit.
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

FROM_FAILED_DEPLOY=0
if [ "${1-}" = "--from-failed-deploy" ]; then
  FROM_FAILED_DEPLOY=1
fi

require_docker
require_env POSTGRES_PASSWORD POSTGRES_DB POSTGRES_USER SESSION_SECRET AGENT_KEY_PEPPER

[ "$FROM_FAILED_DEPLOY" = "1" ] || log "rollback"

image_exists "$(previous_image)" || die "there is no $(previous_image) image to roll back to"

log "restoring $(previous_image) as $(current_image)"
docker tag "$(previous_image)" "$(current_image)"
compose up -d --no-build --force-recreate app
info "app container restarted from $(current_image)"

log "health"
if ! wait_for_health "${ROLLBACK_HEALTH_TIMEOUT:-180}"; then
  die "the restored image is not healthy either; the problem is probably the environment or the database, not the release"
fi

print_health
log "rolled back"
info "serving $(previous_image); fix forward and run deploy/deploy.sh when ready"
