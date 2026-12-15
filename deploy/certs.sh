#!/usr/bin/env bash
# Create the certificate the database serves on its published port.
#
#   sudo DB_TLS_HOSTNAME=db.example.com bash deploy/certs.sh
#   sudo bash deploy/certs.sh --hostname db.example.com --force
#
# This is the one command that turns "PostgreSQL refuses to start" into "the
# database serves TLS", so bootstrap.sh runs it before the first deploy. It writes
# four files under certs/ and nothing else:
#
#   ca.key     the CA's private key, 0600 root. Keep it; use it to sign a new
#              server certificate without every client re-trusting a new CA.
#   ca.crt     the CA certificate. This is what a client pins with
#              DATABASE_SSL_CA and `sslmode=verify-ca`.
#   server.crt the certificate for the database. Safe to hand out.
#   server.key its private key, 0600 and owned by the uid PostgreSQL runs as
#              (70 in the postgres:16-alpine image). PostgreSQL refuses to start
#              with a group or world readable key, so the mode is enforced here
#              rather than discovered later.
#
# Nothing here is committed: .gitignore and .dockerignore both exclude certs/,
# so a key cannot reach a commit or an image layer.
#
# The certificate carries DNS:localhost and IP:127.0.0.1 always, so the deploy
# guard's check on the loopback side of the published port works, plus every name
# passed in DB_TLS_HOSTNAME. Use the name the Vercel deployment dials, for
# example db.YOUR-DOMAIN.example, so `sslmode=verify-full` can also be used. A
# client using `sslmode=verify-ca` does not compare the name and needs no SAN.
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

FORCE="${FORCE:-0}"
DAYS="${CERT_DAYS:-825}"
# The uid and gid the postgres:16-alpine image runs as. Override only if
# docker-compose.yml is changed to a different image.
POSTGRES_UID="${POSTGRES_UID:-70}"
POSTGRES_GID="${POSTGRES_GID:-70}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --hostname) DB_TLS_HOSTNAME="${2:-}"; shift 2 ;;
    --force) FORCE=1; shift ;;
    -h|--help) sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown argument: $1 (try --hostname NAME, --force)" ;;
  esac
done

command -v openssl >/dev/null 2>&1 || die "openssl is not installed; deploy/bootstrap.sh installs it"

CERT_DIR="$REPO_DIR/certs"
CA_KEY="$CERT_DIR/ca.key"
CA_CRT="$CERT_DIR/ca.crt"
SRV_KEY="$CERT_DIR/server.key"
SRV_CRT="$CERT_DIR/server.crt"

# --hostname is the readable form; DB_TLS_HOSTNAME is the same value from the
# environment, which is how bootstrap.sh passes it.
HOSTNAMES="${DB_TLS_HOSTNAME:-}"

san_entries="DNS:localhost,IP:127.0.0.1"
if [ -n "$HOSTNAMES" ]; then
  IFS=',' read -r -a names <<< "$HOSTNAMES"
  for raw in "${names[@]}"; do
    name="$(printf '%s' "$raw" | tr -d '[:space:]')"
    [ -n "$name" ] || continue
    case ",$san_entries," in
      *",DNS:$name,"*|*",IP:$name,"*) continue ;; # already covered, e.g. 127.0.0.1
    esac
    if printf '%s' "$name" | grep -Eq '^[0-9]+(\.[0-9]+){3}$'; then
      san_entries="$san_entries,IP:$name"
    else
      san_entries="$san_entries,DNS:$name"
    fi
  done
fi

all_present=1
for f in "$CA_KEY" "$CA_CRT" "$SRV_KEY" "$SRV_CRT"; do
  [ -s "$f" ] || all_present=0
done

if [ "$all_present" = "1" ] && [ "$FORCE" != "1" ]; then
  # A mismatched pair is worse than a missing one: PostgreSQL starts and every
  # client handshake fails. Check before reporting that nothing needs doing.
  key_modulus="$(openssl rsa -in "$SRV_KEY" -noout -modulus 2>/dev/null || true)"
  crt_modulus="$(openssl x509 -in "$SRV_CRT" -noout -modulus 2>/dev/null || true)"
  [ -n "$key_modulus" ] && [ "$key_modulus" = "$crt_modulus" ] \
    || die "certs/server.key does not match certs/server.crt; re-run with --force to regenerate both"
  info "certificates already present in $CERT_DIR; leaving them alone (use --force to regenerate)"
  info "served certificate: $(openssl x509 -in "$SRV_CRT" -noout -subject -enddate | tr '\n' ' ')"
  exit 0
fi

[ "$(id -u)" -eq 0 ] || die "the key must be owned by the database user (uid $POSTGRES_UID), so run this as root: sudo DB_TLS_HOSTNAME=... bash deploy/certs.sh"

umask 077
# 0755 so the deploy user can read the certificate and verify the service; the
# key inside stays 0600.
install -d -m 0755 "$CERT_DIR"

# The CA. Ten years, because the server certificate is the thing that rotates.
if [ "$FORCE" = "1" ] || [ ! -s "$CA_CRT" ] || [ ! -s "$CA_KEY" ]; then
  openssl req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes \
    -keyout "$CA_KEY" -out "$CA_CRT" \
    -subj "/CN=Token Commons database CA ($(hostname -s 2>/dev/null || echo localhost))/" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" >/dev/null 2>&1
  info "created CA: $CA_CRT"
else
  info "keeping existing CA: $CA_CRT"
fi

# The server certificate, signed by that CA, with the names a client will dial.
tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT
cn="${HOSTNAMES%%,*}"
[ -n "$cn" ] || cn="token-commons-db"
openssl req -newkey rsa:2048 -sha256 -nodes \
  -keyout "$SRV_KEY" -out "$tmpdir/server.csr" \
  -subj "/CN=$cn" >/dev/null 2>&1
cat > "$tmpdir/server.ext" <<EXT
basicConstraints=CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
subjectAltName=$san_entries
EXT
openssl x509 -req -in "$tmpdir/server.csr" -CA "$CA_CRT" -CAkey "$CA_KEY" \
  -CAcreateserial -out "$SRV_CRT" -days "$DAYS" -sha256 \
  -extfile "$tmpdir/server.ext" >/dev/null 2>&1
openssl verify -CAfile "$CA_CRT" "$SRV_CRT" >/dev/null 2>&1 \
  || die "the new server certificate does not verify against certs/ca.crt"

# Modes and ownership PostgreSQL insists on: the key is readable by the server
# process and by nobody else. 0600 owned by the database uid is the first form the
# PostgreSQL documents allow; 0640 owned by root with the database group is the
# other, and this script picks the first because it needs no group mapping.
chown root:root "$CA_KEY" "$CA_CRT"
chmod 0600 "$CA_KEY"
chmod 0644 "$CA_CRT" "$SRV_CRT"
chown "$POSTGRES_UID:$POSTGRES_GID" "$SRV_KEY"
chmod 0600 "$SRV_KEY"
chmod 0755 "$CERT_DIR"

log "certificate"
info "subject: $(openssl x509 -in "$SRV_CRT" -noout -subject | sed 's/^subject=//')"
info "names:   $san_entries"
info "expires: $(openssl x509 -in "$SRV_CRT" -noout -enddate | sed 's/^notAfter=//')"
info "sha256:  $(openssl x509 -in "$SRV_CRT" -noout -fingerprint -sha256 | sed 's/^.*=//')"
info "key:     $(stat -c '%a %u:%g' "$SRV_KEY") (readable by the database user only)"
info ""
info "clients that verify the certificate pin: certs/ca.crt (DATABASE_SSL_CA)"
info "clients that also check the name need the name above: use sslmode=verify-full"
