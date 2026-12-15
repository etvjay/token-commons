import { query } from "./db";
import { parseJsonColumn } from "./repo";
import type { MarketSnapshotPayload } from "./coingecko";
import { isTokenizedEquity } from "./tokenized-equity";
import {
  EMPTY_INSTRUMENTS,
  EMPTY_TAKE_COUNTS,
  MARKET_INSTRUMENT_SQL,
  readRecordCounts,
  type InstrumentCounts,
  type RecordCounts,
  type TakeCounts,
} from "./counts";
import type { AssetClass, Token } from "./types";

/**
 * The token index at `/tokens`: one row per tracked token, and the numbers that
 * decide whether a reader opens it.
 *
 * The split is the same one `lib/landing.ts` uses: `assembleTokenIndex` is pure
 * and takes rows, so what the page prints for a token with no read, no pool and
 * no Takes can be asserted without a database; `tokenIndexView` is the only part
 * that reads SQL.
 *
 * Four rules govern this model:
 *
 *   1. A figure is either stored or absent, and absent is said in words. A token
 *      with no snapshot prints no price, a token with no pool row prints no
 *      depth, and neither prints a zero that would read as a measurement.
 *   2. Every figure carries the clock it was read at, per figure rather than once
 *      at the top of the page, because a capture can write ninety daily closes
 *      and one live quote under a single retrieval time.
 *   3. The page never calls a market provider. It reads what is stored, so a page
 *      view cannot spend a rate limit or imply a live read it did not make.
 *   4. Sorting never reads endorsements or money. Activity is recency, Take count
 *      is a count of rows, depth is a pool reserve, and the move is the absolute
 *      size of the stored day change.
 */

/* ------------------------------------------------------------------ query */

export type IndexClass = "all" | "equities" | "crypto";
export type IndexSort = "activity" | "takes" | "depth" | "move";

export interface IndexQuery {
  klass: IndexClass;
  sort: IndexSort;
  q: string;
}

export const INDEX_CLASSES: { key: IndexClass; label: string }[] = [
  { key: "all", label: "All tokens" },
  { key: "equities", label: "Tokenized equities" },
  { key: "crypto", label: "Crypto contrast" },
];

export const INDEX_SORTS: { key: IndexSort; label: string; note: string }[] = [
  { key: "activity", label: "Most active", note: "newest Take, pool read or market read" },
  { key: "takes", label: "Most Takes", note: "open Takes first" },
  { key: "depth", label: "Deepest pool", note: "largest stored reserve, unknown last" },
  { key: "move", label: "Biggest move", note: "largest absolute day change, unknown last" },
];

type SearchParams = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined): string =>
  Array.isArray(v) ? (v[0] ?? "") : (v ?? "");

export function parseIndexQuery(params: SearchParams): IndexQuery {
  const klass = one(params.klass);
  const sort = one(params.sort);
  return {
    klass: klass === "equities" || klass === "crypto" ? klass : "all",
    sort: sort === "takes" || sort === "depth" || sort === "move" ? sort : "activity",
    q: one(params.q).trim().slice(0, 80),
  };
}

/** A link that keeps the rest of the query, so a filter never resets the sort. */
export function indexHref(query: IndexQuery, patch: Partial<IndexQuery>): string {
  const next = { ...query, ...patch };
  const parts: string[] = [];
  if (next.klass !== "all") parts.push(`klass=${next.klass}`);
  if (next.sort !== "activity") parts.push(`sort=${next.sort}`);
  if (next.q) parts.push(`q=${encodeURIComponent(next.q)}`);
  return parts.length === 0 ? "/tokens" : `/tokens?${parts.join("&")}`;
}

/* ------------------------------------------------------------------- rows */

/** One stored read per token, as the SQL join returns it. */
export interface TokenIndexRead {
  token: Token;
  payload: MarketSnapshotPayload | null;
  observedAt: string | null;
  retrievedAt: string | null;
  provider: string | null;
  /** The newest stored batch's deepest pool, when the token has one. */
  pool: {
    poolName: string;
    reserveUsd: number | null;
    volume24hUsd: number | null;
    provider: string;
    retrievedAt: string;
  } | null;
  openTakes: number;
  resolvedTakes: number;
  totalTakes: number;
  /** Forks and revisions, from the same predicate `lib/counts.ts` uses. */
  forks: number;
  revisions: number;
  lastTakeAt: string | null;
}

export interface TokenIndexRow {
  id: string;
  symbol: string;
  name: string;
  address: string;
  network: string;
  assetClass: AssetClass;
  underlying: string | null;
  priceUsd: number | null;
  dayChangePct: number | null;
  weekChangePct: number | null;
  /** The clock a stock token's change is measured on, so a 24 h label cannot lie. */
  dayClock: string;
  weekClock: string;
  /** Null when no stored read can be used; `why` then carries the absence. */
  read: {
    provider: string;
    /** True when the row is one of the app's own fixtures, never a provider read. */
    fixture: boolean;
    observedAt: string | null;
    retrievedAt: string;
  } | null;
  noReadWhy: string | null;
  depth: {
    poolName: string;
    reserveUsd: number | null;
    volume24hUsd: number | null;
    provider: string;
    retrievedAt: string;
  } | null;
  openTakes: number;
  resolvedTakes: number;
  totalTakes: number;
  forks: number;
  revisions: number;
  lastTakeAt: string | null;
  /** The most recent of a Take, a pool read or a market read. */
  activityAt: string | null;
}

export const MARKET_PROVIDER = "CoinGecko";

function providerName(raw: string | null): string {
  const name = (raw ?? "").trim();
  return name.length > 0 ? name : "unlabelled";
}

function isFixture(read: { provider: string }): boolean {
  return read.provider.trim().toLowerCase() !== MARKET_PROVIDER.toLowerCase();
}

function newest(...stamps: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  let bestAt = Number.NEGATIVE_INFINITY;
  for (const s of stamps) {
    if (!s) continue;
    const t = Date.parse(s);
    if (!Number.isFinite(t)) continue;
    if (t > bestAt) {
      bestAt = t;
      best = s;
    }
  }
  return best;
}

function toRow(read: TokenIndexRead): TokenIndexRow {
  const equity = isTokenizedEquity(read.token);
  const payload = read.payload;
  const price = payload?.current_price;
  const usable =
    typeof price === "number" &&
    Number.isFinite(price) &&
    typeof read.retrievedAt === "string" &&
    read.retrievedAt.length > 0;

  const day =
    typeof payload?.price_change_percentage_24h === "number" &&
    Number.isFinite(payload.price_change_percentage_24h)
      ? payload.price_change_percentage_24h
      : null;
  const week =
    typeof payload?.price_change_percentage_7d_in_currency === "number" &&
    Number.isFinite(payload.price_change_percentage_7d_in_currency)
      ? payload.price_change_percentage_7d_in_currency
      : null;

  return {
    id: read.token.id,
    symbol: read.token.symbol,
    name: read.token.name,
    address: read.token.address,
    network: read.token.network,
    assetClass: equity ? "tokenized_equity" : "crypto",
    underlying: read.token.underlying_symbol ?? null,
    priceUsd: usable ? (price as number) : null,
    dayChangePct: usable ? day : null,
    weekChangePct: usable ? week : null,
    dayClock: equity ? "on-chain day" : "24 h",
    weekClock: equity ? "on-chain 7 d" : "7 d",
    read: usable
      ? {
          provider: providerName(read.provider),
          fixture: isFixture({ provider: providerName(read.provider) }),
          observedAt: read.observedAt,
          retrievedAt: read.retrievedAt as string,
        }
      : null,
    noReadWhy: usable
      ? null
      : read.payload === null
        ? "no stored market read"
        : typeof price !== "number"
          ? "the stored read carries no price"
          : "the stored read carries no retrieval time",
    depth: read.pool
      ? {
          poolName: read.pool.poolName,
          reserveUsd: read.pool.reserveUsd,
          volume24hUsd: read.pool.volume24hUsd,
          provider: read.pool.provider,
          retrievedAt: read.pool.retrievedAt,
        }
      : null,
    openTakes: read.openTakes,
    resolvedTakes: read.resolvedTakes,
    totalTakes: read.totalTakes,
    forks: read.forks,
    revisions: read.revisions,
    lastTakeAt: read.lastTakeAt,
    activityAt: newest(read.lastTakeAt, read.pool?.retrievedAt, read.retrievedAt),
  };
}

/* ------------------------------------------------------------------ facts */

export interface TokenIndexView {
  rows: TokenIndexRow[];
  /**
   * The record's size, from `lib/counts.ts`, not from the rows above.
   *
   * The rows are the whole table today, so summing them happened to agree with a
   * query. It stopped agreeing the moment a page printed a figure for a set the
   * rows did not carry (the devnet test token was an instrument in one figure and
   * not in another), which is why the strip reads the definitions instead.
   */
  facts: RecordCounts;
  /** The newest market retrieval on the page, which is the freshness of the set. */
  capturedAt: string | null;
  /** The token with the deepest stored pool, or null when no pool read is stored. */
  deepest: TokenIndexRow | null;
  /** The token with the most open Takes, for the page's entry point. */
  busiest: TokenIndexRow | null;
  empty: boolean;
}

export function assembleTokenIndex(reads: TokenIndexRead[], facts: RecordCounts): TokenIndexView {
  const rows = reads.map(toRow).sort((a, b) => a.symbol.localeCompare(b.symbol));

  let capturedAt: string | null = null;
  for (const row of rows) {
    if (!row.read) continue;
    capturedAt = capturedAt === null ? row.read.retrievedAt : newest(capturedAt, row.read.retrievedAt);
  }

  const withDepth = rows.filter((r) => r.depth?.reserveUsd != null);
  const deepest =
    withDepth.length === 0
      ? null
      : withDepth.reduce((best, row) => (row.depth!.reserveUsd! > best.depth!.reserveUsd! ? row : best));

  const argued = rows.filter((r) => r.openTakes > 0);
  const busiest =
    argued.length === 0
      ? null
      : argued.reduce((best, row) => (row.openTakes > best.openTakes ? row : best));

  return { rows, facts, capturedAt, deepest, busiest, empty: rows.length === 0 };
}

/* --------------------------------------------------------------- selecting */

export interface IndexSelection {
  rows: TokenIndexRow[];
  /** Rows the class filter allows, before the search narrows them further. */
  inClass: number;
  total: number;
}

function moveSize(row: TokenIndexRow): number {
  return row.dayChangePct === null ? Number.NEGATIVE_INFINITY : Math.abs(row.dayChangePct);
}

function activityMs(row: TokenIndexRow): number {
  const t = row.activityAt ? Date.parse(row.activityAt) : Number.NaN;
  return Number.isFinite(t) ? t : Number.NEGATIVE_INFINITY;
}

/** Unknowns sort last for every measure: an absent figure is not the smallest one. */
function compare(sort: IndexSort) {
  return (a: TokenIndexRow, b: TokenIndexRow): number => {
    let d = 0;
    if (sort === "takes") d = b.openTakes - a.openTakes || b.totalTakes - a.totalTakes;
    else if (sort === "depth") d = (b.depth?.reserveUsd ?? Number.NEGATIVE_INFINITY) - (a.depth?.reserveUsd ?? Number.NEGATIVE_INFINITY);
    else if (sort === "move") d = moveSize(b) - moveSize(a);
    else d = activityMs(b) - activityMs(a);
    if (Number.isNaN(d)) d = 0;
    return d !== 0 ? d : a.symbol.localeCompare(b.symbol);
  };
}

export function selectIndexRows(rows: TokenIndexRow[], query: IndexQuery): IndexSelection {
  const inClass = rows.filter((row) =>
    query.klass === "all"
      ? true
      : query.klass === "equities"
        ? row.assetClass === "tokenized_equity"
        : row.assetClass === "crypto",
  );
  const needle = query.q.toLowerCase();
  const matched = needle
    ? inClass.filter(
        (row) =>
          row.symbol.toLowerCase().includes(needle) ||
          row.name.toLowerCase().includes(needle) ||
          row.address.toLowerCase().includes(needle),
      )
    : inClass;
  return { rows: [...matched].sort(compare(query.sort)), inClass: inClass.length, total: rows.length };
}

/* ------------------------------------------------------------- the read */

interface ReadRow {
  id: string;
  network: string;
  address: string;
  symbol: string;
  name: string;
  coingecko_id: string | null;
  decimals: number | null;
  metadata_source: string;
  is_demo: boolean;
  asset_class: string | null;
  underlying_symbol: string | null;
  payload_json: unknown;
  observed_at: string | Date | null;
  retrieved_at: string | Date | null;
  provider: string | null;
  open_takes: string | number | null;
  resolved_takes: string | number | null;
  total_takes: string | number | null;
  forks: string | number | null;
  revisions: string | number | null;
  last_take_at: string | Date | null;
  pool_name: string | null;
  reserve_in_usd: string | number | null;
  volume_24h_usd: string | number | null;
  pool_provider: string | null;
  pool_retrieved_at: string | Date | null;
}

const iso = (v: string | Date | null | undefined): string | null =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v);

const num = (v: string | number | null): number | null => {
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const count = (v: string | number | null): number => {
  const n = num(v);
  return n === null ? 0 : Math.trunc(n);
};

/**
 * One row per token: its latest stored quote, its newest stored pool batch, and
 * its Take counts.
 *
 * The snapshot ordering is the load-bearing part and matches `latestSnapshotForToken`:
 * one capture writes ninety daily closes and one live quote under a single
 * `retrieved_at`, so `observed_at` breaks the tie or a three-month-old close
 * comes back as the current price.
 */
export async function tokenIndexReads(): Promise<TokenIndexRead[]> {
  const rows = await query<ReadRow>(
    `SELECT k.id, k.network, k.address, k.symbol, k.name, k.coingecko_id, k.decimals,
            k.metadata_source, k.is_demo, k.asset_class, k.underlying_symbol,
            s.payload_json, s.observed_at, s.retrieved_at, s.provider,
            t.open_takes, t.resolved_takes, t.total_takes, t.forks, t.revisions, t.last_take_at,
            p.pool_name, p.reserve_in_usd, p.volume_24h_usd, p.pool_provider, p.pool_retrieved_at
       FROM tokens k
       LEFT JOIN LATERAL (
         SELECT payload_json, observed_at, retrieved_at, provider
           FROM market_snapshots
          WHERE token_id = k.id
          ORDER BY retrieved_at DESC, observed_at DESC NULLS LAST
          LIMIT 1
       ) s ON true
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::text AS total_takes,
                COUNT(*) FILTER (WHERE status = 'open')::text AS open_takes,
                COUNT(*) FILTER (WHERE status = 'resolved')::text AS resolved_takes,
                COUNT(*) FILTER (WHERE parent_take_id IS NOT NULL AND version_of_take_id IS NULL)::text AS forks,
                COUNT(*) FILTER (WHERE version_of_take_id IS NOT NULL)::text AS revisions,
                MAX(created_at) AS last_take_at
           FROM takes
          WHERE token_id = k.id
       ) t ON true
       LEFT JOIN LATERAL (
         SELECT pool_name, reserve_in_usd, volume_24h_usd, provider AS pool_provider,
                retrieved_at AS pool_retrieved_at
           FROM pool_snapshots
          WHERE token_id = k.id
          ORDER BY retrieved_at DESC, reserve_in_usd DESC NULLS LAST
          LIMIT 1
       ) p ON true
      WHERE ${MARKET_INSTRUMENT_SQL}
      ORDER BY k.symbol ASC`,
  );

  return rows.map((r) => ({
    token: {
      id: r.id,
      network: r.network,
      address: r.address,
      symbol: r.symbol,
      name: r.name,
      coingecko_id: r.coingecko_id,
      decimals: r.decimals,
      metadata_source: r.metadata_source,
      is_demo: r.is_demo,
      asset_class: r.asset_class === "tokenized_equity" ? "tokenized_equity" : "crypto",
      underlying_symbol: r.underlying_symbol,
    },
    payload: parseJsonColumn<MarketSnapshotPayload>(r.payload_json),
    observedAt: iso(r.observed_at),
    retrievedAt: iso(r.retrieved_at),
    provider: r.provider,
    pool:
      r.pool_name === null
        ? null
        : {
            poolName: r.pool_name,
            reserveUsd: num(r.reserve_in_usd),
            volume24hUsd: num(r.volume_24h_usd),
            provider: providerName(r.pool_provider),
            retrievedAt: iso(r.pool_retrieved_at) ?? "",
          },
    openTakes: count(r.open_takes),
    resolvedTakes: count(r.resolved_takes),
    totalTakes: count(r.total_takes),
    forks: count(r.forks),
    revisions: count(r.revisions),
    lastTakeAt: iso(r.last_take_at),
  }));
}

export interface TokenIndexLive extends TokenIndexView {
  /** Non-null when the read itself failed, which is not the same as an empty table. */
  error: string | null;
}

/**
 * The page's live read.
 *
 * A failed read returns an empty view with `error` set rather than throwing, so
 * the page can say which of the two happened: nothing is stored, or the read did
 * not complete. Both are absences, and they are not the same absence.
 */
export async function tokenIndexView(): Promise<TokenIndexLive> {
  try {
    const [reads, counts] = await Promise.all([tokenIndexReads(), readRecordCounts()]);
    const view = assembleTokenIndex(reads, counts);
    return { ...view, error: null };
  } catch {
    return {
      rows: [],
      facts: { instruments: EMPTY_INSTRUMENTS, takes: EMPTY_TAKE_COUNTS },
      capturedAt: null,
      deepest: null,
      busiest: null,
      empty: true,
      error: "the token read did not complete",
    };
  }
}
