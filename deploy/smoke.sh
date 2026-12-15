#!/usr/bin/env bash
# Prove the deployment actually serves the product, not just a port.
#
#   bash deploy/smoke.sh                    # against this host, loopback
#   bash deploy/smoke.sh https://tc.example.com   # through the proxy, with TLS
#
# Every check is a read of a real response: an HTTP status, and for the pages,
# that the body carries the thing the page is for. It exits non-zero the moment
# the app stops answering, which is what makes it usable as the last step of a
# deploy and as a cron check.
#
# Needs curl and python3 (present on Ubuntu by default) for one JSON read.
set -euo pipefail

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

BASE="${1:-http://127.0.0.1:$(app_port)}"
BASE="${BASE%/}"

command -v curl >/dev/null 2>&1 || die "curl is required"
command -v python3 >/dev/null 2>&1 || die "python3 is required for the JSON reads"

failures=0
pass() { printf '  ok   %-46s %s\n' "$1" "$2"; }
fail() {
  printf '  FAIL %-46s %s\n' "$1" "$2" >&2
  failures=$((failures + 1))
}

# body_path: fetch a URL, keep the body, return the status code. curl itself
# writes 000 when the connection fails, so an empty read also becomes 000.
fetch() {
  local url="$1" body="$2" code
  code="$(curl -sS --max-time 15 -o "$body" -w '%{http_code}' "$url" 2>/dev/null || true)"
  printf '%s' "${code:-000}"
}

log "smoke against $BASE"

health_body="$(mktemp)"
code="$(fetch "$BASE/api/health" "$health_body")"
if [ "$code" = "200" ] && python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); sys.exit(0 if d.get("ok") is True else 1)' "$health_body"; then
  pass "/api/health" "200, ok, $(python3 -c 'import json,sys; print("version " + str(json.load(open(sys.argv[1])).get("version")))' "$health_body")"
else
  fail "/api/health" "status $code, body $(head -c 200 "$health_body")"
fi
rm -f "$health_body"

for path in "/" "/tokens"; do
  body="$(mktemp)"
  code="$(fetch "$BASE$path" "$body")"
  if [ "$code" = "200" ] && grep -q "Token Commons" "$body"; then
    pass "$path" "200, page rendered"
  else
    fail "$path" "status $code, $(wc -c <"$body") bytes"
  fi
  rm -f "$body"
done

# One real token page, chosen from the API rather than hardcoded, so the check
# follows whatever the database actually holds.
tokens_body="$(mktemp)"
code="$(fetch "$BASE/api/v1/tokens" "$tokens_body")"
if [ "$code" = "200" ]; then
  token_path="$(python3 - "$tokens_body" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
rows = data.get("tokens") or data.get("data") or []
if not rows:
    sys.exit(1)
row = rows[0]
print(f"/token/{row['network']}/{row['address']}")
PY
)" || token_path=""
  if [ -n "${token_path:-}" ]; then
    body="$(mktemp)"
    code="$(fetch "$BASE$token_path" "$body")"
    if [ "$code" = "200" ] && grep -q "Token Commons" "$body"; then
      pass "$token_path" "200, page rendered"
    else
      fail "$token_path" "status $code"
    fi
    rm -f "$body"
  else
    fail "/api/v1/tokens" "200, but no token row to open (seed did not run?)"
  fi
  pass "/api/v1/tokens" "200, JSON list served"
else
  fail "/api/v1/tokens" "status $code"
fi
rm -f "$tokens_body"

body="$(mktemp)"
code="$(fetch "$BASE/api/v1/openapi.json" "$body")"
if [ "$code" = "200" ] && python3 -c 'import json,sys; json.load(open(sys.argv[1]))' "$body" 2>/dev/null; then
  pass "/api/v1/openapi.json" "200, valid JSON"
else
  fail "/api/v1/openapi.json" "status $code"
fi
rm -f "$body"

if [ "$failures" -gt 0 ]; then
  printf '\n!! %d smoke check(s) failed against %s\n' "$failures" "$BASE" >&2
  exit 1
fi

log "smoke passed"
