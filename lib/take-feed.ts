import { query } from "./db";
import { parseJsonColumn } from "./repo";
import { relativeTime } from "./format";
import type { Stance } from "./types";
import { readTakeCounts } from "./counts";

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

/**
 * The rows this feed lists, in one place.
 *
 * A root Take is `parent_take_id IS NULL` **and** `version_of_take_id IS NULL`,
 * which is the definition `lib/counts.ts` counts as `roots`. The list query used
 * to test only the parent, so a revision (a restatement of an earlier Take) was
 * listed here while the stated root total left it out: the page printed two
 * numbers for one set, and the held-back remainder belonged to the larger of the
 * two, so the withheld count could exceed what the page said it had.
 */
export const FEED_SET_SQL = "t.parent_take_id IS NULL AND t.version_of_take_id IS NULL";

/** Rows per page. Twenty is a two minute read at a scan. */
export const TAKE_FEED_PAGE_SIZE = 20;

/**
 * How far past a page the composition reads to find another author's claim.
 *
 * Twelve is not arbitrary: a page of twenty can be kept to the caps from as few
 * as twenty six candidates when four authors are arguing, so the window is the
 * page plus enough room for a burst plus the claims that break it up. A window
 * larger than this costs a wider read on every page to solve a case that the
 * relaxation below already answers honestly.
 */
const FEED_WINDOW_EXTRA = 12;

/**
 * One author may not take over a page.
 *
 * Two rules, both of them stated on the page rather than left to be noticed:
 *
 *   - **no more than two rows in a row** from one author, which is what makes a
 *     page readable as a page rather than as a press release;
 *   - **no more than 30% of a page** from one author, which is six of twenty, so
 *     a run of alternating claims by one author cannot add up to the same wall.
 *
 * The rule is about the page, not the record: a row held back by it is served on
 * a later page, so it changes the order a reader meets the claims in and never
 * whether a claim exists. It applies to a person and to an agent identically,
 * which is the only way it cannot be read as suppressing the agents.
 */
export const FEED_DIVERSITY = {
  maxRun: 2,
  sharePct: 30,
} as const;

/** How many rows one author may occupy on a page of this size. */
export function feedShareCap(pageSize: number = TAKE_FEED_PAGE_SIZE): number {
  return Math.max(1, Math.floor((pageSize * FEED_DIVERSITY.sharePct) / 100));
}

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
  /**
   * Rows this page's caps moved off its top, by id.
   *
   * A row held back is newer than the cursor, so the position alone cannot find
   * it again: without this, holding a claim back would delete it from the list a
   * reader walks rather than move it lower down. They are ids rather than whole
   * rows because the next read re-hydrates them from the record.
   */
  held: string[];
}

export function feedOrder(filter: TakeFeedFilter): FeedOrder {
  return filter === "resolving" ? "horizon" : "created";
}

export function encodeFeedCursor(cursor: FeedCursor): string {
  return Buffer.from(
    JSON.stringify({
      f: cursor.filter,
      o: cursor.order,
      a: cursor.at,
      i: cursor.id,
      h: cursor.held.length > 0 ? cursor.held : undefined,
    }),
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
  // The held list is a URL a stranger can type, so it is bounded before it
  // reaches a query: a page cannot hold more than one window of rows, and an id
  // longer than this is not one of ours.
  const held = Array.isArray(r.h)
    ? r.h
        .filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 64)
        .slice(0, TAKE_FEED_PAGE_SIZE + FEED_WINDOW_EXTRA)
    : [];
  return { filter: r.f as TakeFeedFilter, order: r.o, at: r.a, id: r.i, held };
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
  /** The identity behind the byline, which is what the diversity cap counts. */
  author_id: string;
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
         t.author_id,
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
  /** What the diversity rule did to this page, said in words the page prints. */
  diversity: TakeFeedDiversity;
}

/**
 * What the caps cost this page, counted rather than described.
 *
 * `heldBack` is the number of claims that would have been on this page in strict
 * date order and were moved further down the feed instead. It is disclosed for
 * the same reason the token page discloses its held market days: a reader who is
 * not told that a rule changed the order is being shown a record that is not the
 * record.
 */
export interface TakeFeedDiversity {
  /** Rows the two-in-a-row and 30% caps moved off this page's top. */
  heldBack: number;
  /**
   * The size of the set `heldBack` was counted from, when this page read all of
   * it, so the note can print a count the reader can add up: shown plus withheld
   * equals this figure. Null when the page read only part of the range, because
   * then the withheld count is not the whole remainder and printing a total
   * beside it would be the arithmetic this field exists to stop.
   */
  heldBackOf: number | null;
  /** Who the held rows were by, largest first, so the reason is specific. */
  heldBackBy: { author: string; rows: number }[];
  /** How many distinct authors the page holds, so "one voice" can be said exactly. */
  authors: number;
  /** The rule the page kept, so the number above is checkable. */
  maxRun: number;
  shareCap: number;
  /**
   * True when fewer authors had claims in range than the fraction requires, so
   * the 30% rule was relaxed. The two-in-a-row rule still held unless
   * `runRelaxed` says otherwise.
   */
  shareRelaxed: boolean;
  /** True when the range holds one author, so even two-in-a-row was impossible. */
  runRelaxed: boolean;
}

export interface TakeFeedFacts {
  /**
   * Every Take row: roots, forks and revisions, from `lib/counts.ts`.
   *
   * This feed lists root Takes, so it needs both numbers: the set it lists and
   * the whole record it is a page of. Printing only the first made `/feed` say 26
   * Takes where the landing page said 28, and neither page was wrong about its own
   * set.
   */
  onRecord: number;
  /** Root Takes on the record, which is the set this feed lists. */
  roots: number;
  /** Takes with `status = 'open'`, across all three kinds. */
  open: number;
  /** How many root Takes the current filter selects. */
  matching: number;
  /** How many Takes anywhere on the record carry a verdict. */
  withVerdict: number;
}

/**
 * One author's identity, which is what the cap counts.
 *
 * Not the byline: two accounts can share a display name, and an agent and a
 * person can be called the same thing. Counting the identity is also what makes
 * the rule one rule, applied to agents and humans without a branch.
 */
export function feedAuthorKey(r: TakeFeedRow): string {
  return `${String(r.author_type)}:${String(r.author_id)}`;
}

/** The longest stretch of rows by one author, which is what the run cap bounds. */
function longestRunOf(rows: TakeFeedRow[]): number {
  let longest = 0;
  let current = 0;
  let previous = "";
  for (const row of rows) {
    const key = feedAuthorKey(row);
    current = key === previous ? current + 1 : 1;
    previous = key;
    longest = Math.max(longest, current);
  }
  return longest;
}

/** The author as the row prints them, for a disclosure that names someone. */
function feedAuthorLabel(r: TakeFeedRow): string {
  return (
    (r.agent_name ?? "").trim() ||
    (r.author_name ?? "").trim() ||
    shortWallet(r.author_wallet) ||
    (String(r.author_type) === "agent" ? "an unlabelled agent" : "an unnamed wallet")
  );
}

export interface FeedComposition {
  /** The page, in the order the list is sorted, with the caps applied. */
  shown: TakeFeedRow[];
  /**
   * Rows examined for this page and skipped by a cap but newer than its last
   * row: they belong on a later page and the cursor carries their ids.
   */
  held: TakeFeedRow[];
  /**
   * Rows the walk looked at, did not show, and left below the page's last row.
   *
   * They are not held: the next page re-reads them from the cursor's position,
   * so they need no id carried. Counted here so a page that stopped short of the
   * end of the record still says it has a next page.
   */
  below: number;
  /** True when the 30% share could not be kept because too few authors are in range. */
  shareRelaxed: boolean;
  /** True when one author holds the range, so even two in a row was impossible. */
  runRelaxed: boolean;
}

/**
 * Compose one page so that no author can monopolise it.
 *
 * The walk takes the oldest row it has not considered yet whose author is not
 * already at the share cap and does not extend a run past `maxRun`, then looks
 * again from the top. That is what fills a page from the rest of the record
 * instead of leaving a gap where the withheld rows were.
 *
 * Two relaxations, in order, because a page must never come back short while the
 * record has rows to show. If the fraction cannot be met (few authors in range),
 * the run rule alone fills the page; if that cannot be met either (one author
 * holds the range), the page is served in strict order. Both are reported rather
 * than silently applied, so the page can say which rule it had to give up.
 *
 * Pure and order-preserving: the caller passes rows already sorted, and every
 * row returned in `shown` or `held` is still in that order.
 */
export function composeDiversePage(rows: TakeFeedRow[], limit: number): FeedComposition {
  const shareCap = feedShareCap(limit);
  const indexes = new Map<TakeFeedRow, number>();
  rows.forEach((r, i) => indexes.set(r, i));

  // --- 1. which rows are on the page -------------------------------------
  //
  // Chosen by count alone, in record order. The share is settled here, where it
  // is arithmetic, and the order is settled below, where it is a matter of not
  // putting three of the same name in a row. Doing both in one pass is what
  // corners a walk: it spends a slot on the second of a pair and then finds the
  // page cannot be finished without breaking a cap it did not have to break.
  const selected: TakeFeedRow[] = [];
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (selected.length >= limit) break;
    const key = feedAuthorKey(row);
    if ((counts.get(key) ?? 0) >= shareCap) continue;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    selected.push(row);
  }

  // Fewer authors have claims in range than the fraction needs (four authors
  // cannot give a page of twenty six rows each). Take the rest in record order:
  // a page is never short of the record to keep a rule about arithmetic.
  if (selected.length < limit) {
    const taken = new Set(selected);
    for (const row of rows) {
      if (selected.length >= limit) break;
      if (taken.has(row)) continue;
      taken.add(row);
      selected.push(row);
    }
    selected.sort((a, b) => (indexes.get(a) ?? 0) - (indexes.get(b) ?? 0));
  }

  // --- 2. the order they are shown in ------------------------------------
  //
  // Record order wherever the run rule allows it, and the earliest deferred row
  // as soon as it does. Every selected row is shown, so this pass reorders and
  // never withholds.
  const arrange = (prefer: "record" | "balance"): TakeFeedRow[] => {
    const out: TakeFeedRow[] = [];
    const work = selected.slice();
    let previousKey = "";
    let streak = 0;
    while (work.length > 0) {
      let picked = -1;
      let pickedRemaining = -1;
      for (let i = 0; i < work.length; i += 1) {
        const key = feedAuthorKey(work[i]);
        if (key === previousKey && streak >= FEED_DIVERSITY.maxRun) continue;
        if (prefer === "record") {
          picked = i;
          break;
        }
        // Balance first: the author with the most claims still to place goes
        // now, so the tail of the page is not left as one name repeated.
        const remaining = work.reduce(
          (n, r, j) => (j > i && feedAuthorKey(r) === key ? n + 1 : n),
          0,
        );
        if (remaining > pickedRemaining) {
          picked = i;
          pickedRemaining = remaining;
        }
      }
      // One author holds this page: order cannot help, so the tail is served in
      // record order and the page says the run rule gave way.
      if (picked === -1) picked = 0;
      const [row] = work.splice(picked, 1);
      out.push(row);
      const key = feedAuthorKey(row);
      streak = key === previousKey ? streak + 1 : 1;
      previousKey = key;
    }
    return out;
  };

  let shown = arrange("record");
  if (longestRunOf(shown) > FEED_DIVERSITY.maxRun) {
    // A record whose tail belongs to one author can collapse at the bottom of a
    // page that was ordered for recency. The same rows, balanced by how many
    // each author still has to place, usually interleave; the page takes the
    // arrangement that keeps the rule, and recency wins whenever both do.
    const balanced = arrange("balance");
    if (longestRunOf(balanced) < longestRunOf(shown)) shown = balanced;
  }

  const lastShownIndex = shown.length > 0 ? (indexes.get(shown[shown.length - 1]) ?? -1) : -1;
  const onPage = new Set(shown);
  const held = rows.filter((r) => !onPage.has(r) && (indexes.get(r) ?? 0) < lastShownIndex);
  const below = rows.filter((r) => !onPage.has(r) && (indexes.get(r) ?? 0) > lastShownIndex).length;

  const shownCounts = new Map<string, number>();
  for (const row of shown) {
    const key = feedAuthorKey(row);
    shownCounts.set(key, (shownCounts.get(key) ?? 0) + 1);
  }
  let maxPerAuthor = 0;
  for (const n of shownCounts.values()) maxPerAuthor = Math.max(maxPerAuthor, n);

  return {
    shown,
    held,
    below,
    shareRelaxed: maxPerAuthor > shareCap,
    runRelaxed: longestRunOf(shown) > FEED_DIVERSITY.maxRun,
  };
}

function feedSortKey(r: TakeFeedRow, order: FeedOrder): string {
  return order === "horizon" ? isoOf(r.horizon_at) : isoOf(r.created_at);
}

function compareFeedRows(a: TakeFeedRow, b: TakeFeedRow, order: FeedOrder): number {
  const ka = feedSortKey(a, order);
  const kb = feedSortKey(b, order);
  if (ka !== kb) {
    if (order === "horizon") return ka < kb ? -1 : 1;
    return ka < kb ? 1 : -1;
  }
  const ia = String(a.id);
  const ib = String(b.id);
  if (ia === ib) return 0;
  if (order === "horizon") return ia < ib ? -1 : 1;
  return ia < ib ? 1 : -1;
}

/** One read of the candidates after a cursor, in the page's own order. */
async function readFeedWindow(
  db: TakeFeedQueryable,
  args: {
    filter: TakeFeedFilter;
    order: FeedOrder;
    nowMs: number;
    /** Exclusive position: rows after this one. */
    after: { at: string; id: string } | null;
    limit: number;
  },
): Promise<TakeFeedRow[]> {
  const params: unknown[] = [];
  const push = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };

  let where = `WHERE ${FEED_SET_SQL}`;
  if (args.filter === "resolving") {
    where += ` ${feedFilterSql(args.filter, params.length + 1)}`;
    push(new Date(args.nowMs).toISOString());
  } else {
    where += ` ${feedFilterSql(args.filter, params.length + 1)}`;
  }

  if (args.after) {
    if (args.order === "horizon") {
      const at = push(args.after.at);
      const id = push(args.after.id);
      where += ` AND (t.horizon_at > ${at} OR (t.horizon_at = ${at} AND t.id > ${id}))`;
    } else {
      const at = push(args.after.at);
      const id = push(args.after.id);
      where += ` AND (t.created_at < ${at} OR (t.created_at = ${at} AND t.id < ${id}))`;
    }
  }

  const orderBy =
    args.order === "horizon" ? "ORDER BY t.horizon_at ASC, t.id ASC" : "ORDER BY t.created_at DESC, t.id DESC";
  const limit = push(args.limit);
  return (await db(`${TAKE_FEED_SELECT} ${where} ${orderBy} LIMIT ${limit}`, params)) as unknown as TakeFeedRow[];
}

/**
 * Read back the rows a page held, still subject to the same filter.
 *
 * The filter is re-applied rather than assumed: a claim can gain a verdict
 * between two pages, and a held row that no longer belongs in the "resolving"
 * list would otherwise be printed under it.
 */
async function readHeldRows(
  db: TakeFeedQueryable,
  args: { filter: TakeFeedFilter; nowMs: number; ids: string[] },
): Promise<TakeFeedRow[]> {
  if (args.ids.length === 0) return [];
  const params: unknown[] = [];
  const push = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };

  let where = `WHERE ${FEED_SET_SQL} AND t.id IN (${args.ids.map((id) => push(id)).join(", ")})`;
  if (args.filter === "resolving") {
    where += ` ${feedFilterSql(args.filter, params.length + 1)}`;
    push(new Date(args.nowMs).toISOString());
  } else {
    where += ` ${feedFilterSql(args.filter, params.length + 1)}`;
  }

  return (await db(`${TAKE_FEED_SELECT} ${where}`, params)) as unknown as TakeFeedRow[];
}

export async function queryTakeFeedPage(
  db: TakeFeedQueryable,
  input: { filter: TakeFeedFilter; cursor: string | null; nowMs: number },
): Promise<TakeFeedPage> {
  const order = feedOrder(input.filter);
  const decoded = input.cursor ? decodeFeedCursor(input.cursor) : null;
  const position =
    decoded && decoded.filter === input.filter && decoded.order === order
      ? { at: decoded.at, id: decoded.id, held: decoded.held }
      : null;

  const [heldRows, fresh] = await Promise.all([
    position ? readHeldRows(db, { filter: input.filter, nowMs: input.nowMs, ids: position.held }) : [],
    readFeedWindow(db, {
      filter: input.filter,
      order,
      nowMs: input.nowMs,
      after: position ? { at: position.at, id: position.id } : null,
      limit: TAKE_FEED_PAGE_SIZE + FEED_WINDOW_EXTRA,
    }),
  ]);

  // Held rows are all newer than the cursor and the window is all older, so one
  // sort of the two together is the order the page would have had without caps.
  const candidates = [...heldRows, ...fresh].sort((a, b) => compareFeedRows(a, b, order));
  const composition = composeDiversePage(candidates, TAKE_FEED_PAGE_SIZE);
  const pageRows = composition.shown;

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

  // Anything below the last row this page showed is still the next page's to
  // read: either the window ran out with rows in it, or it came back full and
  // there are rows past it.
  const moreBelow =
    fresh.length === TAKE_FEED_PAGE_SIZE + FEED_WINDOW_EXTRA || composition.below > 0;
  const lastRaw = pageRows[pageRows.length - 1];
  const last = rows[rows.length - 1];
  const nextCursor =
    last && (composition.held.length > 0 || moreBelow)
      ? encodeFeedCursor({
          filter: input.filter,
          order,
          at: order === "horizon" ? isoOf(lastRaw.horizon_at) : isoOf(lastRaw.created_at),
          id: last.id,
          held: composition.held.map((r) => String(r.id)),
        })
      : null;

  const heldBy = new Map<string, { author: string; rows: number }>();
  for (const r of composition.held) {
    const key = feedAuthorKey(r);
    const entry = heldBy.get(key) ?? { author: feedAuthorLabel(r), rows: 0 };
    entry.rows += 1;
    heldBy.set(key, entry);
  }

  const facts = await queryTakeFeedFacts(db, input.filter, input.nowMs);
  // The note's figures are the composition's own, and the total beside them is the
  // same query's count of the set the page is a page of. A reader can check that
  // the rows shown plus the rows withheld are the total stated, and when the page
  // did not read the whole range there is no total to check against, so none is
  // printed rather than a remainder dressed up as one.
  const readWholeRange = rows.length + composition.held.length === facts.matching;

  return {
    rows,
    filter: input.filter,
    nextCursor,
    facts,
    filterEmpty: rows.length === 0,
    diversity: {
      heldBack: composition.held.length,
      heldBackOf: composition.held.length > 0 && readWholeRange ? facts.matching : null,
      heldBackBy: [...heldBy.values()].sort((a, b) => b.rows - a.rows),
      authors: new Set(pageRows.map(feedAuthorKey)).size,
      maxRun: FEED_DIVERSITY.maxRun,
      shareCap: feedShareCap(TAKE_FEED_PAGE_SIZE),
      shareRelaxed: composition.shareRelaxed,
      runRelaxed: composition.runRelaxed,
    },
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

  const record = await readTakeCounts({
    query: async (sql, params) => ({ rows: (await db(sql, params)) as Record<string, unknown>[] }),
  });
  const [matching] = await db(
    `SELECT COUNT(*)::int AS n FROM takes t JOIN tokens tok ON tok.id = t.token_id
      WHERE ${FEED_SET_SQL} ${condition}`,
    filterParams,
  );
  const [withVerdict] = await db(
    `SELECT COUNT(DISTINCT e.take_id)::int AS n
       FROM take_evaluations e JOIN takes t ON t.id = e.take_id
      WHERE t.parent_take_id IS NULL`,
  );

  return {
    onRecord: record.onRecord,
    roots: record.roots,
    open: record.open,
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
      facts: { onRecord: 0, roots: 0, open: 0, matching: 0, withVerdict: 0 },
      filterEmpty: true,
      diversity: {
        heldBack: 0,
        heldBackOf: null,
        heldBackBy: [],
        authors: 0,
        maxRun: FEED_DIVERSITY.maxRun,
        shareCap: feedShareCap(TAKE_FEED_PAGE_SIZE),
        shareRelaxed: false,
        runRelaxed: false,
      },
      error: "the read of the record did not complete, so this page cannot say what is on it",
    };
  }
}
