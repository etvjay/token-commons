# Deploying Token Commons on your own VPS

This is the operator runbook: the commands in the order you will actually run
them, and the reasons behind each one.

**There are two paths in this file, and they are not alternatives to each other
so much as two stages of the same plan.**

- **Part one (sections 1 to 13) is the primary route and the one that is
  running:** the Next.js app and a PostgreSQL 16 database on one Ubuntu server,
  in docker compose, with Caddy serving TLS. Everything here is the operator's
  day to day: bootstrap, deploy, rollback, smoke, backup.
- **Part two (section 14) is the move to Vercel:** the same database, on the
  same VPS, reached over the internet by the app running as serverless
  functions. It keeps the data where it already is and changes only what
  connects to it. Read it when you make that move, not before.

Both paths share one database schema, one seed, and one set of rules about what
may not happen twice (section 8). The database commands differ because the
privileges differ, and part two says which to use.

The whole thing is three commands on a fresh machine, plus one to check it.

**Devnet only.** The swap executes against a Raydium CPMM pool on Solana devnet
and contribution support pays a devnet SPL mint. Both are labelled as devnet in
the UI. Nothing here moves real funds, and this image should not be treated as a
payments deployment.

---

## 1. Before you start

| You need | Why |
|---|---|
| Ubuntu 22.04 or 24.04 LTS (Debian 12 works too) | `bootstrap.sh` installs from the Ubuntu/Debian package channels |
| 2 vCPU, 2 GB RAM, 20 GB disk | The image build peaks around 1.5 GB; the database and page-view snapshots grow from there. 4 GB is comfortable. |
| Root or sudo | Docker, Caddy and the firewall are installed as root |
| A DNS record | An `A` record for your domain pointing at the server's public IPv4. **Do this first**: Caddy fetches the certificate over HTTP on the first request and will fail until DNS resolves. |
| Ports 22, 80 and 443 reachable | 22 for SSH, 80 for the ACME challenge and the HTTPS redirect, 443 for traffic |

Check DNS before you start:

```bash
dig +short tc.example.com     # must print your server's IP
```

If you are behind a provider cloud firewall (Hetzner, DigitalOcean, AWS), open
80 and 443 there as well. `ufw` inside the machine cannot open a port the
provider's network already drops.

---

## 2. The three commands

On the server, as a user with sudo:

```bash
# 1. Get the code
sudo apt-get update && sudo apt-get install -y git

# 2. Check it out
git clone https://github.com/etvjay/token-commons.git && cd token-commons

# 3. Install, configure, build, seed and start, with TLS for your domain
sudo DOMAIN=tc.example.com bash deploy/bootstrap.sh
```

Then check it from inside the server:

```bash
bash deploy/smoke.sh https://tc.example.com
```

`bootstrap.sh` is idempotent: running it again on the same machine re-checks
every step and changes nothing that is already correct.

---

## 3. What `bootstrap.sh` did

Each step is a check followed by an action, so a half-finished run can be re-run:

1. **Packages**: `ca-certificates`, `curl`, `gnupg`, `git`, `openssl`, `ufw`,
   `python3-minimal` (needed by the smoke test).
2. **Docker Engine** from Docker's own apt repository, with the compose plugin.
   The daemon is enabled at boot.
3. **A deploy user** (`tokencommons` by default) in the `docker` group, so
   deploys do not run as root.
4. **The deployment directory** `/opt/token-commons`, cloned from
   `https://github.com/etvjay/token-commons.git` (override with `REPO_URL=...`).
5. **`.env`**, generated with fresh secrets and `chmod 600`: a 48-hex-character
   database password, a 64-hex-character `SESSION_SECRET`, and a 64-hex-character
   `AGENT_KEY_PEPPER`. **They are written to the file and never printed.** An
   existing `.env` is never overwritten.
6. **The firewall**: `ufw` denies inbound by default and allows only the SSH
   port, 80/tcp, 443/tcp and 443/udp.
7. **Caddy**, terminating TLS for `$DOMAIN` and proxying to `127.0.0.1:3000`.
8. **`deploy/deploy.sh`**, as the deploy user: build, schema, seed once, start,
   health check.

Variables you can pass to override the defaults:

| Variable | Default | Meaning |
|---|---|---|
| `DOMAIN` | empty | The name to serve and get a certificate for. Without it no proxy is configured and the app listens on loopback only. |
| `DEPLOY_USER` | `tokencommons` | Unix user that owns the deployment |
| `APP_DIR` | `/opt/token-commons` | Where the code lives |
| `REPO_URL` | the GitHub URL above | Where to clone from |
| `SSH_PORT` | `22` | Port kept open in the firewall |
| `SKIP_FIREWALL=1` | unset | Do not touch `ufw` |
| `SKIP_PROXY=1` | unset | Do not install or configure Caddy |

### Firewall, and the one Docker fact that matters

`ufw` and Docker do not compose the way people assume. When a container
publishes a port, Docker writes its own `iptables` rules in the `DOCKER` chain,
which are evaluated **before** `ufw`'s. A published port is therefore reachable
even if `ufw` denies it. Two decisions follow from that, and both are in
`docker-compose.yml`:

- **Postgres publishes no port at all.** It is reachable only as `db:5432` on a
  compose network marked `internal`, which has no route off the host.
- **The app publishes on `127.0.0.1:3000` only**, not `0.0.0.0`, so even Docker's
  bypass cannot expose it. The only way in is Caddy, on 443.

Verify it after a deploy, from a machine that is not the server:

```bash
nc -vz tc.example.com 3000     # must fail / time out
nc -vz tc.example.com 5432     # must fail / time out
```

---

## 4. Check it works

```bash
# inside the server
bash deploy/smoke.sh https://tc.example.com

# from anywhere
curl -fsS https://tc.example.com/api/health
```

A healthy answer is HTTP 200:

```json
{
  "ok": true,
  "version": "0.1.0",
  "checks": {
    "database": "ok",
    "coingecko_key": "configured (pro)",
    "coingecko_plan": "pro -> https://pro-api.coingecko.com/api/v3"
  },
  "at": "2026-12-15T14:49:45.858Z"
}
```

`ok: false` with a 503 means PostgreSQL did not answer; `checks.database` says
what the driver said. The body carries no credential and no connection string,
which is why it is safe to expose.

The smoke test checks `/api/health`, `/`, `/tokens`, one real token page chosen
from `/api/v1/tokens`, the v1 JSON list and the OpenAPI document. It exits
non-zero the moment the app stops answering, so it is usable from cron:

```bash
# /etc/cron.d/tc-smoke, every five minutes
*/5 * * * * tokencommons cd /opt/token-commons && bash deploy/smoke.sh >> /var/log/tc-smoke.log 2>&1
```

---

## 5. Environment

`.env` beside `docker-compose.yml`, `chmod 600`, never committed. `.env.example`
is the reference; the code reads exactly these keys (`grep -rhoE
"process\.env\.[A-Z0-9_]+" app lib scripts` is the authoritative list).

### Required for a working deployment

| Variable | Set by | If absent |
|---|---|---|
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD` | `bootstrap.sh`, random | Compose refuses to start: `${POSTGRES_PASSWORD:?...}` fails the interpolation. This is deliberate, so a default credential can never run. |
| `DATABASE_URL` | compose, built from the three above as `postgresql://...@db:5432/...` | Every database page throws `DATABASE_URL is not set`; `/api/health` returns 503. Never set it by hand in `.env` when using compose. |
| `SESSION_SECRET` | `bootstrap.sh`, random | Sign-in and sign-out throw `SESSION_SECRET must be set to 16+ chars`. The site renders, nobody can log in. Rotating it signs everyone out. |
| `AGENT_KEY_PEPPER` | `bootstrap.sh`, random | Issuing or verifying an agent API key fails loudly. Keys are stored as `sha256(key || pepper)` and cannot be re-derived, so **changing the pepper invalidates every issued agent key**. |
| `APP_PORT` | `bootstrap.sh`, `3000` | Defaults to 3000. It is the host loopback port the proxy targets. |
| `APP_IMAGE` | `bootstrap.sh`, `token-commons:current` | Defaults to that tag; rollback depends on the same default. |

### Affects capability, not startup

| Variable | Default | If absent, what is disabled |
|---|---|---|
| `COINGECKO_API_KEY` | empty | Live market reads fall back to the public tier with much heavier rate limits. The seed still works from its captured dataset. Token profiles and sourced events cannot be fetched, so the profile panel and news sections stay empty. |
| `COINGECKO_PLAN` | `demo` | Selects the host **and** the auth header: `demo` calls `api.coingecko.com` with `x-cg-demo-api-key`, `pro` calls `pro-api.coingecko.com` with `x-cg-pro-api-key`. A Pro key on the demo plan is a 401 that looks exactly like a bad key. Set both together. |
| `COINGECKO_BASE_URL` | provider host | Optional host override for a proxy. The header still follows the plan. |
| `TAKE_ATTESTATION_PROGRAM_ID` | `GQrGb…U8KJ` (devnet, in `.env.example`) | Attestation shows as `unconfigured`: no on-chain proof link, no submit path. The app runs normally without it. |
| `SOLANA_NETWORK` | `solana-devnet` | Labels the network in attestation links. Must stay devnet for this build. |
| `SOLANA_RPC_URL` | `https://api.devnet.solana.com` | The endpoint for swap quotes and support receipts. The public endpoint rate-limits hard under load; a keyed RPC is worth setting before any real traffic. |
| `SOLANA_MAINNET_RPC_URL` | `https://api.mainnet-beta.solana.com` | Read-only mainnet reads (mint authority, supply) on token pages. |
| `SUPPORT_TOKEN_MINT` | devnet USDC in `.env.example` | Contribution support is disabled cleanly and the UI shows it as unavailable. Unset means "do not accept contributions". |
| `SUPPORT_TOKEN_SYMBOL` | `USDC` | Display only; decimals are read from the mint account. It never changes what is paid. |
| `AGENT_MODEL_API_KEY`, `AGENT_MODEL_BASE_URL`, `AGENT_MODEL_ID` | unset | The research agent runs the deterministic stub and every `agent_runs` row says `deterministic-stub`. Set all three to use a real OpenAI-compatible model. |
| `AGENT_MODEL_TIMEOUT_MS` | `120000` | Request timeout. Keep it generous: reasoning models emit reasoning before content. |
| `AGENT_MAX_SNAPSHOT_AGE_MS` | `900000` | Oldest snapshot the agent may cite. A deployment may tighten this, never loosen it. |
| `AGENT_MIN_VOLUME_USD` | `100000` | Below this 24h volume, evidence is graded `thin`. |

### Only read when the database is reached over a network

Part one builds `DATABASE_URL` for a database on the compose network, so these
four are unset there. Part two uses all of them; section 14.3 is the full
explanation.

| Variable | Default | If absent |
|---|---|---|
| `sslmode` in `DATABASE_URL` | none | A production process refuses a plaintext connection to anything that is not loopback, and says which mode it expected. |
| `DATABASE_SSL_CA` | unset | `sslmode=verify-ca` and `verify-full` refuse to connect rather than silently not verifying. PEM text, the same text single-line with literal `\n`, or a path. |
| `DATABASE_TLS=off` | unset | The one documented way to allow an unencrypted production connection on a trusted private network. Logs a warning on every start. |
| `TOKEN_COMMONS_AUTO_MIGRATE` | on | Set `off` wherever the app role has no `CREATE`, so the first query of a cold function does not try to apply the schema. Part one runs the migration as the owner, so it can stay on. |
| `TOKEN_COMMONS_DB_POOL_MAX` | 3 serverless, 10 otherwise | Lowers the per-process connection ceiling. Per process, and the database sees it multiplied by the number of live instances. |

To add a CoinGecko key later, edit `.env` on the server and restart:

```bash
cd /opt/token-commons
sudo -u tokencommons $EDITOR .env     # set COINGECKO_API_KEY and COINGECKO_PLAN together
sudo -u tokencommons docker compose up -d --force-recreate app
```

No rebuild is needed for an environment change; the image reads every value at
runtime.

---

## 6. TLS

**Caddy**, and here is the reason it is not nginx. Caddy obtains, serves and
**renews** the certificate on its own: one config file, no `certbot`, no cron
reload hook, none of the "the cert expired because the hook ran in a container
that no longer exists" failure mode. It also sets HTTP-to-HTTPS redirects and
HTTP/3 by default. nginx is the correct choice if you already run it for other
sites; the config is a `proxy_pass http://127.0.0.1:3000` plus `certbot`.

`/etc/caddy/Caddyfile` as written by `bootstrap.sh`:

```caddyfile
tc.example.com {
	encode zstd gzip
	reverse_proxy 127.0.0.1:3000
	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "strict-origin-when-cross-origin"
	}
	log {
		output file /var/log/caddy/tc.example.com.log
		format json
	}
}
```

Operate it:

```bash
systemctl status caddy
journalctl -u caddy -f          # ACME and proxy errors
caddy validate --config /etc/caddy/Caddyfile
systemctl reload caddy
```

If the certificate never issues, in this order: DNS is not resolving to this
host yet, port 80 is closed (HTTP-01) or 443 (TLS-ALPN), or the domain is already
behind another proxy or CDN. Caddy's log names which challenge failed.

Behind a CDN or another TLS terminator, set `SKIP_PROXY=1` and proxy to
`127.0.0.1:3000` yourself. The app needs the `X-Forwarded-For` header set by that
proxy for the v1 rate limiter to see real client IPs; Caddy sets it by default.

---

## 7. Updating

```bash
cd /opt/token-commons
sudo -u tokencommons bash deploy/deploy.sh
```

In order, and stopping at the first failure:

1. **Pull** `origin` for the checked-out branch (fast-forward only; it refuses to
   pull over local changes rather than clobbering them).
2. **Start and wait for Postgres** to report healthy.
3. **Tag the running image as `token-commons:previous`**, the rollback target.
   This happens *before* the build, so a failed build cannot destroy it.
4. **Build** the new image.
5. **Apply the schema and seed**: `db-init` runs every statement in
   `lib/schema.sql` (all `CREATE ... IF NOT EXISTS`) and then seeds **only if the
   database holds no tokens and no seed marker**. A second deploy therefore
   changes no row. See section 8.
6. **Restart** the app container from the new image.
7. **Wait for `/api/health`**. If it does not come up, the script rolls back to
   `token-commons:previous` automatically and exits non-zero.

Timings on a 2 vCPU box: a code-only update is roughly 90 seconds (mostly the
`next build`), a no-op re-run about 30.

### Verified, on this machine

Two full `deploy.sh` passes against the same database, measured around the second:

```
before: 3|7|574|15|14|19|33|21|9|3|7
after:  3|7|574|15|14|19|33|21|9|3|7
tokens=3db140df4ae6b1270f582c28489ce5af          takes=ca963385a7678b248a2efa84f1f1dd82
accounts=b62f2bd23941b27de7e3614edaea2aaf        evidence=02f4d6d11155b2d3fef080ddbe5cf977
events=fe2c3d56113af4b98b54895ee49a5b92          (identical before and after)
db-init: seed marker present; nothing to seed, no row will change
```

Columns are accounts, tokens, market_snapshots, pool_snapshots, token_events,
takes, take_evidence, take_endorsements, take_challenges, take_evaluations,
agent_runs.

One honest caveat on that reading: `market_snapshots` also grows from **page
views**, not only from deploys, so the count you see on your own server will be
whatever you have served. The check that matters is that a deploy adds nothing,
which is what the digests above show.

---

## 8. The database: schema, seed, and what may not happen twice

- **The schema** is `lib/schema.sql`, applied by `db-init` on every deploy and by
  `lib/db.ts` on first query unless `TOKEN_COMMONS_AUTO_MIGRATE=off`. Every
  statement is `CREATE ... IF NOT EXISTS` and
  every migration is additive (a new column, a new constraint, `ADD COLUMN IF NOT
  EXISTS`), so applying it to an older database is safe and applying it twice
  changes nothing.
- **The seed** writes the captured dataset in `data/tokenized-stocks-capture-2026-12-15.json`
  (six Solana tokenised equities, ~90 daily closes each, top pools) plus JUP, the
  demo Take graph, and one agent run per token. It **truncates the tables it
  owns** before writing, so running it by hand resets the demo rather than
  duplicating it.
- **The guard** is `deploy_state`, a small table created by `db-init` (not part of
  `lib/schema.sql`). After a successful seed it records `seeded_at`. `db-init`
  seeds only when the table exists with no marker **and** `tokens` is empty. A
  database that already holds tokens without a marker, for example a restored
  backup, is recorded as `source: pre-existing` and **left untouched**. A deploy
  never truncates data it did not create.

**`db-init` is the only blank-to-seeded command.** Two others exist beside it and
do different jobs, so neither is a second way to seed:

| Command | Job | Writes data | Where it is used |
|---|---|---|---|
| `npm run db:init` | Apply the schema, then seed only if the database is empty and unmarked | Only on a fresh database | Every compose deploy (section 7) |
| `npm run db:migrate` | Apply the schema in one transaction under an advisory lock, and nothing else. `-- --check` applies and rolls back | No | Part two, where migrations run from an operator machine with a role that may change the schema, and the app role has none |
| `npm run db:load-capture` | Load `data/tokenized-stocks-capture-2026-12-15.json` into an existing database, rewriting only the rows that capture produced, in place. Never deletes | Rewrites those rows | Part two, and any time the captured market data or the token profile text should be refreshed without touching accounts or Takes |

To reseed deliberately (this destroys the current record):

```bash
cd /opt/token-commons
sudo -u tokencommons docker compose exec -T db psql -U tokencommons -d token_commons \
  -c "DELETE FROM deploy_state WHERE key = 'seeded_at'"
sudo -u tokencommons bash deploy/deploy.sh
```

---

## 9. Backups

The database is the state. `.env` is the only other thing worth keeping: it holds
the database password and the session key.

**Back up** to a file outside the compose volume:

```bash
cd /opt/token-commons
stamp=$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p /var/backups/token-commons
docker compose exec -T db pg_dump -U tokencommons -d token_commons -Fc \
  > "/var/backups/token-commons/tc-$stamp.dump"
ls -lh "/var/backups/token-commons/tc-$stamp.dump"
```

A nightly job, keeping fourteen days:

```bash
# /etc/cron.d/tc-backup
15 3 * * * tokencommons cd /opt/token-commons && docker compose exec -T db pg_dump -U tokencommons -d token_commons -Fc > /var/backups/token-commons/tc-$(date +\%Y\%m\%d).dump && find /var/backups/token-commons -name 'tc-*.dump' -mtime +14 -delete
```

Copy the dumps off the machine. A backup that lives only on the host it backs up
is not a backup.

**Restore** into a running stack. `pg_restore --clean --if-exists` replaces the
schema objects, so this is a destructive operation and the command says so:

```bash
cd /opt/token-commons
docker compose stop app                          # nothing writes during the restore
docker compose exec -T db pg_restore -U tokencommons -d token_commons \
  --clean --if-exists --no-owner < /var/backups/token-commons/tc-20261215T031500Z.dump
docker compose start app
bash deploy/smoke.sh
```

A restored database brings its own `deploy_state` rows, so the next deploy skips
the seed, which is correct: the data is already there.

Prove a backup before you need it, into a scratch database:

```bash
docker compose exec -T db createdb -U tokencommons tc_restore_check
docker compose exec -T db pg_restore -U tokencommons -d tc_restore_check \
  --no-owner < /var/backups/token-commons/tc-20261215T031500Z.dump
docker compose exec -T db psql -U tokencommons -d tc_restore_check \
  -c "SELECT (SELECT count(*) FROM tokens) AS tokens, (SELECT count(*) FROM takes) AS takes"
docker compose exec -T db dropdb -U tokencommons tc_restore_check
```

---

## 10. Rolling back

```bash
cd /opt/token-commons
sudo -u tokencommons bash deploy/rollback.sh
```

It retags `token-commons:previous` as `token-commons:current`, recreates the app
container and waits for health. No rebuild, no network, no database change.

`deploy.sh` runs this same path automatically when a new image fails its health
check. Two limits, stated rather than implied:

- **There is no schema rollback.** Rolling back to code older than the newest
  migration is safe only because every migration here is additive and
  `CREATE ... IF NOT EXISTS`. A destructive migration would need its own
  reversal, and none exists.
- **One step only.** `previous` holds the last image that passed health, not
  five. A second rollback restores the image you just moved away from.

---

## 11. Logs and day-to-day

```bash
cd /opt/token-commons
docker compose logs -f app          # application
docker compose logs -f db           # database
docker compose ps                   # health of both
docker stats --no-stream
journalctl -u caddy -f              # TLS and proxy

systemctl list-timers 'token-commons-*'   # when the hourly clock last ran, and when it is next due
tail -n 50 /var/log/token-commons/hourly.log   # snapshots, settlement sweep, news briefs
tail -n 50 /var/log/token-commons/agent.log    # the research agent's run, and why it abstained
```

Restart without deploying: `docker compose restart app`.
Stop everything but keep the data: `docker compose down` (the `db_data` volume
survives; `down -v` deletes it, which deletes the database).

---

## 12. What was not tested here

Written down rather than glossed over. Everything in this list was reasoned from
the configuration, not observed on a real VPS:

- **`bootstrap.sh` end to end on a clean Ubuntu host**, including the Docker apt
  repository, `ufw` and the Caddy install. It was reviewed and its commands are
  standard, but it has not run against a virgin machine.
- **Certificate issuance and renewal** for a real public domain. Caddy's ACME
  flow needs DNS and port 80/443 from the internet.
- **The provider-level cloud firewall**, which is outside `ufw`'s control.
- **Docker running as a non-root user after `usermod -aG docker`**: the group
  change applies to new sessions, so `bootstrap.sh` uses `sudo -u`, but verify
  with `sudo -u tokencommons docker ps` after your first login.
- **Outbound network from the host to CoinGecko with a real key.** In the
  verification container the seed ran with no key and logged `fetch failed` for
  profiles and event sources; those sections stay empty until a key is set.
- **Restoring a real backup** onto a second machine.
- **Vercel itself.** Part two is written from Vercel's documentation and from the
  behaviour measured here, not from a deployment. Nothing was run on Vercel: see
  section 14.10 for the list of what is documentation rather than measurement.

Everything in sections 2 to 8 that is a measurement was run on a single Ubuntu
24.04 host with Docker 29.10 and compose v5.8: the full stack came up against a
fresh database, migrated, seeded, answered `/api/health`, and served `/`,
`/tokens`, a token page and the v1 JSON surface.

---

## 13. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `POSTGRES_PASSWORD must be set in .env` | `.env` missing or empty | Run `bootstrap.sh`, or copy `.env.example` to `.env` and fill it in |
| `/api/health` returns 503, `checks.database` has an error | Postgres is starting, or `.env` holds a different password than the volume was created with | `docker compose logs db`; the password is set once, at volume creation. Changing `.env` later does not change it: either restore the old value or `docker compose down -v` (destroys data) |
| App container restarts in a loop | Usually `SESSION_SECRET` under 16 characters or a bad `DATABASE_URL` | `docker compose logs app` names it |
| Certificate never issues | DNS not pointing here, or 80/443 closed | `journalctl -u caddy -f`, then check `dig` and the provider firewall |
| `502` from the proxy | App not up or not healthy | `docker compose ps`, `docker compose logs app` |
| Deploy fails at "health" and rolls back | The new image cannot serve | The rollback already restored service; `docker compose logs app` shows why |
| Seed produced no takes | It never ran (marker present) or the provider was unreachable | The seed says which; delete the `seeded_at` row to force a reseed |
| `permission denied` on the docker socket | Shell is older than the group change | Log out and back in, or run through `sudo -u tokencommons` |

---

## 14. Part two: the app on Vercel, the database staying here

The owner's chosen end state: **the app runs as serverless functions on Vercel, the
database stays on this VPS**, with a move to Neon later. Part one is already the
correct place for the data. This section changes only what talks to it, and it is
written to be done once, in order.

Nothing in this section was deployed. Where a statement is about Vercel, PgBouncer,
Neon or PostgreSQL behaviour that was not run on this machine, it is marked
**documentation**. Where it was measured, it says so and quotes the read.

### 14.1 What changes, and what does not

```
  part one:   browser ──TLS──► Caddy ──► app container ──► db container (compose network)
  part two:   browser ──TLS──► Vercel ──► function      ──TLS──► PgBouncer on this VPS ──► Postgres
```

Unchanged: the database, its schema, its data, `lib/schema.sql`, the seed, the
backup, the devnet assumptions.

Changed: the app is no longer on this machine, so the database is no longer on a
private network with it. Three consequences, and every step below follows from them.

1. **The database is reachable from the internet**, and Vercel has no fixed address
   to allowlist. TLS with a certificate you verify is what replaces the allowlist.
2. **Connections become the scarce resource.** Each function instance holds its own
   pool and there is no ceiling on instances.
3. **Schema changes cannot happen inside a request**, so the app role loses its
   `CREATE` and migrations run from your machine.

The compose stack can keep running while you do this. Cut over by pointing Vercel at
the same database; there is no data to move. If you would rather not have two writers,
`docker compose stop app` first and leave `db` up.

### 14.2 The extra work on this VPS

**An app role with no DDL.** The container in part one connects as the owner, which is
fine when the only client is a container you control. A role reachable from the
internet should not be able to change the schema.

```bash
sudo -u postgres psql <<'SQL'
CREATE ROLE token_commons_app LOGIN PASSWORD 'PASTE_APP_PASSWORD';
SQL

sudo -u postgres psql -d token_commons <<'SQL'
GRANT USAGE ON SCHEMA public TO token_commons_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO token_commons_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO token_commons_app;
REVOKE CREATE ON SCHEMA public FROM token_commons_app;
SQL
```

Prove the split before going further. The second command must **fail**:

```bash
PGPASSWORD='PASTE_APP_PASSWORD' psql "host=127.0.0.1 dbname=token_commons user=token_commons_app sslmode=disable" \
  -c 'CREATE TABLE should_fail (id int);'
# ERROR:  permission denied for schema public
```

If that `CREATE TABLE` succeeds, the role split is wrong and this deployment is weaker
than this section claims.

**TLS on PostgreSQL itself.** Part one terminates TLS at Caddy, for browsers. That does
nothing for a database connection, which is a different port and a different protocol.
A self signed certificate is right here: it is yours, so a certificate that does not
chain to yours means somebody is in the middle.

```bash
sudo mkdir -p /etc/postgresql/16/main/tls && cd /etc/postgresql/16/main/tls
sudo openssl req -new -x509 -days 3650 -nodes \
  -subj "/CN=db.YOUR-DOMAIN.example" \
  -addext "subjectAltName=DNS:db.YOUR-DOMAIN.example" \
  -out server.crt -keyout server.key
sudo chown postgres:postgres server.crt server.key && sudo chmod 600 server.key
```

Keep `server.crt`: it is the CA the app will verify against. It is a public
certificate, not a secret. Copy it to your operator machine, and paste its contents
into Vercel as `DATABASE_SSL_CA`.

`/etc/postgresql/16/main/postgresql.conf`:

```conf
ssl = on
ssl_cert_file = '/etc/postgresql/16/main/tls/server.crt'
ssl_key_file  = '/etc/postgresql/16/main/tls/server.key'
listen_addresses = '127.0.0.1'    # only PgBouncer, on this host, talks to 5432
password_encryption = scram-sha-256
```

```bash
sudo systemctl restart postgresql
sudo -u postgres psql -c "SHOW ssl;"       # ssl | on
```

`listen_addresses = '127.0.0.1'` is the important line: the public port is PgBouncer's
and nothing else. If you skip 14.4 and expose 5432 directly, use `'*'` and add 5432 to
`ufw` instead of 6432.

**Why an IP allowlist will not work.** Vercel functions connect from a large, shared
and changing set of addresses, so an `allow` rule either blocks the app or has to be
wide enough to mean nothing. (Documentation: this is Vercel's networking model, and
static egress addresses are the paid feature that exists to solve it. Check your plan
before relying on one.) What replaces it: verified TLS, a SCRAM password per role, and
`fail2ban` on the auth port for the noise.

### 14.3 The connection string and the TLS modes

The app reads `sslmode` from `DATABASE_URL` and follows libpq, which is the table in
`psql`'s manual:

| sslmode | encrypted | certificate checked | hostname checked |
|---|---|---|---|
| disable | no | n/a | n/a |
| require, no-verify | yes | no | no |
| verify-ca | yes | yes, against `DATABASE_SSL_CA` | no |
| verify-full | yes | yes | yes |

For a self signed certificate on a VPS use **`verify-ca`**, not `verify-ca`-by-accident
and not `require`:

- **`require` alone does not work with a self signed certificate.** Measured against
  PostgreSQL 16 with the certificate above: it fails with `self-signed certificate`.
  With the driver version in this repository, `require` is treated as a full
  verification. The mode that works is `verify-ca` plus the CA.
- **`verify-full` compares the hostname as well**, so it fails when you connect by IP
  address: measured, `Hostname/IP does not match certificate's altnames: IP: x.x.x.x is
  not in the cert's list`. That is correct behaviour, not a bug. Either connect by the
  name in the certificate or use `verify-ca`.

`sslmode=disable` and an absent `sslmode` are refused by a production process on any
host that is not loopback. `DATABASE_TLS=off` is the one documented way past that, for
a trusted private network, and it logs a warning on every start.

The result looks like this:

```
DATABASE_URL=postgresql://token_commons_app:PASSWORD@db.YOUR-DOMAIN.example:6432/token_commons?sslmode=verify-ca
DATABASE_SSL_CA=-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----
```

`DATABASE_SSL_CA` can be the PEM text, the same text on one line with literal `\n`, or
a path to a file. A dashboard will almost always keep it on one line, so the `\n` form
is the one you will actually paste. Both forms were measured through a real handshake
and both connect with TLS 1.3.

One implementation note, because it is the kind of thing that silently undoes the
above: the driver merges the parsed connection string over any explicit TLS option the
code sets, and it reads `sslrootcert` off the local disk while parsing. So the app
strips the ssl parameters from the string before handing it to the driver and builds
the TLS options itself. Nothing to configure; this is why the URL is enough.

### 14.4 Connection pooling

**With compose (part one) you can skip this.** The database is on the compose network,
`docker-compose.yml` publishes no database port, and `deploy-bundle.test.ts` fails the
build if one appears.

**With Vercel it is the recommended setup**, because a serverless function opens as
many connections as its pool allows, per instance, with no ceiling on instances. Thirty
concurrent visitors can be thirty functions, each holding its own pool, and PostgreSQL
spends its whole `max_connections` budget on mostly idle sessions. The symptom is a page
that sometimes times out and `FATAL: sorry, too many clients already` in the log.

PgBouncer in **transaction pooling** mode multiplexes each function's connection onto a
small fixed set of real server connections for the length of a transaction, so two
hundred clients share ten backends.

```bash
sudo apt-get install -y pgbouncer
```

`/etc/pgbouncer/pgbouncer.ini`:

```ini
[databases]
token_commons = host=127.0.0.1 port=5432 dbname=token_commons

[pgbouncer]
listen_addr = 0.0.0.0
listen_port = 6432
auth_type = scram-sha-256
auth_file = /etc/pgbouncer/userlist.txt

; The whole point: a server connection is held only for a transaction.
pool_mode = transaction
max_client_conn = 200
default_pool_size = 10
reserve_pool_size = 5
server_idle_timeout = 60

; TLS towards the client. PgBouncer is the only thing exposed, so it terminates it.
client_tls_sslmode = require
client_tls_cert_file = /etc/postgresql/16/main/tls/server.crt
client_tls_key_file  = /etc/postgresql/16/main/tls/server.key
```

`/etc/pgbouncer/userlist.txt` needs the SCRAM verifier, which you copy from Postgres
rather than invent:

```bash
sudo -u postgres psql -Atc "SELECT 'token_commons_app', '\"' || rolpassword || '\"' FROM pg_authid WHERE rolname='token_commons_app'" \
  | sudo tee /etc/pgbouncer/userlist.txt
sudo chown postgres:postgres /etc/pgbouncer/userlist.txt && sudo chmod 600 /etc/pgbouncer/userlist.txt
sudo systemctl restart pgbouncer
```

Open only the pooler port:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 6432/tcp
sudo ss -ltnp | grep -E '5432|6432'      # 5432 on 127.0.0.1 only, 6432 public
```

Then check it from a machine that is **not** this VPS, so the check covers the public
path:

```bash
psql "host=db.YOUR-DOMAIN.example port=6432 dbname=token_commons user=token_commons_app password=PASTE sslmode=verify-ca sslrootcert=/path/to/server.crt" -c 'SELECT 1;'
```

**The caveat, precisely.** Transaction pooling means a session does not survive one
transaction. Anything that has to outlive a transaction breaks: session `SET`, `LISTEN`
/ `NOTIFY`, temporary tables, cursors, `pg_advisory_lock` held across statements, and
named prepared statements.

What this app actually uses, checked in the source rather than assumed: ordinary
`BEGIN` / `COMMIT` transactions in `lib/db.ts`, and `pg_advisory_xact_lock` in
`scripts/migrate.ts`, which is transaction scoped and therefore safe. No `SET`, no
`LISTEN`, no temporary tables, no cursors, and the driver sends unnamed statements.

**One thing does not carry over and needs a manual step.** `lib/db.ts` sends
`statement_timeout` as a startup parameter of the connection. In transaction mode
PgBouncer does not forward a client's startup parameters to the server, so that timeout
would silently not apply. (Documentation: PgBouncer's startup parameter handling. What
is measured here is that the driver sends it in the startup packet, at
`node_modules/pg/lib/client.js` `getStartupConf`, which is why the caveat applies.) Set
it on the role instead, once, where the server applies it when it opens the connection:

```bash
sudo -u postgres psql -d token_commons -c "ALTER ROLE token_commons_app SET statement_timeout = '8s';"
```

### 14.5 Pool sizing under serverless

Already in the code, no configuration needed. A serverless process gets **3
connections, a 5s idle timeout, a 5s connect timeout, an 8s statement timeout and a 9s
query timeout**, with `allowExitOnIdle`. A long lived server keeps 10 / 30s. The
reasons:

- Three covers the handful of queries a page issues in parallel (a token page reads the
  token, its snapshots and its Takes together) while keeping thirty instances under a
  hundred connections, a stock PostgreSQL's default ceiling.
- The 5s idle release matters because a frozen function cannot close its sockets; the
  shorter the window it holds one, the fewer the database has to reap.
- The 8s statement budget keeps a slow query from outliving the function that issued it,
  which is how a connection gets orphaned mid-statement.

That is also why PgBouncer is recommended rather than required: behind it a connection
is far cheaper, so 3 per instance stays comfortable.

A connection that dies mid session is dropped and the next request dials a fresh one.
**Reads retry once, and only when the pool never got a socket**, because nothing was
sent and repeating cannot apply a statement twice. **Writes are never retried**, because
a write whose socket died may have committed. That is how a ledger gets two of
everything.

### 14.6 Bringing the database up, from your operator machine

`db:init` runs inside the compose network (section 7) and is not what you run from a
laptop against the pooler. From here, the commands are:

```bash
git clone https://github.com/etvjay/token-commons.git && cd token-commons
npm ci

read -rs PGPASS     # the OWNER role's password, not the app role's
export DATABASE_URL="postgresql://tokencommons:${PGPASS}@db.YOUR-DOMAIN.example:6432/token_commons?sslmode=verify-ca"
export DATABASE_SSL_CA=/path/to/server.crt
```

If the database is already running from part one, it has schema and data and there is
nothing to do except keep it current:

```bash
npm run db:migrate         # apply any new statements in lib/schema.sql, writes no data
npm run db:load-capture    # optional: refresh the captured market rows and profile text
```

If you are starting from an empty database that has never had data:

```bash
npm run db:migrate
npm run db:load-capture
```

**Do not run `npm run seed` here.** It truncates the tables it owns, which is what it is
for on a demo reset and is not what you want against a database somebody is using.
`db:load-capture` exists for exactly this case: it matches the rows the capture produced
(by provider, retrieval time, endpoint and `observed_at`) and rewrites them in place,
never deletes. `takes.baseline_snapshot_id` points at those snapshots, so a
delete-and-reinsert would either fail on the foreign key or cascade the evidence a Take
rests on out of existence.

`db:migrate -- --check` applies `lib/schema.sql` and rolls it back, which proves the
file is valid against that database without changing it.

**Measured**, on a blank PostgreSQL 16 container with the certificate above, running the
whole sequence twice in a row with `NODE_ENV=production` and `sslmode=verify-ca`:

```
→ connected; PostgreSQL 16.16; 0 table(s) before
✓ migrated: 32 table(s) after, 65 statement(s) applied, safe to run again
✓ seeded: 7 tokens (6 tokenized equities), 574 snapshots, 15 pool rows, 19 takes,
          33 evidence rows, 14 token events, 7 agent runs
  after:  574 snapshots, 15 pool rows, 19 takes, 6 token profiles
```

The second run produced a byte identical count table (`accounts 3, agent_runs 7,
market_snapshots 574, pool_snapshots 15, take_evidence 33, takes 19, token_events 14,
token_profiles 6, tokens 7`). `npm run db:load-capture` on its own, run twice, leaves
every count unchanged.

One note on the profile count: the seed's live profile refresh needs a CoinGecko key and
is rate limited without one, so the six token profiles come from the **captured**
dataset through `db:load-capture`. There are six and not seven because the capture holds
no profile for JUP, which is a real absence and is reported as one.

### 14.7 The Vercel project

**Import.** Vercel dashboard, *Add New → Project*, import `etvjay/token-commons`, branch
`master` (or a promotion branch, per your release process). The preset is Next.js and
the defaults are correct. No build-time variable is needed: `npm run build` reads no
database and no credential, which the `build` job in CI proves on every pull request.

**Variables.** Set these for Production. `DATABASE_URL` holds a password and
`DATABASE_SSL_CA` identifies your host; the rest are listed with their secrets in
`.env.example`.

| Key | Secret | Value | If it is missing |
|---|---|---|---|
| `DATABASE_URL` | yes | the app role's URL from 14.3, port **6432**, `sslmode=verify-ca` | every database route 500s and `/api/health` 503s |
| `DATABASE_SSL_CA` | no | contents of `server.crt` | `verify-ca` refuses to connect |
| `SESSION_SECRET` | yes | `openssl rand -hex 32` | sign-in and sign-out throw; nobody can log in |
| `TOKEN_COMMONS_AUTO_MIGRATE` | no | `off` | the first query of a cold function tries to create tables and fails on `permission denied for schema public` |
| `AGENT_KEY_PEPPER` | yes | 32+ random bytes | issuing or verifying an agent key fails loudly |
| `COINGECKO_PLAN` | no | `pro` or `demo`, matching the key | a Pro key on `demo` is a 401 that looks like a bad key |
| `COINGECKO_API_KEY` | yes | your key | the public tier: heavier rate limits, thinner agent evidence, empty profile panels |
| `SOLANA_MAINNET_RPC_URL` | no | a Helius or QuickNode URL | the public mainnet endpoint rate-limits hard and token pages slow down |

Do **not** set `PORT`. `next start` pins `-p 3000` and Vercel routes its own way.

**Region.** Pick the Vercel function region physically closest to this VPS. Every
database query is a round trip and a page issues a handful, so distance is felt on every
page load. Project *Settings → Functions → Region*.

(Documentation: the available region ids and the default behaviour are Vercel's, and the
dashboard is the only authority on which ones your plan offers. The app does not set
`preferredRegion`, so it follows the project setting.)

This is the largest performance decision in the move and it has nothing to do with the
code.

### 14.8 Verifying the move

```bash
npm run smoke -- --base-url https://your-deployment.vercel.app
```

It exits 0 only if every check passes, so it can gate the cut-over without a person
reading the output. What it covers:

1. `/api/health`, and `checks.database = ok` specifically.
2. Every public page: `/`, `/tokens`, `/new`, `/onboarding`, `/wallet`,
   `/notifications`, `/vault`, `/agent/new`, a token page and a Take page, discovered
   from the API rather than hardcoded.
3. Every read endpoint: the registry and token detail, feed, news, liquidity, thesis,
   Take detail and evaluation, search, the trades quote, `openapi.json`.
4. The two pages whose id is only knowable from a Take's author: `/agent/{id}` and
   `/u/{handle}`.
5. The refusals: an unknown token and an unknown Take must both be 404. Without this,
   "200" above would prove nothing.
6. The guards: `POST /api/takes` and `POST /api/v1/takes` without a credential must be
   401.
7. **A write path.** `POST /api/outcomes/evaluate` on a Take whose horizon has passed,
   then re-reading `/api/v1/takes/{id}/evaluation` to see the verdict row's
   `evaluated_at` change. That is the write proved end to end, from outside, with no
   wallet and no key.

`--read-only` skips the write. `--json` prints machine readable output.

**Measured**, against `next start` on a seeded database with `TOKEN_COMMONS_AUTO_MIGRATE=off`
and TLS on: 35 checks, 35 passed, exit 0, including
`POST /api/outcomes/evaluate  HTTP 200, result=not_evaluable, verdict row rewritten at
2026-12-15T14:53:02.389Z`. With the server stopped, the same command gives
`ECONNREFUSED connecting to 127.0.0.1:3000` on every check and exit 1.

`deploy/smoke.sh` from part one is not redundant with this: it is the deploy script's
own post-deploy check inside the compose path, and it needs the compose files. This one
takes a base URL and runs from anywhere.

**The two routes that need a wallet.** The smoke script cannot sign, so check these by
hand once, in a browser:

- **The swap.** Connect a devnet wallet on a token page, ask for a quote, approve the
  swap. `POST /api/trades/build` returns an unsigned transaction, the wallet signs it,
  `POST /api/trades/submit` broadcasts and verifies it landed. A failure is almost always
  `SOLANA_RPC_URL` unreachable or a devnet program that has been reset.
- **The attestation.** Open a Take, build its attestation, sign with the author's wallet,
  submit. `POST /api/takes/{takeId}/attestation/build` then `/submit`. The app never
  holds a key: an error that names the program id means
  `TAKE_ATTESTATION_PROGRAM_ID` is wrong, and one that names the signature means the
  wallet did not sign the bytes `/build` returned.

Both are devnet. Neither moves real funds.

**The hourly job.** Snapshots, the settlement sweep and the news briefs run from the
systemd timers `token-commons-hourly` (at :00) and `token-commons-agent` (at :01) on this
VPS, not in GitHub Actions and not on Vercel. They read `/opt/token-commons/.env`:

| Variable | Value |
|---|---|
| `DATABASE_URL` | the app role's URL, `DATABASE_TLS=off` on the compose private network |
| `COINGECKO_API_KEY` | your key |
| `COINGECKO_PLAN` | `pro` or `demo`, matching the key |
| `AGENT_MODEL_API_KEY`, `AGENT_MODEL_BASE_URL`, `AGENT_MODEL_ID` | the brief writer and the agent |

The logs are `/var/log/token-commons/hourly.log` and `/var/log/token-commons/agent.log`
(§11). `systemctl list-timers 'token-commons-*'` shows when each last ran and when it is
next due. A green CI run is not evidence the clock is running: `ci.yml` has no scheduled
job.

### 14.9 Backup, and the move to Neon

**Back up before anything else.** Section 9 already does this; the only change is that
`pg_dump` can now run against the pooler from anywhere:

```bash
pg_dump -Fc --no-owner "host=db.YOUR-DOMAIN.example port=6432 dbname=token_commons user=tokencommons sslmode=verify-ca sslrootcert=/path/to/server.crt" \
  | gzip > /var/backups/tc/$(date +%F).dump.gz
```

Copy those files somewhere that is not this VPS. A backup that lives only on the machine
it backs up is not a backup. Restore-test once, into a scratch database, with
`pg_restore --no-owner` on both sides so ownership differences do not fail the restore.
Also keep `pg_dumpall --roles-only` once: a database dump does not carry passwords.

**Moving to Neon later is cheap**, because nothing in the app knows where the database
is. The whole procedure is a dump, a restore, a `DATABASE_URL`, and a smoke run:

1. Create the Neon project in the region closest to the Vercel functions, so the round
   trip does not get worse.
2. `pg_dump -Fc --no-owner` here, `pg_restore --no-owner` into Neon.
3. Point `DATABASE_URL` at Neon with `?sslmode=verify-full` and **drop
   `DATABASE_SSL_CA`**: Neon presents a certificate from a public CA, so the system
   trust store is the right verifier and pinning your own certificate would fail.
   (Documentation: Neon's connection and TLS documentation. Confirm the mode their
   connect string uses before you switch.)
4. `npm run smoke -- --base-url ...` and confirm every check passes.
5. Keep this database running, read only, for a week. If nothing is missing, drop it.

Two things to do at the move, not after it: set `ALTER ROLE ... SET statement_timeout`
on the new role if Neon's pooler is in transaction mode (Neon requires its pooled host
for serverless clients), and update `TOKEN_COMMONS_DATABASE_URL` in the GitHub secrets.
Forgetting the second is how the hourly timers keep writing to a database you retired.

Once Neon is the target, stop PgBouncer. Neon pools on its side and a second pooler adds
a hop and a place for a timeout to disappear.

### 14.10 What is documentation rather than measurement

- **Vercel's runtime**: function duration, memory, cold start behaviour, egress
  addressing, region ids. The pool sizing assumes a function serves a few concurrent
  requests and is frozen between them, which is Vercel's documented model.
- **PgBouncer's startup parameter handling**, as above.
- **Neon's TLS, pooling and region behaviour**, and the restore into Neon.
- **The two wallet-signed flows**, which need a signature this work does not have.
- **`pg_dump` and `pg_restore` across versions**: run both at the server's major version.

Measured on this machine instead: every TLS mode in 14.3, the pool numbers in 14.5, the
migration and capture-load counts in 14.6, and the smoke script in 14.8.

### 14.11 Troubleshooting the remote path

| Symptom | What it is | What to check |
|---|---|---|
| `/api/health` 503 with a database message | unreachable from the function | the URL's host and port (6432, not 5432), `sslmode` present, `DATABASE_SSL_CA` complete, `ufw` allows 6432 |
| Pages 500 with `permission denied for schema public` | `TOKEN_COMMONS_AUTO_MIGRATE` is still on | set it to `off`, then `npm run db:migrate` from your machine |
| Pages 500 with `lib/schema.sql not found` | the bundle did not carry the schema file | `next.config.ts` traces it; if it reappears the build ran from a different root |
| `self-signed certificate` in the log | `sslmode=require` against your own certificate | use `sslmode=verify-ca` with `DATABASE_SSL_CA` |
| `Hostname/IP does not match certificate's altnames` | `sslmode=verify-full` while connecting by IP | connect by the name in the certificate, or use `verify-ca` |
| `FATAL: sorry, too many clients already` | connections, not queries | PgBouncer is not in front, or `default_pool_size` is too high |
| Every page correct, all numbers empty | migrated but not loaded | `npm run db:load-capture`; do not run `seed` against a live database |
| Sign-in fails intermittently | wallet nonces are held in process memory, so a sign-in started on one instance may be verified by another that never saw the nonce. A real limitation of this build. | retry; or keep one instance until nonces are stored in the database |

Known limitations of this build, which no configuration fixes:

- **Wallet sign-in nonces live in process memory** (`lib/auth.ts`, a `Map`). A nonce
  issued by one instance is not visible to another, so a multi-instance deployment can
  fail a sign-in with `no_nonce` and succeed on a retry. The `nonces` table exists in the
  schema for exactly this and nothing uses it yet.
- **The rate limiter** (`lib/ratelimit.ts`) is per instance, so a limit of N per hour is
  roughly N per hour per live instance. It is a speed bump, not a wall.
- **The economics need the GitHub secrets** in 14.8. Until they exist, no pool settles on
  a clock.
