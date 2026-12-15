# Deploying Token Commons

The app is a standard long-running Next.js server (`next start`) plus a PostgreSQL
database. Nothing runs at build time against the network or a database, and no
credential is compiled into the image, so deployment is: build the image, set the
environment, seed once, point the domain at it.

Two things are **devnet only** and stay that way in this build:

- The swap executes against a Raydium CPMM pool on Solana devnet. No real funds,
  no mainnet venue.
- Contribution support pays a devnet SPL mint (devnet USDC).

Both are labelled as devnet in the UI. A mainnet deployment needs a real venue,
a real stablecoin mint, and a security review of the transaction paths — treat
this image as a demo deployment, not a payments one.

---

## 1. Environment variables

Every variable the code reads is listed here. `.env.example` in the repository is
the same list with inline explanations; `grep -rn "process.env" lib app scripts`
is the authoritative source.

### Required

| Variable | What it does | If missing |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection string (`postgres://user:pass@host:5432/db`). Read once per process in `lib/db.ts`. | Every database-touching page and route throws `DATABASE_URL is not set`; `/api/health` returns 503. |
| `SESSION_SECRET` | Signs the `tc_session` cookie (HMAC-SHA256). Must be at least 16 characters; 32 random bytes is the recommended size. | Sign-in and sign-out throw `SESSION_SECRET must be set to 16+ chars`; the site renders but nobody can log in. |

Generate the secret on your machine and paste it into the hosting dashboard:

```bash
openssl rand -hex 32
```

Rotating `SESSION_SECRET` invalidates every existing session cookie. That is the
intended way to sign everyone out.

### Recommended for this deployment

| Variable | Default | Notes |
|---|---|---|
| `COINGECKO_PLAN` | `demo` | `demo` calls `api.coingecko.com` with `x-cg-demo-api-key`; `pro` (aliases `analyst`, `paid`) calls `pro-api.coingecko.com` with `x-cg-pro-api-key`. Host and header are chosen together — a Pro key on the demo plan is a 401 that looks like a bad key. |
| `COINGECKO_API_KEY` | empty (public tier) | Raises rate limits. Must be paired with the matching `COINGECKO_PLAN`. |
| `PORT` | `3000` | The image listens on 3000 (`next start -p 3000`). Set `PORT=3000` in the platform's variables so its edge routes to the port the app actually uses. |

### Optional

| Variable | Default | Notes |
|---|---|---|
| `COINGECKO_BASE_URL` | provider host | Host override for either plan (e.g. a proxy). The auth header still follows `COINGECKO_PLAN`. |
| `SOLANA_NETWORK` | `solana-devnet` | Network label used by the support flow. Leave as devnet for this build. |
| `SOLANA_RPC_URL` | `https://api.devnet.solana.com` | Devnet RPC for swap quote/build/submit and support receipts. |
| `SOLANA_MAINNET_RPC_URL` | `https://api.mainnet-beta.solana.com` | Read-only mainnet reads (mint authority, supply) on token pages. The public endpoint rate-limits hard under load; a Helius/QuickNode URL is worth setting for a public demo. |
| `SUPPORT_TOKEN_MINT` | unset | SPL mint accepted for contribution support. Unset disables the feature cleanly (the UI shows it as unavailable). The shipped default is devnet USDC `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. |
| `SUPPORT_TOKEN_SYMBOL` | `USDC` | Display symbol only; it does not change what is paid. Decimals are read from the mint account. |
| `AGENT_MODEL_API_KEY` | unset | With the next two, switches the research agent from the deterministic stub to a real OpenAI-compatible model. |
| `AGENT_MODEL_BASE_URL` | unset | `https://host/v1`, `https://host/v1/`, or the full `…/chat/completions` — all normalised. |
| `AGENT_MODEL_ID` | unset | Model name sent to that endpoint. |
| `AGENT_MODEL_TIMEOUT_MS` | `120000` | Reasoning models emit reasoning before content; keep this generous. |
| `AGENT_MAX_SNAPSHOT_AGE_MS` | `900000` | Oldest snapshot the agent may cite. A deployment may tighten this, never loosen it. |
| `AGENT_MIN_VOLUME_USD` | `100000` | Below this 24h volume the evidence is graded `thin` rather than `ok`. |

Leaving the three `AGENT_MODEL_*` identity variables unset is a supported state:
the agent runs against the deterministic stub and every `agent_runs` row is
labelled as such. The demo is fully functional without a model key.

---

## 2. Railway: first deploy

The repository ships `Dockerfile` (multi-stage: deps → `npm run build` →
non-root runtime image on port 3000) and `railway.json` (Dockerfile builder,
`npm run start`, health check `/api/health`, restart on failure up to 10 times).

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

   | Key | Value |
   |---|---|
   | `DATABASE_URL` | `${{Postgres.DATABASE_URL}}` — the reference picker inserts this; do not paste the literal text |
   | `SESSION_SECRET` | output of `openssl rand -hex 32` |
   | `PORT` | `3000` |
   | `COINGECKO_PLAN` | `demo` (or `pro` with a Pro key) |
   | `COINGECKO_API_KEY` | your key, or omit for the public tier |

   Optional: `SUPPORT_TOKEN_MINT` (defaults to the devnet USDC mint already in
   `.env.example`), `SOLANA_MAINNET_RPC_URL`.

   Using `${{Postgres.DATABASE_URL}}` means the connection string is resolved on
   the private network, so no SSL flags are needed in the container.
4. **Redeploy** so the variables are present (Railway restarts automatically when
   variables change; the health check gates the release).
5. **Seed the database once** (next section). Until it runs, the site loads but
   the token list is empty.
6. **Expose the domain.** *Settings* → *Networking* → *Generate Domain*, then
   open `/api/health`.

### Seeding the managed database

`npm run seed` fetches live CoinGecko data and writes the demo Take graph. Run it
from a local checkout against the deployed database, once:

```bash
git clone https://github.com/etvjay/token-commons.git && cd token-commons
npm ci

# Railway → Postgres service → Connect → "Public Network" URL.
# Append ?sslmode=require so the connection is encrypted over the internet.
export DATABASE_URL='postgresql://postgres:PASSWORD@roundhouse.proxy.rlwy.net:PORT/railway?sslmode=require'
export COINGECKO_PLAN=demo
# export COINGECKO_API_KEY=…   # optional, raises rate limits

npm run seed
```

Railway's CLI users can do the same without copying the URL out of the dashboard:

```bash
railway link            # pick the project
railway run --service token-commons npm run seed
```

The seed truncates the tables it owns before inserting, so re-running it resets
the demo to a fresh state rather than duplicating rows. It writes only data
fetched at seed time or derived from it; nothing is invented.

If the seed fails with `could not connect`, the URL is usually wrong in one of
three ways: the private (`postgres.railway.internal`) host used from outside
Railway, a missing `?sslmode=require` on the public URL, or the database still
starting up.

---

## 3. Verify the deployment

```bash
curl -fsS https://YOUR-DOMAIN/api/health
```

A healthy response is HTTP 200 with the database reachable:

```json
{
  "ok": true,
  "checks": {
    "database": "ok",
    "coingecko_key": "configured (demo)",
    "coingecko_plan": "demo -> https://api.coingecko.com/api/v3"
  },
  "at": "2026-12-11T00:00:00.000Z"
}
```

`"ok": false` and a 503 mean the database is unreachable — `checks.database`
carries the driver's message. Then check, in order: `/` renders the token list,
a token page shows a live price with its CoinGecko attribution and retrieval
time, and `/api/trades/quote` answers with a devnet quote.

---

## 4. Building the image yourself

The same image runs anywhere that accepts a Dockerfile (Fly.io, Render, a VPS,
Cloud Run with an external Postgres):

```bash
docker build -t token-commons .
docker run --rm -p 3000:3000 \
  -e DATABASE_URL='postgresql://user:pass@host:5432/db' \
  -e SESSION_SECRET="$(openssl rand -hex 32)" \
  token-commons
```

No `.env` is copied into the image (`.dockerignore` excludes it); every value is
supplied at runtime. The build needs no network access beyond the package
registry and no database, because every route is dynamic.

---

## 5. Operating notes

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
