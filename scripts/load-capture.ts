/**
 * Load the captured tokenized-stock dataset into an existing database.
 *
 *   npm run db:load-capture                load, and print the row counts
 *   npm run db:load-capture -- --dry-run   say what would change, write nothing
 *
 * This is the additive counterpart to `npm run seed`. The seed is a demo reset: it
 * truncates the tables it owns, so running it against a live database destroys the
 * accounts and Takes that are already there. This command touches only the rows the
 * capture itself produced, so it is safe on a database people are using and safe to
 * run twice: the second run rewrites the same rows in place instead of adding a
 * second copy. It also gives a database without a CoinGecko credential the token
 * profile text the capture already holds.
 *
 * What "the rows the capture produced" means, precisely, because that is the whole
 * safety argument:
 *
 *   - `market_snapshots` rows for a captured token whose `provider`, `retrieved_at`
 *     and `source_endpoint` are the capture's own, matched to the capture by
 *     `observed_at`. A snapshot taken later by a page view or by `npm run
 *     snapshot:all` carries a different retrieval time, so it is neither touched
 *     nor duplicated.
 *   - `pool_snapshots` rows under the same three values, matched by pool address.
 *   - the token's row in `token_profiles`, which is unique per token and replaced.
 *
 * Rows are **updated in place, never deleted and reinserted**. `takes.baseline_snapshot_id`
 * points at one of these snapshots, and a delete would either fail on that foreign
 * key or, worse, cascade the evidence a Take rests on out of existence. Keeping the
 * id stable is what makes a reload a repair rather than a rewrite of the record.
 *
 * Accounts, Takes, challenges, pools, the ledger and the agent history are never
 * read and never written.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool, execute, query, queryOne } from "../lib/db";
import { upsertToken } from "../lib/repo";
import { POOL_PROVIDER } from "../lib/pools";
import { ONCHAIN_TOKEN_POOLS_ENDPOINT, type CoinGeckoProfilePayload } from "../lib/coingecko";
import { upsertTokenProfile } from "../lib/token-profile";
import {
  CAPTURE_PROVIDER,
  STOCK_CAPTURE_FILE,
  UNDERLYING_BY_SYMBOL,
  capturedSnapshotRows,
  readStockCapture,
  type CapturedToken,
} from "../lib/stock-capture";

interface Touched {
  inserted: number;
  updated: number;
  left: number;
}

const empty = (): Touched => ({ inserted: 0, updated: 0, left: 0 });

/**
 * The three values that identify a row as this capture's own work.
 *
 * They come from the capture, never from "the newest row" or "everything for this
 * token", because a later live read is somebody else's observation and rewriting it
 * would be this command destroying data it does not own.
 */
function ownershipOf(token: CapturedToken, capturedAt: string) {
  return {
    provider: CAPTURE_PROVIDER,
    retrievedAt: new Date(capturedAt).toISOString(),
    snapshotEndpoint: `/coins/${token.coingeckoId}/market_chart?vs_currency=usd&days=90`,
    poolEndpoint: ONCHAIN_TOKEN_POOLS_ENDPOINT(token.address),
  };
}

function isoKey(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

/** A stable id for a row the database has not seen yet, so a later run can find it. */
function stableId(prefix: string, ...parts: string[]): string {
  return `${prefix}_${Buffer.from(parts.join("|")).toString("hex").slice(0, 24)}`;
}

async function loadToken(
  token: CapturedToken,
  capturedAt: string,
  dryRun: boolean,
): Promise<{ snapshots: Touched; pools: Touched; profile: Touched }> {
  const tokenRow = await upsertToken({
    network: token.network,
    address: token.address,
    symbol: token.symbol,
    name: token.name,
    coingecko_id: token.coingeckoId,
    decimals: 9,
    metadata_source: "coingecko",
    asset_class: "tokenized_equity",
    underlying_symbol: UNDERLYING_BY_SYMBOL[token.symbol] ?? null,
  } as Parameters<typeof upsertToken>[0]);

  const own = ownershipOf(token, capturedAt);
  const rows = capturedSnapshotRows(token, capturedAt);
  if (rows.length === 0) throw new Error(`${token.symbol}: the capture holds no closes, so there is nothing to load`);

  const existingSnapshots = await query<{ id: string; observed_at: unknown }>(
    `SELECT id, observed_at FROM market_snapshots
      WHERE token_id = $1 AND provider = $2 AND retrieved_at = $3 AND source_endpoint = $4`,
    [tokenRow.id, own.provider, own.retrievedAt, own.snapshotEndpoint],
  );
  const snapshotIdByInstant = new Map(existingSnapshots.map((r) => [isoKey(r.observed_at), r.id]));

  const existingPools = await query<{ id: string; pool_address: string }>(
    `SELECT id, pool_address FROM pool_snapshots
      WHERE token_id = $1 AND provider = $2 AND retrieved_at = $3 AND source_endpoint = $4`,
    [tokenRow.id, POOL_PROVIDER, own.retrievedAt, own.poolEndpoint],
  );
  const poolIdByAddress = new Map(existingPools.map((r) => [r.pool_address, r.id]));

  const snapshots = empty();
  const pools = empty();
  const profile = empty();

  const wantedInstants = new Set(rows.map((r) => r.observedAt));
  const wantedAddresses = new Set(token.pools.map((p) => p.address));
  snapshots.left = existingSnapshots.filter((r) => !wantedInstants.has(isoKey(r.observed_at))).length;
  pools.left = existingPools.filter((r) => !wantedAddresses.has(r.pool_address)).length;

  for (const row of rows) {
    const id = snapshotIdByInstant.get(row.observedAt) ?? stableId("snap_cap", tokenRow.id, own.retrievedAt, row.observedAt);
    if (snapshotIdByInstant.has(row.observedAt)) snapshots.updated++;
    else snapshots.inserted++;
    if (dryRun) continue;
    await execute(
      `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint, capture_kind)
       VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,'scheduled')
       ON CONFLICT (id) DO UPDATE SET
         provider = EXCLUDED.provider,
         payload_json = EXCLUDED.payload_json,
         observed_at = EXCLUDED.observed_at,
         retrieved_at = EXCLUDED.retrieved_at,
         source_endpoint = EXCLUDED.source_endpoint,
         capture_kind = EXCLUDED.capture_kind`,
      [id, tokenRow.id, row.provider, JSON.stringify(row.payload), row.observedAt, row.retrievedAt, row.endpoint],
    );
  }

  for (const pool of token.pools) {
    const id = poolIdByAddress.get(pool.address) ?? stableId("pool_cap", tokenRow.id, own.retrievedAt, pool.address);
    if (poolIdByAddress.has(pool.address)) pools.updated++;
    else pools.inserted++;
    if (dryRun) continue;
    await execute(
      `INSERT INTO pool_snapshots
         (id, token_id, provider, source_endpoint, pool_address, pool_name, dex,
          reserve_in_usd, volume_24h_usd, payload_json, observed_at, retrieved_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12)
       ON CONFLICT (id) DO UPDATE SET
         provider = EXCLUDED.provider,
         source_endpoint = EXCLUDED.source_endpoint,
         pool_name = EXCLUDED.pool_name,
         reserve_in_usd = EXCLUDED.reserve_in_usd,
         volume_24h_usd = EXCLUDED.volume_24h_usd,
         payload_json = EXCLUDED.payload_json,
         observed_at = EXCLUDED.observed_at,
         retrieved_at = EXCLUDED.retrieved_at`,
      [
        id,
        tokenRow.id,
        POOL_PROVIDER,
        own.poolEndpoint,
        pool.address,
        pool.name,
        // The capture did not record which DEX each pool runs on. The venue says so
        // rather than guessing a name.
        "unreported",
        pool.reserveUsd,
        pool.volume24hUsd,
        JSON.stringify(pool),
        capturedAt,
        capturedAt,
      ],
    );
  }

  // Only the fields the capture actually observed. A profile carrying an invented
  // category or a guessed market cap rank would be a claim about CoinGecko data that
  // nobody made.
  const payload: CoinGeckoProfilePayload = {
    id: token.coingeckoId,
    symbol: token.symbol,
    name: token.name,
    description: token.description ? { en: token.description } : null,
    links: token.homepage.length > 0 ? { homepage: token.homepage } : null,
    last_updated: capturedAt,
  };
  const existingProfile = await queryOne<{ n: string }>(
    "SELECT COUNT(*)::text AS n FROM token_profiles WHERE token_id = $1",
    [tokenRow.id],
  );
  if (Number(existingProfile?.n ?? "0") > 0) profile.updated++;
  else profile.inserted++;
  if (!dryRun) {
    await upsertTokenProfile(
      { query: async (sql: string, params: unknown[] = []) => ({ rows: await query(sql, params) }) },
      {
        tokenId: tokenRow.id,
        provider: CAPTURE_PROVIDER,
        sourceEndpoint: `/coins/${token.coingeckoId}`,
        payload,
        observedAt: capturedAt,
        retrievedAt: capturedAt,
      },
    );
  }

  return { snapshots, pools, profile };
}

function change(t: Touched, dryRun: boolean): string {
  const past = dryRun ? "would be" : "";
  const bits = [`${t.inserted} ${past}new`, `${t.updated} ${past}rewritten`];
  if (t.left > 0) bits.push(`${t.left} kept (not in this capture)`);
  return bits.join(", ");
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const capture = readStockCapture();
  console.log(`→ ${STOCK_CAPTURE_FILE}, captured ${capture.capturedAt}, ${capture.tokens.length} tokenized equities`);

  const total = await queryOne<{ snapshots: string; pools: string; takes: string }>(
    `SELECT (SELECT COUNT(*) FROM market_snapshots)::text AS snapshots,
            (SELECT COUNT(*) FROM pool_snapshots)::text AS pools,
            (SELECT COUNT(*) FROM takes)::text AS takes`,
  );
  console.log(`  before: ${total?.snapshots} snapshots, ${total?.pools} pool rows, ${total?.takes} takes`);

  for (const token of capture.tokens) {
    const r = await loadToken(token, capture.capturedAt, dryRun);
    console.log(
      `  ${token.symbol.padEnd(7)} snapshots: ${change(r.snapshots, dryRun)}; pools: ${change(r.pools, dryRun)}; profile: ${
        r.profile.inserted ? "new" : "rewritten"
      }`,
    );
  }

  const after = await queryOne<{ snapshots: string; pools: string; takes: string; profiles: string }>(
    `SELECT (SELECT COUNT(*) FROM market_snapshots)::text AS snapshots,
            (SELECT COUNT(*) FROM pool_snapshots)::text AS pools,
            (SELECT COUNT(*) FROM takes)::text AS takes,
            (SELECT COUNT(*) FROM token_profiles)::text AS profiles`,
  );
  console.log(
    `  after:  ${after?.snapshots} snapshots, ${after?.pools} pool rows, ${after?.takes} takes, ${after?.profiles} token profiles`,
  );
  console.log(
    dryRun
      ? "✓ dry run: nothing was written. Run without --dry-run to load the capture."
      : "✓ capture loaded. Running this again rewrites the same rows in place instead of adding copies.",
  );
  await closePool();
}

main().catch(async (e) => {
  console.error(`load-capture failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
