# Deploying Token Commons on your own VPS

This is the operator runbook: the commands in the order you will actually run
them, and the reasons behind each one.

**There are two paths in this file, and they are not alternatives to each other
so much as two stages of the same plan.**

- **Part one (sections 1 to 13) is the primary route and the one that is
  running:** the Next.js app and a PostgreSQL 16 database on one Ubuntu server,
  in docker compose, with Caddy serving TLS. Everything here is the operator's
  day to day: bootstrap, deploy, rollback, smoke, backup.
- **Part two is the move to Vercel:** the same database, on the same VPS,
  reached over the internet by the app running as serverless functions. It keeps
  the data where it already is and changes only what connects to it. It has its own
  runbook, [DEPLOY-VERCEL.md](DEPLOY-VERCEL.md), and section 14 below points at it.

Both paths share one database schema, one seed, and one set of rules about what
may not happen twice (section 8). The database commands differ because the
privileges differ, and the Vercel runbook says which to use.

The whole thing is three commands on a fresh machine, plus one to check it.

**Devnet only.** The swap executes against a Raydium CPMM pool on Solana devnet,
and it is labelled as devnet in the UI. Nothing here moves real funds, and this
image should not be treated as a payments deployment.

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
6. **The database certificate** under `certs/`, through `deploy/certs.sh`: a CA,
   and a server certificate for the names PostgreSQL is dialled by. The key is
   `0600` and owned by the uid PostgreSQL runs as. Section 6.2 explains why the
   database has one at all.
7. **The firewall**: `ufw` denies inbound by default and allows only the SSH
   port, 80/tcp, 443/tcp and 443/udp.
8. **Caddy**, terminating TLS for `$DOMAIN` and proxying to `127.0.0.1:3000`.
9. **`deploy/deploy.sh`**, as the deploy user: build, schema, seed once, start,
   health check, with the database TLS guard in front of all of it.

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
| `DB_TLS_HOSTNAME` | empty | Comma-separated names the database certificate carries, for example `db.tc.example.com`. Needed only if a client will use `sslmode=verify-full`, which compares the name. `verify-ca` compares the chain and needs nothing here. |

### Firewall, and the one Docker fact that matters

`ufw` and Docker do not compose the way people assume. When a container
publishes a port, Docker writes its own `iptables` rules in the `DOCKER` chain,
which are evaluated **before** `ufw`'s. A published port is therefore reachable
even if `ufw` denies it. Two consequences follow, and both are in
`docker-compose.yml`:

- **Postgres publishes 5432, deliberately.** The Vercel deployment runs on
  machines that have no route to the compose network, so the database has to be
  reachable over the internet or that deployment has no data. What protects the
  port is not the network but PostgreSQL itself: `ssl=on`, a certificate from
  `certs/`, a password login, and a `pg_hba.conf` (section 6.2) that refuses any
  connection that did not negotiate TLS. An IP allowlist was considered and
  rejected: Vercel's function addresses are shared and change, so an allowlist
  that admits Vercel admits most of a cloud region.
- **The app publishes on `127.0.0.1:3000` only**, not `0.0.0.0`, so even Docker's
  bypass cannot expose it. The only way in is Caddy, on 443.

Verify the loopback side after a deploy, from a machine that is not the server:

```bash
nc -vz tc.example.com 3000     # must fail / time out
```

Port 5432 answers, and that is expected. It should answer with a TLS handshake and
refuse anything else (the `openssl` and `psql` commands in section 6.2 are the
check that it is the database answering, and that plaintext is refused).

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
| `DB_PORT` | `bootstrap.sh`, `5432` | Host port the database is published on. Change it only if something else already holds 5432; the Vercel connection string has to name the same port. |
| `DATABASE_SSL_CERT_FILE`, `DATABASE_SSL_KEY_FILE` | `server.crt`, `server.key` | File names inside `certs/` for the database's certificate and key. Defaults are what `deploy/certs.sh` writes; the values exist for a host that already had a pair under other names. |

### Affects capability, not startup

| Variable | Default | If absent, what is disabled |
|---|---|---|
| `COINGECKO_API_KEY` | empty | Live market reads fall back to the public tier with much heavier rate limits. The seed still works from its captured dataset. Token profiles and sourced events cannot be fetched, so the profile panel and news sections stay empty. |
| `COINGECKO_PLAN` | `demo` | Selects the host **and** the auth header: `demo` calls `api.coingecko.com` with `x-cg-demo-api-key`, `pro` calls `pro-api.coingecko.com` with `x-cg-pro-api-key`. A Pro key on the demo plan is a 401 that looks exactly like a bad key. Set both together. |
| `COINGECKO_BASE_URL` | provider host | Optional host override for a proxy. The header still follows the plan. |
| `TAKE_ATTESTATION_PROGRAM_ID` | `GQrGb…U8KJ` (devnet, in `.env.example`) | Attestation shows as `unconfigured`: no on-chain proof link, no submit path. The app runs normally without it. |
| `SOLANA_NETWORK` | `solana-devnet` | Labels the network in attestation links. Must stay devnet for this build. |
| `SOLANA_RPC_URL` | `https://api.devnet.solana.com` | The endpoint for swap quotes. The public endpoint rate-limits hard under load; a keyed RPC is worth setting before any real traffic. |
| `SOLANA_MAINNET_RPC_URL` | `https://api.mainnet-beta.solana.com` | Read-only mainnet reads (mint authority, supply) on token pages. |
| `AGENT_MODEL_API_KEY`, `AGENT_MODEL_BASE_URL`, `AGENT_MODEL_ID` | unset | The research agent runs the deterministic stub and every `agent_runs` row says `deterministic-stub`. Set all three to use a real OpenAI-compatible model. |
| `AGENT_MODEL_TIMEOUT_MS` | `120000` | Request timeout. Keep it generous: reasoning models emit reasoning before content. |
| `AGENT_MAX_SNAPSHOT_AGE_MS` | `900000` | Oldest snapshot the agent may cite. A deployment may tighten this, never loosen it. |
| `AGENT_MIN_VOLUME_USD` | `100000` | Below this 24h volume, evidence is graded `thin`. |

### Only read when the database is reached over a network

Part one builds `DATABASE_URL` itself, and since the database serves TLS it appends
`?sslmode=require`, so the private hop is encrypted as well. `DATABASE_TLS=off` is
therefore **not** set by this path any more; an existing `.env` that still carries
`DATABASE_TLS=off` is inert, because `sslmode=require` wins. The Vercel deployment
uses the rest of this table; [DEPLOY-VERCEL.md](DEPLOY-VERCEL.md) section 4 is the
full explanation.

| Variable | Default | If absent |
|---|---|---|
| `sslmode` in `DATABASE_URL` | none | A production process refuses a plaintext connection to anything that is not loopback, and says which mode it expected. Compose sets `require` for the app and the tools container. |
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

There are two TLS surfaces on this host and they are independent. The site's
certificate is Caddy's job (6.1). The database's certificate is PostgreSQL's own,
because the database is reachable from the internet and Vercel connects to it
directly (6.2). A failure of the second is invisible to the first, which is exactly
how a redeploy once took the data reads down while every page still returned 200.

### 6.1 The site, on Caddy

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

### 6.2 The database, on PostgreSQL itself

The database publishes 5432 because the Vercel deployment needs it (section 3).
Those bytes cross the public internet, in both directions: a function sends a
password, and rows come back. So the database serves TLS itself, from
`docker-compose.yml`, and the acl for who may connect is a tracked file rather than
a container image default.

**Where the settings live.** In the tracked `docker-compose.yml`, on the `db`
service: `ssl=on`, `ssl_cert_file` and `ssl_key_file` under `/certs`,
`listen_addresses=*`, `hba_file=/etc/token-commons/pg_hba.conf`, the `5432:5432`
publish, and the `edge` network membership that Docker requires before it will
publish a port for a container. Each line carries a comment saying why it exists.
They used to live in a host-local `docker-compose.override.yml`, and that is the
whole failure: a file that exists on one machine cannot be load bearing for a
production guarantee. When `deploy.sh` ran `compose up -d db` without it, the
database came back with SSL off, `pg_hba` logged `hostssl record cannot match
because SSL is disabled`, Vercel's connections were refused, and the deploy
reported success because the app on this host reaches the database over the
private network.

**The certificate.** `deploy/certs.sh` creates it, and `bootstrap.sh` runs it on a
new host:

```bash
cd /opt/token-commons
sudo DB_TLS_HOSTNAME=db.tc.example.com bash deploy/certs.sh
```

It writes `certs/ca.key` (0600, root), `certs/ca.crt`, `certs/server.crt` and
`certs/server.key` (0600, owned by the uid PostgreSQL runs as, `70` in the
`postgres:16-alpine` image). PostgreSQL refuses to start if the key is readable by
group or other, so the mode is set by the script and checked by the guard rather
than discovered later. `certs/` is in `.gitignore` and `.dockerignore`: no key can
reach a commit or an image layer. The certificate always carries
`DNS:localhost` and `IP:127.0.0.1`, plus every name you pass in
`DB_TLS_HOSTNAME`.

Rotating it is one command and a redeploy:

```bash
sudo DB_TLS_HOSTNAME=db.tc.example.com bash deploy/certs.sh --force
sudo -u tokencommons bash deploy/deploy.sh
```

Clients that pin `certs/ca.crt` keep working across a server certificate rotation
as long as the CA is kept. Deleting `certs/` and re-running the script makes a new
CA, and every client that pinned the old one has to be updated.

**The acl.** `deploy/postgres/pg_hba.conf`, mounted read only. First match wins:

```
local   all  all                   trust            # unix socket inside the db container
host    all  all  127.0.0.1/32     scram-sha-256    # loopback inside the container
host    all  all  ::1/128          scram-sha-256
hostssl all  all  0.0.0.0/0        scram-sha-256    # everything else, TLS only
host    all  all  0.0.0.0/0        reject           # a plaintext client lands here
hostssl all  all  ::/0             scram-sha-256
host    all  all  ::/0             reject
```

`hostssl` matches only a connection that completed an SSL handshake, so a client
that skipped TLS falls through to `reject`. The database a plaintext client reaches
is not a weaker session, it is no session. That includes the app and the tools
container on the compose network, which is why their `DATABASE_URL` carries
`?sslmode=require`.

**The guard.** `deploy/check-db-tls.sh` runs inside `deploy.sh` after the database
is up and before anything is built or restarted. It fails the deploy, and restarts
nothing, unless all three of these hold:

1. `SHOW ssl` inside the container answers `on`.
2. A client on the host connects to the published port with `sslmode=require`,
   authenticates with the database password, and the server says that session is
   encrypted (`pg_stat_ssl.ssl` is true).
3. The certificate served on that port has the same SHA-256 fingerprint as
   `certs/server.crt`, so the port is serving this deployment's certificate.

The same three reads by hand, without deploying:

```bash
cd /opt/token-commons
docker compose exec -T db psql -U tokencommons -d token_commons -Atc 'show ssl'
openssl s_client -starttls postgres -connect 127.0.0.1:5432 </dev/null 2>/dev/null   | openssl x509 -noout -subject -enddate -fingerprint -sha256
PGPASSWORD='<the value in .env>' docker run --rm --network host -e PGPASSWORD postgres:16-alpine   psql "host=127.0.0.1 port=5432 dbname=token_commons user=tokencommons sslmode=require"   -Atc 'select ssl from pg_stat_ssl where pid = pg_backend_pid()'
```

And the refusal, which is the point of the `reject` records:

```bash
# from another machine: this must be refused, not downgraded
psql "host=db.tc.example.com port=5432 dbname=token_commons user=tokencommons sslmode=disable"
# FATAL: no pg_hba.conf entry for host "...", no encryption
```

The guard checks the published port from the host itself, so it cannot see a
hairpin-NAT or provider-firewall difference between the host and the internet. The
real check of that path is the Vercel deployment reading rows; section 14 and
[DEPLOY-VERCEL.md](DEPLOY-VERCEL.md) section 10 cover it.

---

## 7. Updating

```bash
cd /opt/token-commons
sudo -u tokencommons bash deploy/deploy.sh
```

In order, and stopping at the first failure:

1. **Pull** `origin` for the checked-out branch (fast-forward only; it refuses to
   pull over local changes rather than clobbering them).
2. **Start and wait for Postgres** to report healthy. If `certs/` is missing the
   script stops here and names the command that creates it.
3. **Refuse to continue unless the database is serving TLS on the published
   port**: `SHOW ssl` inside the container, an authenticated TLS session on the
   published port, and the served certificate's fingerprint against
   `certs/server.crt` (section 6.2). Nothing has been rebuilt or restarted at this
   point, so a failure here leaves the running app exactly as it was.
   Immediately after, the app container is recreated **from the current image** on
   the new environment, because the database now refuses a plaintext client and the
   container that is running still carries the old `DATABASE_URL`. That restart
   takes a couple of seconds; without it the site's data reads would fail for the
   length of the build.
4. **Tag the running image as `token-commons:previous`**, the rollback target.
   This happens *before* the build, so a failed build cannot destroy it.
5. **Build** the new image.
6. **Apply the schema and seed**: `db-init` runs every statement in
   `lib/schema.sql` (all `CREATE ... IF NOT EXISTS`) and then seeds **only if the
   database holds no tokens and no seed marker**. A second deploy therefore
   changes no row. See section 8.
7. **Restart** the app container from the new image.
8. **Wait for `/api/health`**. If it does not come up, the script rolls back to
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

The database is the state. Two other things on the host are worth keeping: `.env`,
which holds the database password and the session key, and `certs/ca.key` plus
`certs/server.key`, which are the database's TLS identity. Losing the key pair means
customers that pin `certs/ca.crt` have to be updated after a rotation; losing
`ca.key` means the next certificate comes from a new CA. Keep both off this machine
alongside the dumps.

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
- **`deploy/certs.sh` and the database TLS guard against a live stack.** The
  decision logic behind the guard is covered by tests that need no database, and
  the compose facts (publish, `ssl=on`, mounts, the acl file) are asserted from the
  YAML, but no certificate has been issued by this script on a real host yet. The
  first host to run it is the one that proves it.
- **The plaintext refusal through the public path.** The `reject` records in
  `pg_hba.conf` are the behaviour PostgreSQL documents for `hostssl` and a
  following `host`, and the guard proves a TLS client gets through the published
  port. What was not run here is a plaintext client arriving from another machine
  and being refused; a NAT hairpin on the provider's network is also untested.
- **Vercel itself.** The Vercel runbook is written from Vercel's documentation and
  from the behaviour measured here, not from a deployment. Nothing was run on
  Vercel: [DEPLOY-VERCEL.md](DEPLOY-VERCEL.md) section 14 is the list of what is
  documentation rather than measurement.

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
| `the database certificate is missing (certs/server.crt)` | `certs/` is empty on this host | `sudo DB_TLS_HOSTNAME=db.YOUR-DOMAIN bash deploy/certs.sh`, then deploy again |
| `db` exits with `could not load private key file "/certs/server.key"` or `private key file ... has group or world access` | The key is missing, or its mode or owner is wrong | `sudo chown 70:70 certs/server.key && sudo chmod 600 certs/server.key`, or re-run `deploy/certs.sh --force` |
| Deploy stops at "database tls" | The database is not serving TLS on the published port, or it is serving a different certificate | The guard printed which of the three reads failed. `SHOW ssl` off means the container was recreated without the tracked settings; a fingerprint mismatch means `certs/` is not what this checkout deploys. Nothing was restarted |
| Vercel pages load but every data read fails | The connection from Vercel is refused: TLS is off at the database, or `pg_hba` has no matching record | Run the three reads in section 6.2 on the host, then `docker compose logs db` for `hostssl record cannot match` |

---

## 14. Part two: the app on Vercel, the database staying here

The move is a runbook of its own now: **[DEPLOY-VERCEL.md](DEPLOY-VERCEL.md)**.

It covers creating the database and the application role with no DDL rights, TLS on
PostgreSQL itself and why an IP allowlist cannot replace it, PgBouncer in transaction
mode with the one caveat that applies to this app, the connection string and every
`sslmode`, the exact commands that migrate and load the captured market data, the
Vercel project and its variables, how to verify the deployment, and what does not run
there (the two timers, and the seed).

Part one above stays exactly as it is: the database, its backup, and its timers are
all still this machine's job.
