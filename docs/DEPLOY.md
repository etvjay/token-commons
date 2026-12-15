# Deploying Token Commons

The app is a Next.js server plus a PostgreSQL database. Nothing runs at build time
against the network or a database, and no credential is compiled into the image, so a
deployment is: build, point it at a database, apply the schema, load data, check it.

**The deployment that is running is the app and PostgreSQL on one VPS, in docker
compose.** The operator runbook for it, with bootstrap, deploy, rollback, backup and
smoke, is [DEPLOY-VPS.md](DEPLOY-VPS.md) sections 1 to 13. Part two of that file,
section 14, is the move to Vercel with the database staying on the VPS, and it holds
the database TLS, PgBouncer and region material.

This file is the contract both shapes share: the environment, the database commands,
and how to tell whether a deployment works.

Two things are **devnet only** and stay that way in this build:

- The swap executes against a Raydium CPMM pool on Solana devnet. No real funds, no
  mainnet venue.
- Contribution support pays a devnet SPL mint (devnet USDC).

Both are labelled as devnet in the UI. A mainnet deployment needs a real venue, a real
stablecoin mint, and a security review of the transaction paths. Treat this as a demo
deployment, not a payments one.

---

## 1. Environment contract

Every variable the app reads is in this table and in `.env.example`, which carries the
longer explanation of each. The authoritative list is `grep -rn "process.env" lib app scripts`.

### Required

| Variable | Secret | What it does | If it is missing |
|---|---|---|---|
| `DATABASE_URL` | yes (contains a password) | PostgreSQL connection string. Read once per process in `lib/db.ts`. The `sslmode` query parameter decides TLS; see `.env.example` for the table. | Every database route returns 500 and `/api/health` returns 503. |
| `SESSION_SECRET` | yes | Signs the `tc_session` cookie (HMAC-SHA256). At least 16 characters; 32 random bytes is the recommended size. | Sign-in and sign-out throw. The site renders; nobody can log in. |
| `TOKEN_COMMONS_AUTO_MIGRATE` | no | `off` in any deployment. The app applies `lib/schema.sql` on first query when this is unset, which needs DDL rights the app role should not have. | The app tries to create tables as a least privilege role and fails on `permission denied for schema public`. |

### Required when the database is not on the same host

| Variable | Secret | What it does | If it is missing |
|---|---|---|---|
| `sslmode` in `DATABASE_URL` | no | `require`, `verify-ca` or `verify-full`. A production process refuses a plaintext connection to anything that is not loopback. | The app throws at startup with the mode it expected. |
| `DATABASE_SSL_CA` | no (public certificate) | The CA to verify against, for `verify-ca` and `verify-full`. PEM text or a path. A single line PEM with literal `\n` is accepted. | `verify-ca` refuses to connect rather than silently not verifying. |

`DATABASE_TLS=off` is the one documented way to allow an unencrypted production
connection, for a database on a trusted private network. It logs a warning on every
start. Do not set it where the database is reachable from outside that network.

### Recommended

| Variable | Secret | Default | Notes |
|---|---|---|---|
| `AGENT_KEY_PEPPER` | yes | unset | Keys are stored as `sha256(key ‖ pepper)`. At least 16 characters. Issuing or verifying a key fails loudly without it, and a change invalidates every issued key. |
| `COINGECKO_PLAN` | no | `demo` | Chooses host and header together. `demo` calls `api.coingecko.com` with `x-cg-demo-api-key`; `pro` (aliases `analyst`, `paid`) calls `pro-api.coingecko.com` with `x-cg-pro-api-key`. A Pro key on the demo plan is a 401 that looks like a bad key. |
| `COINGECKO_API_KEY` | yes | empty (public tier) | Raises rate limits. Must be paired with the matching plan. |
| `SOLANA_MAINNET_RPC_URL` | no | `https://api.mainnet-beta.solana.com` | Read-only mainnet reads (mint authority, supply) on token pages. The public endpoint rate-limits hard; set a Helius or QuickNode URL for a public site. |

### Optional, and what each one disables

| Variable | Default | Effect of leaving it unset |
|---|---|---|
| `COINGECKO_BASE_URL` | provider host | No proxy override. The auth header still follows the plan. |
| `SOLANA_NETWORK` | `solana-devnet` | The support flow records the default network. |
| `SOLANA_RPC_URL` | `https://api.devnet.solana.com` | Swap quote, build, submit and support receipts use the public devnet endpoint. |
| `SUPPORT_TOKEN_MINT` | unset | Contribution support is disabled and the UI shows it unavailable. The shipped example value is devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. |
| `SUPPORT_TOKEN_SYMBOL` | `USDC` | Display symbol only. Decimals are read from the mint account. |
| `TAKE_ATTESTATION_PROGRAM_ID` | unset | The attestation panel is disabled. Nothing else changes. |
| `AGENT_MODEL_API_KEY`, `AGENT_MODEL_BASE_URL`, `AGENT_MODEL_ID` | unset | The agent runs on the deterministic stub and every `agent_runs` row says so. The demo is fully functional this way. |
| `AGENT_MODEL_TIMEOUT_MS` | `120000` | Reasoning models emit reasoning before content, so keep this generous. |
| `AGENT_MAX_SNAPSHOT_AGE_MS` | `900000` | Oldest snapshot the agent may cite. A deployment may tighten this, never loosen it. |
| `AGENT_MIN_VOLUME_USD` | `100000` | Below this 24h volume the evidence is graded `thin` rather than `ok`. |
| `TOKEN_COMMONS_DB_POOL_MAX` | 3 serverless, 10 otherwise | Lowers the per process pool ceiling. It is per process, and the database sees it multiplied by the number of live instances. |
| `AGENT_DEBUG_RAW` | unset | `1` stores each raw model reply on the `agent_runs` row. Debugging only. |

Do not set `PORT` for a Vercel deployment: `next start` pins `-p 3000` and the
platform routes its own way. The Docker image below listens on 3000.

---

## 2. Prepare the database

Three commands, and **only one of them takes a blank database to seeded**. They are not
alternatives to each other.

<<<<<<< HEAD
1. **Create the project.** Railway dashboard → *New Project* → *Deploy from
   GitHub repo* → `etvjay/token-commons`, branch `master`. Railway reads
   `railway.json` and builds the Dockerfile; the first build takes a few minutes.
2. **Add PostgreSQL.** In the same project: *New* → *Database* → *Add
   PostgreSQL*. Nothing needs to be run by hand: `lib/db.ts` applies
   `lib/schema.sql`, then every file in `lib/migrations/` in filename order, on
   first connection. Every statement is additive and `CREATE … IF NOT EXISTS` (or
   `ALTER TABLE … IF NOT EXISTS`), so it is safe on an empty database, safe on an
   existing one, and safe if two requests race; applied migrations are recorded in
   `schema_migrations` and run once.
3. **Set the variables** on the *app service* (not the database), under
   *Variables*:
=======
| Command | What it does | Safe to run twice | Destroys data |
|---|---|---|---|
| `npm run db:init` | Applies `lib/schema.sql`, then seeds only if the database is empty **and** unmarked. Records a marker in `deploy_state` so a later run touches nothing. This is what the compose deploy runs on every deploy. | Yes, the second run changes no row | Only if it seeds, which it does only into an empty database |
| `npm run db:migrate` | Applies `lib/schema.sql` in one transaction under an advisory lock, and nothing else. For a role that may change the schema while the app role may not. `-- --check` applies and rolls back. | Yes | No |
| `npm run db:load-capture` | Loads the captured tokenized-stock dataset into an existing database, rewriting only the rows that capture produced, in place. Also writes the captured token profile text. | Yes, updates rather than re-inserts | No |
>>>>>>> origin/master

`npm run seed` sits under `db:init` and truncates the tables it owns, so it is a demo
reset and never the command to run against a database somebody is using.

A fresh database, from a checkout on your machine:

```bash
export DATABASE_URL='postgresql://user:pass@host:5432/token_commons?sslmode=verify-ca'
export DATABASE_SSL_CA=/path/to/server.crt     # only for verify-ca / verify-full
git clone https://github.com/etvjay/token-commons.git && cd token-commons
npm ci
npm run db:init
npm run db:load-capture
```

`db:init` seeds; `db:load-capture` then adds the token profile text the seed cannot
fetch without a CoinGecko key. Together that is **7 tokens, 574 snapshots, 15 pool rows,
19 Takes, 6 token profiles**, and running both again produces the same numbers. The seed
fetches live CoinGecko data when `COINGECKO_API_KEY` is set and falls back to its
captured dataset when it is not, and says which on every row. It writes only data
fetched at load time or derived from it; nothing is invented.

A database that already has accounts and Takes: `npm run db:migrate` then
`npm run db:load-capture`. Never `seed`, and `db:init` will leave it alone and record
why.

If `could not connect` appears, the URL is usually wrong in one of four ways: the
private hostname of a managed database used from outside its network, a missing
`?sslmode=...`, a CA that does not match the certificate, or a firewall that has not
opened the port.

---

## 3. Running it

### 3.1 Vercel with the database on a VPS

See [DEPLOY-VPS.md](DEPLOY-VPS.md) section 14. It covers the app role without DDL, TLS
on PostgreSQL itself, why an IP allowlist does not work from Vercel, PgBouncer in
transaction mode together with the one caveat that applies to this app, the Vercel
environment and region, and the move to Neon.

### 3.2 Docker, on any host that takes an image

The repository ships a multi-stage `Dockerfile` (deps, `npm run build`, non-root
runtime on port 3000) that runs anywhere: Fly.io, Render, a VPS, Cloud Run with an
external database.

```bash
docker build -t token-commons .
docker run --rm -p 3000:3000 \
  -e DATABASE_URL='postgresql://user:pass@host:5432/db?sslmode=verify-ca' \
  -e DATABASE_SSL_CA="$(cat /path/to/server.crt)" \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  -e TOKEN_COMMONS_AUTO_MIGRATE=off \
  token-commons
```

No `.env` is copied into the image (`.dockerignore` excludes it); every value is
supplied at runtime. The build needs no database and no network beyond the package
registry, because every route is dynamic.

Two things the image does **not** carry, on purpose: `data/` (excluded by
`.dockerignore`) and any credential. So the seed and `db:load-capture` cannot run
inside the container. Run them from a checkout against the same `DATABASE_URL`, which
is what section 2 describes.

`railway.json` is still in the repository and still describes a workable Railway
deployment (Dockerfile builder, health check `/api/health`, restart on failure). If you
use it, the database is on Railway's private network and needs no `sslmode`; everything
else in this file still applies.

### 3.3 Local

```bash
cp .env.example .env
# set DATABASE_URL to a local database and SESSION_SECRET to anything 16+ chars
npm run db:init
npm run db:load-capture
npm run dev
```

A local database on loopback needs no TLS, and a production process allows that
explicitly. Note that in production the session cookie is marked `Secure`, so a plain
HTTP `next start` on your machine will render fine and never keep you signed in.

---

## 4. Verify it

### 4.1 The smoke script

```bash
npm run smoke -- --base-url https://your-deployment.example
```

It checks every public page, every read endpoint, that an unknown token and an unknown
Take are refused, that the write routes refuse an unauthenticated caller, and one write
path that needs no wallet (`POST /api/outcomes/evaluate`, verified by reading the
verdict row back). It exits non zero if anything fails. `--read-only` skips the write,
`--json` prints machine readable output.

### 4.2 Health

```bash
curl -fsS https://your-deployment.example/api/health
```

A healthy answer is 200 with the database reachable:

```json
{
  "ok": true,
  "checks": {
    "database": "ok",
    "coingecko_key": "configured (pro)",
    "coingecko_plan": "pro -> https://pro-api.coingecko.com/api/v3"
  },
  "at": "2026-12-15T00:00:00.000Z"
}
```

`"ok": false` with a 503 means the database is unreachable, and `checks.database`
carries the driver's message. Then, in order: the smoke script, `/` renders the record,
a token page shows a price with its CoinGecko attribution and retrieval time, and
`/api/trades/quote` answers with a devnet quote.

### 4.3 The routes that need a wallet

The smoke script cannot sign, so these are checked by hand once: the swap
(`POST /api/trades/build` then `/submit`, signed in a devnet wallet) and the
attestation (`POST /api/takes/{takeId}/attestation/build` then `/submit`, signed by the
Take's author). Both are devnet and neither moves real funds.
See [DEPLOY-VPS.md](DEPLOY-VPS.md) §4.2.

### 4.4 The hourly job

Snapshots and the settlement sweep run in GitHub Actions, gated on secrets
(`TOKEN_COMMONS_DATABASE_URL`, `TOKEN_COMMONS_DATABASE_CA`, `COINGECKO_API_KEY`,
`COINGECKO_PLAN`). Without them the job prints what is missing and exits 0, so a green
job is not by itself evidence that the clock is running.
See [DEPLOY-VPS.md](DEPLOY-VPS.md) §4.3.

---

## 5. Operating notes

<<<<<<< HEAD
- **Restart policy.** `railway.json` restarts on failure up to 10 times, so a
  crashed process recovers on its own. A restart loop that never becomes healthy
  is almost always a bad `DATABASE_URL` or a missing `SESSION_SECRET`; the
  container logs name which.
- **Sessions** are signed cookies with a 30-day lifetime; there is no session
  table to migrate.
- **Schema changes** are applied on first connection per process. After adding a
  table or column to `lib/schema.sql`, restart the service; new statements run on
  the next request. A statement that needs a PostgreSQL-only type or function (the
  full text search indexes, for instance) goes in `lib/migrations/` instead, because
  `lib/schema.sql` is also loaded into pg-mem by the unit suite and must stay
  portable. A new migration is picked up on the next boot and recorded in
  `schema_migrations`.
- **Devnet only.** Swap and support move devnet assets. Do not point them at
  mainnet without a review of `lib/devnet-swap.ts` and `lib/support-chain.ts`.
- **The agent** runs on real CoinGecko snapshots. Without `AGENT_MODEL_*` keys it
  is the deterministic stub, and it says so in each `agent_runs` row.
=======
- **Sessions** are signed cookies with a 30-day lifetime. There is no session table to
  migrate. Rotating `SESSION_SECRET` signs everyone out, which is the intended way to do
  it.
- **Schema changes** go through `npm run db:migrate`. After adding a table or column to
  `lib/schema.sql`, run that command and redeploy nothing: the schema is not part of the
  build. The app's in-request migration (`TOKEN_COMMONS_AUTO_MIGRATE`) is a convenience
  for a local checkout and should stay off in a deployment.
- **The pool** is one per process, three connections on a serverless platform and ten on
  a long lived server, with a 5s idle timeout and an 8s statement timeout on the former.
  A connection that dies mid session is dropped and the next request dials a fresh one;
  a write is never retried automatically.
- **A refused connection** surfaces as `DatabaseUnavailableError`. `/api/health` answers
  503 for it. Other routes answer 500 with the failure logged server-side, and the raw
  driver message is never echoed to a caller, because it can carry a connection string.
- **Devnet only.** Swap and support move devnet assets. Do not point them at mainnet
  without a review of `lib/devnet-swap.ts` and `lib/support-chain.ts`.
- **The agent** runs on real CoinGecko snapshots. Without `AGENT_MODEL_*` keys it is the
  deterministic stub, and it says so in each `agent_runs` row.

### Known limitations of this build

None of these is fixed by configuration.

- **Wallet sign-in nonces are held in process memory** (`lib/auth.ts`). A nonce issued
  by one instance is not visible to another, so a multi-instance deployment can fail a
  sign-in with `no_nonce` and succeed on a retry. The `nonces` table exists in the schema
  for this and nothing uses it yet.
- **The rate limiter** (`lib/ratelimit.ts`) is per instance, so a limit of N per hour is
  roughly N per hour per live instance.
- **The economics need the GitHub secrets above.** Until they exist, no pool settles on
  a clock.
>>>>>>> origin/master
