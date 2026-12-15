import { query } from "./db";
import { parseJsonColumn } from "./repo";
import type { MarketSnapshotPayload } from "./coingecko";

/**
 * Every figure a surface prints about the size of the record, defined once.
 *
 * The defect this exists for: the deployed site printed the same quantity four
 * ways. The landing hero said "8 instruments are stored, 6 tokenized equities and
 * 1 crypto token", which names 7 of the 8 rows it was counting; the landing footer
 * counted 7 instruments; `/tokens` read 6 open Takes "across 6 on record" for a
 * token whose own page said "5 root Takes and 1 fork"; and the landing printed 28
 * Takes where `/feed` printed 26. Every one of those pages had picked a set
 * silently, and each was defensible on its own.
 *
 * So the definitions live here, in prose and in SQL, and the surfaces read them
 * instead of counting whatever they happened to fetch.
 *
 * ## Stored instruments
 *
 * `stored` is every row in `tokens`. That is the figure a reader is not asked to
 * interpret.
 *
 * `devnet` is a stored token whose network is a devnet. Exactly one exists today:
 * `TEST` on `solana-devnet`, which is there so the swap widget has a pool to quote
 * against. It has a symbol, a price and a pool, so it is a stored token; it is not
 * a market instrument, because no reader is being told to watch it as a market.
 * **Rule:** a reader-facing count of market instruments excludes it, and any page
 * that excludes it says so ("plus 1 devnet test token") rather than letting the
 * stored total and the printed total differ with no explanation.
 *
 * `market` = `stored - devnet`, and `equities + crypto` = `market` exactly. Asset
 * class is a property of the token row, not of its latest read, so a token whose
 * read is unusable is still an equity or a crypto token and the split still adds
 * up to the number it is introduced by. That was the arithmetic defect the hero
 * sentence carried.
 *
 * `unreadable` is how many market instruments have a stored read that cannot be
 * used (no price, or no retrieval time). It is a separate figure, never a third
 * bucket in the split.
 *
 * ## Takes, forks and revisions
 *
 * A Take is a row in `takes`, and the rows split three ways, disjointly:
 *
 *   root      `parent_take_id IS NULL AND version_of_take_id IS NULL`
 *   fork      `parent_take_id IS NOT NULL AND version_of_take_id IS NULL`
 *   revision  `version_of_take_id IS NOT NULL`
 *
 * A fork is a new argument with its own author. A revision is the same argument
 * restated, so it is linked to the version it replaces rather than to a parent.
 * A revision that also carries a parent is counted as a revision, once.
 *
 * `onRecord` = roots + forks + revisions: every Take row, which is the
 * denominator of every Take figure on the site. `open` is `status = 'open'` within
 * that same set, so "23 open of 28 on record" is one set and one subtraction.
 *
 * A **reply** is a challenge answer (`take_challenges.response_body`), stored
 * under the Take it objects to. It is not a Take and never enters a Take count;
 * it is counted here so a surface that mentions objections can name answers
 * without borrowing a Take figure.
 *
 * ## Reading them
 *
 * Every function below that touches SQL is its own query over the whole table.
 * Nothing here takes an array a page already sliced for display, and no surface
 * should compute its own version of these numbers.
 */

/* ------------------------------------------------------------ instrument rows */

export interface InstrumentRow {
  network: string;
  /** `tokenized_equity` or `crypto`, from the token row. */
  assetClass: string;
  /** The latest stored read's price, or null when no read is stored. */
  currentPrice: unknown;
  /** The latest stored read's retrieval time, or null. */
  retrievedAt: string | null;
  /** True when a pool read is stored for the token. */
  hasPoolRead: boolean;
}

export interface InstrumentCounts {
  /** Every `tokens` row. */
  stored: number;
  /** Stored tokens on a devnet network, excluded from every market figure. */
  devnet: number;
  /** `stored - devnet`: the market instruments a reader is being told about. */
  market: number;
  equities: number;
  crypto: number;
  /** Market instruments whose latest stored read cannot be used. */
  unreadable: number;
  /** Market instruments with a usable market read. */
  withRead: number;
  /** Market instruments with a stored pool read. */
  withPoolRead: number;
}

/**
 * A devnet token is the swap widget's test pool, not a market instrument.
 *
 * The test is the network string rather than `is_demo`, because `is_demo` also
 * marks seeded fixtures on a mainnet, and those are market instruments a reader is
 * meant to see.
 */
export function isDevnetTestToken(token: { network: string }): boolean {
  return token.network.toLowerCase().includes("devnet");
}

/**
 * The SQL half of `isDevnetTestToken`, so a query cannot disagree with the rule.
 *
 * Written as a predicate over an alias `k` (the token row). The landing page and
 * the token index both list stored tokens, and both have to leave this one out for
 * the printed count and the printed list to be the same set.
 */
export const MARKET_INSTRUMENT_SQL = "LOWER(k.network) NOT LIKE '%devnet%'";

/** A read is usable when it carries a finite price and the clock it was read at. */
export function hasUsableRead(row: Pick<InstrumentRow, "currentPrice" | "retrievedAt">): boolean {
  return (
    typeof row.currentPrice === "number" &&
    Number.isFinite(row.currentPrice) &&
    typeof row.retrievedAt === "string" &&
    row.retrievedAt.length > 0
  );
}

export function countInstruments(rows: InstrumentRow[]): InstrumentCounts {
  const market = rows.filter((row) => !isDevnetTestToken(row));
  const equities = market.filter((row) => row.assetClass === "tokenized_equity").length;
  const readable = market.filter(hasUsableRead).length;
  return {
    stored: rows.length,
    devnet: rows.length - market.length,
    market: market.length,
    equities,
    crypto: market.length - equities,
    unreadable: market.length - readable,
    withRead: readable,
    withPoolRead: market.filter((row) => row.hasPoolRead).length,
  };
}

/* ---------------------------------------------------------------- take counts */

export interface TakeCounts {
  roots: number;
  forks: number;
  revisions: number;
  /** Every Take row: roots + forks + revisions. */
  onRecord: number;
  /** Takes with `status = 'open'` across all three kinds. */
  open: number;
  openRoots: number;
  resolved: number;
  withdrawn: number;
  superseded: number;
  /** Objections attached to these Takes. */
  challenges: number;
  /** Objections that carry the author's answer. */
  replies: number;
}

export const EMPTY_TAKE_COUNTS: TakeCounts = {
  roots: 0,
  forks: 0,
  revisions: 0,
  onRecord: 0,
  open: 0,
  openRoots: 0,
  resolved: 0,
  withdrawn: 0,
  superseded: 0,
  challenges: 0,
  replies: 0,
};

export type TakeKind = "root" | "fork" | "revision";

/** Which of the three kinds a Take row is. One row, one kind, never two. */
export function takeKindOf(row: {
  parent_take_id: string | null;
  version_of_take_id: string | null;
}): TakeKind {
  if (row.version_of_take_id) return "revision";
  return row.parent_take_id ? "fork" : "root";
}

/* -------------------------------------------------------------- the page set */

/** What one surface needs about the shape of the record. */
export interface RecordCounts {
  instruments: InstrumentCounts;
  takes: TakeCounts;
}

/* --------------------------------------------------------------------- copy */

function plural(n: number, one: string, many = `${one}s`): string {
  return n === 1 ? one : many;
}

/**
 * "7 market instruments are stored: 6 tokenized equities and 1 crypto token
 * (plus 1 devnet test token that exists so the swap widget has a pool)."
 *
 * One clause set, and every part of it is one of the counts above. The devnet
 * clause sits in parentheses because it is a disclosure that the total is
 * deliberate, and a reader who skips it still has a sentence that adds up.
 */
export function instrumentSentence(c: InstrumentCounts | null): string {
  if (!c) return "The stored instrument count could not be read";
  const kinds: string[] = [];
  if (c.equities > 0) kinds.push(`${c.equities} tokenized ${plural(c.equities, "equity", "equities")}`);
  if (c.crypto > 0) kinds.push(`${c.crypto} crypto ${plural(c.crypto, "token")}`);
  const base =
    c.market === 0
      ? "No market instrument is stored"
      : `${c.market} market ${plural(c.market, "instrument")} ${c.market === 1 ? "is" : "are"} stored: ${kinds.join(" and ")}`;
  const devnet =
    c.devnet === 0
      ? ""
      : ` (plus ${c.devnet} devnet test ${plural(c.devnet, "token")} that ${c.devnet === 1 ? "exists" : "exist"} so the swap widget has a pool)`;
  const unreadable =
    c.unreadable === 0
      ? ""
      : `; ${c.unreadable} of them ${c.unreadable === 1 ? "has" : "have"} no readable market read`;
  return `${base}${devnet}${unreadable}`;
}

/** Anything that carries the two figures a ratio needs. */
export type TakeRatioInput = Pick<TakeCounts, "open" | "onRecord">;

/** "23 open of 28 on record": the phrase every surface prints, numerator first. */
export function takeRatio(c: TakeRatioInput | null): string {
  if (!c) return "The Take count could not be read";
  return `${c.open} open of ${c.onRecord} on record`;
}

/** The same figure inside a sentence: "23 of 28 Takes are open". */
export function takeSentence(c: TakeRatioInput | null): string {
  if (!c) return "The Take count could not be read";
  if (c.onRecord === 0) return "No Take is on record";
  return `${c.open} of ${c.onRecord} ${c.onRecord === 1 ? "Take is" : "Takes are"} open`;
}

/** "27 root Takes, 1 fork and 1 revision": the split, when a page has room. */
export function takeBreakdown(c: Pick<TakeCounts, "roots" | "forks" | "revisions"> | null): string {
  if (!c) return "its split could not be read";
  const parts = [`${c.roots} ${plural(c.roots, "root Take")}`];
  if (c.forks > 0) parts.push(`${c.forks} ${plural(c.forks, "fork")}`);
  if (c.revisions > 0) parts.push(`${c.revisions} ${plural(c.revisions, "revision")}`);
  if (parts.length === 1) return parts[0];
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** "1 devnet test token", or null when none is stored. */
export function devnetNote(c: InstrumentCounts | null): string | null {
  if (!c || c.devnet === 0) return null;
  const noun = plural(c.devnet, "devnet test token");
  return `${c.devnet} ${noun} ${c.devnet === 1 ? "is" : "are"} stored so the swap widget has a pool. It is not counted as a market instrument.`;
}

/* ------------------------------------------------------------------ queries */

/** The shape `pg` and the test harnesses both answer with. */
export interface CountQueryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

const defaultDb: CountQueryable = {
  query: async (sql, params) => ({ rows: await query<Record<string, unknown>>(sql, params) }),
};

const iso = (v: unknown): string | null =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v);

interface InstrumentReadRow {
  network: string;
  asset_class: string | null;
  payload_json: unknown;
  retrieved_at: string | Date | null;
  has_pool_read: boolean | null;
}

/**
 * Every stored token with its latest market read and whether it has a pool read.
 *
 * The ordering matches `latestSnapshotForToken` and `lib/landing.ts`: one capture
 * writes a live quote and a run of daily closes under a single `retrieved_at`, so
 * `observed_at` breaks the tie or a three month old close answers as today's price.
 */
export async function readInstrumentCounts(db: CountQueryable = defaultDb): Promise<InstrumentCounts> {
  const { rows } = await db.query(
    `SELECT k.network, k.asset_class, s.payload_json, s.retrieved_at,
            (p.token_id IS NOT NULL) AS has_pool_read
       FROM tokens k
       LEFT JOIN LATERAL (
         SELECT payload_json, retrieved_at, observed_at
           FROM market_snapshots
          WHERE token_id = k.id
          ORDER BY retrieved_at DESC, observed_at DESC NULLS LAST
          LIMIT 1
       ) s ON true
       LEFT JOIN LATERAL (
         SELECT token_id FROM pool_snapshots WHERE token_id = k.id LIMIT 1
       ) p ON true`,
  );
  return countInstruments(
    (rows as unknown as InstrumentReadRow[]).map((row) => {
      const payload = parseJsonColumn<MarketSnapshotPayload>(row.payload_json);
      return {
        network: row.network,
        assetClass: row.asset_class === "tokenized_equity" ? "tokenized_equity" : "crypto",
        currentPrice: payload?.current_price ?? null,
        retrievedAt: iso(row.retrieved_at),
        hasPoolRead: Boolean(row.has_pool_read),
      };
    }),
  );
}

/**
 * The Take figures for the whole record, or for one token when `tokenId` is given.
 *
 * Two statements, both over the whole `takes` table scoped by the same predicate:
 * the row counts by kind and status, and the objection counts. Neither reads a
 * page of rows.
 */
export async function readTakeCounts(
  db: CountQueryable = defaultDb,
  tokenId: string | null = null,
): Promise<TakeCounts> {
  const scope = tokenId === null ? "" : "WHERE token_id = $1";
  const join = tokenId === null ? "" : "JOIN takes t ON t.id = c.take_id WHERE t.token_id = $1";
  const params = tokenId === null ? [] : [tokenId];

  const [counts, objections] = await Promise.all([
    db.query(
      // COUNT(...) FILTER (WHERE ...) is the clearer form, but the pure half of
      // these suites runs on pg-mem, which accepts the clause and returns the
      // unfiltered count for it. A count that is silently the table total is
      // worse than a verbose query, so the predicates are summed explicitly.
      `SELECT COALESCE(SUM(CASE WHEN parent_take_id IS NULL AND version_of_take_id IS NULL THEN 1 ELSE 0 END), 0) AS roots,
              COALESCE(SUM(CASE WHEN parent_take_id IS NOT NULL AND version_of_take_id IS NULL THEN 1 ELSE 0 END), 0) AS forks,
              COALESCE(SUM(CASE WHEN version_of_take_id IS NOT NULL THEN 1 ELSE 0 END), 0) AS revisions,
              COUNT(*) AS on_record,
              COALESCE(SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END), 0) AS open,
              COALESCE(SUM(CASE WHEN status = 'open' AND parent_take_id IS NULL AND version_of_take_id IS NULL THEN 1 ELSE 0 END), 0) AS open_roots,
              COALESCE(SUM(CASE WHEN status = 'resolved' THEN 1 ELSE 0 END), 0) AS resolved,
              COALESCE(SUM(CASE WHEN status = 'withdrawn' THEN 1 ELSE 0 END), 0) AS withdrawn,
              COALESCE(SUM(CASE WHEN status = 'superseded' THEN 1 ELSE 0 END), 0) AS superseded
         FROM takes ${scope}`,
      params,
    ),
    db.query(
      `SELECT COUNT(*) AS challenges,
              COALESCE(SUM(CASE WHEN c.response_body IS NOT NULL THEN 1 ELSE 0 END), 0) AS replies
         FROM take_challenges c ${join}`,
      params,
    ),
  ]);

  const r = (counts.rows[0] ?? {}) as Record<string, unknown>;
  const o = (objections.rows[0] ?? {}) as Record<string, unknown>;
  const n = (v: unknown): number => {
    const parsed = Number(v ?? 0);
    return Number.isFinite(parsed) ? Math.trunc(parsed) : 0;
  };
  return {
    roots: n(r.roots),
    forks: n(r.forks),
    revisions: n(r.revisions),
    onRecord: n(r.on_record),
    open: n(r.open),
    openRoots: n(r.open_roots),
    resolved: n(r.resolved),
    withdrawn: n(r.withdrawn),
    superseded: n(r.superseded),
    challenges: n(o.challenges),
    replies: n(o.replies),
  };
}

/** Both sets, for a page that prints the record's size in more than one figure. */
export async function readRecordCounts(db: CountQueryable = defaultDb): Promise<RecordCounts> {
  const [instruments, takes] = await Promise.all([readInstrumentCounts(db), readTakeCounts(db)]);
  return { instruments, takes };
}

export const EMPTY_INSTRUMENTS: InstrumentCounts = {
  stored: 0,
  devnet: 0,
  market: 0,
  equities: 0,
  crypto: 0,
  unreadable: 0,
  withRead: 0,
  withPoolRead: 0,
};
