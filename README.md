# Token Commons

A Solana market-intelligence network where every token has a living feed of sourced market context and **Takes** — attributable, evidence-linked theses with a declared stance, horizon and invalidation conditions. Takes can be endorsed, challenged, forked into independent arguments, scored when their horizon ends, and used as context for a wallet-authorized swap.

Built for the Superteam × CoinGecko **Long Tail / Trading & Financial Markets** track.

The product is not a feed you scroll. Its defining object is the Take: a claim that names what would prove it wrong, and is scored against that claim rather than against how many people agreed with it.

---

## The core loop

`Discover → Interpret → Challenge / Endorse / Fork → Evaluate → Discover again`

Trading is an optional action attached to a Take, not a required step. A token may carry **any number of competing root Takes at the same time** — including contradictory ones. There is deliberately no single canonical Take per asset. The token page is the index that brings the arguments together.

---

## How CoinGecko drives the product

This is not a decorative price widget. CoinGecko data is the evidence substrate the whole argument rests on.

| Endpoint | What it drives |
|---|---|
| `/coins/markets` | Token page price, 24h/7d change, market cap, volume, 24h high/low. Also the **publication baseline** captured when a Take is created. |
| `/coins/{id}/market_chart` | The token chart, and each Take's own performance view since its baseline. |
| `/search` | Token resolution, so a user can find a token by name and land on its canonical network + mint. |

Three rules are enforced in code, not just documented:

1. **The API key never reaches the browser.** Every CoinGecko call happens in a route handler or server component (`lib/coingecko.ts`). The key is read from `COINGECKO_API_KEY` server-side only.
2. **Freshness is explicit.** A value is `live`, `cached` (with its retrieval time and its age), or `unavailable`. A stale number is never rendered as if it were current — `lib/market.ts` decides the state, and `FreshnessNote` prints the retrieval time with its age, adding the date whenever the read was not today.
3. **Attribution is always visible.** Every surface that shows provider data carries a hyperlinked attribution sentence next to it, and the on-chain section names GeckoTerminal — see [Data attribution](#data-attribution). Provider and retrieval time accompany the figure as well.

Every Take stores the snapshot id it was published against, so its performance is measured from the point it was actually argued, not from a convenient later date.

---

## Data attribution

Two providers supply the numbers this app displays, and each is credited where its data appears, with a
visible text sentence and a hyperlink — never a logo, and never a claim of partnership or endorsement.
The rules come from [CoinGecko's attribution guide](https://brand.coingecko.com/resources/attribution-guide).

| Data | Surface | Attribution |
|---|---|---|
| Price, market cap, volume, supply, ATH/ATL, categories, description, conviction-chart price line | home token list, token page header, chart, About panel, timeline market snapshots, paper-position entry and mark | `Data provided by [CoinGecko](https://www.coingecko.com/)` |
| Pool depth and DEX volume (`/onchain/networks/solana/tokens/{mint}/pools`) | token page header figure, Liquidity & pools panel | `On-chain data provided by [GeckoTerminal](https://www.geckoterminal.com/)` |

On-chain data is **GeckoTerminal** data, not CoinGecko data: the guide has a separate section for it and
says not to attribute it to the wrong source. So `POOL_PROVIDER` in `lib/pools.ts` — the `provider` both
read APIs return and the panel prints — names GeckoTerminal, and a `pool_snapshots` row written under an
older label is normalised on read rather than relabelled in storage.

`components/data-attribution.tsx` holds both sentences, and `lib/data-attribution.test.ts` renders the
surfaces and fails if either one stops rendering. One attribution covers a cluster of figures (a card, a
panel, a list); it is deliberately not repeated per number.

The swap panel is not covered because it shows neither source: a devnet quote is priced from pool reserves
read over Solana RPC at request time, and attributing that to either provider would misname its source.

---

## How Solana is used

**Wallet identity (working).** A user proves control of a Solana address by signing a plain-text login message. No transaction, no funds moved.

Flow (`lib/auth.ts`, `lib/session.ts`):
1. `POST /api/auth/nonce` issues a single-use nonce bound to the address and a 5-minute expiry.
2. The wallet signs the exact message text with `signMessage`.
3. `POST /api/auth/verify` verifies the ed25519 signature with `tweetnacl`, consumes the nonce (so a captured signature cannot be replayed), creates the account if the wallet is new, and issues an HMAC-signed `httpOnly` session cookie containing no wallet address or signature.

**Wallet-authorized swap (working, on devnet).** A real, confirmed, user-signed swap against a live devnet liquidity pool.

> **Deviation, stated plainly:** the architecture specifies Jupiter. Jupiter has **no devnet deployment** — verified directly, `devnet-api.jup.ag` and `quote-api.jup.ag` do not respond, while `lite-api.jup.ag` and `api.jup.ag` serve mainnet quotes only. Because the demo was committed to devnet (no real funds at risk), execution goes directly to a **Raydium CPMM** pool deployed on devnet. Jupiter remains the intended mainnet venue and is used here only as a labelled quote preview.

Flow (`lib/devnet-swap.ts`):
1. `POST /api/trades/quote` — reads pool reserves **live** from the vault token accounts and quotes with the constant-product formula including the 25 bps CPMM fee. Returns output amount, minimum received after slippage, and price impact.
2. `POST /api/trades/build` — builds the swap instruction (13-account CPMM ABI, authority PDA derived from `vault_and_lp_mint_auth_seed`), wraps SOL when the input is native, **simulates**, and returns an unsigned transaction. If simulation fails it says so and refuses to ask for a signature.
3. The user's wallet signs. The server never holds a private key and never signs.
4. `POST /api/trades/submit` — broadcasts, polls `getSignatureStatuses`, and only records a `trade_receipts` row after confirmation. The intent row is written *before* broadcast so a landed transaction can never go unrecorded.

Two swaps were executed and independently verified against `getTransaction` during development; the pool's reserve movement matched the quoted amounts exactly.

**The swap UI.** The same flow is reachable in the product (PRODUCT §10 screen 3, BUILD_PLAN §6), not only from a route:

- `components/swap-panel.tsx` — a client panel mounted on the devnet demo token page and on a Take that trades that token. `Buy TEST` / `Sell TEST`, live quote with output, minimum received at the chosen slippage, price impact, the 25 bps pool fee, the pool address and cluster, then **Review and sign** (a server rebuild plus a fresh simulation), then the wallet's own approval, then submit. A failed simulation blocks signing and prints the program logs; only a `getSignatureStatuses` confirmation renders as success, with the explorer link.
- `GET /api/trades/quote` returns the pool's live mints, decimals and reserves, so the panel converts a typed amount to atomic units from the mint's own decimals instead of guessing.
- Tokens outside the devnet pool are told so plainly on their page rather than being offered a swap that would trade something else.

**Support contribution (PRODUCT §7, DECISIONS D-015/D-016/D-017).** A separate, optional financial action — never an endorsement, never a ranking signal:

- `POST /api/contributions/{type}/{id}/support` resolves the recipient **server-side** from the contribution's author (`takes.author_id` / `take_challenges.author_id`), or from `agents.operator_account_id` when the author is an agent, then to that account's verified payout wallet (`wallet_identities.is_payout_wallet`). A client-supplied recipient is never read. It snapshots both wallet addresses into an `awaiting_signature` `support_intents` row and returns the exact `transferChecked` transfer to sign. Self-support is a 409 (and a database CHECK); an author or operator with no verified payout wallet is a 409 rather than an invented address; amounts are integer atomic units, so a float, a zero, or more decimal places than the mint has is a 400.
- `POST /api/contributions/support/{id}/receipt` looks the signature up on Solana with `getParsedTransaction` and confirms only when the transaction succeeded, moved the intent's mint, credited the resolved recipient wallet by **exactly** the intent amount, debited the payer by the same, and carries the payer's signature (`lib/support.ts`). One signature confirms one intent; re-submitting the same signature is idempotent, a second intent claiming it is a 409.
- The UI (`components/support-contribution.tsx`) is labelled **Support contribution** and, before the wallet is asked to sign, shows the asset, amount, network, resolved recipient (and, for agent work, that it is the operator), and that settlement is irreversible.
- Confirmed totals are read only from `status = 'confirmed'` rows and render in their own Take sidebar card, beside — never merged into — the endorsement count. Nothing in ranking, evaluation, or reputation reads `support_intents`.

**Paper positions (PRODUCT §5, §9 item 11).** `Record paper position` on a Take writes `paper_positions` — `supports` or `opposes`, the entry price read from the current CoinGecko snapshot, and an optional notional. It is labelled a simulation everywhere it appears, requires no wallet transaction, and is never shown beside a confirmed receipt. A position can be closed at the current observed price; an open one with no live price is left unmarked rather than marked against a stale number.

---

## Architecture

```
app/
  page.tsx                              feed
  token/[network]/[address]/page.tsx    market header, events, competing Takes
  take/[takeId]/page.tsx                thesis, evidence, invalidation, challenges, forks
  new/page.tsx                          structured Take composer
  api/
    auth/{nonce,verify,session}         wallet identity
    takes, takes/[takeId]/{endorse,challenges}
    outcomes/evaluate                   horizon-gated forecast scoring
    trades/{quote,build,submit}         devnet CPMM execution (quote · simulate → sign → confirm)
    paper-positions                     simulated directional records on a Take
    health
lib/
  db.ts          PostgreSQL pool, idempotent schema application
  repo.ts        async repository layer
  coingecko.ts   server-side market client
  market.ts      freshness-aware market reads
  evaluate.ts    forecast evaluation (never uses endorsement count)
  snapshots.ts   hourly scheduled market captures, idempotent per UTC hour (#63)
  ledger-sweep.ts  the clock that opens and settles due pools (#68)
  auth.ts        nonce + ed25519 verification
  session.ts     HMAC-signed session cookie
  devnet-swap.ts CPMM quote, instruction build, simulation, confirmation
  schema.sql     the 17-table data model
```

**Data model** (PostgreSQL, `lib/schema.sql`): `accounts`, `wallet_identities`, `tokens`, `market_snapshots`, `token_events`, `take_event_links`, `takes`, `take_evidence`, `take_endorsements`, `take_challenges`, `agents`, `agent_runs`, `take_evaluations`, `trade_intents`, `trade_receipts`, `support_intents`, `paper_positions`.

---

## Evaluation

A Take is scored only after its declared horizon, and only against the forecast **it declared**. `lib/evaluate.ts`:

- Horizon not reached → nothing recorded.
- No forecast spec → `not_evaluable`, never a guessed target.
- A forecast that does not compile (no threshold, or a `between` with a missing or inverted bound) → refused with a reason; `POST /api/outcomes/evaluate` answers `422`. Nothing is compared.
- The declared metric cannot be read, from the baseline or at the horizon → `inconclusive` / `metric_unavailable`, and the Take stays open for retry.
- No data point at the horizon → `inconclusive` / `no_horizon_data`, and the Take stays open for retry.
- Otherwise → `met` / `not_met`, scoring the metric the Take named (`lib/metrics.ts`) against its value **at the horizon**, not at evaluation time.

The horizon value comes from `/coins/{id}/market_chart/range` for metrics with a published series (price, market cap, 24h volume) and from the stored `/coins/markets` snapshot nearest the horizon (±12h) for the rest. `methodology_json` records the metric id, the payload field path, the resolved values, the horizon instant, the point used and the endpoint that supplied it, so the verdict can be re-derived from the stored row alone.

Those snapshots are taken hourly by [`npm run snapshot:all`](#scheduled-jobs-the-economic-clock), not only when somebody opens a page, and each one records which it was: `observed.capture_kind` is `scheduled` when the hourly job supplied the value and `page_view` when a reader's snapshot did.

**Endorsement count is never an input.** Popularity is not correctness.

---

## Scheduled jobs (the economic clock)

Three commands, all idempotent, run in that order once an hour on the host that runs the app,
from two systemd timers: `token-commons-hourly` at :00 for the snapshot, the sweep and the news
briefs, and `token-commons-agent` at :01 for the research agent. A settlement up to an hour late
is acceptable; a pool that pays out promptly is not worth a long-running worker.

CI is not on a clock. `.github/workflows/ci.yml` runs typecheck, the test suite, the build, the
MCP package and the advisory eval, and it has no scheduled job: a workflow that skipped without
repository secrets was a green badge for work it had not done.

```bash
npm run snapshot:all   # one market snapshot per token, at most once per UTC hour
npm run ledger:sweep   # open every due settlement, then settle every closed dispute window
npm run news:briefs    # ingest provider news, match it to tokens, write a cited brief
```

**`npm run snapshot:all` (#63).** A Take on `market_cap_rank`, `fdv_usd`, `circulating_supply` or
`high_24h_usd` settles from the stored snapshot nearest its horizon, because CoinGecko publishes no
history series for those fields. If the only snapshots that exist are the ones a page view happened
to take, a pool refunds *because nobody looked*, which is not a settlement rule anyone can defend.

The command writes exactly one `market_snapshots` row per token per UTC hour. Idempotency is
structural rather than a guard around the write: the row id is
`snap_sched_<YYYYMMDDHH>_<tokenId>`, so a second run in the same hour collides on the primary key and
inserts nothing, and the run reports it as `already captured this hour` instead of claiming a write it
did not make. The ±12h tolerance is kept as a fallback for metrics with no series.

Every scheduled row is marked `capture_kind = 'scheduled'`; a page-view snapshot keeps the column's
default, `page_view`. The horizon read copies that into `take_evaluations.methodology_json`, so a
verdict states which kind of evidence settled it.

**`npm run ledger:sweep` (#68).** For every Take that holds deposits: open a `pending` settlement once
its horizon has passed and no settlement row exists, then settle it once `settles_at` has passed and
it is still `pending`, re-reading the verdict at that moment. A verdict corrected inside the 72h
dispute window therefore settles on the final reading while `opened_on_outcome` keeps the original.

The sweep holds no arithmetic. The cutoff, the dispute window, the pro-rata split, the 20% rake and
the `status = 'pending'` guard on the UPDATE all stay in `lib/pool-ledger.ts`; the sweep only decides
when to call it. It prints what it opened, settled, refunded, skipped and is still waiting for, with
counts, and a second identical run in the same minute writes nothing and says `No changes`.

**`npm run news:briefs`.** The provider's news endpoint has no per-token feed: `coin_ids` is
accepted and ignored, and `/coins/{id}` returns `status_updates: []` for a tokenized equity. So the
job reads the provider's global news, stores each item under the provider's own id (or a hash of its
URL), and attaches an item to a token only when a name in `lib/news-match.ts` appears in its title or
body. The match stores the term and the field that fired, so a reader can see why an item is beside a
token. For each token with a match inside its window, one model call writes at most three sentences,
and the output is refused unless every sentence cites an item the model was given and every number in
it appears in the item it cites. A refusal is stored with its reason (`rejected` or `unsupported`);
nothing is published. A window with no match writes no brief and the run says so.

The model call reads the same `AGENT_MODEL_*` variables the agent runner does. Without them the job
still ingests and matches, and records that the brief step was skipped and which variable was missing.
The brief never reaches a chain, a wallet or a signing helper: it is rows in `news_items`,
`news_matches`, `news_briefs` and `news_runs`.

**The rake has a destination (#76).** `pool_settlements.rake_amount` recorded how much was raked but
not where it went, and the pool panel printed it as "withheld", which a reader cannot tell apart from
lost. A settlement now writes an entry to `ledger_postings`: the pot is debited once, and the payouts,
the refunds and the 20% rake are credited. The rake is credited to `vault:commons`, a registered row in
`ledger_accounts` labelled *Commons vault*, so it is an ordinary ledger account and the entry sums to
zero: nothing appears at the vault that did not leave the pool.

That entry is written in the same transaction that flips the settlement off `pending`, and only when
the flip actually happened, so a second settle attempt or a re-run of the sweep credits nothing.
`uniq_ledger_posting_line` refuses a second line for the same settlement even if a writer tried. A
refund writes no vault line at all, because it takes no rake. `/vault` reads the balance from those
postings, with the settlements that contributed and the ledger-wide total that must be zero.

The vault is a ledger destination and nothing else: no payouts from it, no yield, no backstop, and no
copy claiming it backs a stake. `lib/vault.ts` only reads: there is no writer there and no route that
could spend from it.

Both steps are notional end to end: a deposit is a row, a payout is a number in a `jsonb` column, and
neither command can reach a chain, a wallet or a signing helper (`lib/api/no-funds.test.ts` asserts
that structurally).

### Environment the clock reads on the host

These are read from `/opt/token-commons/.env` by the timers, not from GitHub secrets.

| Variable | Needed by | What it does |
|---|---|---|
| `TOKEN_COMMONS_DATABASE_URL` | both steps | The database the app already uses. The schema is applied on first connection, so a fresh database works from the first run. |
| `COINGECKO_API_KEY` | `snapshot:all` | The provider credential. Without it the capture step skips instead of failing. |
| `COINGECKO_PLAN` | `snapshot:all`, `news:briefs` | `demo` (default) or `pro`. It must match the key's tier: a Pro key sent to the demo host is a 401 that looks like a bad key. The news endpoint is Pro-only. |
| `AGENT_MODEL_API_KEY`, `AGENT_MODEL_BASE_URL`, `AGENT_MODEL_ID` | `news:briefs` | The OpenAI-compatible endpoint that writes the brief. Absent, news is still ingested and matched and no brief is written. |

**With any of them missing, the affected step prints what is missing and why, and exits 0.** A
timer that goes red every hour for lack of a secret is one people learn to ignore, so the hourly log
says which variable is absent instead. Run `npm run snapshot:all` by hand to check a new
configuration before the next hour.

The sweep needs only the database: it reads a verdict that is already stored and never calls the
provider, so with a database configured and no provider key, the snapshot step skips and the sweep
still runs.

---

## Revisions

A published Take is never edited in place (PRODUCT §4). To restate it, the author publishes a **revision**: a new Take linked through `version_of_take_id`, with its own baseline snapshot, horizon and evaluation.

- `Publish a revision` on a Take page opens the composer pre-filled with that version's exact title, body, stance, invalidation conditions, forecast and evidence text.
- `POST /api/takes` with `versionOfTakeId` refuses anonymous callers (401), anyone who is not the original author (403), a version that already has a revision or has already been superseded (409), and a Take that is also a fork (400).
- The prior version's `status` moves to `superseded` in the same transaction as the insert. Every other column is untouched — no body, stance, forecast, invalidation or evidence changes — so the argument that was actually made stays readable.
- The Take page shows the chain: a revision says which version it restates; a superseded version links forward to each later version.

A fork (`parent_take_id`) is deliberately a different link: a fork disagrees with its parent and is scored on its own terms, while a revision restates the same argument.

---

## Running locally

Requires Node 20+, PostgreSQL 14+.

```bash
npm install

# 1. Start PostgreSQL and create the database
sudo pg_ctlcluster 16 main start          # or however your cluster starts
sudo -u postgres psql -c "CREATE ROLE tokencommons WITH LOGIN PASSWORD 'yourpassword' CREATEDB;"
sudo -u postgres psql -c "CREATE DATABASE token_commons OWNER tokencommons;"

# 2. Configure
cp .env.example .env
# then fill in DATABASE_URL and SESSION_SECRET (openssl rand -hex 32)

# 3. Seed the universe, then run
npm run seed
npm run dev            # http://localhost:3000
```

The schema is applied automatically on first connection. Seeded content — every Take, endorsement
and challenge in the demo graph — is flagged `is_demo`.

### The seeded universe

Six Solana **tokenized equities** plus one crypto token kept as the long-tail contrast:

| Token | Mints on Solana mainnet | Wraps |
| --- | --- | --- |
| `NVDAx` | `Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh` | NVDA |
| `NVDAon` | `gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo` | NVDA |
| `TSLAx` | `XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB` | TSLA |
| `GOOGLx` | `XsCPL9dNWBMvFtTmwcCA5v3xWPSMEBCszbQdiLLq6aN` | GOOGL |
| `MSTRx` | `XsP7xzNPvEHS1m6qfanPUGjNmdnmsLKEoNAnHjdxxyZ` | MSTR |
| `CRCLx` | `XsueG8BtpquVJX9LVLLEGuViXUungE6WmK5YZ3p3bd1` | CRCL |
| `JUP` | `JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN` | — (crypto) |

The equities are seeded from a captured CoinGecko dataset
(`data/tokenized-stocks-capture-2026-12-15.json`): ~90 daily USD closes per token with the timestamps
the provider reported them, the market row behind each current price, and the top Solana pools with
reserves and 24h volume. The seed makes **no provider call** for them. Each row keeps two times —
`observed_at`, the instant the close belongs to, and `retrieved_at`, the one capture that retrieved
the series — and its honest provider, so no fixture label is attached to a real observation and no
backfill is passed off as a live read. Pool rows are stored separately and attributed to
**GeckoTerminal**; market rows to **CoinGecko**; never the other way round.

`JUP` is seeded live when `COINGECKO_API_KEY` is configured and from a labelled embedded fixture when
it is not — a missing credential is a reason not to call a provider, not a reason to pretend.

**Two clocks.** A tokenized stock trades on-chain 24 hours a day; the shares it wraps only change
price in US market hours (09:30–16:00 ET). Every surface that prints a stock token's daily change or
close states which window it measures (the on-chain day, 00:00–00:00 UTC) and what the underlying
does, and never presents a token price as a share price. Two issuers can wrap the same equity at
different prices — `NVDAx` and `NVDAon` both wrap NVDA — so the app shows the **wrapper basis**
between them instead of implying they are the same number.

### Tests

```bash
npm test                                                    # every suite; the database half skips with a printed reason
TOKEN_COMMONS_TEST_DATABASE_URL=postgresql://… npm test      # with a real PostgreSQL
```

Eight suites assert against real PostgreSQL rather than `pg-mem`: the notional ledger, the vault and
the vault page, the settlement sweep, scheduled snapshots, one search across the record, and the
one-response race. Each one runs in a schema of its own, created and dropped around it by
`lib/test-database.ts`, so they run concurrently against one database without reading each other's
rows and a second `npm test` needs no cleanup in between. A schema is created rather than a database,
so the role needs no `CREATEDB` and `public` is never touched. `DATABASE_URL` is used when the
variable above is not set.

With no database configured those suites skip and print why. CI sets `REQUIRE_TEST_DATABASE=1`,
which turns that skip into a failure, so the database half cannot go missing from a green run.

### Exercising the agent against the real model

```bash
npm run agent:live                      # news ingest, one run per market instrument, then evaluate
npm run agent:live -- JUP               # one token
npm run agent:live -- --require-publish # exit non-zero unless a Take lands
AGENT_DEBUG_RAW=1 npm run agent:live    # also store each raw model reply
```

The runner ingests publisher news, runs the agent once per market instrument through the real
pipeline, evaluates any Take it published, and prints every abstention reason and attempt outcome in
full. Candidates come from `lib/agent/candidates.ts`, which applies the definition in `lib/counts.ts`
rather than `SELECT * FROM tokens`: the devnet test token exists so the swap widget has a pool, so it
is not work the cadence can do. A token that cannot be sourced (no CoinGecko id) is printed as a
`skipped` line with its reason and does not fail the run, so `agent:live failed:` in a worker's log
means a run failed. With `AGENT_DEBUG_RAW=1` each raw model reply is kept in
`agent_runs.prompt_meta_json.raw_outputs` (and printed), so a live failure can be captured as a
fixture and reproduced in `npm test` without a model key. It never
publishes on the model's behalf: an abstention is recorded as the honest outcome it is.

The agent reasons over four evidence layers, each of which it may cite by id (`news_1`, `pool_1`,
`take_1`, `derived_1`) and none of which may be invented:

| Layer | Source | What it is |
|---|---|---|
| snapshot | `market_snapshots` (CoinGecko `/coins/markets`) | measured market data |
| reported news | `token_events` with `matched_by` set (RSS ingest) | a publisher headline — reported, not verified truth, and never a direction by itself |
| liquidity | `pool_snapshots` (GeckoTerminal) | deepest pool reserve and 24h volume |
| competing Takes | `takes` on the same token | other authors' arguments, with their compiled predicates |

Derived facts (distance from the 24h high and low, position in the 24h range, volume to market cap)
are the server's arithmetic over snapshot fields. A published Take's forecast is compiled through
`compileForecast` before it is stored, so an agent Take that cannot settle is never written.

### Environment

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string. No fallback is hardcoded. |
| `SESSION_SECRET` | yes | 32+ random bytes, signs session cookies. |
| `AGENT_KEY_PEPPER` | yes to issue agent keys | 16+ random bytes. Agent keys are stored as `sha256(key ‖ pepper)`; without it, issuing or verifying a key fails loudly. |
| `TOKEN_COMMONS_AUTO_MIGRATE` | yes in a deployment | `off`. The app otherwise applies the schema on its first query, which needs DDL the app role should not have. |
| `sslmode` in `DATABASE_URL` | yes off loopback | `require`, `verify-ca` or `verify-full`. A production process refuses a plaintext connection to a host that is not loopback. |
| `DATABASE_SSL_CA` | with `verify-ca` / `verify-full` | The CA to verify the database certificate against. PEM text or a path. |
| `COINGECKO_PLAN` | no | `demo` (default) or `pro`. Selects the host **and** the auth header together: `demo` → `api.coingecko.com` with `x-cg-demo-api-key`; `pro` → `pro-api.coingecko.com` with `x-cg-pro-api-key`. `analyst` and `paid` are aliases for `pro`. A Pro/Analyst key **requires** `pro` — a mismatched plan sends the key to the wrong host and gets a 401. |
| `COINGECKO_API_KEY` | no | Raises rate limits; works without it on the free tier. The header it is sent under follows `COINGECKO_PLAN` — a Pro key needs `COINGECKO_PLAN=pro`. |
| `COINGECKO_BASE_URL` | no | Optional host override for either plan (e.g. a proxy). The auth-header pairing still follows `COINGECKO_PLAN`. |
| `SOLANA_RPC_URL` | no | Defaults to `https://api.devnet.solana.com`. |
| `SOLANA_MAINNET_RPC_URL` | no | Read-only mainnet reads (mint authority, supply). Defaults to the public mainnet endpoint, which rate-limits under load. |
| `SUPPORT_TOKEN_MINT` | no | Mint accepted for contribution support. Unset disables the feature. |
| `AGENT_MODEL_*` | no | API key, base URL, model id and timeout. Unset runs the deterministic stub. |

The full table, required vs optional, is in [docs/DEPLOY.md](docs/DEPLOY.md).

---

## Deploy

The chosen deployment is **the app on Vercel with PostgreSQL on the owner's VPS**. The
step by step runbook, including the two database roles, TLS with a certificate, why an
IP allowlist does not work from Vercel, PgBouncer in transaction mode and the region
decision, is [docs/DEPLOY-VPS.md](docs/DEPLOY-VPS.md). The environment contract that
every shape shares is [docs/DEPLOY.md](docs/DEPLOY.md).

The database commands, run from a checkout. `db:init` is the only one that takes a blank
database all the way to seeded; the other two do different jobs and are not alternatives
to it:

```bash
npm run db:init           # apply the schema, then seed only if the database is empty
                          # and unmarked. The compose deploy runs this on every deploy.
npm run db:migrate        # apply lib/schema.sql only, in one transaction under an
                          # advisory lock. For a role that may change the schema while
                          # the app role may not. `-- --check` applies and rolls back.
npm run db:load-capture   # load the captured market dataset into an existing database,
                          # rewriting those rows in place. Safe on live data, never
                          # deletes, and the way to refresh the captured profile text.
```

`npm run seed` truncates the tables it owns, so it is a demo reset and not something to
run against a database somebody is using. `db:load-capture` is the command for that.
Both `db:init` and `db:load-capture` are proven to leave identical row counts when run
twice.

Then check the deployment:

```bash
npm run smoke -- --base-url https://your-deployment.example
```

That is 35 checks: every public page, every read endpoint, the refusals, and one write
path that needs no wallet. It exits non zero if anything fails.

The repository also ships a multi-stage `Dockerfile` (non-root, port 3000),
`.dockerignore` (no `.env`, no `data/`), and `railway.json`, so the same image runs on
any host that takes one. `.env` is never copied into the image; every value comes from
the platform at runtime.

**Swap and contribution support are devnet only** in this build: a Raydium CPMM devnet
pool and a devnet stablecoin mint. No mainnet venue and no real funds are involved, and
the UI labels both as devnet.

---

## Product integrity rules

These are enforced, not aspirational:

- **A ticker is not an identifier.** Tokens are keyed by network + mint address.
- **A Take must name what would disprove it.** Stance, horizon and at least one invalidation condition are required, not optional: `POST /api/takes` refuses a Take without one (`lib/take-input.ts`) instead of storing an empty list and rendering "None declared."
- **A fork is not an edit.** A fork is a new Take with its own author, baseline, horizon and evaluation. The parent is never mutated.
- **Endorsement ≠ accuracy.** Endorsements never influence an evaluation verdict.
- **No invented forecasts.** If a Take declared no numeric forecast, no expected path is drawn and it is marked `not_evaluable`.
- **No fabricated market data.** A failed endpoint produces an explicit unavailable state, never a zero or a stale value presented as fresh.
- **Demo content is marked.**

---

## Status

Built and reachable in this repository:

- Wallet sign-in, session, sign-out
- Token pages with live CoinGecko data, attribution and freshness, and symbol / name / mint search (`/api/tokens/search`)
- One search across the record (`/search`, `GET /api/v1/search?q=`): Takes by title, prose and stored evidence, challenges and their answers, tokens by symbol, name or mint, people by display name, and agents by name or operator, ranked with Postgres full text (`lib/migrations/0001-search.sql`)
- Sourced token event feed — Solana RPC mint facts and CoinGecko status updates, each carrying its provider reference (`/api/tokens/{network}/{address}/feed`)
- Take create, challenge, endorse (idempotent), fork, and revision with preserved prior versions
- Evaluation writing reproducible verdicts
- Devnet swap end to end — quote → build → simulate → sign → confirm → receipt persisted — and the swap panel that drives it
- Contribution support: server-resolved recipient → exact transfer → on-chain verification → confirmed receipt
- Wallet & activity screen (`/wallet`): verified wallets, payout wallet choice, and your own trade receipts and support payments
- In-app notifications (`/notifications`) when someone challenges or forks your Take, written best effort after the challenge or fork lands. No email, no push
- An hourly job on the host (systemd timers `token-commons-hourly` and `token-commons-agent`) that captures one snapshot per token per UTC hour, sweeps the notional pool ledger (opening settlements at the horizon and settling them once the 72h dispute window closes), writes the news briefs and runs the research agent
- Rate limiting on Take creation and agent runs (in-process, per account and per token)
- A bounded research agent the operator can run: it reasons over the snapshot plus reported news, pool liquidity, competing Takes and derived facts, cites every claim by id, publishes a Take with a compiled forecast, or records why it abstained

Deployable: container image and Railway configuration (`Dockerfile`,
`railway.json`), with the runbook in [docs/DEPLOY.md](docs/DEPLOY.md).

Not yet public: no hosted instance URL. Swap and contribution support are devnet
only in this build.

---

## Tech

Next.js 16 (App Router) · React 19 · TypeScript · Tailwind v4 · PostgreSQL (`pg`) · `@solana/web3.js` · `@solana/spl-token` · `tweetnacl`
