# Deploying Token Commons on Vercel

The app runs as serverless functions on Vercel. The database is a PostgreSQL 16
instance that you reach over the internet, either on the VPS that already runs one
or on a managed host such as Neon. This file is the whole of that deployment, in
the order you do it, with the reason for each step.

It is written to be followed cold: from an empty database and an empty Vercel
project to a deployment whose smoke run passes. Where a statement is about how
Vercel behaves, it is marked **documentation**, because this file was written
without a Vercel deployment to measure. Where a number is quoted, it was measured
on 15 December 2026 against PostgreSQL 16 and the command is named beside it.

There is one other runbook, [DEPLOY-VPS.md](DEPLOY-VPS.md), for the compose
deployment on a single server. The database commands here are the same ones. What
differs is who may change the schema and how the app reaches the database.

**Devnet only.** The swap executes against a Raydium CPMM pool on Solana devnet and
the UI says so. No real funds move. Treat this as a demo deployment, not a payments
one.

---

## 1. What the deployment looks like

```
  browser ──TLS──► Vercel function ──TLS──► PgBouncer (or PostgreSQL) ──► PostgreSQL
```

Three facts follow from that shape, and every step below follows from them:

1. **The database is reachable from the internet.** Vercel functions connect from a
   large, shared, changing set of addresses, so an IP allowlist either blocks the
   app or is wide enough to mean nothing. Verified TLS with a certificate you hold
   is what replaces the allowlist, and the app refuses a plaintext connection in
   production.
2. **Connections are the scarce resource.** Every function instance keeps its own
   small pool and there is no ceiling on instance count. Section 8 has the numbers
   and why they are small.
3. **The schema cannot be changed from a request.** The app role you give Vercel
   may read and write rows and may not create tables. Migrations run from a
   checkout, by you, before the deploy that needs them.

Nothing in the app knows where the database is. Moving it later is a dump, a
restore and one environment variable.

---

## 2. Before you start

| You need | Why |
|---|---|
| The repository, cloned on a machine with Node 20 or newer | Migrations, the capture load and the smoke run are all `npm run` commands from a checkout |
| `npm ci` run in that checkout | The commands below run TypeScript through `tsx`, which is a dev dependency |
| A PostgreSQL 16 database you can reach from the internet | The function has no private path to it |
| A TLS certificate for that database's hostname | The app refuses a plaintext production connection to anything that is not loopback |
| A Vercel account with the repository connected | Section 7 |
| A domain, or the `*.vercel.app` name | Vercel gives you one; a custom domain is optional |

Two variables are needed on your operator machine for every command in sections 4
and 5, and neither is committed anywhere:

```bash
export DATABASE_URL='postgresql://USER:PASSWORD@db.example.com:6432/token_commons?sslmode=verify-ca'
export DATABASE_SSL_CA=/path/to/server.crt      # only for verify-ca and verify-full
```

Use the **owner** role here, the one that may change the schema. Vercel gets the
application role described in section 3.

`npm run` prints what it did and what it found. If a command fails, the failure is
in its output; nothing here needs a log file.

---

## 3. Create the database and the two roles

The app role may read and write rows. It may not create, alter or drop anything.
That split is the reason a request that runs a schema statement fails loudly instead
of half succeeding, and it is the reason `TOKEN_COMMONS_AUTO_MIGRATE=off` is
mandatory in section 7.

### 3.1 A database you run yourself

On the server, as a user with `sudo` on PostgreSQL:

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

The last two statements matter as much as the first: tables created later by a
migration are granted to the app role, and the role cannot create one of its own.

Prove the split before going further. This **must** fail:

```bash
PGPASSWORD='PASTE_APP_PASSWORD' psql \
  "host=127.0.0.1 dbname=token_commons user=token_commons_app sslmode=disable" \
  -c 'CREATE TABLE should_fail (id int);'
# ERROR:  permission denied for schema public
```

If it succeeds, the role split is wrong and this deployment is weaker than this
file says.

### 3.2 TLS on the database

A database on the same host as the pooler still needs TLS for the hop from Vercel,
and a self signed certificate is right here: it is yours, so a certificate that
does not chain to yours means somebody is in the middle.

```bash
sudo mkdir -p /etc/postgresql/16/main/tls && cd /etc/postgresql/16/main/tls
sudo openssl req -new -x509 -days 3650 -nodes \
  -subj "/CN=db.YOUR-DOMAIN.example" \
  -addext "subjectAltName=DNS:db.YOUR-DOMAIN.example" \
  -out server.crt -keyout server.key
sudo chown postgres:postgres server.crt server.key && sudo chmod 600 server.key
```

`/etc/postgresql/16/main/postgresql.conf`:

```conf
ssl = on
ssl_cert_file = '/etc/postgresql/16/main/tls/server.crt'
ssl_key_file  = '/etc/postgresql/16/main/tls/server.key'
password_encryption = scram-sha-256
listen_addresses = '127.0.0.1'    # only the pooler talks to 5432
```

```bash
sudo systemctl restart postgresql
sudo -u postgres psql -c "SHOW ssl;"       # ssl | on
```

Keep `server.crt`: it is the certificate the app verifies against, and it goes into
Vercel as `DATABASE_SSL_CA`. It is a public certificate, not a secret.

If you skip the pooler in section 8.2 and expose 5432 directly, use
`listen_addresses = '*'` and open 5432 in the firewall instead of 6432.

### 3.3 A managed database instead

The same shape, three differences:

- The provider's console creates the database and the roles. You still want an
  application role with no DDL rights, granted exactly as in 3.1.
- The provider presents a certificate from a public CA, so use
  `?sslmode=verify-full` and leave `DATABASE_SSL_CA` unset. Pinning your own
  certificate there would fail the handshake.
- Use the provider's **pooled** hostname for the function and its unpooled hostname
  for migrations and `pg_dump`. Documentation: Neon's pooled endpoint is a PgBouncer
  in transaction mode by default, and the caveat in 8.3 applies to it.

---

## 4. The connection string and the TLS modes

The app reads `sslmode` from `DATABASE_URL` and implements libpq's table, which is
the one in `psql`'s manual:

| sslmode | encrypted | certificate checked | hostname checked |
|---|---|---|---|
| disable | no | n/a | n/a |
| require, no-verify | yes | no | no |
| verify-ca | yes | yes, against `DATABASE_SSL_CA` | no |
| verify-full | yes | yes | yes |

Two measured facts decide which you use:

- **`require` does not work with a self signed certificate.** Against PostgreSQL 16
  with the certificate in 3.2 it fails with `self-signed certificate`. The mode that
  works is `verify-ca` plus the CA.
- **`verify-full` compares the hostname**, so it fails when you connect by IP
  address: `Hostname/IP does not match certificate's altnames`. That is correct
  behaviour. Connect by the name in the certificate, or use `verify-ca`.

`sslmode=disable`, and no `sslmode` at all, are refused by a production process
whenever the host is not loopback. `DATABASE_TLS=off` is the one documented way
past that, for a trusted private network, and it logs a warning on every start. Do
not set it on Vercel: the database is not on a private network with the function.

What the finished value looks like, with no secret in it:

```
DATABASE_URL=postgresql://token_commons_app:PASSWORD@db.YOUR-DOMAIN.example:6432/token_commons?sslmode=verify-ca
DATABASE_SSL_CA=-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----
```

`DATABASE_SSL_CA` may be the PEM text, the same text on one line with literal `\n`,
or a path to a file on the machine reading it. A dashboard keeps it on one line, so
the `\n` form is the one you will paste.

**If the database is the compose stack on the VPS**, which is how this deployment is
running, you do not create the certificate yourself: `docker-compose.yml` serves TLS
from `certs/` on port 5432, and [DEPLOY-VPS.md](DEPLOY-VPS.md) section 6.2 is where
that certificate comes from and how it is checked after every deploy. Point
`DATABASE_URL` at `db.YOUR-DOMAIN.example:5432` with `?sslmode=verify-ca`, and set
`DATABASE_SSL_CA` to the contents of `certs/ca.crt` from the VPS. The port is
published by the tracked compose file precisely so this works, and the database
refuses any connection that is not TLS.

One implementation note, because it silently undoes all of the above if you try to
fix it another way: the driver merges the parsed connection string over any `ssl`
option the code passes, and it reads `sslrootcert` off the local disk while parsing,
which throws on a platform where that file was never there. So the app strips the
ssl parameters from the URL before handing it to the driver and builds the TLS
options itself. Nothing to configure; it is why the URL is enough.

---

## 5. Bring the database up

Two commands, in this order, from the checkout. Both are safe to run twice, and the
brief says so because the second run is what a person will actually do after a pull.

```bash
npm run db:migrate         # schema, then every pending file in lib/migrations/
npm run db:load-capture    # the captured market data and the token profile text
```

What each one does:

| Command | What it applies | Safe to run twice |
|---|---|---|
| `npm run db:migrate` | `lib/schema.sql`, then every file in `lib/migrations/` once, in one transaction under an advisory lock. It prints the migrations it applied, and `none pending` when there are none. | Yes. The second run applies nothing and changes nothing. |
| `npm run db:load-capture` | The captured tokenized-equity dataset in `data/tokenized-stocks-capture-2026-12-15.json`: one row per observed daily close per token, the pool rows, and the profile text. Matches its own rows by provider, retrieval time and endpoint, and rewrites them in place. | Yes. The second run reports `0 new` and rewrites the rows it wrote. |
| `npm run db:migrate -- --check` | Nothing. Applies the whole schema and rolls it back, to prove the files are valid against that database. | Yes, it changes nothing by design. |

**Measured on 15 December 2026** against a blank PostgreSQL 16 database:

```
→ connected; PostgreSQL 16.16; 0 table(s) before
✓ migrated: 39 table(s) after, 78 statement(s) applied, safe to run again
  migrations: applied 0001-search.sql, 0002-drop-contribution-support.sql, 0003-challenge-scope.sql
```

Then the capture, and the second run of it:

```
→ data/tokenized-stocks-capture-2026-12-15.json, captured 2026-12-15T03:35:56.000Z, 6 tokenized equities
  NVDAx   snapshots: 91 new, 0 rewritten; pools: 3 new, 0 rewritten; profile: new
  ...
  after:  546 snapshots, 15 pool rows, 0 takes, 6 token profiles

  second run: 0 new, 91 rewritten per token; after: 546 snapshots, 15 pool rows, 0 takes, 6 token profiles
```

So a database built this way holds **6 tokens, 546 snapshots, 15 pool rows, 6 token
profiles and 0 Takes**. The six are the captured tokenized equities. There is no
JUP row and no Take, because neither is in the capture: JUP and the demo Takes come
from `npm run seed`, and section 9 says why the seed does not run here.

A database that already has accounts and Takes in it (the VPS database, for
instance) takes the same two commands: `db:migrate` applies only what is new, and
`db:load-capture` rewrites only the rows the capture produced. Neither touches
Takes, accounts, challenges or the ledger.

**Do not run `npm run seed`** against a database anyone is using. It truncates the
tables it owns, which is what a demo reset is for and what this deployment is not.
Section 9.

---

## 6. Fill the database before the first request

The first request may not arrive before the database is ready, because there is no
schema-creation fallback in a deployment: `TOKEN_COMMONS_AUTO_MIGRATE=off` in
section 7 means a request against an unmigrated database fails with
`relation "tokens" does not exist` rather than creating anything.

The order that always works:

1. `npm run db:migrate` against the database the function will use.
2. `npm run db:load-capture` if this is a fresh database.
3. Deploy, or redeploy, the function.

Migrations first, deploy second. A deployment that carries code needing a column
must not serve a request before the column exists, and applying a migration before
the deploy costs nothing: every migration is additive, so the previous version of
the app keeps working against the migrated schema.

If you are cutting over from the running VPS deployment, the database is already
migrated and populated. Run `npm run db:migrate` once to pick up anything newer
than the last deploy, and cut over.

---

## 7. The Vercel project

**Import.** Vercel dashboard, *Add New → Project*, import `etvjay/token-commons`,
production branch `master`. The framework preset is Next.js and the build command is
the default `next build`. Nothing needs to be configured for the build: it reads no
database and no credential, which is why the build job in CI can run on every pull
request.

**Node version.** Match the version you built with locally (this repository is
developed and verified on Node 24). Documentation: the setting is under the
project's *Settings → General → Node.js Version*, and a project created today may
default to a different major than the one you tested.

**Variables.** Set these for the Production environment. Values are yours; none of
them belongs in this file, and none of them is committed.

| Key | Secret | Why it exists | If it is missing |
|---|---|---|---|
| `DATABASE_URL` | yes | The only way the app learns where PostgreSQL is. The `sslmode` in it is what the app turns into TLS options. | Every database route fails and `/api/health` answers 503. |
| `DATABASE_SSL_CA` | no | The certificate to verify the database against, for `verify-ca` and `verify-full`. | `verify-ca` refuses to connect rather than connecting without checking. |
| `TOKEN_COMMONS_AUTO_MIGRATE` | no | Set to `off`. Without it the app applies `lib/schema.sql` on the first query of every cold instance, as the app role, which has no DDL rights, so every cold start fails with `permission denied for schema public`. | Cold starts fail as described. |
| `SESSION_SECRET` | yes | Signs the session cookie (HMAC-SHA256). At least 16 characters; 32 random bytes is the right size, from `openssl rand -hex 32`. | Sign-in and sign-out throw. The site still renders. Nobody can log in. |
| `AGENT_KEY_PEPPER` | yes | Agent API keys are stored as `sha256(key || pepper)`, so the pepper is what makes a database dump useless for forging a key. At least 16 characters. Changing it invalidates every issued key. | Issuing or verifying an agent key fails loudly. |
| `COINGECKO_PLAN` | no | Chooses the provider host and the auth header together: `demo` calls the demo host, `pro` calls the pro host. A Pro key sent to the demo plan is a 401 that looks like a bad key. | `demo`, which is the public tier. |
| `COINGECKO_API_KEY` | yes | Raises the provider rate limits that the token pages and the agent read against. Must match the plan. | The public tier: heavier limits, fewer successful live reads. |
| `SOLANA_MAINNET_RPC_URL` | no | Read-only mainnet reads (mint authority, supply) on a token page. The public endpoint rate-limits hard. | The public mainnet endpoint: token pages slow down and some reads come back unavailable. |
| `SOLANA_RPC_URL` | no | The endpoint for the devnet swap quote, build and submit. | The public devnet endpoint. |
| `SOLANA_NETWORK` | no | Labels the cluster in attestation links. | `solana-devnet`. |
| `TAKE_ATTESTATION_PROGRAM_ID` | no | The deployed Anchor program that receives Take attestations. | The attestation panel is disabled. Nothing else changes. |
| `AGENT_MODEL_API_KEY`, `AGENT_MODEL_BASE_URL`, `AGENT_MODEL_ID` | the key is | Make the agent write with a real model. | The deterministic stub, and each `agent_runs` row says so. The site is fully functional. |
| `AGENT_MAX_SNAPSHOT_AGE_MS`, `AGENT_MIN_VOLUME_USD`, `AGENT_MODEL_TIMEOUT_MS` | no | Tighten the evidence policy and the model timeout. A deployment may tighten them, never loosen them. | 15 minutes, 100000 USD, 120000 ms. |
| `TOKEN_COMMONS_DB_POOL_MAX` | no | Lowers or raises the per process connection ceiling. Section 8. | 2 on Vercel, 10 on a long lived server. |
| `APP_VERSION` | no | What `/api/health` reports as the version answering, when set. The Docker image writes a `VERSION` file at build time; a Vercel build has none, so without this the endpoint falls back to `package.json` and then to `unknown`. Set it to the commit sha if you want a deployment to name itself. | `unknown` or the `package.json` version, which does not identify a build. |

Do **not** set:

- `PORT`. The platform routes its own way; `next start` pins 3000 for the container.
- `VERCEL` or `TOKEN_COMMONS_SERVERLESS`. The platform sets the first, and the app
  reads it to size the pool. Setting them by hand only risks disagreeing with it.
- `DATABASE_TLS`. It is the override for a trusted private network and this is not
  one.

**Region.** Put the functions in the region physically closest to the database, under
*Settings → Functions → Region*. Every query is a round trip and a page issues
several in sequence, so this is the largest performance decision in the whole
deployment and it has nothing to do with the code. Documentation: the available
regions and their ids are Vercel's, and the dashboard is the only authority on which
ones your plan offers.

---

## 8. Connections

### 8.1 What the app does

One pool per process, sized from the environment it finds itself in, never one per
request, and no connection is held between requests: every query takes a connection
from the pool and returns it.

| | serverless (`VERCEL` is set) | long lived server |
|---|---|---|
| max connections | 2 | 10 |
| idle timeout | 5s | 30s |
| connect timeout | 5s | 10s |
| statement timeout | 8s | 30s |
| query timeout | 9s | 30s |
| `allowExitOnIdle` | yes | no |

Two is the ceiling a database can survive being multiplied by. A page issues up to
six reads at once (the profile page), so two means those reads run in waves and a
statement waits for a free socket rather than failing; the cost is a little latency
on the widest pages. Behind PgBouncer a connection is far cheaper, and
`TOKEN_COMMONS_DB_POOL_MAX` raises the ceiling for that case.

A connection that dies mid session is dropped and the next request dials a fresh
one. **Reads retry once, and only when the pool never got a socket**, because
nothing was sent and repeating cannot apply a statement twice. **Writes are never
retried**, because a write whose socket died may have committed. That is how a
ledger gets two of everything.

### 8.2 PgBouncer in front of PostgreSQL

Recommended, and it is what makes a small per instance pool comfortable. Without it,
concurrent visitors each hold a pool of two against one database, and the symptom is
a page that sometimes times out and `FATAL: sorry, too many clients already` in the
log.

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

; PgBouncer is the only thing exposed, so it terminates TLS.
client_tls_sslmode = require
client_tls_cert_file = /etc/postgresql/16/main/tls/server.crt
client_tls_key_file  = /etc/postgresql/16/main/tls/server.key
```

`/etc/pgbouncer/userlist.txt` needs the SCRAM verifier, copied from PostgreSQL
rather than invented:

```bash
sudo -u postgres psql -Atc "SELECT 'token_commons_app', '\"' || rolpassword || '\"' FROM pg_authid WHERE rolname='token_commons_app'" \
  | sudo tee /etc/pgbouncer/userlist.txt
sudo chown postgres:postgres /etc/pgbouncer/userlist.txt && sudo chmod 600 /etc/pgbouncer/userlist.txt
sudo systemctl restart pgbouncer
```

```bash
sudo ufw allow OpenSSH
sudo ufw allow 6432/tcp
sudo ss -ltnp | grep -E '5432|6432'      # 5432 on 127.0.0.1 only, 6432 public
```

Check it from a machine that is **not** the database host, so the check covers the
public path:

```bash
psql "host=db.YOUR-DOMAIN.example port=6432 dbname=token_commons user=token_commons_app password=PASTE sslmode=verify-ca sslrootcert=/path/to/server.crt" -c 'SELECT 1;'
```

### 8.3 The one thing transaction pooling does not carry over

A session does not survive one transaction in that mode, so session `SET`, `LISTEN`
/ `NOTIFY`, temporary tables, cursors, a lock held across statements, and named
prepared statements all stop working. Checked in this repository rather than
assumed: the app opens ordinary `BEGIN` / `COMMIT` transactions, the migration
runner uses `pg_advisory_xact_lock` (transaction scoped, so safe), and there is no
`SET`, no `LISTEN`, no temporary table, no cursor, and the driver sends unnamed
statements.

The exception is `statement_timeout`, which the app sends as a startup parameter.
Transaction pooling does not forward a client's startup parameters, so set it on the
role instead, once, where the server applies it when it opens the connection:

```bash
sudo -u postgres psql -d token_commons -c "ALTER ROLE token_commons_app SET statement_timeout = '8s';"
```

---

## 9. What does not run on Vercel

Two clocks and two commands stay off the platform. All of them run from the VPS.

**The hourly capture and settlement sweep** (`token-commons-hourly`, at :00) and
**the agent run** (`token-commons-agent`, at :01) are systemd timers on the VPS.
They write the market snapshots, settle pools, write news briefs and run the agent.
Vercel has no scheduler in this deployment and this change does not add one:
moving them would be a separate change with its own failure modes (overlapping
runs, a retried cron writing a second snapshot for one hour, a 10s function budget
around a job that reads a provider for six tokens). Until then they keep running
where they are, against the same database the functions use, and they are the
reason the feed has new numbers in it at all.

What that means for you: **the data on the Vercel deployment is as fresh as the last
successful run of those timers.** A deployment whose database is only the capture
holds a stopped history, and every page that prints a freshness label will say so,
with the age. Check them with `systemctl list-timers 'token-commons-*'` and read
`/var/log/token-commons/hourly.log` and `/var/log/token-commons/agent.log`.

**`npm run seed`** writes the demo universe: JUP, the Takes, their evidence,
challenges and pools. It truncates the tables it owns, so it is a reset and never a
step in a deployment of a database that people use. There is no path here that
seeds.

**The other `npm run` commands** in `package.json` are operator tools, not parts of
the deployment: `snapshot:all`, `ingest:news`, `news:briefs`, `ledger:sweep`,
`refresh:token-profiles`, `grant-moderator`, `agent:live`, `eval`. They expect a
checkout and a database URL, and they are run by hand or by the timers.

---

## 10. Verify the deployment

**First, the dependency:**

```bash
curl -s https://your-deployment.vercel.app/api/health
```

It must answer 200 with `"checks":{"database":"ok"}`. A 503 carries the database
failure in `checks.database` and nothing else: no host, no credential. This one call
is what distinguishes "the function cannot reach the database" from every other
problem, and it is worth running before anything else.

**Then, the deployment:**

```bash
npm run smoke -- --base-url https://your-deployment.vercel.app
```

It exits non zero if any check fails, so it can gate a cut-over without a person
reading the output. It covers 35 checks: `/api/health`; every public page; every
read endpoint; the two pages whose id is only knowable from a Take's author; the
refusals (an unknown token and an unknown Take must both be 404); the guards
(`POST /api/takes` without a session must be 401); and one write path,
`POST /api/outcomes/evaluate`, re-read to see the verdict row change. `--read-only`
skips the write. `--json` prints machine readable output.

**Measured on 15 December 2026**, against `next start` on this machine with
`NODE_ENV=production`, `TOKEN_COMMONS_AUTO_MIGRATE=off`, TLS not in play (loopback)
and a database loaded by `db:init` and `db:load-capture`: **35 checks, 35 passed,
exit 0**, including `POST /api/auth/nonce HTTP 200 with a nonce` and
`POST /api/outcomes/evaluate HTTP 200, result=not_evaluable, verdict row rewritten`.
Against a database with only the capture loaded (no Takes), the same command reports
29 passed and 2 failed, and both failures name the missing Take: that is a data
fact, not a deployment fault.

**The two routes that need a wallet signature**, which the smoke script cannot
produce. Do these by hand once, in a browser:

- **Sign-in.** Connect a wallet and sign the message. The signature is verified
  against a challenge stored in the database, then consumed, so a second visit to
  the same challenge is refused. Measured locally: first verify 200 with a session
  cookie, replay 401 `verification failed: nonce_used`.
- **The swap and the attestation.** Both are devnet. A failure is almost always an
  unreachable RPC endpoint or a devnet program that has been reset.

**The region, once.** Load a token page from a different continent than the database
and watch the response time. If it is far worse than the same page against the VPS
deployment, the function region is wrong. Nothing in the app will tell you this.

---

## 11. Updating a deployment

1. Push to `master`. Vercel builds and deploys. Documentation: the default for a
   production branch is that every push deploys to production, and it is the
   project setting to check if you want previews instead.
2. If the change adds a file to `lib/migrations/` or a statement to
   `lib/schema.sql`, run `npm run db:migrate` from a checkout **before** the push
   that needs it. The order matters in one direction only: an additive migration is
   safe for the version that is still running, a deploy that needs a column that
   does not exist is not.
3. Re-run the smoke command from section 10.

Rolling back is Vercel's own: promote the previous deployment. The schema does not
roll back with it, which is why migrations here are additive and there are no down
migrations. A rollback below a migration that dropped something is a restore, not a
promotion.

---

## 12. Backup, and moving the database later

Back up before anything else, and from the same host the database is on:

```bash
pg_dump -Fc --no-owner \
  "host=db.YOUR-DOMAIN.example port=6432 dbname=token_commons user=tokencommons sslmode=verify-ca sslrootcert=/path/to/server.crt" \
  | gzip > /var/backups/tc/$(date +%F).dump.gz
```

Copy it somewhere that is not the machine it came from. Restore-test it once into a
scratch database with `pg_restore --no-owner`. Keep `pg_dumpall --roles-only` as
well: a database dump does not carry passwords.

Moving to a managed database later is a dump, a restore, one variable and a smoke
run:

1. Create the database in the region closest to the Vercel functions.
2. `pg_dump -Fc --no-owner` here, `pg_restore --no-owner` there.
3. Point `DATABASE_URL` at it with `?sslmode=verify-full` and **remove
   `DATABASE_SSL_CA`**: the provider presents a certificate from a public CA, so the
   system trust store is the right verifier.
4. `npm run smoke -- --base-url ...`, and confirm every check passes.
5. Update the database URL the two timers read, in `/opt/token-commons/.env`, or they
   keep writing to the database you retired.
6. Keep the old database running, read only, for a week before dropping it.

---

## 13. Troubleshooting

| Symptom | What it is | What to check |
|---|---|---|
| `/api/health` 503 with a database message | the function cannot reach the database | the port (6432 for the pooler, not 5432), `sslmode` present, `DATABASE_SSL_CA` complete, the firewall, and that the database listens on a reachable interface |
| Every page 500 with `permission denied for schema public` | `TOKEN_COMMONS_AUTO_MIGRATE` is not `off` | set it to `off`, then run `npm run db:migrate` from a checkout |
| Every page 500 with `relation "tokens" does not exist` | the database was never migrated | `npm run db:migrate` against the URL the function uses |
| `self-signed certificate` in the log | `sslmode=require` against your own certificate | `sslmode=verify-ca` plus `DATABASE_SSL_CA` |
| `Hostname/IP does not match certificate's altnames` | `verify-full` while connecting by IP | connect by the name in the certificate, or use `verify-ca` |
| `FATAL: sorry, too many clients already` | connections, not queries | put PgBouncer in front, or lower `TOKEN_COMMONS_DB_POOL_MAX` |
| Pages correct, every number empty | migrated but not loaded | `npm run db:load-capture`; never `seed` against a live database |
| Pages render, nobody can sign in | `SESSION_SECRET` missing | it must be set, 16+ characters; signing out everyone else is the side effect of rotating it |
| Sign-in says `no nonce` | the challenge was never issued, or it expired after five minutes | request a new one; challenges live in the database, so any instance can consume them |
| A page is correct but slow | function region versus database location | *Settings → Functions → Region* |
| Everything is stale | the timers, which do not run here | section 9 |

---

## 14. What is documentation rather than measurement

Everything in this section was **not** measured, and saying so is the point.

- **Vercel's runtime**: function duration limits, memory, cold start behaviour,
  egress addressing and region ids. This deployment assumes a function serves a few
  concurrent requests and is frozen between them, which is Vercel's published model.
  The app's own timeouts (5s to connect, 8s per statement) are inside whatever
  budget a plan gives, and no number here depends on a specific plan.
- **PgBouncer's startup parameter handling**, which is why section 8.3 sets
  `statement_timeout` on the role.
- **A managed database's TLS, pooling and region behaviour**, including the restore
  into it.
- **The two wallet-signed flows on the deployment itself**, which need a signature
  this file's author does not have. The sign-in was measured locally against
  PostgreSQL; the swap and the attestation were not run at all.
- **The Vercel deployment of this repository did not exist when this file was
  written.** What was measured is the build, `next start` in production mode with the
  pool and TLS rules in force, the migration and capture counts, and the 35 check
  smoke run, all on this machine.
