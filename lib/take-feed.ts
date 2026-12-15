import { query } from "./db";
import { parseJsonColumn } from "./repo";
import { relativeTime } from "./format";
import type { Stance } from "./types";

/**
 * `/feed`, the reader's front page.
 *
 * One column of claims, newest first. The page exists because the token index
 * asks a reader to already know which token they care about, and the product's
 * most interesting fact (a claim that was made, dated, and scored) was only
 * visible two clicks deep. A row here answers five questions and stops:
 *
 *   1. what was claimed, in the author's own sentence;
 *   2. on which token, at what price when they said it;
 *   3. what came of it, or the date it resolves;
 *   4. who said it, and whether an agent said it;
 *   5. how long ago.
 *
 * Everything else the record holds (evaluation detail, evidence, pools,
 * attestation) is one click away on the Take page. That is a deliberate
 * subtraction, not an omission: the twenty-row scan is the feature.
 *
 * Two rules the model enforces rather than the component:
 *
 *   - **No number that is not the price.** Counts, ranks and pot sizes are not
 *     in the row model at all, so a later edit cannot leak one in.
 *   - **A verdict is a word, never a colour.** Stance is carried by a word too,
 *     and neither is green or red: the only signed figure on the page would be
 *     the price, and it is not signed.
 */

export type TakeFeedFilter = "everything" | "resolving" | "resolved" | "equities" | "crypto";

export const TAKE_FEED_FILTERS: { key: TakeFeedFilter; label: string; note: string }[] = [
  { key: "everything", label: "Everything", note: "every claim, newest first" },
  { key: "resolving", label: "Resolving soon", note: "open claims, soonest date first" },
  { key: "resolved", label: "Resolved", note: "a verdict is on the record" },
  { key: "equities", label: "Equities", note: "tokenized stocks" },
  { key: "crypto", label: "Crypto", note: "the crypto contrast" },
];

/** Rows per page. Twenty is a two minute read at a scan. */
export const TAKE_FEED_PAGE_SIZE = 20;

export const FEED_PATH = "/feed";

/* ------------------------------------------------------------------ query */

export interface TakeFeedQuery {
  filter: TakeFeedFilter;
  /** Opaque position in the list, or null for the first page. */
  cursor: string | null;
}

export interface ParsedTakeFeedQuery extends TakeFeedQuery {
  /** Set when a parameter was present but not usable, said in words. */
  notice: string | null;
}

function one(v: string | string[] | undefined): string {
  return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
}

export function parseTakeFeedQuery(
  params: Record<string, string | string[] | undefined>,
): ParsedTakeFeedQuery {
  const rawFilter = one(params.filter).trim();
  const known = TAKE_FEED_FILTERS.some((f) => f.key === rawFilter);
  const filter: TakeFeedFilter = known ? (rawFilter as TakeFeedFilter) : "everything";
  const notices: string[] = [];

  if (rawFilter.length > 0 && !known) {
    notices.push(
      `"${rawFilter.slice(0, 24)}" is not a filter here, so this is every claim. The filters are: ${TAKE_FEED_FILTERS.map(
        (f) => f.label.toLowerCase(),
      ).join(", ")}.`,
    );
  }

  const rawCursor = one(params.after).trim();
  let cursor: string | null = null;
  if (rawCursor.length > 0) {
    const decoded = decodeFeedCursor(rawCursor);
    if (!decoded) {
      notices.push("That page link had no readable position in it, so this list starts at the newest claim.");
    } else if (decoded.filter !== filter) {
      notices.push(
        "That page link was made for a different filter, so this list starts at the newest claim for this one.",
      );
    } else {
      cursor = rawCursor;
    }
  }

  return { filter, cursor, notice: notices.length > 0 ? notices.join(" ") : null };
}

/** A URL that keeps the filter and moves the cursor. */
export function feedHref(filter: TakeFeedFilter, cursor: string | null): string {
  const parts: string[] = [];
  if (filter !== "everything") parts.push(`filter=${filter}`);
  if (cursor) parts.push(`after=${encodeURIComponent(cursor)}`);
  return parts.length === 0 ? FEED_PATH : `${FEED_PATH}?${parts.join("&")}`;
}

export type FeedOrder = "created" | "horizon";

export interface FeedCursor {
  filter: TakeFeedFilter;
  order: FeedOrder;
  /** The sort key of the last row on the page, as stored. */
  at: string;
  id: string;
}

export function feedOrder(filter: TakeFeedFilter): FeedOrder {
  return filter === "resolving" ? "horizon" : "created";
}

export function encodeFeedCursor(cursor: FeedCursor): string {
  return Buffer.from(
    JSON.stringify({ f: cursor.filter, o: cursor.order, a: cursor.at, i: cursor.id }),
    "utf8",
  ).toString("base64url");
}

export function decodeFeedCursor(raw: string): FeedCursor | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const r = parsed as Record<string, unknown>;
  if (
    typeof r.f !== "string" ||
    (r.o !== "created" && r.o !== "horizon") ||
    typeof r.a !== "string" ||
    typeof r.i !== "string" ||
    r.a.length === 0 ||
    r.i.length === 0 ||
    !TAKE_FEED_FILTERS.some((f) => f.key === r.f)
  ) {
    return null;
  }
  return { filter: r.f as TakeFeedFilter, order: r.o, at: r.a, id: r.i };
}

/* ------------------------------------------------------------------- SQL */

/**
 * The page's own WHERE clause, built once and used by both the list and the
 * counts, so the footer can never describe a different set from the rows above it.
 *
 * `$1` is the filter's own extra parameter when it has one; the list query adds
 * the cursor and limit after it. Parameters are numbered by the caller.
 */
export function feedFilterSql(filter: TakeFeedFilter, firstParam: number): string {
  switch (filter) {
    case "resolving":
      // A claim with a verdict is decided, so it is not still resolving, and a
      // claim with no forecast has no date that can produce one.
      return `AND t.forecast_spec_json IS NOT NULL
        AND t.status = 'open'
        AND t.id NOT IN (SELECT take_id FROM take_evaluations)
        AND t.horizon_at > $${firstParam}`;
    case "resolved":
      // `take_evaluations.take_id` is NOT NULL, so the NOT IN above stays exact.
      return "AND t.id IN (SELECT take_id FROM take_evaluations)";
    case "equities":
      return "AND tok.asset_class = 'tokenized_equity'";
    case "crypto":
      return "AND COALESCE(tok.asset_class, 'crypto') <> 'tokenized_equity'";
    case "everything":
    default:
      return "";
  }
}

/**
 * The row shape the list query returns.
 *
 * The price is read from the Take's own baseline snapshot, and in a second read
 * rather than a correlated subquery: a price from the newest snapshot would be a
 * different claim entirely, and a per-row lookup in the list query makes a page
 * of twenty plan as twenty lookups.
 */
export interface TakeFeedRow {
  id: string;
  title: string;
  stance: string;
  status: string;
  created_at: string;
  horizon_at: string;
  has_forecast: boolean;
  symbol: string;
  token_name: string;
  network: string;
  address: string;
  asset_class: string | null;
  author_name: string | null;
  author_wallet: string | null;
  author_type: string;
  agent_name: string | null;
  /** The snapshot the claim was compiled against; its price is the row's price. */
  baseline_snapshot_id: string | null;
}

export const TAKE_FEED_SELECT = `
  SELECT t.id, t.title, t.stance, t.status, t.created_at, t.horizon_at,
         (t.forecast_spec_json IS NOT NULL) AS has_forecast,
         t.baseline_snapshot_id,
         tok.symbol, tok.name AS token_name, tok.network, tok.address, tok.asset_class,
         acc.display_name AS author_name,
         wi.wallet_address AS author_wallet,
         t.author_type,
         COALESCE(agt.name, agid.name) AS agent_name
  FROM takes t
  JOIN tokens tok ON tok.id = t.token_id
  LEFT JOIN accounts acc ON acc.id = t.author_id AND t.author_type = 'human'
  LEFT JOIN wallet_identities wi ON wi.account_id = t.author_id AND t.author_type = 'human'
  LEFT JOIN agents agt ON agt.id = t.author_id AND t.author_type = 'agent'
  LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
`;

export interface TakeFeedQueryable {
  (sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
}

export interface TakeFeedPage {
  rows: TakeFeedRowView[];
  filter: TakeFeedFilter;
  /** Null when this is the last page: there is nothing after it. */
  nextCursor: string | null;
  facts: TakeFeedFacts;
  /** True when the filter matched nothing but the record is not empty. */
  filterEmpty: boolean;
}

export interface TakeFeedFacts {
  /** Root Takes on the record, whatever the filter selects. */
  onRecord: number;
  /** How many the current filter selects. */
  matching: number;
  /** How many Takes anywhere on the record carry a verdict. */
  withVerdict: number;
}

export async function queryTakeFeedPage(
  db: TakeFeedQueryable,
  input: { filter: TakeFeedFilter; cursor: string | null; nowMs: number },
): Promise<TakeFeedPage> {
  const order = feedOrder(input.filter);
  const params: unknown[] = [];
  const push = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };

  let where = "WHERE t.parent_take_id IS NULL";
  if (input.filter === "resolving") {
    where += ` ${feedFilterSql(input.filter, params.length + 1)}`;
    push(new Date(input.nowMs).toISOString());
  } else {
    where += ` ${feedFilterSql(input.filter, params.length + 1)}`;
  }

  const decoded = input.cursor ? decodeFeedCursor(input.cursor) : null;
  if (decoded && decoded.filter === input.filter && decoded.order === order) {
    if (order === "horizon") {
      const at = push(decoded.at);
      const id = push(decoded.id);
      where += ` AND (t.horizon_at > ${at} OR (t.horizon_at = ${at} AND t.id > ${id}))`;
    } else {
      const at = push(decoded.at);
      const id = push(decoded.id);
      where += ` AND (t.created_at < ${at} OR (t.created_at = ${at} AND t.id < ${id}))`;
    }
  }

  const orderBy =
    order === "horizon" ? "ORDER BY t.horizon_at ASC, t.id ASC" : "ORDER BY t.created_at DESC, t.id DESC";
  const limit = push(TAKE_FEED_PAGE_SIZE + 1);

  const raw = (await db(`${TAKE_FEED_SELECT} ${where} ${orderBy} LIMIT ${limit}`, params)) as unknown as
    TakeFeedRow[];
  const pageRows = raw.slice(0, TAKE_FEED_PAGE_SIZE);
  // One extra row was asked for, which is how the page knows whether a next one
  // exists without a count it would also have to trust.
  const hasMore = raw.length > TAKE_FEED_PAGE_SIZE;
  const verdicts = await hydrateVerdicts(
    db,
    pageRows.map((r) => String(r.id)),
  );
  const prices = await hydrateBaselinePrices(
    db,
    pageRows.map((r) => (r.baseline_snapshot_id ? String(r.baseline_snapshot_id) : "")),
  );
  const rows = pageRows.map((r) =>
    toRow(
      r,
      verdicts.get(String(r.id)) ?? null,
      r.baseline_snapshot_id ? (prices.get(String(r.baseline_snapshot_id)) ?? null) : null,
      input.nowMs,
    ),
  );

  const last = rows[rows.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeFeedCursor({
          filter: input.filter,
          order,
          at: order === "horizon" ? last.horizonAt : last.publishedAt,
          id: last.id,
        })
      : null;

  return {
    rows,
    filter: input.filter,
    nextCursor,
    facts: await queryTakeFeedFacts(db, input.filter, input.nowMs),
    filterEmpty: rows.length === 0,
  };
}

/**
 * The three counts under the feed, each its own query.
 *
 * They are read here rather than derived from the page, because the page is an
 * array already sliced for display: the landing page once printed "7 Takes on
 * record" over twelve stored rows, and that 7 was the feed cap. A figure a page
 * prints about the record comes from the record.
 */
export async function queryTakeFeedFacts(
  db: TakeFeedQueryable,
  filter: TakeFeedFilter,
  nowMs: number,
): Promise<TakeFeedFacts> {
  const filterParams: unknown[] = filter === "resolving" ? [new Date(nowMs).toISOString()] : [];
  const condition = feedFilterSql(filter, 1);

  const [onRecord] = await db(
    `SELECT COUNT(*)::int AS n FROM takes t WHERE t.parent_take_id IS NULL`,
  );
  const [matching] = await db(
    `SELECT COUNT(*)::int AS n FROM takes t JOIN tokens tok ON tok.id = t.token_id
      WHERE t.parent_take_id IS NULL ${condition}`,
    filterParams,
  );
  const [withVerdict] = await db(
    `SELECT COUNT(DISTINCT e.take_id)::int AS n
       FROM take_evaluations e JOIN takes t ON t.id = e.take_id
      WHERE t.parent_take_id IS NULL`,
  );

  return {
    onRecord: Number(onRecord?.n ?? 0),
    matching: Number(matching?.n ?? 0),
    withVerdict: Number(withVerdict?.n ?? 0),
  };
}

/**
 * The value a verdict sort key holds for a cursor.
 *
 * `created_at` and `horizon_at` arrive as `Date` from the driver and as a string
 * from a JSON body, so the cursor always carries the ISO form it was ordered by.
 */
function isoOf(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  const s = String(v ?? "");
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : s;
}

/* --------------------------------------------------------------- the row */

export type VerdictKind =
  | "met"
  | "not_met"
  | "inconclusive"
  | "not_evaluable"
  | "open"
  | "overdue"
  | "withdrawn"
  | "superseded";

export interface TakeFeedVerdict {
  kind: VerdictKind;
  /** The word on the chip: "Met", "Resolves", "Not evaluable". */
  word: string;
  /** What else the chip says: "3d ago" for a verdict, a date for an open claim. */
  detail: string | null;
  /**
   * Whether this is a settled outcome. Used only to weight the chip, never to
   * colour it: endorsement and a signed figure are the only things a reader
   * should be able to mistake for a measurement, and a verdict is neither.
   */
  settled: boolean;
}

export interface TakeFeedRowView {
  id: string;
  href: string;
  /** The claim, in the author's words, from the Take's own title. */
  claim: string;
  symbol: string;
  tokenName: string;
  stance: Stance;
  stanceWord: string;
  /** The price the author saw when they published, or null with a reason. */
  priceUsd: number | null;
  priceLabel: string | null;
  priceAbsent: string | null;
  priceAt: string | null;
  author: string;
  authorType: "human" | "agent";
  /** True when an agent wrote it, which the row marks rather than says. */
  byAgent: boolean;
  publishedAt: string;
  publishedAgo: string;
  horizonAt: string;
  verdict: TakeFeedVerdict;
}

const STANCE_WORDS: Record<Stance, string> = {
  bullish: "Bullish",
  bearish: "Bearish",
  neutral: "Neutral",
};

const VERDICT_WORDS: Record<string, string> = {
  met: "Met",
  not_met: "Not met",
  inconclusive: "Inconclusive",
  not_evaluable: "Not evaluable",
};

/** "1 Jan 2027", in UTC, which is the clock every other date here is read on. */
export function feedDayLabel(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "no date";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(t));
}

/**
 * A price at a readable precision.
 *
 * A four-decimal floor matters for the crypto contrast, where the whole claim
 * can live between $0.18 and $0.20; two decimals would round both to the same
 * number and make a correct row unreadable.
 */
export function feedPriceLabel(v: number): string {
  const abs = Math.abs(v);
  if (abs === 0) return "$0.00";
  if (abs >= 1000) return `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  if (abs >= 1) return `$${v.toFixed(2)}`;
  const raw = (abs >= 0.01 ? v.toFixed(4) : v.toPrecision(4))
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");
  const [whole, frac = ""] = raw.split(".");
  return frac.length >= 2 ? `$${raw}` : `$${whole}.${frac.padEnd(2, "0")}`;
}

function stanceOf(raw: string): Stance {
  return raw === "bearish" || raw === "neutral" ? raw : "bullish";
}

export interface TakeFeedVerdictInput {
  status: string;
  hasForecast: boolean;
  horizonAt: string;
  verdict: string | null;
  evaluatedAt: string | null;
  nowMs: number;
}

export function takeFeedVerdict(input: TakeFeedVerdictInput): TakeFeedVerdict {
  if (input.status === "withdrawn") {
    return { kind: "withdrawn", word: "Withdrawn", detail: null, settled: false };
  }
  if (input.status === "superseded") {
    return {
      kind: "superseded",
      word: "Superseded",
      detail: "a later version stands",
      settled: false,
    };
  }

  if (input.verdict) {
    const word = VERDICT_WORDS[input.verdict] ?? "Unreadable verdict";
    const ago = input.evaluatedAt ? relativeTime(input.evaluatedAt, input.nowMs) : null;
    const settled = input.verdict === "met" || input.verdict === "not_met";
    // "resolved 3 days ago, not met" is the most interesting line on the page, so
    // the age says what it is the age of. Without the word it is indistinguishable
    // from the publish time printed on the same row.
    const detail =
      input.verdict === "not_evaluable"
        ? ago === null
          ? "nothing to score"
          : `nothing to score, ${ago}`
        : ago === null
          ? null
          : `resolved ${ago}`;
    return {
      kind: (input.verdict as VerdictKind) ?? "not_evaluable",
      word,
      detail,
      settled,
    };
  }

  if (!input.hasForecast) {
    return { kind: "not_evaluable", word: "Not evaluable", detail: "no forecast declared", settled: false };
  }

  const resolutionAt = Date.parse(input.horizonAt);
  if (Number.isFinite(resolutionAt) && resolutionAt <= input.nowMs) {
    return { kind: "overdue", word: "Due", detail: "not scored yet", settled: false };
  }

  return { kind: "open", word: "Resolves", detail: feedDayLabel(input.horizonAt), settled: false };
}

/**
 * A wallet address as a name of last resort.
 *
 * A writer with no display name is still an author, and printing an empty string
 * in the author slot would read as a redaction. Four characters either end is
 * enough to recognise a wallet you know and not enough to be a surprise.
 */
export function shortWallet(address: string | null | undefined): string | null {
  const a = (address ?? "").trim();
  if (a.length === 0) return null;
  if (a.length <= 12) return a;
  return `${a.slice(0, 4)}…${a.slice(-4)}`;
}

export interface StoredVerdict {
  result: string;
  evaluated_at: string;
}

/**
 * A stored row plus the two facts that live in another table.
 *
 * The verdict is passed in rather than joined in SQL for one reason: the latest
 * evaluation per Take is a per-row lookup that a scalar subquery does badly on a
 * page of twenty, and doing it in two reads keeps the list query to one plan.
 */
export function toRow(
  r: TakeFeedRow,
  verdict: StoredVerdict | null,
  price: StoredPrice | null,
  nowMs: number,
): TakeFeedRowView {
  const priceUsd = price?.priceUsd ?? null;
  const stance = stanceOf(String(r.stance));
  const byAgent = String(r.author_type) === "agent";
  const author =
    (r.author_name ?? "").trim() ||
    (r.agent_name ?? "").trim() ||
    shortWallet(r.author_wallet) ||
    (byAgent ? "an unlabelled agent" : "an unnamed wallet");
  const publishedAt = isoOf(r.created_at);
  const horizonAt = isoOf(r.horizon_at);

  return {
    id: String(r.id),
    href: `/take/${String(r.id)}`,
    claim: String(r.title),
    symbol: String(r.symbol),
    tokenName: String(r.token_name),
    stance,
    stanceWord: STANCE_WORDS[stance],
    priceUsd,
    priceLabel: priceUsd === null ? null : feedPriceLabel(priceUsd),
    priceAbsent: priceUsd === null ? "no price was stored when this was published" : null,
    priceAt: price?.retrievedAt ?? null,
    author,
    authorType: byAgent ? "agent" : "human",
    byAgent,
    publishedAt,
    publishedAgo: relativeTime(publishedAt, nowMs),
    horizonAt,
    verdict: takeFeedVerdict({
      status: String(r.status),
      hasForecast: Boolean(r.has_forecast),
      horizonAt,
      verdict: verdict?.result ?? null,
      evaluatedAt: verdict ? isoOf(verdict.evaluated_at) : null,
      nowMs,
    }),
  };
}

/** The stored read a claim was compiled against. */
export interface StoredPrice {
  priceUsd: number | null;
  retrievedAt: string | null;
  provider: string | null;
}

/**
 * The baseline snapshot behind each row's price.
 *
 * One read for the page, keyed by snapshot id, so the row's price is the one the
 * author saw rather than the newest one on the token: those are different claims
 * and only the first is on the record.
 */
export async function hydrateBaselinePrices(
  db: TakeFeedQueryable,
  snapshotIds: string[],
): Promise<Map<string, StoredPrice>> {
  const out = new Map<string, StoredPrice>();
  const ids = [...new Set(snapshotIds.filter((id) => id.length > 0))];
  if (ids.length === 0) return out;
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await db(
    `SELECT id, provider, retrieved_at, payload_json FROM market_snapshots WHERE id IN (${placeholders})`,
    ids,
  );
  for (const r of rows) {
    const payload = parseJsonColumn<{ current_price?: unknown }>(r.payload_json);
    const raw = payload?.current_price;
    out.set(String(r.id), {
      priceUsd: typeof raw === "number" && Number.isFinite(raw) ? raw : null,
      retrievedAt: r.retrieved_at ? isoOf(r.retrieved_at) : null,
      provider: r.provider ? String(r.provider) : null,
    });
  }
  return out;
}

/** The newest evaluation per Take, for the rows on one page. */
export async function hydrateVerdicts(
  db: TakeFeedQueryable,
  takeIds: string[],
): Promise<Map<string, StoredVerdict>> {
  const out = new Map<string, StoredVerdict>();
  if (takeIds.length === 0) return out;
  const placeholders = takeIds.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await db(
    `SELECT take_id, result, evaluated_at FROM take_evaluations
      WHERE take_id IN (${placeholders})
      ORDER BY evaluated_at ASC`,
    takeIds,
  );
  // Ascending order, so the last write for a Take wins: a corrected verdict
  // replaces the earlier one without either row being deleted.
  for (const r of rows) {
    out.set(String(r.take_id), {
      result: String(r.result),
      evaluated_at: isoOf(r.evaluated_at),
    });
  }
  return out;
}

/* ------------------------------------------------------------- the page */

export type TakeFeedPageResult = TakeFeedPage & { error: string | null };

export async function takeFeedPage(input: {
  filter: TakeFeedFilter;
  cursor: string | null;
  nowMs: number;
}): Promise<TakeFeedPageResult> {
  const db: TakeFeedQueryable = async (sql, params = []) =>
    (await query<Record<string, unknown>>(sql, params)) as Record<string, unknown>[];

  try {
    const page = await queryTakeFeedPage(db, input);
    return { ...page, error: null };
  } catch {
    return {
      rows: [],
      filter: input.filter,
      nextCursor: null,
      facts: { onRecord: 0, matching: 0, withVerdict: 0 },
      filterEmpty: true,
      error: "the read of the record did not complete, so this page cannot say what is on it",
    };
  }
}
