import type { QueryResultRow } from "pg";
import { resolveTakePredicateRead } from "./compile-forecast";
import { query as dbQuery } from "./db";
import { listLinkedEventsForTakes } from "./event-links";
import { formatNewsSourceHealthNotes, type NewsSourceHealthRow } from "./news";
import { getToken, parseJsonColumn, type StoredSnapshot } from "./repo";
import { marketForToken, type Freshness, type MarketView } from "./market";
import { samePopulation } from "./market-population";
import type { MarketSnapshotPayload } from "./coingecko";
import {
  buildChallengeResponse,
  parseChallengeEvidenceRefs,
  type AuthorType,
  type Challenge,
  type ChallengeEvidenceRef,
  type ChallengeResponse,
  type Stance,
  type TakeWithMeta,
  type Token,
  type TokenEvent,
} from "./types";

/**
 * The token feed: market context, sourced events, root Takes, forks, and
 * challenges in one ordered, cursor-paginated stream (PRODUCT §8 layer 2, §10 #1;
 * ARCHITECTURE §4 `/feed`, §5).
 *
 * Four rules shape this payload:
 *   - A snapshot is an observation at a retrieval time, never "now". Each one
 *     carries its provider, endpoint, observation time, retrieval time, and age
 *     so the UI can refuse to present an old number as current.
 *   - Events are only what an integrated source actually reported. There is no
 *     generated commentary here.
 *   - Takes, forks, and challenges are attributed claims by a human or agent —
 *     never "verified" facts. Forks carry `parent_take_id` and challenges carry
 *     `take_id` + author so lineage and objections are followable from the stream.
 *   - Ordering never reads endorsement counts. `latest` is
 *     strictly chronological; `active` orders by recency of real activity (new
 *     Take, new challenge, new fork, new event, or market snapshot).
 *
 * Market rows are day summaries, not ticks (#70). A token polled hourly used to
 * produce one `market_update` per snapshot, so a page of 25 could be 20 price
 * prints and no Takes — the product's actual subject pushed off its own surface,
 * and self-reinforcing because every page view captured another snapshot. The
 * stream now carries at most one `market_update` per UTC day per token, and a
 * page composes at most `MARKET_ROWS_PER_PAGE_MAX` of them, so arguments cannot
 * be crowded out. `market_snapshots` rows are untouched: the coalescing is
 * presentation, and each day entry states the observation window it summarises
 * and the two observations its move spans rather than inventing a move.
 */

export type FeedSort = "latest" | "active";

export type FeedItemKind =
  | "token_event"
  | "market_update"
  | "take"
  | "fork"
  | "challenge";

/** Every kind the stream can emit, in the order an error message lists them. */
export const FEED_ITEM_KINDS = [
  "token_event",
  "market_update",
  "take",
  "fork",
  "challenge",
] as const satisfies readonly FeedItemKind[];

export function isFeedItemKind(value: string): value is FeedItemKind {
  return (FEED_ITEM_KINDS as readonly string[]).includes(value);
}

export const DEFAULT_FEED_LIMIT = 25;
export const MAX_FEED_LIMIT = 100;

/**
 * Market rows are one per UTC day (#70); a page never carries more than this
 * many, whatever its `limit`, so a timeline cannot become a price ticker.
 */
export const MARKET_ROWS_PER_PAGE_MAX = 10;

/** …and never more than this share of a page, so arguments keep the majority. */
export const MARKET_PAGE_SHARE = 0.4;

/** A snapshot older than this is reported as stale rather than current. */
export const STALE_AFTER_SECONDS = 15 * 60;

export interface MarketUpdate {
  snapshotId: string;
  provider: string;
  sourceEndpoint: string;
  retrievedAt: string;
  observedAt: string | null;
  ageSeconds: number;
  stale: boolean;
  priceUsd: number | null;
  change24hPct: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
}

/**
 * One UTC day of market observations, summarised as a single timeline entry
 * (#70). `observations` counts the snapshots inside the day; `first` and `last`
 * are real observations from that day, never interpolated. `changePct` is the
 * close-to-close move against the previous day's last observation and is null
 * when there is no previous-day observation or no price on either side — a
 * single point is never turned into a move, and a missing day is never a zero.
 */
export interface MarketDaySummary {
  /** UTC calendar day this entry summarises, `YYYY-MM-DD`. */
  day: string;
  /** Inclusive start of the summarised window (00:00:00 UTC of `day`). */
  windowStart: string;
  /** Exclusive end of the summarised window (00:00:00 UTC of the next day). */
  windowEnd: string;
  /** Snapshots taken inside the window. Always at least 1. */
  observations: number;
  /** Earliest observation inside the window. */
  first: MarketUpdate;
  /** Latest observation inside the window: the day's close, also `update`. */
  last: MarketUpdate;
  /** The previous UTC day's last observation, the move's basis. Null when that day had none. */
  prior: MarketUpdate | null;
  /** Seconds between `prior` and `last`; null without a `prior`. */
  intervalSeconds: number | null;
  /** Close-to-close percent move across `intervalSeconds`; null when unmeasurable. */
  changePct: number | null;
  /**
   * True when a `prior` close exists but belongs to a different population
   * (a demo fixture beside a provider read). No move is measured across that
   * seam, and the row says so rather than printing a fall that never happened.
   */
  priorSeam?: boolean;
}

export const MARKET_DAY_ID_PREFIX = "market-day:";

/** Stream id for a coalesced day entry, e.g. `market-day:2026-12-14`. */
export function marketDayId(day: string): string {
  return `${MARKET_DAY_ID_PREFIX}${day}`;
}

/** The UTC day a stream id names, or null when it is not a day entry. */
export function parseMarketDayId(id: string): string | null {
  if (!id.startsWith(MARKET_DAY_ID_PREFIX)) return null;
  const day = id.slice(MARKET_DAY_ID_PREFIX.length);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
}

export interface SourcedProvenance {
  kind: "sourced";
  provider: string;
  sourceEndpoint: string | null;
  sourceRef: string | null;
  sourceUrl: string | null;
  observedAt: string | null;
  retrievedAt: string;
  isDemo: boolean;
}

export interface AttributedProvenance {
  kind: "attributed";
  authorType: AuthorType;
  authorId: string;
  authorName: string | null;
  authorWallet: string | null;
  agentName: string | null;
  agentOperatorName: string | null;
  publishedAt: string;
  isDemo: boolean;
}

export type FeedProvenance = SourcedProvenance | AttributedProvenance;

export interface FeedFork extends TakeWithMeta {
  /** Non-null parent Take id so lineage is followable directly from the stream. */
  parent_take_id: string;
  parent_take_title: string | null;
  parent_take_author_name: string | null;
}

export interface FeedChallenge extends Challenge {
  is_demo: boolean;
  take_title: string;
  take_stance: Stance;
  author_name: string | null;
  author_wallet: string | null;
  agent_name: string | null;
  agent_operator_name: string | null;
  evidenceRefs: ChallengeEvidenceRef[];
  response: ChallengeResponse | null;
  /** Epistemic status: a challenge is always attributed, never verified. */
  attribution: "attributed";
}

export type FeedItem =
  | {
      kind: "token_event";
      id: string;
      at: string;
      provenance: SourcedProvenance;
      event: TokenEvent;
    }
  | {
      kind: "market_update";
      id: string;
      at: string;
      provenance: SourcedProvenance;
      /** The UTC-day summary this entry stands for (#70). */
      day: MarketDaySummary;
      /** The day's closing observation, kept for readers of the single row. */
      update: MarketUpdate;
    }
  | {
      kind: "take";
      id: string;
      at: string;
      provenance: AttributedProvenance;
      linkedEventIds: string[];
      take: TakeWithMeta;
    }
  | {
      kind: "fork";
      id: string;
      at: string;
      provenance: AttributedProvenance;
      parent_take_id: string;
      linkedEventIds: string[];
      fork: FeedFork;
    }
  | {
      kind: "challenge";
      id: string;
      at: string;
      provenance: AttributedProvenance;
      take_id: string;
      challenge: FeedChallenge;
    };

export interface FeedCursor {
  v: 1;
  sort: FeedSort;
  at: string;
  id: string;
}

export interface FeedPageMeta {
  limit: number;
  cursor: string | null;
  nextCursor: string | null;
  hasMore: boolean;
  /**
   * Market day entries this page's range held but did not show, because the
   * per-page market bound gives those slots to Takes, forks and challenges
   * (#70). They are disclosed rather than silently dropped; `?kind=market_update`
   * returns the unbroken daily series.
   */
  marketRowsOmitted: number;
}

export interface TokenFeedCounts {
  rootTakes: number;
  events: number;
  /** Market snapshots stored for this token, not the number of day entries. */
  marketUpdates: number;
  /** Distinct UTC days with at least one snapshot: the timeline's market rows. */
  marketDays: number;
  /** Display metadata, explicitly not a truth score. */
  challenges: number;
  forks: number;
  endorsements: number;
}

export interface TokenFeedPayload {
  token: Token;
  sort: FeedSort;
  generatedAt: string;
  market: {
    provider: string;
    retrievedAt: string | null;
    freshness: Freshness;
    error: string | null;
    priceUsd: number | null;
    change24hPct: number | null;
    change7dPct: number | null;
    volume24hUsd: number | null;
    marketCapUsd: number | null;
    observedAt: string | null;
  };
  marketUpdates: MarketUpdate[];
  events: TokenEvent[];
  takes: TakeWithMeta[];
  forks: FeedFork[];
  challenges: FeedChallenge[];
  timeline: FeedItem[];
  page: FeedPageMeta;
  counts: TokenFeedCounts;
  /** How provisional data is labelled in this payload. */
  dataNotes: string[];
}

/* ----------------------------------------------------------- cursor & query */

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const POSITIVE_INT_RE = /^\d+$/;

export function encodeFeedCursor(input: { sort: FeedSort; at: string; id: string }): string {
  const payload: FeedCursor = {
    v: 1,
    sort: input.sort,
    at: input.at,
    id: input.id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export type DecodeCursorResult =
  | { ok: true; cursor: FeedCursor }
  | { ok: false; error: string };

export function decodeFeedCursor(raw: string, expectedSort?: FeedSort): DecodeCursorResult {
  const trimmed = raw.trim();
  if (!trimmed || !BASE64URL_RE.test(trimmed)) {
    return { ok: false, error: "invalid cursor" };
  }

  let parsed: unknown;
  try {
    const json = Buffer.from(trimmed, "base64url").toString("utf8");
    parsed = JSON.parse(json);
  } catch {
    return { ok: false, error: "invalid cursor" };
  }

  if (!parsed || typeof parsed !== "object") {
    return { ok: false, error: "invalid cursor" };
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) return { ok: false, error: "unsupported cursor version" };
  if (obj.sort !== "latest" && obj.sort !== "active") {
    return { ok: false, error: "invalid cursor sort" };
  }
  if (typeof obj.at !== "string" || !obj.at || Number.isNaN(Date.parse(obj.at))) {
    return { ok: false, error: "invalid cursor timestamp" };
  }
  if (typeof obj.id !== "string" || !obj.id) {
    return { ok: false, error: "invalid cursor id" };
  }
  if (expectedSort && obj.sort !== expectedSort) {
    return { ok: false, error: "cursor does not match requested sort" };
  }

  return {
    ok: true,
    cursor: { v: 1, sort: obj.sort, at: obj.at, id: obj.id },
  };
}

export type ParseFeedQueryResult =
  | {
      ok: true;
      sort: FeedSort;
      limit: number;
      cursor: FeedCursor | null;
      rawCursor: string | null;
      /** Present only when the caller asked for specific kinds. */
      kinds?: FeedItemKind[];
    }
  | { ok: false; error: string };

/**
 * Read `kind` in both accepted spellings: repeatable (`?kind=take&kind=fork`)
 * and comma-separated (`?kind=take,fork`). Blank entries (`?kind=`) mean no
 * filter, so a client that always sends the parameter is not punished for it.
 */
function parseFeedKinds(raw: string[]): { ok: true; kinds: FeedItemKind[] } | { ok: false; error: string } {
  const kinds: FeedItemKind[] = [];
  for (const value of raw) {
    for (const part of value.split(",")) {
      const kind = part.trim();
      if (!kind) continue;
      if (!isFeedItemKind(kind)) {
        return {
          ok: false,
          error: `unknown kind "${kind}"; valid kinds: ${FEED_ITEM_KINDS.join(", ")}`,
        };
      }
      if (!kinds.includes(kind)) kinds.push(kind);
    }
  }
  return { ok: true, kinds };
}

export function parseFeedQueryParams(searchParams: URLSearchParams): ParseFeedQueryResult {
  const rawSort = searchParams.get("sort") ?? "latest";
  if (rawSort !== "latest" && rawSort !== "active") {
    return { ok: false, error: "sort must be 'latest' or 'active'" };
  }

  const parsedKinds = parseFeedKinds(searchParams.getAll("kind"));
  if (!parsedKinds.ok) return { ok: false, error: parsedKinds.error };
  const kinds = parsedKinds.kinds.length > 0 ? { kinds: parsedKinds.kinds } : {};

  const rawLimit = searchParams.get("limit");
  let limit = DEFAULT_FEED_LIMIT;
  if (rawLimit !== null && rawLimit !== "") {
    if (!POSITIVE_INT_RE.test(rawLimit)) {
      return {
        ok: false,
        error: `limit must be an integer between 1 and ${MAX_FEED_LIMIT}`,
      };
    }
    const parsedLimit = Number(rawLimit);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_FEED_LIMIT) {
      return {
        ok: false,
        error: `limit must be an integer between 1 and ${MAX_FEED_LIMIT}`,
      };
    }
    limit = parsedLimit;
  }

  const rawCursorParam = searchParams.get("cursor");
  if (rawCursorParam === null || rawCursorParam === "") {
    return { ok: true, sort: rawSort, limit, ...kinds, cursor: null, rawCursor: null };
  }

  const decoded = decodeFeedCursor(rawCursorParam, rawSort);
  if (!decoded.ok) return { ok: false, error: decoded.error };

  return {
    ok: true,
    sort: rawSort,
    limit,
    ...kinds,
    cursor: decoded.cursor,
    rawCursor: rawCursorParam.trim(),
  };
}

/* ------------------------------------------------------ SQL stream queries */

/**
 * Chronological stream (`sort=latest`) over all five feed kinds.
 *
 * Market snapshots collapse to one `market_update` per UTC day (#70): the entry
 * is keyed `market-day:YYYY-MM-DD` and sits at the day's last observation. The
 * snapshots themselves are untouched — this is how the timeline presents them.
 *
 * Notice that `take_endorsements` does not appear anywhere in this query: an
 * endorsement is a count on a Take, never an ordering input.
 */
/**
 * The instant a snapshot belongs to, for day bucketing.
 *
 * A market snapshot has two times: `observed_at`, the instant the number is
 * about, and `retrieved_at`, when the app read it. They coincide for a page view
 * and they do not coincide at all for a captured series — one capture can hold
 * three months of daily closes, all retrieved in the same second. Bucketing on
 * the retrieval would file 90 days of closes under one "day", report that day as
 * having 90 observations, and describe a three-month-old close as today's, so the
 * day a row belongs to is the day it was observed. `retrieved_at` is the fallback
 * only for rows written before `observed_at` was populated.
 */
const MARKET_DAY_EXPR = "COALESCE(s.observed_at, s.retrieved_at)";

/**
 * A hidden item is out of the public stream, not out of the database.
 *
 * Expressed as `NOT IN (subquery)` rather than a correlated `NOT EXISTS` so the
 * fragment works inside a UNION branch on every engine this query runs on. The
 * subquery selects `target_id`, which is NOT NULL by schema, so the NULL trap
 * that makes `NOT IN` return nothing cannot occur here.
 */
const NOT_HIDDEN_TAKE = `t.id NOT IN (SELECT target_id FROM moderation_hides WHERE target_type = 'take' AND released_at IS NULL)`;
const NOT_HIDDEN_FORK = `f.id NOT IN (SELECT target_id FROM moderation_hides WHERE target_type = 'take' AND released_at IS NULL)`;
const NOT_HIDDEN_CHALLENGE = `c.id NOT IN (SELECT target_id FROM moderation_hides WHERE target_type = 'challenge' AND released_at IS NULL)
  AND t.id NOT IN (SELECT target_id FROM moderation_hides WHERE target_type = 'take' AND released_at IS NULL)`;

export const FEED_STREAM_LATEST_SQL = `
  SELECT 'token_event'::text AS kind,
         e.id AS id,
         COALESCE(e.occurred_at, e.published_at, e.retrieved_at) AS at
    FROM token_events e
   WHERE e.token_id = $1

  UNION ALL

  SELECT 'market_update'::text AS kind,
         '${MARKET_DAY_ID_PREFIX}' || to_char(timezone('UTC', ${MARKET_DAY_EXPR}), 'YYYY-MM-DD') AS id,
         MAX(${MARKET_DAY_EXPR}) AS at
    FROM market_snapshots s
   WHERE s.token_id = $1
   GROUP BY to_char(timezone('UTC', ${MARKET_DAY_EXPR}), 'YYYY-MM-DD')

  UNION ALL

  SELECT 'take'::text AS kind,
         t.id AS id,
         t.created_at AS at
    FROM takes t
   WHERE t.token_id = $1 AND t.parent_take_id IS NULL AND ${NOT_HIDDEN_TAKE}

  UNION ALL

  SELECT 'fork'::text AS kind,
         f.id AS id,
         f.created_at AS at
    FROM takes f
   WHERE f.token_id = $1 AND f.parent_take_id IS NOT NULL AND ${NOT_HIDDEN_FORK}

  UNION ALL

  SELECT 'challenge'::text AS kind,
         c.id AS id,
         c.created_at AS at
    FROM take_challenges c
    JOIN takes t ON t.id = c.take_id
   WHERE t.token_id = $1 AND ${NOT_HIDDEN_CHALLENGE}
`;

/**
 * Activity-recency stream (`sort=active`) over all five feed kinds.
 *
 * Takes and forks are ordered by the latest of their own publication, their
 * latest challenge, or their latest fork. `take_endorsements` is not read: a
 * count is not recency. Market snapshots collapse to one row per UTC day exactly
 * as in `sort=latest` (#70).
 */
export const FEED_STREAM_ACTIVE_SQL = `
  SELECT 'token_event'::text AS kind,
         e.id AS id,
         COALESCE(e.occurred_at, e.published_at, e.retrieved_at) AS at
    FROM token_events e
   WHERE e.token_id = $1

  UNION ALL

  SELECT 'market_update'::text AS kind,
         '${MARKET_DAY_ID_PREFIX}' || to_char(timezone('UTC', ${MARKET_DAY_EXPR}), 'YYYY-MM-DD') AS id,
         MAX(${MARKET_DAY_EXPR}) AS at
    FROM market_snapshots s
   WHERE s.token_id = $1
   GROUP BY to_char(timezone('UTC', ${MARKET_DAY_EXPR}), 'YYYY-MM-DD')

  UNION ALL

  SELECT 'take'::text AS kind,
         t.id AS id,
         CASE
           WHEN ch.max_at IS NOT NULL AND ch.max_at >= t.created_at AND (fk.max_at IS NULL OR ch.max_at >= fk.max_at) THEN ch.max_at
           WHEN fk.max_at IS NOT NULL AND fk.max_at >= t.created_at THEN fk.max_at
           ELSE t.created_at
         END AS at
    FROM takes t
    LEFT JOIN (
      SELECT c.take_id, MAX(c.created_at) AS max_at
        FROM take_challenges c
        JOIN takes ct ON ct.id = c.take_id
       WHERE ct.token_id = $1
       GROUP BY c.take_id
    ) ch ON ch.take_id = t.id
    LEFT JOIN (
      SELECT child.parent_take_id, MAX(child.created_at) AS max_at
        FROM takes child
       WHERE child.token_id = $1 AND child.parent_take_id IS NOT NULL
       GROUP BY child.parent_take_id
    ) fk ON fk.parent_take_id = t.id
   WHERE t.token_id = $1 AND t.parent_take_id IS NULL AND ${NOT_HIDDEN_TAKE}

  UNION ALL

  SELECT 'fork'::text AS kind,
         f.id AS id,
         CASE
           WHEN ch.max_at IS NOT NULL AND ch.max_at >= f.created_at AND (fk.max_at IS NULL OR ch.max_at >= fk.max_at) THEN ch.max_at
           WHEN fk.max_at IS NOT NULL AND fk.max_at >= f.created_at THEN fk.max_at
           ELSE f.created_at
         END AS at
    FROM takes f
    LEFT JOIN (
      SELECT c.take_id, MAX(c.created_at) AS max_at
        FROM take_challenges c
        JOIN takes ct ON ct.id = c.take_id
       WHERE ct.token_id = $1
       GROUP BY c.take_id
    ) ch ON ch.take_id = f.id
    LEFT JOIN (
      SELECT child.parent_take_id, MAX(child.created_at) AS max_at
        FROM takes child
       WHERE child.token_id = $1 AND child.parent_take_id IS NOT NULL
       GROUP BY child.parent_take_id
    ) fk ON fk.parent_take_id = f.id
   WHERE f.token_id = $1 AND f.parent_take_id IS NOT NULL AND ${NOT_HIDDEN_FORK}

  UNION ALL

  SELECT 'challenge'::text AS kind,
         c.id AS id,
         c.created_at AS at
    FROM take_challenges c
    JOIN takes t ON t.id = c.take_id
   WHERE t.token_id = $1 AND ${NOT_HIDDEN_CHALLENGE}
`;

/* -------------------------------------------------------- queryable helpers */

export interface FeedQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

const defaultQueryable: FeedQueryable = {
  async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
    return { rows: await dbQuery<T>(sql, params) };
  },
};

export interface FeedStreamEntry {
  kind: FeedItemKind;
  id: string;
  at: string;
}

function toIsoOrNull(v: Date | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  return v;
}

function toIsoRequired(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : v;
}

function formatAuthorName(displayName: string | null, wallet: string | null): string | null {
  if (displayName) return displayName;
  if (!wallet) return null;
  return `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
}

function toMarketUpdate(snapshot: StoredSnapshot, now: number): MarketUpdate {
  const payload = parseJsonColumn<MarketSnapshotPayload>(snapshot.payload_json);
  const retrievedAt = toIsoRequired(snapshot.retrieved_at as unknown as Date | string);
  const observedAt = toIsoOrNull(snapshot.observed_at as unknown as Date | string | null);
  const ageSeconds = Math.max(0, Math.round((now - new Date(retrievedAt).getTime()) / 1000));
  return {
    snapshotId: snapshot.id,
    provider: snapshot.provider,
    sourceEndpoint: snapshot.source_endpoint,
    retrievedAt,
    observedAt,
    ageSeconds,
    stale: ageSeconds > STALE_AFTER_SECONDS,
    priceUsd: payload?.current_price ?? null,
    change24hPct: payload?.price_change_percentage_24h ?? null,
    volume24hUsd: payload?.total_volume ?? null,
    marketCapUsd: payload?.market_cap ?? null,
  };
}

/** Kinds whose rows are arguments: attributed claims, never capped per page. */
const ARGUMENT_KINDS = ["take", "fork", "challenge"] as const satisfies readonly FeedItemKind[];

/** The candidate groups a page is composed from, each fetched on its own budget. */
const FEED_CANDIDATE_GROUPS: readonly (readonly FeedItemKind[])[] = [
  ARGUMENT_KINDS,
  ["token_event"],
  ["market_update"],
];

/** Market rows a page may carry: bounded in absolute terms and by page share (#70). */
export function marketRowsPerPage(limit: number): number {
  return Math.max(1, Math.min(MARKET_ROWS_PER_PAGE_MAX, Math.floor(limit * MARKET_PAGE_SHARE)));
}

/**
 * Fetch one keyset-paginated slice of `(kind, id, at)` entries for a single kind
 * group, `limit + 1` rows deep so the caller knows whether the group continues.
 *
 * `kinds` narrows the stream inside the query, before `LIMIT`, so a filtered
 * page holds rows of the requested kinds rather than whatever survived a slice
 * taken first. Filtering here never changes an item's `at`, the ordering, or the
 * token-level counts.
 */
async function queryStreamGroup(
  db: FeedQueryable,
  args: {
    tokenId: string;
    sort: FeedSort;
    cursor: FeedCursor | null;
    limit: number;
    kinds: readonly FeedItemKind[];
  },
): Promise<{ rows: FeedStreamEntry[]; truncated: boolean }> {
  const inner = args.sort === "active" ? FEED_STREAM_ACTIVE_SQL : FEED_STREAM_LATEST_SQL;
  const fetchLimit = args.limit + 1;

  const kindParams = args.kinds.map((_, i) => `$${i + (args.cursor ? 5 : 3)}`).join(", ");

  const sql = args.cursor
    ? `SELECT kind, id, to_char(timezone('UTC', at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
         FROM (${inner}) AS stream
        WHERE (at < $2::timestamptz OR (at = $2::timestamptz AND id < $3::text))
          AND kind IN (${kindParams})
        ORDER BY at DESC, id DESC
        LIMIT $4`
    : `SELECT kind, id, to_char(timezone('UTC', at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
         FROM (${inner}) AS stream
        WHERE kind IN (${kindParams})
        ORDER BY at DESC, id DESC
        LIMIT $2`;

  const params = args.cursor
    ? [args.tokenId, args.cursor.at, args.cursor.id, fetchLimit, ...args.kinds]
    : [args.tokenId, fetchLimit, ...args.kinds];

  const res = await db.query<FeedStreamEntry>(sql, params);
  const truncated = res.rows.length > args.limit;
  return { rows: truncated ? res.rows.slice(0, args.limit) : res.rows, truncated };
}

function compareFeedEntriesDesc(a: FeedStreamEntry, b: FeedStreamEntry): number {
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return 0;
}

/**
 * Compose one page from per-kind candidate groups (#70).
 *
 * Arguments and events are taken in chronological order without a cap, so a
 * page of arguments can never be all ticks; market rows are dropped once
 * `marketCap` of them have been placed, and a market row is the only thing this
 * function ever drops. Because the walk stops on the last emitted entry, every
 * row it skipped by cap sits above the next cursor and is deliberately retired —
 * exactly the ticks the page exists to summarise away.
 */
export function composeFeedPage(
  groups: ReadonlyArray<{ rows: FeedStreamEntry[]; truncated: boolean }>,
  opts: { limit: number; marketCap: number },
): { entries: FeedStreamEntry[]; hasMore: boolean; marketRowsOmitted: number } {
  const merged = groups.flatMap((g) => g.rows).sort(compareFeedEntriesDesc);
  const entries: FeedStreamEntry[] = [];
  let marketRows = 0;
  let dropped = 0;

  for (const entry of merged) {
    if (entries.length >= opts.limit) break;
    if (entry.kind === "market_update") {
      if (marketRows >= opts.marketCap) {
        dropped += 1;
        continue;
      }
      marketRows += 1;
    }
    entries.push(entry);
  }

  return {
    entries,
    // A dropped row means the stream continues past what this page kept, and a
    // row never examined below the cursor means the same: in both cases the
    // next page has something to fetch.
    hasMore: groups.some((g) => g.truncated) || dropped > 0 || entries.length < merged.length,
    marketRowsOmitted: dropped,
  };
}

/**
 * Fetch one keyset-paginated page of `(kind, id, at)` entries from the unified
 * token stream, composed so market rows stay bounded and arguments keep their
 * place (#70).
 *
 * Each kind group is fetched `limit + 1` rows deep below the cursor, then
 * composed. A client that named `kinds` gets exactly those groups, and a
 * market-only request gets the full page of day entries rather than the cull.
 */
export async function queryFeedStreamPage(
  db: FeedQueryable,
  args: {
    tokenId: string;
    sort: FeedSort;
    cursor: FeedCursor | null;
    limit: number;
    kinds?: readonly FeedItemKind[] | null;
  },
): Promise<{ entries: FeedStreamEntry[]; hasMore: boolean; marketRowsOmitted: number }> {
  const requested = args.kinds && args.kinds.length > 0 ? new Set(args.kinds) : null;
  const groups = FEED_CANDIDATE_GROUPS.map((group) =>
    group.filter((kind) => !requested || requested.has(kind)),
  ).filter((group) => group.length > 0);

  const results = await Promise.all(
    groups.map((kinds) =>
      queryStreamGroup(db, {
        tokenId: args.tokenId,
        sort: args.sort,
        cursor: args.cursor,
        limit: args.limit,
        kinds,
      }),
    ),
  );

  // A request that asks only for market rows asked for ticks; only a mixed page
  // needs the cap that keeps ticks from crowding arguments out.
  const marketCap = requested && requested.size === 1 ? args.limit : marketRowsPerPage(args.limit);

  return composeFeedPage(results, { limit: args.limit, marketCap });
}

export async function queryFeedCounts(
  db: FeedQueryable,
  tokenId: string,
): Promise<TokenFeedCounts> {
  const res = await db.query<{ k: string; n: number }>(
    `SELECT 'root_takes'::text AS k, COUNT(*)::int AS n
       FROM takes WHERE token_id = $1 AND parent_take_id IS NULL
     UNION ALL
     SELECT 'forks'::text AS k, COUNT(*)::int AS n
       FROM takes WHERE token_id = $1 AND parent_take_id IS NOT NULL
     UNION ALL
     SELECT 'challenges'::text AS k, COUNT(*)::int AS n
       FROM take_challenges c JOIN takes t ON t.id = c.take_id WHERE t.token_id = $1
     UNION ALL
     SELECT 'events'::text AS k, COUNT(*)::int AS n
       FROM token_events WHERE token_id = $1
     UNION ALL
     SELECT 'market_updates'::text AS k, COUNT(*)::int AS n
       FROM market_snapshots WHERE token_id = $1
     UNION ALL
     SELECT 'market_days'::text AS k,
            COUNT(DISTINCT to_char(timezone('UTC', COALESCE(observed_at, retrieved_at)), 'YYYY-MM-DD'))::int AS n
       FROM market_snapshots WHERE token_id = $1
     UNION ALL
     SELECT 'endorsements'::text AS k, COUNT(*)::int AS n
       FROM take_endorsements e JOIN takes t ON t.id = e.take_id WHERE t.token_id = $1`,
    [tokenId],
  );

  const byKey = new Map(res.rows.map((r) => [r.k, Number(r.n)]));
  return {
    rootTakes: byKey.get("root_takes") ?? 0,
    forks: byKey.get("forks") ?? 0,
    challenges: byKey.get("challenges") ?? 0,
    events: byKey.get("events") ?? 0,
    marketUpdates: byKey.get("market_updates") ?? 0,
    marketDays: byKey.get("market_days") ?? 0,
    endorsements: byKey.get("endorsements") ?? 0,
  };
}

interface HydratedTakeRow extends Omit<TakeWithMeta, "author_name" | "baseline_price" | "agent_operator_name"> {
  author_display_name: string | null;
  agent_operator_display_name: string | null;
  agent_operator_wallet: string | null;
  baseline_payload_json: unknown;
  parent_take_title: string | null;
  parent_author_type: AuthorType | null;
  parent_author_display_name: string | null;
  parent_author_wallet: string | null;
  parent_agent_name: string | null;
}

interface HydratedChallengeRow extends Omit<Challenge, "is_demo"> {
  is_demo: boolean;
  resp_body: string | null;
  resp_created_at: Date | string | null;
  resp_edited_at: Date | string | null;
  resp_account_id: string | null;
  resp_name: string | null;
  take_title: string;
  take_stance: Stance;
  author_display_name: string | null;
  author_wallet: string | null;
  agent_name: string | null;
  agent_operator_display_name: string | null;
  agent_operator_wallet: string | null;
}

function inPlaceholders(count: number, start = 1): string {
  return Array.from({ length: count }, (_, i) => `$${start + i}`).join(", ");
}

async function hydrateEvents(db: FeedQueryable, ids: string[]): Promise<Map<string, TokenEvent>> {
  if (ids.length === 0) return new Map();
  const ph = inPlaceholders(ids.length);
  const res = await db.query<TokenEvent>(
    `SELECT * FROM token_events WHERE id IN (${ph})`,
    ids,
  );
  return new Map(
    res.rows.map((e) => [
      e.id,
      {
        ...e,
        occurred_at: toIsoOrNull(e.occurred_at as unknown as Date | string | null),
        published_at: toIsoOrNull(e.published_at as unknown as Date | string | null),
        retrieved_at: toIsoRequired(e.retrieved_at as unknown as Date | string),
        is_demo: Boolean(e.is_demo),
      },
    ]),
  );
}

const DAY_MS = 86_400_000;

function utcDayStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

function shiftUtcDay(day: string, delta: number): string {
  return new Date(utcDayStartMs(day) + delta * DAY_MS).toISOString().slice(0, 10);
}

function roundPct(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

interface MarketDayAggregateRow {
  day: string;
  observations: number;
  first_at: Date | string;
  last_at: Date | string;
}

/**
 * Hydrate coalesced `market-day:YYYY-MM-DD` entries into day summaries (#70).
 *
 * One aggregate query counts each day's observations and names its first and
 * last retrieval time; one fetch pulls those boundary snapshots; the previous
 * UTC day's last observation comes from the same range, which is why the range
 * starts a day early. Days with no snapshot never appear — the stream never
 * emits them — and a day whose predecessor has no snapshot reports
 * `changePct: null` rather than a zero or a fabricated multi-day move.
 */
async function hydrateMarketDays(
  db: FeedQueryable,
  tokenId: string,
  ids: string[],
  now: number,
): Promise<Map<string, MarketDaySummary>> {
  const days = [
    ...new Set(ids.map(parseMarketDayId).filter((d): d is string => d !== null)),
  ].sort();
  if (days.length === 0) return new Map();

  const aggregates = await db.query<MarketDayAggregateRow>(
    `SELECT to_char(timezone('UTC', COALESCE(observed_at, retrieved_at)), 'YYYY-MM-DD') AS day,
            COUNT(*)::int AS observations,
            MIN(COALESCE(observed_at, retrieved_at)) AS first_at,
            MAX(COALESCE(observed_at, retrieved_at)) AS last_at
       FROM market_snapshots
      WHERE token_id = $1
        AND COALESCE(observed_at, retrieved_at) >= $2::timestamptz
        AND COALESCE(observed_at, retrieved_at) < $3::timestamptz
      GROUP BY to_char(timezone('UTC', COALESCE(observed_at, retrieved_at)), 'YYYY-MM-DD')`,
    [
      tokenId,
      `${shiftUtcDay(days[0], -1)}T00:00:00.000Z`,
      `${shiftUtcDay(days[days.length - 1], 1)}T00:00:00.000Z`,
    ],
  );
  if (aggregates.rows.length === 0) return new Map();

  const stamps = new Set<string>();
  for (const row of aggregates.rows) {
    stamps.add(toIsoRequired(row.first_at as unknown as Date | string));
    stamps.add(toIsoRequired(row.last_at as unknown as Date | string));
  }
  const stampList = [...stamps];
  const edges = await db.query<StoredSnapshot>(
    `SELECT * FROM market_snapshots
      WHERE token_id = $1 AND COALESCE(observed_at, retrieved_at) IN (${inPlaceholders(stampList.length, 2)})`,
    [tokenId, ...stampList],
  );

  // Snapshots sharing an observation instant are ordered by id, matching the
  // stream's `(at, id)` tie-break so first/last agree with the row the entry sits at.
  const byStamp = new Map<string, StoredSnapshot[]>();
  for (const row of edges.rows) {
    const stamp = toIsoRequired(
      (row.observed_at ?? row.retrieved_at) as unknown as Date | string,
    );
    const list = byStamp.get(stamp) ?? [];
    list.push(row);
    byStamp.set(stamp, list);
  }
  const orderedAt = (stamp: string): StoredSnapshot[] =>
    (byStamp.get(stamp) ?? []).slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const aggregatesByDay = new Map(aggregates.rows.map((row) => [row.day, row]));
  const summaries = new Map<string, MarketDaySummary>();

  for (const day of days) {
    const agg = aggregatesByDay.get(day);
    if (!agg) continue;

    const firstStamp = toIsoRequired(agg.first_at as unknown as Date | string);
    const lastStamp = toIsoRequired(agg.last_at as unknown as Date | string);
    const firstRow = orderedAt(firstStamp)[0];
    const lastRows = orderedAt(lastStamp);
    const lastRow = lastRows[lastRows.length - 1];
    if (!firstRow || !lastRow) continue;

    const priorAgg = aggregatesByDay.get(shiftUtcDay(day, -1));
    const priorStamp = priorAgg
      ? toIsoRequired(priorAgg.last_at as unknown as Date | string)
      : null;
    const priorRows = priorStamp ? orderedAt(priorStamp) : [];
    const priorRow = priorRows.length > 0 ? priorRows[priorRows.length - 1] : undefined;

    const first = toMarketUpdate(firstRow, now);
    const last = toMarketUpdate(lastRow, now);
    const prior = priorRow ? toMarketUpdate(priorRow, now) : null;

    const intervalSeconds = prior
      ? Math.round((Date.parse(last.observedAt ?? last.retrievedAt) - Date.parse(prior.observedAt ?? prior.retrievedAt)) / 1000)
      : null;
    // Two observations of different populations are two records, not a move.
    // A fixture close beside a provider read would otherwise print a crash.
    const priorSeam = prior !== null && !samePopulation(prior, last);
    const changePct =
      prior &&
      !priorSeam &&
      intervalSeconds !== null &&
      intervalSeconds > 0 &&
      prior.priceUsd !== null &&
      prior.priceUsd !== 0 &&
      last.priceUsd !== null
        ? roundPct((last.priceUsd / prior.priceUsd - 1) * 100)
        : null;

    summaries.set(marketDayId(day), {
      day,
      windowStart: `${day}T00:00:00.000Z`,
      windowEnd: `${shiftUtcDay(day, 1)}T00:00:00.000Z`,
      observations: Number(agg.observations),
      first,
      last,
      prior,
      intervalSeconds,
      changePct,
      priorSeam,
    });
  }

  return summaries;
}

async function hydrateTakes(
  db: FeedQueryable,
  ids: string[],
): Promise<Map<string, { take: TakeWithMeta; parentTitle: string | null; parentAuthorName: string | null }>> {
  if (ids.length === 0) return new Map();
  const ph = inPlaceholders(ids.length);
  const res = await db.query<HydratedTakeRow>(
    `SELECT t.*,
            acc.display_name AS author_display_name,
            wi.wallet_address AS author_wallet,
            tok.symbol AS token_symbol,
            tok.name AS token_name,
            tok.address AS token_address,
            tok.network AS token_network,
            tok.coingecko_id AS coingecko_id,
            COALESCE(agt.name, agid.name) AS agent_name,
            opacc.display_name AS agent_operator_display_name,
            opwi.wallet_address AS agent_operator_wallet,
            COALESCE(ec.cnt, 0)::int AS endorsement_count,
            COALESCE(aec.cnt, 0)::int AS agent_endorsement_count,
            COALESCE(cc.cnt, 0)::int AS challenge_count,
            COALESCE(fc.cnt, 0)::int AS fork_count,
            snap.payload_json AS baseline_payload_json,
            snap.retrieved_at AS baseline_retrieved_at,
            CASE
              WHEN cc.max_at IS NOT NULL AND cc.max_at >= t.created_at AND (fc.max_at IS NULL OR cc.max_at >= fc.max_at) THEN cc.max_at
              WHEN fc.max_at IS NOT NULL AND fc.max_at >= t.created_at THEN fc.max_at
              ELSE t.created_at
            END AS last_activity_at,
            pt.title AS parent_take_title,
            pt.author_type AS parent_author_type,
            pacc.display_name AS parent_author_display_name,
            pwi.wallet_address AS parent_author_wallet,
            COALESCE(pagt.name, pagid.name) AS parent_agent_name
       FROM takes t
       JOIN tokens tok ON tok.id = t.token_id
       LEFT JOIN accounts acc ON acc.id = t.author_id AND t.author_type = 'human'
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities
          GROUP BY account_id
       ) wi ON wi.account_id = t.author_id AND t.author_type = 'human'
       LEFT JOIN agents agt ON agt.id = t.author_id AND t.author_type = 'agent'
       -- External agent identities (#50) are the second kind of agent author.
       LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
       LEFT JOIN accounts opacc
              ON opacc.id = COALESCE(t.author_operator_account_id, agt.operator_account_id,
                                     agid.operator_account_id)
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities
          GROUP BY account_id
       ) opwi
              ON opwi.account_id = COALESCE(t.author_operator_account_id, agt.operator_account_id,
                                            agid.operator_account_id)
       LEFT JOIN (
         SELECT take_id, COUNT(*)::int AS cnt
           FROM take_endorsements
          WHERE take_id IN (${ph})
          GROUP BY take_id
       ) ec ON ec.take_id = t.id
       LEFT JOIN (
         SELECT take_id, COUNT(*)::int AS cnt
           FROM take_agent_endorsements
          WHERE take_id IN (${ph})
          GROUP BY take_id
       ) aec ON aec.take_id = t.id
       LEFT JOIN (
         SELECT take_id, COUNT(*)::int AS cnt, MAX(created_at) AS max_at
           FROM take_challenges
          WHERE take_id IN (${ph})
          GROUP BY take_id
       ) cc ON cc.take_id = t.id
       LEFT JOIN (
         SELECT parent_take_id, COUNT(*)::int AS cnt, MAX(created_at) AS max_at
           FROM takes
          WHERE parent_take_id IN (${ph})
          GROUP BY parent_take_id
       ) fc ON fc.parent_take_id = t.id
       LEFT JOIN market_snapshots snap ON snap.id = t.baseline_snapshot_id
       LEFT JOIN takes pt ON pt.id = t.parent_take_id
       LEFT JOIN accounts pacc ON pacc.id = pt.author_id AND pt.author_type = 'human'
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities
          GROUP BY account_id
       ) pwi ON pwi.account_id = pt.author_id AND pt.author_type = 'human'
       LEFT JOIN agents pagt ON pagt.id = pt.author_id AND pt.author_type = 'agent'
       LEFT JOIN agent_identities pagid ON pagid.id = pt.author_id AND pt.author_type = 'agent'
      WHERE t.id IN (${ph})`,
    ids,
  );

  const map = new Map<
    string,
    { take: TakeWithMeta; parentTitle: string | null; parentAuthorName: string | null }
  >();

  for (const row of res.rows) {
    const baseline = parseJsonColumn<MarketSnapshotPayload>(row.baseline_payload_json);
    const take: TakeWithMeta = {
      id: row.id,
      token_id: row.token_id,
      author_type: row.author_type,
      author_id: row.author_id,
      title: row.title,
      body: row.body,
      stance: row.stance,
      horizon_type: row.horizon_type,
      horizon_value: row.horizon_value,
      horizon_at: toIsoRequired(row.horizon_at as unknown as Date | string),
      invalidation_conditions_json: row.invalidation_conditions_json,
      forecast_spec_json: row.forecast_spec_json,
      forecast_compiled_json: row.forecast_compiled_json ?? null,
      ...resolveTakePredicateRead({
        stance: row.stance,
        forecast_spec_json: row.forecast_spec_json,
        forecast_compiled_json: row.forecast_compiled_json,
        horizon_at: toIsoRequired(row.horizon_at as unknown as Date | string),
        created_at: toIsoRequired(row.created_at as unknown as Date | string),
      }),
      baseline_snapshot_id: row.baseline_snapshot_id,
      status: row.status,
      parent_take_id: row.parent_take_id,
      version_of_take_id: row.version_of_take_id,
      is_demo: Boolean(row.is_demo),
      created_at: toIsoRequired(row.created_at as unknown as Date | string),
      author_name:
        row.author_type === "human"
          ? formatAuthorName(row.author_display_name, row.author_wallet)
          : null,
      author_wallet: row.author_type === "human" ? row.author_wallet : null,
      token_symbol: row.token_symbol,
      token_name: row.token_name,
      token_address: row.token_address,
      token_network: row.token_network,
      coingecko_id: row.coingecko_id,
      endorsement_count: Number(row.endorsement_count ?? 0),
      agent_endorsement_count: Number(row.agent_endorsement_count ?? 0),
      challenge_count: Number(row.challenge_count ?? 0),
      fork_count: Number(row.fork_count ?? 0),
      baseline_price: baseline?.current_price ?? null,
      baseline_retrieved_at: toIsoOrNull(
        row.baseline_retrieved_at as unknown as Date | string | null,
      ),
      last_activity_at: toIsoRequired(row.last_activity_at as unknown as Date | string),
      agent_name: row.agent_name ?? null,
      agent_operator_name:
        row.agent_operator_display_name ?? row.agent_operator_wallet ?? null,
    };

    const parentAuthorName =
      row.parent_author_type === "agent"
        ? (row.parent_agent_name ?? null)
        : row.parent_author_type === "human"
          ? formatAuthorName(row.parent_author_display_name, row.parent_author_wallet)
          : null;

    map.set(row.id, {
      take,
      parentTitle: row.parent_take_title ?? null,
      parentAuthorName,
    });
  }

  return map;
}

async function hydrateChallenges(
  db: FeedQueryable,
  ids: string[],
): Promise<Map<string, FeedChallenge>> {
  if (ids.length === 0) return new Map();
  const ph = inPlaceholders(ids.length);
  const res = await db.query<HydratedChallengeRow>(
    `SELECT c.*,
            t.title AS take_title,
            t.stance AS take_stance,
            acc.display_name AS author_display_name,
            wi.wallet_address AS author_wallet,
            COALESCE(agt.name, agid.name) AS agent_name,
            opacc.display_name AS agent_operator_display_name,
            opwi.wallet_address AS agent_operator_wallet,
            cr.body AS resp_body,
            cr.created_at AS resp_created_at,
            cr.edited_at AS resp_edited_at,
            cr.responder_account_id AS resp_account_id,
            COALESCE(racc.display_name, raw.wallet_address) AS resp_name
       FROM take_challenges c
       JOIN takes t ON t.id = c.take_id
       LEFT JOIN challenge_responses cr ON cr.challenge_id = c.id
       LEFT JOIN accounts racc ON racc.id = cr.responder_account_id
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities
          GROUP BY account_id
       ) raw ON raw.account_id = cr.responder_account_id
       LEFT JOIN accounts acc ON acc.id = c.author_id AND c.author_type = 'human'
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities
          GROUP BY account_id
       ) wi ON wi.account_id = c.author_id AND c.author_type = 'human'
       LEFT JOIN agents agt ON agt.id = c.author_id AND c.author_type = 'agent'
       LEFT JOIN agent_identities agid ON agid.id = c.author_id AND c.author_type = 'agent'
       LEFT JOIN accounts opacc
              ON opacc.id = COALESCE(agt.operator_account_id, agid.operator_account_id)
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities
          GROUP BY account_id
       ) opwi
              ON opwi.account_id = COALESCE(agt.operator_account_id, agid.operator_account_id)
      WHERE c.id IN (${ph})`,
    ids,
  );

  return new Map(
    res.rows.map((row) => [
      row.id,
      {
        id: row.id,
        take_id: row.take_id,
        take_title: row.take_title,
        take_stance: row.take_stance,
        author_type: row.author_type,
        author_id: row.author_id,
        author_name:
          row.author_type === "human"
            ? formatAuthorName(row.author_display_name, row.author_wallet)
            : null,
        author_wallet: row.author_type === "human" ? row.author_wallet : null,
        agent_name: row.agent_name ?? null,
        agent_operator_name:
          row.agent_operator_display_name ?? row.agent_operator_wallet ?? null,
        body: row.body,
        evidence_refs_json: row.evidence_refs_json,
        evidenceRefs: parseChallengeEvidenceRefs(row.evidence_refs_json),
        response: buildChallengeResponse(row),
        is_demo: Boolean(row.is_demo),
        created_at: toIsoRequired(row.created_at as unknown as Date | string),
        attribution: "attributed",
      },
    ]),
  );
}

/**
 * Hydrate an ordered page of stream entries into full `FeedItem` objects with
 * every provenance field preserved.
 */
export async function hydrateFeedEntries(
  db: FeedQueryable,
  tokenId: string,
  entries: FeedStreamEntry[],
  now: number,
): Promise<FeedItem[]> {
  const eventIds: string[] = [];
  const marketDayIds: string[] = [];
  const takeIds: string[] = [];
  const challengeIds: string[] = [];

  for (const e of entries) {
    if (e.kind === "token_event") eventIds.push(e.id);
    else if (e.kind === "market_update") marketDayIds.push(e.id);
    else if (e.kind === "take" || e.kind === "fork") takeIds.push(e.id);
    else if (e.kind === "challenge") challengeIds.push(e.id);
  }

  const [eventsById, marketDaysById, takesById, challengesById, linkedEventsByTake] =
    await Promise.all([
      hydrateEvents(db, eventIds),
      hydrateMarketDays(db, tokenId, marketDayIds, now),
      hydrateTakes(db, takeIds),
      hydrateChallenges(db, challengeIds),
      listLinkedEventsForTakes(takeIds, db),
    ]);

  const timeline: FeedItem[] = [];
  for (const entry of entries) {
    if (entry.kind === "token_event") {
      const event = eventsById.get(entry.id);
      if (!event) continue;
      timeline.push({
        kind: "token_event",
        id: event.id,
        at: entry.at,
        provenance: {
          kind: "sourced",
          provider: event.source_provider,
          sourceEndpoint: null,
          sourceRef: event.source_ref,
          sourceUrl: event.source_url,
          observedAt: event.occurred_at ?? event.published_at,
          retrievedAt: event.retrieved_at,
          isDemo: event.is_demo,
        },
        event,
      });
    } else if (entry.kind === "market_update") {
      const day = marketDaysById.get(entry.id);
      if (!day) continue;
      timeline.push({
        kind: "market_update",
        id: entry.id,
        at: entry.at,
        provenance: {
          kind: "sourced",
          provider: day.last.provider,
          sourceEndpoint: day.last.sourceEndpoint,
          sourceRef: entry.id,
          sourceUrl: null,
          observedAt: day.last.observedAt,
          retrievedAt: day.last.retrievedAt,
          isDemo: false,
        },
        day,
        update: day.last,
      });
    } else if (entry.kind === "take") {
      const loaded = takesById.get(entry.id);
      if (!loaded) continue;
      const linkedEvents = linkedEventsByTake.get(loaded.take.id) ?? [];
      const take: TakeWithMeta = { ...loaded.take, linkedEvents };
      timeline.push({
        kind: "take",
        id: take.id,
        at: entry.at,
        provenance: {
          kind: "attributed",
          authorType: take.author_type,
          authorId: take.author_id,
          authorName: take.author_name,
          authorWallet: take.author_wallet,
          agentName: take.agent_name,
          agentOperatorName: take.agent_operator_name,
          publishedAt: take.created_at,
          isDemo: take.is_demo,
        },
        linkedEventIds: linkedEvents.map((l) => l.event.id),
        take,
      });
    } else if (entry.kind === "fork") {
      const loaded = takesById.get(entry.id);
      if (!loaded || !loaded.take.parent_take_id) continue;
      const linkedEvents = linkedEventsByTake.get(loaded.take.id) ?? [];
      const fork: FeedFork = {
        ...loaded.take,
        linkedEvents,
        parent_take_id: loaded.take.parent_take_id,
        parent_take_title: loaded.parentTitle,
        parent_take_author_name: loaded.parentAuthorName,
      };
      timeline.push({
        kind: "fork",
        id: fork.id,
        at: entry.at,
        provenance: {
          kind: "attributed",
          authorType: fork.author_type,
          authorId: fork.author_id,
          authorName: fork.author_name,
          authorWallet: fork.author_wallet,
          agentName: fork.agent_name,
          agentOperatorName: fork.agent_operator_name,
          publishedAt: fork.created_at,
          isDemo: fork.is_demo,
        },
        parent_take_id: fork.parent_take_id,
        linkedEventIds: linkedEvents.map((l) => l.event.id),
        fork,
      });
    } else if (entry.kind === "challenge") {
      const challenge = challengesById.get(entry.id);
      if (!challenge) continue;
      timeline.push({
        kind: "challenge",
        id: challenge.id,
        at: entry.at,
        provenance: {
          kind: "attributed",
          authorType: challenge.author_type,
          authorId: challenge.author_id,
          authorName: challenge.author_name,
          authorWallet: challenge.author_wallet,
          agentName: challenge.agent_name,
          agentOperatorName: challenge.agent_operator_name,
          publishedAt: challenge.created_at,
          isDemo: challenge.is_demo,
        },
        take_id: challenge.take_id,
        challenge,
      });
    }
  }

  return timeline;
}

/* ----------------------------------------------------------- buildTokenFeed */

/**
 * Injectable I/O seam so feed queries and pagination can be tested against an
 * in-process PostgreSQL schema (pg-mem) without a live database or network.
 * Production always uses the defaults.
 */
export interface FeedDeps {
  db: FeedQueryable;
  getToken: (network: string, address: string) => Promise<Token | undefined>;
  marketForToken: (tokenId: string) => Promise<MarketView>;
  now: () => number;
}

export const defaultFeedDeps: FeedDeps = {
  db: defaultQueryable,
  getToken,
  marketForToken,
  now: () => Date.now(),
};

export interface BuildTokenFeedOptions {
  limit?: number;
  cursor?: FeedCursor | null;
  rawCursor?: string | null;
  /** Restrict the timeline to these kinds; absent means every kind. */
  kinds?: readonly FeedItemKind[] | null;
}

export async function buildTokenFeed(
  network: string,
  address: string,
  sort: FeedSort,
  options: BuildTokenFeedOptions = {},
  depsOverride: Partial<FeedDeps> = {},
): Promise<TokenFeedPayload | null> {
  const deps: FeedDeps = { ...defaultFeedDeps, ...depsOverride };
  const token = await deps.getToken(network, address);
  if (!token) return null;

  const limit = Math.min(
    MAX_FEED_LIMIT,
    Math.max(1, Math.floor(options.limit ?? DEFAULT_FEED_LIMIT)),
  );
  const cursor = options.cursor ?? null;
  const kinds = options.kinds && options.kinds.length > 0 ? options.kinds : null;

  // On page 1, resolve market state first so a freshly stored snapshot lands in
  // the stream immediately; on cursor pages, run in parallel because any new
  // snapshot sits strictly ahead of the cursor and cannot shift this page.
  let market: MarketView;
  let streamPage: { entries: FeedStreamEntry[]; hasMore: boolean; marketRowsOmitted: number };
  let counts: TokenFeedCounts;

  if (cursor) {
    [market, streamPage, counts] = await Promise.all([
      deps.marketForToken(token.id),
      queryFeedStreamPage(deps.db, { tokenId: token.id, sort, cursor, limit, kinds }),
      queryFeedCounts(deps.db, token.id),
    ]);
  } else {
    market = await deps.marketForToken(token.id);
    [streamPage, counts] = await Promise.all([
      queryFeedStreamPage(deps.db, { tokenId: token.id, sort, cursor: null, limit, kinds }),
      queryFeedCounts(deps.db, token.id),
    ]);
  }

  const now = deps.now();
  const timeline = await hydrateFeedEntries(deps.db, token.id, streamPage.entries, now);

  const lastEntry = streamPage.entries[streamPage.entries.length - 1];
  const nextCursor =
    streamPage.hasMore && lastEntry
      ? encodeFeedCursor({ sort, at: lastEntry.at, id: lastEntry.id })
      : null;

  const marketUpdates: MarketUpdate[] = [];
  const events: TokenEvent[] = [];
  const takes: TakeWithMeta[] = [];
  const forks: FeedFork[] = [];
  const challenges: FeedChallenge[] = [];

  for (const item of timeline) {
    if (item.kind === "market_update") marketUpdates.push(item.update);
    else if (item.kind === "token_event") events.push(item.event);
    else if (item.kind === "take") takes.push(item.take);
    else if (item.kind === "fork") forks.push(item.fork);
    else if (item.kind === "challenge") challenges.push(item.challenge);
  }

  const dataNotes = [
    "Challenge, fork, and endorsement counts are display metadata, not truth or accuracy scores.",
    "Takes, forks, and challenges are attributed claims, never verified facts.",
    "Market rows summarise one UTC day each; every entry states the window it covers and the two observations its move is measured between.",
    `Market snapshots older than ${Math.round(STALE_AFTER_SECONDS / 60)} minutes are labelled stale and are not presented as current.`,
  ];
  if (timeline.some((item) => item.provenance.isDemo)) {
    dataNotes.push("Rows marked demo are fixtures, not observed events or live user submissions.");
  }
  try {
    const healthRes = await deps.db.query<NewsSourceHealthRow>(
      `SELECT feed_id, provider, feed_url, status, items_fetched, items_matched, error_message, checked_at
         FROM news_source_health
        WHERE status = 'error'
        ORDER BY feed_id ASC`,
    );
    dataNotes.push(...formatNewsSourceHealthNotes(healthRes.rows));
  } catch {
    /* table absent in older schemas; omit without breaking the feed */
  }

  return {
    token,
    sort,
    generatedAt: new Date(now).toISOString(),
    market: {
      provider: "CoinGecko",
      retrievedAt: market.retrievedAt,
      freshness: market.freshness,
      error: market.error,
      priceUsd: market.payload?.current_price ?? null,
      change24hPct: market.payload?.price_change_percentage_24h ?? null,
      change7dPct: market.payload?.price_change_percentage_7d_in_currency ?? null,
      volume24hUsd: market.payload?.total_volume ?? null,
      marketCapUsd: market.payload?.market_cap ?? null,
      observedAt: market.payload?.last_updated ?? null,
    },
    marketUpdates,
    events,
    takes,
    forks,
    challenges,
    timeline,
    page: {
      limit,
      cursor: options.rawCursor ?? (cursor ? encodeFeedCursor(cursor) : null),
      nextCursor,
      hasMore: streamPage.hasMore,
      marketRowsOmitted: streamPage.marketRowsOmitted,
    },
    counts,
    dataNotes,
  };
}
