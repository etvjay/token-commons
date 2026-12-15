#!/usr/bin/env bash
# Refuse a deploy whose database is not serving TLS on the published port.
#
#   bash deploy/check-db-tls.sh
#
# deploy/deploy.sh runs this after the database is up and before anything touches
# the app. It exists because of a real failure: a redeploy recreated the database
# without its untracked TLS settings, PostgreSQL came back with SSL disabled,
# every connection from Vercel was refused, and the site answered 200 the whole
# time because the app on the same host reached the database over the private
# network. Nothing in the app's health check could see it.
#
# Three reads, in increasing distance from the server:
#
#   1. `SHOW ssl` inside the container must be `on`. This is the setting that was
#      silently lost, and it is read from the server rather than from a file.
#   2. A client on the host connects to the published port asking for TLS,
#      authenticates with the database password, and reports `pg_stat_ssl.ssl` for
#      its own session. This is the path Vercel uses, minus the internet.
#   3. The certificate served on that port has the same SHA-256 fingerprint as
#      certs/<DATABASE_SSL_CERT_FILE>. This proves the port is serving the
#      certificate this checkout deploys, not some other one that happens to
#      negotiate TLS.
#
# The judgement lives in `tls_verdict` so it can be exercised without a database:
#
#   bash deploy/check-db-tls.sh --verdict on t match      # exits 0
#   bash deploy/check-db-tls.sh --verdict off t match     # exits 1, names ssl
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

# The decision, and the sentence for each reason it can fail. Kept as one
# function with three plain inputs so a test can drive every branch.
tls_verdict() {
  local show_ssl="${1:-}" probe_ssl="${2:-}" fingerprint="${3:-}"

  if [ "$show_ssl" != "on" ]; then
    printf 'FAIL: the server reports ssl=%s inside the container, so PostgreSQL is not serving TLS at all\n' \
      "${show_ssl:-<empty>}" >&2
    return 1
  fi
  if [ "$probe_ssl" != "t" ]; then
    printf 'FAIL: a client that asked for TLS on the published port was not in a TLS session (pg_stat_ssl.ssl=%s)\n' \
      "${probe_ssl:-<no row>}" >&2
    return 1
  fi
  if [ "$fingerprint" != "match" ]; then
    printf 'FAIL: the certificate served on the published port does not match the one this checkout deploys (%s)\n' \
      "${fingerprint:-unknown}" >&2
    return 1
  fi
  printf 'ok: ssl=on, an authenticated TLS session on the published port, and the served certificate matches certs/\n'
  return 0
}

if [ "${1:-}" = "--verdict" ]; then
  shift
  tls_verdict "$@" || exit $?
  exit 0
fi

if [ "${1:-}" = "--help" ] || [ "${1:-}" = "-h" ]; then
  sed -n '2,28p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 0
fi

require_docker

db_user="$(env_value POSTGRES_USER token_commons)"
db_name="$(env_value POSTGRES_DB token_commons)"
db_password="$(env_value POSTGRES_PASSWORD)"
db_port="$(env_value DB_PORT 5432)"
cert_file="$(env_value DATABASE_SSL_CERT_FILE server.crt)"
cert_path="$REPO_DIR/certs/$cert_file"

[ -n "$db_password" ] || die "POSTGRES_PASSWORD is empty in .env, so the TLS probe cannot authenticate"
[ -s "$cert_path" ] || die "certs/$cert_file is missing; create the certificate with 'bash deploy/certs.sh'"
command -v openssl >/dev/null 2>&1 || die "openssl is needed to read the certificate the port serves"

# 1. Inside the container, over the unix socket. `psql` reports an error rather
#    than a value if the server is not answering, so an empty read fails below.
show_ssl="$(compose exec -T db psql -U "$db_user" -d "$db_name" -Atc 'show ssl' 2>/dev/null | tr -d '[:space:]' || true)"
info "SHOW ssl inside the db container: ${show_ssl:-<no answer>}"

# 2. From the host, through the published port, with the password. The image is
#    the one the database container already runs, so no pull happens here.
probe_image="$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q db 2>/dev/null)" 2>/dev/null || true)"
if [ -z "$probe_image" ]; then
  die "the db container is not running, so the published port cannot be probed (docker compose ps)"
fi

# The password reaches psql as an environment variable, forwarded by name, so it
# is not in a command line that `ps` can read.
probe_ssl="$(PGPASSWORD="$db_password" docker run --rm --network host \
  -e PGPASSWORD -e PGCONNECT_TIMEOUT=10 \
  "$probe_image" psql "host=127.0.0.1 port=$db_port dbname=$db_name user=$db_user sslmode=require" \
  -Atc "select case when ssl then 't' else 'f' end from pg_stat_ssl where pid = pg_backend_pid()" \
  2>/dev/null | tr -d '[:space:]' || true)"
info "TLS session on 127.0.0.1:$db_port: ${probe_ssl:-<no TLS session>}"

# 3. The certificate on that port, compared with the file this checkout deploys.
served_fingerprint="$(timeout 15 openssl s_client -starttls postgres -connect "127.0.0.1:$db_port" \
  </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256 2>/dev/null || true)"
deployed_fingerprint="$(openssl x509 -in "$cert_path" -noout -fingerprint -sha256 2>/dev/null || true)"
served_fingerprint="$(printf '%s' "$served_fingerprint" | sed 's/^.*=//')"
deployed_fingerprint="$(printf '%s' "$deployed_fingerprint" | sed 's/^.*=//')"
info "certificate on the port: ${served_fingerprint:-<none offered>}"
info "certs/$cert_file:        ${deployed_fingerprint}"

fingerprint_state="unavailable"
if [ -n "$served_fingerprint" ] && [ -n "$deployed_fingerprint" ]; then
  if [ "$served_fingerprint" = "$deployed_fingerprint" ]; then
    fingerprint_state="match"
  else
    fingerprint_state="mismatch"
  fi
fi

tls_verdict "$show_ssl" "$probe_ssl" "$fingerprint_state" || exit $?
