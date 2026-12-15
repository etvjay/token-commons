import type { PricePoint } from "./coingecko";
import type { Evaluation, TakeWithMeta, Token } from "./types";
import type { FeedItem, TokenFeedCounts } from "./feed";
import type { PoolContextView } from "./pools";
import type { TokenProfileView } from "./token-profile";
import type { WrapperComparison } from "./tokenized-equity";
import type { NewsBriefView } from "./news-view";
import {
  ONCHAIN_DAY_CLOCK,
  US_MARKET_SESSION,
  dailyChangeLabel,
  isTokenizedEquity,
  wrapperBasisNote,
  wrapperBasisPct,
  wrapperBasisSentence,
} from "./tokenized-equity";
import { amountLabel, excerptOf, horizonLabel, invalidationCount, predicateOf } from "./landing";
import { takeRatio, type TakeCounts } from "./counts";
import { humaniseText } from "./record-labels";
import { marketPopulation, type TimelinePopulations } from "./market-population";
import { NOTIONAL_LABEL } from "./pool-view";
import { compact, isoDate, pct, relativeTime, usd } from "./format";

/**
 * The token page's view model.
 *
 * The page is the product's centre of gravity (§8, §2): one token, the market
 * read stored for it, every root Take written about it, and the dated record of
 * what happened around it. Three rules govern everything here.
 *
 *   1. Nothing is invented. Every figure comes from a stored snapshot, a Take
 *      row, a pool row, an evaluation row or the pool policy's own constants.
 *      Where a figure cannot be read, the model carries the absence and the
 *      page prints that instead of a number that would look real.
 *   2. Every figure carries its own clock. A retrieval time says when we read
 *      it, the window name says what the number measures, and a stale read is
 *      reported as stored rather than current.
 *   3. A Take is an argument, never a verdict. The two sorts order the page;
 *      neither is a ranking of correctness, and no Take is presented as the
 *      token's canonical view.
 *
 * `assembleTokenPage` is pure so every honesty rule below can be tested from
 * fixtures; the route is the only part that reads a database.
 */

/* ------------------------------------------------------------------ types */

export type TakeSort = "latest" | "active";

export const TAKE_SORTS: { key: TakeSort; label: string; note: string }[] = [
  { key: "latest", label: "Newest", note: "most recently published first" },
  { key: "active", label: "Most argued", note: "most endorsements, challenges and forks first" },
];

export function parseTakeSort(raw: string | string[] | null | undefined): TakeSort {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === "active" ? "active" : "latest";
}

/** The window a daily change is measured over, named rather than implied. */
export interface TokenPageFigure {
  key: "price" | "day" | "week" | "cap" | "volume";
  label: string;
  /** The formatted figure, or null when this figure was not read. */
  value: string | null;
  /** Why there is no figure. Null when `value` is printed. */
  absent: string | null;
  /** What the number measures: a window, a clock, or a state. */
  window: string;
  /** When the provider said the market moved. */
  observedAt: string | null;
  /** When this app read it. */
  readAt: string | null;
  tone: "up" | "down" | null;
}

export interface TokenPageMarketRead {
  provider: string;
  freshness: "live" | "cached" | "unavailable";
  retrievedAt: string | null;
  observedAt: string | null;
  error: string | null;
  priceUsd: number | null;
  change24hPct: number | null;
  change7dPct: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
}

export interface TokenPagePot {
  total: number;
  yes: number;
  no: number;
}

export interface TokenPageEvaluation {
  key: "met" | "not_met" | "inconclusive" | "not_evaluable" | "open" | "horizon_passed";
  label: string;
  detail: string;
}

export interface TokenPageTake {
  id: string;
  title: string;
  excerpt: string;
  stance: "bullish" | "bearish" | "neutral";
  horizonLabel: string;
  horizonAt: string;
  authorType: "human" | "agent";
  authorLabel: string;
  /** The operator behind an agent author, which §11 requires to be disclosed. */
  operatorLabel: string | null;
  evaluation: TokenPageEvaluation;
  predicate: { kind: "compiled"; summary: string } | { kind: "not_evaluable"; summary: string };
  invalidationCount: number;
  endorse: number;
  challenge: number;
  fork: number;
  /** Notional pot across both sides in whole USDC, or null when no pool exists. */
  notional: string | null;
  activityAt: string;
  publishedAt: string;
  fixture: boolean;
}

export type TokenPageRowKind = "market" | "event" | "take" | "fork" | "challenge";

/** One dated row in the token's record. The label is the kind, verbatim. */
export interface TokenPageRow {
  key: string;
  kind: TokenPageRowKind;
  at: string;
  head: string;
  detail: string | null;
  href: string | null;
  /** Provider or author, with the times that make it checkable. */
  source: string;
  tags: string[];
}

export interface TokenPagePool {
  deepest: {
    poolName: string;
    reserveUsd: number | null;
    volume24hUsd: number | null;
    provider: string;
    retrievedAt: string;
  } | null;
  /** Every stored pool for this token, deepest first. */
  others: { poolName: string; reserveUsd: number | null }[];
  absent: string | null;
  provider: string;
  readAt: string | null;
}

export interface TokenPageNotional {
  /** Formatted totals in whole USDC; null when no Take carries a position. */
  total: string | null;
  yes: string | null;
  no: string | null;
  /** Takes carrying a position, and the root Takes the token has. */
  positioned: number;
  takes: number;
  note: string;
  label: string;
}

export interface TokenPageWrapper {
  underlying: string | null;
  self: { symbol: string; priceUsd: number; readAt: string };
  siblings: {
    symbol: string;
    priceUsd: number;
    readAt: string;
    basisPct: number | null;
    sentence: string;
  }[];
  note: string;
  /**
   * Set when a sibling's price was read at a different time from the reference
   * row, so a reader is told why two figures a few cents apart are two reads.
   */
  timingNote: string | null;
}

export interface TokenPageDiscussionRow {
  id: string;
  body: string;
  authorLabel: string;
  takeId: string;
  takeTitle: string;
  at: string;
  evidence: number;
  response: string | null;
  /** Who answered the challenge, so a reply is never anonymous. */
  respondedBy: string | null;
}

export interface TokenPageView {
  symbol: string;
  name: string;
  network: string;
  address: string;
  coingeckoId: string | null;
  equity: boolean;
  underlying: string | null;
  decimals: number | null;
  fixture: boolean;
  market: {
    read: TokenPageMarketRead;
    figures: TokenPageFigure[];
    /** The provider failure, in words rather than as a quoted request. */
    errorNote: string | null;
    freshnessLabel: string;
    /** The sentence a stock token's change has to carry, or null for a crypto token. */
    sessionsNote: string | null;
    series: PricePoint[];
    seriesNote: string | null;
    absent: string | null;
  };
  takes: {
    rows: TokenPageTake[];
    sort: TakeSort;
    /** The token's own figures, from `lib/counts.ts`, never from `rows`. */
    counts: TakeCounts;
    endorsements: number;
  };
  timeline: {
    rows: TokenPageRow[];
    omitted: number;
    marketDays: number;
    events: number;
    /** Fixture days left out because this token also has provider reads. */
    fixtureDaysOmitted: number;
    /** Provider days on the record, which is why a fixture day cannot be drawn beside one. */
    providerDays: number;
  };
  /** The newest published brief, or null: a token with no matched item has none. */
  news: NewsBriefView | null;
  pool: TokenPagePool;
  notional: TokenPageNotional;
  wrapper: TokenPageWrapper | null;
  about: {
    facts: { label: string; value: string }[];
    profile: {
      provider: string;
      description: string | null;
      categories: string[];
      genesis: string;
      supply: string;
      rank: string;
      readAt: string;
      observedAt: string | null;
      links: { label: string; href: string }[];
    } | null;
  };
  discussion: {
    rows: TokenPageDiscussionRow[];
    count: number;
  };
  next: {
    publish: string;
    readTake: { id: string; title: string } | null;
    poolHref: string;
    poolLabel: string;
  };
  /** The one-line summary of what the page is built from. */
  factsLine: string;
}

export interface TokenPageInput {
  token: Token;
  nowMs: number;
  market: TokenPageMarketRead;
  series: PricePoint[];
  seriesNote: string | null;
  takes: TakeWithMeta[];
  /** What the record holds for this token, from `lib/counts.ts`. */
  takeCounts: TakeCounts;
  counts: TokenFeedCounts;
  evaluations: Map<string, Evaluation>;
  pots: Map<string, TokenPagePot>;
  timeline: FeedItem[];
  marketRowsOmitted: number;
  /**
   * Which record this token's stored days belong to, from `lib/market-population.ts`.
   *
   * Required rather than defaulted: a caller that forgot it would draw a fixture
   * day as the neighbour of a provider read, which is the defect this fixes.
   */
  marketPopulations: TimelinePopulations;
  /** Absent on a page assembled without the read, which prints the absence. */
  news?: NewsBriefView | null;
  pools: PoolContextView;
  wrapper: WrapperComparison | null;
  profile: TokenProfileView | null;
  sort: TakeSort;
}

/* ------------------------------------------------------------- evaluation */

const RESULT_LABEL: Record<Evaluation["result"], TokenPageEvaluation["key"]> = {
  met: "met",
  not_met: "not_met",
  inconclusive: "inconclusive",
  not_evaluable: "not_evaluable",
};

/** "in 21 days": a span counted from the page's own clock, not the reader's. */
function untilLabel(ms: number): string {
  const day = 86_400_000;
  if (ms < day) return `${Math.max(1, Math.round(ms / 3_600_000))} hours`;
  return `${Math.round(ms / day)} days`;
}

function resultWords(result: Evaluation["result"]): string {
  return result.replace(/_/g, " ");
}

/**
 * How a Take's declared forecast stands, from its own row and its evaluation.
 *
 * A Take with no evaluation row is not a failure: it is open, and the page says
 * when its horizon lands. A Take whose horizon has passed with no evaluation is
 * reported as exactly that, because "open" would claim a clock that has run out.
 */
export function evaluationOf(
  take: Pick<TakeWithMeta, "id" | "horizon_at" | "status">,
  evaluation: Evaluation | undefined,
  nowMs: number,
): TokenPageEvaluation {
  if (evaluation) {
    const observed =
      evaluation.observed_value === null ? "no observed value" : `observed ${evaluation.observed_value}`;
    const target = evaluation.target === null ? "no target" : `target ${evaluation.target}`;
    return {
      key: RESULT_LABEL[evaluation.result] ?? "inconclusive",
      label: resultWords(evaluation.result),
      detail: `evaluated ${relativeTime(evaluation.evaluated_at, nowMs)}, ${observed}, ${target}`,
    };
  }
  const horizon = Date.parse(take.horizon_at);
  if (Number.isFinite(horizon) && horizon <= nowMs) {
    return {
      key: "horizon_passed",
      label: "horizon passed",
      detail: "no evaluation is stored for it yet",
    };
  }
  return {
    key: "open",
    label: "open",
    detail: Number.isFinite(horizon)
      ? `closes ${isoDate(take.horizon_at)}, in ${untilLabel(horizon - nowMs)}`
      : "horizon unreadable",
  };
}

/* ------------------------------------------------------------------ market */

function figure(input: {
  key: TokenPageFigure["key"];
  label: string;
  value: string | null;
  absent: string | null;
  window: string;
  observedAt: string | null;
  readAt: string | null;
  tone?: "up" | "down" | null;
}): TokenPageFigure {
  return { ...input, tone: input.tone ?? null };
}

/**
 * The market read as five figures, each with the clock it was read on.
 *
 * A single snapshot can carry a live price and a market cap from the same read,
 * but each figure is printed with the window it measures and the retrieval time
 * that produced it, so a change cannot borrow the price's freshness or the
 * other way round. A figure the read does not carry is named, never zeroed.
 */
export function marketFigures(token: Token, read: TokenPageMarketRead): TokenPageFigure[] {
  const equity = isTokenizedEquity(token);
  const readAt = read.retrievedAt;
  const observedAt = read.observedAt;
  const noRead =
    read.freshness === "unavailable" && read.priceUsd === null
      ? "no market read is stored for this token"
      : null;

  const dayWindow = equity
    ? `${dailyChangeLabel(token, "24h")}, ${ONCHAIN_DAY_CLOCK}`
    : "24 h";
  const weekWindow = equity ? `${dailyChangeLabel(token, "7d")} window` : "7 d window";

  return [
    figure({
      key: "price",
      label: "Price",
      value: read.priceUsd === null ? null : usd(read.priceUsd),
      absent: read.priceUsd === null ? noRead ?? "the stored read carries no price" : null,
      window: "the last trade the provider reported",
      observedAt,
      readAt,
    }),
    figure({
      key: "day",
      label: equity ? "Day change, on-chain" : "24 h change",
      value: read.change24hPct === null ? null : pct(read.change24hPct),
      absent:
        read.change24hPct === null
          ? noRead ?? "the stored read carries no day change"
          : null,
      window: dayWindow,
      observedAt,
      readAt,
      tone: read.change24hPct === null ? null : read.change24hPct >= 0 ? "up" : "down",
    }),
    figure({
      key: "week",
      label: "7 day change",
      value: read.change7dPct === null ? null : pct(read.change7dPct),
      absent:
        read.change7dPct === null ? noRead ?? "the stored read carries no 7 day change" : null,
      window: weekWindow,
      observedAt,
      readAt,
      tone: read.change7dPct === null ? null : read.change7dPct >= 0 ? "up" : "down",
    }),
    figure({
      key: "cap",
      label: "Market cap",
      value: read.marketCapUsd === null ? null : `$${compact(read.marketCapUsd)}`,
      absent:
        read.marketCapUsd === null
          ? noRead ?? "the provider published no market cap for this token"
          : null,
      window: "supply times price, as the provider publishes it",
      observedAt,
      readAt,
    }),
    figure({
      key: "volume",
      label: "24 h volume",
      value: read.volume24hUsd === null ? null : `$${compact(read.volume24hUsd)}`,
      absent:
        read.volume24hUsd === null
          ? noRead ?? "the provider published no 24 h volume for this token"
          : null,
      window: "24 h ending at the observation",
      observedAt,
      readAt,
    }),
  ];
}

/**
 * Why there is no depth to print, in words a reader can act on.
 *
 * The provider's own message is a URL with query parameters, so it is mapped
 * here rather than printed. The one message worth keeping verbatim is the scope
 * note on devnet tokens, because it tells a reader what to do instead.
 */
export function poolAbsenceReason(error: string | null): string {
  const err = error?.trim() ?? "";
  if (!err) return "no pool read is stored for this token";
  if (err.startsWith("onchain pool liquidity is only tracked")) return err;
  if (err === "unknown token") return "this token is not in the registry";
  if (/\b429\b|rate limit/i.test(err)) return "the provider rate-limited the refresh";
  if (/timeout|abort/i.test(err)) return "the provider did not answer in time";
  return "the provider did not answer";
}

/**
 * Why two prices in the same table were read at two times, in one sentence.
 *
 * A basis between two wrappers is only as good as the instant both figures were
 * read. When they were not read together, the page says how far apart they are
 * instead of letting a reader assume one clock.
 */
export function wrapperTimingNote(
  self: { symbol: string },
  selfMs: number,
  siblings: { symbol: string; retrievedAt: string }[],
): string | null {
  if (!Number.isFinite(selfMs)) return null;
  const apart = siblings
    .map((s) => {
      const at = Date.parse(s.retrievedAt);
      const minutes = Math.round(Math.abs(at - selfMs) / 60_000);
      return { symbol: s.symbol, minutes, before: at < selfMs };
    })
    .filter((s) => Number.isFinite(s.minutes) && s.minutes >= 1);
  if (apart.length === 0) return null;
  const named = apart
    .map(
      (s) =>
        `${s.symbol} was read ${s.minutes} minute${s.minutes === 1 ? "" : "s"} ${s.before ? "before" : "after"} ${self.symbol}`,
    )
    .join(", and ");
  return `${named}, so the basis compares two reads taken at different instants, not one market at one moment.`;
}

export function freshnessLabel(read: TokenPageMarketRead): string {
  if (read.freshness === "live") return "read live";
  if (read.freshness === "cached") return "from a stored observation";
  return "unavailable";
}

/* ------------------------------------------------------------------- takes */

function authorOf(take: TakeWithMeta): { authorLabel: string; operatorLabel: string | null } {
  if (take.author_type === "agent") {
    const name = take.agent_name?.trim() || "an agent identity";
    const operator = take.agent_operator_name?.trim() || null;
    return { authorLabel: `${name}, an agent`, operatorLabel: operator };
  }
  const name = take.author_name?.trim() || "an unnamed account";
  return { authorLabel: `${name}, a person`, operatorLabel: null };
}

export function toTokenPageTake(
  take: TakeWithMeta,
  pots: Map<string, TokenPagePot>,
  evaluation: Evaluation | undefined,
  nowMs: number,
): TokenPageTake {
  const pot = pots.get(take.id);
  const author = authorOf(take);
  return {
    id: take.id,
    title: take.title,
    // An agent thesis can name a provider field; the card reads the words, not the key.
    excerpt: excerptOf(humaniseText(take.body).text, 220),
    stance: take.stance,
    horizonLabel: horizonLabel(take.horizon_at, take.created_at, nowMs),
    horizonAt: take.horizon_at,
    authorType: take.author_type,
    authorLabel: author.authorLabel,
    operatorLabel: author.operatorLabel,
    evaluation: evaluationOf(take, evaluation, nowMs),
    predicate: predicateOf(take),
    invalidationCount: invalidationCount(take),
    endorse: take.endorsement_count,
    challenge: take.challenge_count,
    fork: take.fork_count,
    notional: pot && pot.total > 0 ? amountLabel(pot.total) : null,
    activityAt: take.last_activity_at,
    publishedAt: take.created_at,
    fixture: take.is_demo,
  };
}

/** Attention, not accuracy: the order the "Most argued" sort uses. */
export function attentionOf(take: TakeWithMeta): number {
  return take.endorsement_count + take.challenge_count + take.fork_count;
}

export function sortTakes(takes: TakeWithMeta[], sort: TakeSort): TakeWithMeta[] {
  const byDate = (a: TakeWithMeta, b: TakeWithMeta) =>
    Date.parse(b.created_at) - Date.parse(a.created_at);
  const rows = [...takes];
  if (sort === "active") {
    rows.sort((a, b) => attentionOf(b) - attentionOf(a) || byDate(a, b));
  } else {
    rows.sort(byDate);
  }
  return rows;
}

/* ---------------------------------------------------------------- timeline */

function marketRowHead(price: number | null, change: number | null, seam: boolean): string {
  if (price === null) return "The day closed with no price stored";
  if (seam) {
    return `The day closed at ${usd(price)}; the previous close came from a different source, so no change is measured across that seam`;
  }
  if (change === null) return `The day closed at ${usd(price)}, with no previous close to measure a move against`;
  return `The day closed at ${usd(price)}, ${change >= 0 ? "up" : "down"} ${Math.abs(change).toFixed(2)}% on the previous close`;
}

/**
 * The provider failure in the reader's words.
 *
 * The raw message is a URL with query parameters, which tells a reader nothing
 * and reads like a stack trace. What matters is whether the figure on screen
 * came from a fresh read or from storage, and this names the difference without
 * quoting the request.
 */
export function providerFailureNote(error: string | null): string | null {
  if (!error) return null;
  if (/\b429\b|rate limit/i.test(error)) return "the provider rate-limited the refresh";
  if (/timeout|abort/i.test(error)) return "the provider did not answer in time";
  return "the provider did not answer";
}

/** One row per UTC day, exactly as the API coalesces market snapshots. */
function marketRow(item: Extract<FeedItem, { kind: "market_update" }>): TokenPageRow {
  const day = item.day;
  const observations =
    day.observations === 1 ? "1 observation in the UTC day" : `${day.observations} observations in the UTC day`;
  const span =
    day.prior === null
      ? observations
      : `${observations}, compared with the close ${relativeTime(day.prior.retrievedAt)}`;
  return {
    key: `market:${day.day}`,
    kind: "market",
    at: day.last.retrievedAt,
    head: marketRowHead(day.last.priceUsd, day.changePct, day.priorSeam === true),
    detail: span,
    href: null,
    source: `${item.provenance.provider}, the UTC day ${day.day}, read ${isoDate(day.last.retrievedAt)}`,
    tags: day.last.stale ? ["stale"] : [],
  };
}

function eventRow(item: Extract<FeedItem, { kind: "token_event" }>): TokenPageRow {
  const event = item.event;
  const when = event.occurred_at
    ? `occurred ${isoDate(event.occurred_at)}`
    : "no event time published";
  return {
    key: `event:${event.id}`,
    kind: "event",
    at: item.at,
    head: event.title,
    detail: event.summary ?? null,
    href: event.source_url ?? null,
    source: `${item.provenance.provider}, ${when}, retrieved ${isoDate(item.provenance.retrievedAt)}`,
    tags: [event.event_type.replace(/_/g, " "), ...(item.provenance.isDemo ? ["demo"] : [])],
  };
}

const STANCE_WORD = { bullish: "bullish", bearish: "bearish", neutral: "neutral" } as const;

export function assembleTokenPage(input: TokenPageInput): TokenPageView {
  const { token, market, nowMs } = input;
  const figures = marketFigures(token, market);
  const price = figures.find((f) => f.key === "price");
  const absent =
    price && price.value === null
      ? price.absent ?? "no market read is stored for this token"
      : null;

  const sortedRoots = sortTakes(input.takes, input.sort);
  const takes = sortedRoots.map((t) => toTokenPageTake(t, input.pots, input.evaluations.get(t.id), nowMs));

  // A day drawn beside a day of another record is not a series. The seam rule
  // already withholds the change percentage across it; what was left was two rows
  // reading as one line, a fixture close at $0.8319 directly above a provider read
  // at $0.1860. So when a token has provider history, its fixture days are not
  // drawn in this timeline at all, and the note below says how many and why.
  // Nothing is deleted or re-pointed: the stored rows are untouched.
  const providerHistory = input.marketPopulations.readDays > 0;
  const rows: TokenPageRow[] = [];
  for (const item of input.timeline) {
    if (item.kind === "market_update") {
      const population = marketPopulation({
        provider: item.provenance.provider,
        endpoint: item.provenance.sourceEndpoint,
      });
      if (providerHistory && population === "fixture") continue;
      rows.push(marketRow(item));
    }
    else if (item.kind === "token_event") rows.push(eventRow(item));
    else if (item.kind === "take") {
      const take = item.take;
      rows.push({
        key: `take:${take.id}`,
        kind: "take",
        at: item.at,
        head: take.title,
        detail: excerptOf(humaniseText(take.body).text, 150),
        href: `/take/${take.id}`,
        source: `attributed to ${authorOf(take).authorLabel}, published ${isoDate(take.created_at)}`,
        tags: [STANCE_WORD[take.stance], horizonLabel(take.horizon_at, take.created_at, nowMs)],
      });
    } else if (item.kind === "fork") {
      const fork = item.fork;
      rows.push({
        key: `fork:${fork.id}`,
        kind: "fork",
        at: item.at,
        head: fork.title,
        detail: fork.parent_take_title ? `a fork of "${fork.parent_take_title}"` : "a fork with no parent title stored",
        href: `/take/${fork.id}`,
        source: `attributed to ${authorOf(fork).authorLabel}, published ${isoDate(fork.created_at)}`,
        tags: [STANCE_WORD[fork.stance]],
      });
    } else {
      const challenge = item.challenge;
      rows.push({
        key: `challenge:${challenge.id}`,
        kind: "challenge",
        at: item.at,
        head: excerptOf(challenge.body, 130),
        detail: `on "${challenge.take_title}"`,
        href: `/take/${challenge.take_id}`,
        source: `attributed to ${challenge.author_type === "agent" ? "an agent identity" : challenge.author_name?.trim() || "an account"}, published ${isoDate(challenge.created_at)}`,
        tags: challenge.response ? ["answered"] : ["open objection"],
      });
    }
  }

  const drawnMarketDays = rows.reduce((n, row) => (row.kind === "market" ? n + 1 : n), 0);

  const deepest = input.pools.deepestPool;
  const poolAbsent = deepest
    ? null
    : input.pools.error
      ? poolAbsenceReason(input.pools.error)
      : input.pools.freshness === "unavailable"
        ? "no pool read is stored for this token"
        : "the provider returned no pool for this token";

  const positioned = [...input.pots.values()].filter((p) => p.total > 0);
  const totals = positioned.reduce(
    (acc, p) => ({ total: acc.total + p.total, yes: acc.yes + p.yes, no: acc.no + p.no }),
    { total: 0, yes: 0, no: 0 },
  );

  // The reference row is the same figure the header prints, read at the same
  // instant. The page once showed $121.89 at the top and $121.77 for the same
  // token in this table: two reads minutes apart, with nothing on the page to
  // say why they differed. A sibling keeps its own read time, printed beside it,
  // and a note names the gap when the two reads are not from the same moment.
  const ownWrapper =
    input.wrapper !== null && input.wrapper.self.symbol === token.symbol ? input.wrapper : null;
  const wrapperSelf = ownWrapper
    ? {
        symbol: ownWrapper.self.symbol,
        priceUsd: market.priceUsd ?? ownWrapper.self.priceUsd,
        readAt:
          market.priceUsd === null
            ? ownWrapper.self.retrievedAt
            : market.retrievedAt ?? ownWrapper.self.retrievedAt,
      }
    : null;
  const wrapperReadMs = wrapperSelf?.readAt ? Date.parse(wrapperSelf.readAt) : NaN;

  const wrapper = ownWrapper && wrapperSelf
    ? {
        underlying: ownWrapper.underlying,
        self: wrapperSelf,
        siblings: ownWrapper.siblings.map((s) => ({
          symbol: s.symbol,
          priceUsd: s.priceUsd,
          readAt: s.retrievedAt,
          basisPct: wrapperBasisPct(wrapperSelf.priceUsd, s.priceUsd),
          sentence: wrapperBasisSentence(
            { symbol: wrapperSelf.symbol, priceUsd: wrapperSelf.priceUsd },
            s,
          ),
        })),
        note: wrapperBasisNote(
          { symbol: wrapperSelf.symbol },
          { symbol: ownWrapper.siblings[0].symbol },
          ownWrapper.underlying,
        ),
        timingNote: wrapperTimingNote(wrapperSelf, wrapperReadMs, ownWrapper.siblings),
      }
    : null;

  const discussionRows: TokenPageDiscussionRow[] = input.timeline.flatMap((item) => {
    if (item.kind !== "challenge") return [];
    const c = item.challenge;
    return [
      {
        id: c.id,
        body: excerptOf(c.body, 260),
        authorLabel: c.author_type === "agent" ? "agent identity" : c.author_name?.trim() || "an account",
        takeId: c.take_id,
        takeTitle: c.take_title,
        at: c.created_at,
        evidence: c.evidenceRefs?.length ?? 0,
        response: c.response?.body ? excerptOf(c.response.body, 200) : null,
        respondedBy: c.response?.responder.name ?? null,
      },
    ];
  });

  const capital = takes.reduce((best, t) => (attentionOfTake(t) > attentionOfTake(best) ? t : best), takes[0]);

  const facts: { label: string; value: string }[] = [
    { label: "Network", value: token.network },
    { label: "Mint", value: token.address },
    {
      label: "Asset class",
      value: isTokenizedEquity(token) ? "tokenized equity" : "crypto",
    },
  ];
  if (isTokenizedEquity(token)) {
    facts.push({
      label: "Wraps",
      value: token.underlying_symbol?.trim()
        ? `${token.underlying_symbol.trim()} shares, held by the issuer`
        : "an equity, not named in the stored record",
    });
    facts.push({
      label: "Issuer",
      value: `${token.name}, the name the issuer publishes`,
    });
  }
  if (token.decimals !== null) facts.push({ label: "Decimals", value: String(token.decimals) });

  const profile = input.profile
    ? {
        provider: input.profile.provider,
        description: input.profile.descriptionPreview ?? input.profile.description,
        categories: input.profile.categories,
        genesis: input.profile.genesisDate ?? "not published by the provider",
        supply:
          input.profile.circulatingSupply === null
            ? "not published by the provider"
            : compact(input.profile.circulatingSupply),
        rank:
          input.profile.marketCapRank === null
            ? "not published by the provider"
            : `#${input.profile.marketCapRank}`,
        readAt: input.profile.retrievedAt,
        observedAt: input.profile.observedAt,
        links: [
          ...input.profile.links.homepage.map((href, idx) => ({
            label: idx === 0 ? "Website" : `Website ${idx + 1}`,
            href,
          })),
          ...(input.profile.links.twitterUrl && input.profile.links.twitterHandle
            ? [{ label: `@${input.profile.links.twitterHandle}`, href: input.profile.links.twitterUrl }]
            : []),
          ...input.profile.links.explorers.map((href, idx) => ({
            label: idx === 0 ? "Explorer" : `Explorer ${idx + 1}`,
            href,
          })),
        ],
      }
    : null;

  const positionedTake = takes.find((t) => t.notional !== null) ?? null;

  return {
    symbol: token.symbol,
    name: token.name,
    network: token.network,
    address: token.address,
    coingeckoId: token.coingecko_id,
    equity: isTokenizedEquity(token),
    underlying: token.underlying_symbol?.trim() || null,
    decimals: token.decimals,
    fixture: token.is_demo,
    market: {
      read: market,
      figures,
      errorNote: providerFailureNote(market.error),
      freshnessLabel: freshnessLabel(market),
      sessionsNote: isTokenizedEquity(token)
        ? `${token.symbol} trades on-chain 24 hours a day, so its day change is measured ${ONCHAIN_DAY_CLOCK} while ${token.underlying_symbol?.trim() || "the underlying"} shares only trade ${US_MARKET_SESSION} on market days.`
        : null,
      series: input.series,
      seriesNote: input.seriesNote,
      absent,
    },
    takes: {
      rows: takes,
      sort: input.sort,
      counts: input.takeCounts,
      endorsements: input.counts.endorsements,
    },
    news: input.news ?? null,
    timeline: {
      rows,
      // Days on the record that this page does not draw, counted from the record
      // and the page rather than from the stream's own cull: the stream's count
      // included fixture days, which are now left out for a different reason and
      // would otherwise be counted twice in one paragraph.
      omitted: Math.max(0, (providerHistory ? input.marketPopulations.readDays : input.counts.marketDays) - drawnMarketDays),
      // The days the list actually draws. With fixtures left out, the record's
      // stored day count would describe a set the page does not show.
      marketDays: providerHistory ? input.marketPopulations.readDays : input.counts.marketDays,
      events: input.counts.events,
      fixtureDaysOmitted: providerHistory ? input.marketPopulations.fixtureDays : 0,
      providerDays: input.marketPopulations.readDays,
    },
    pool: {
      deepest: deepest
        ? {
            poolName: deepest.poolName,
            reserveUsd: deepest.reserveInUsd,
            volume24hUsd: deepest.volume24hUsd,
            provider: input.pools.provider,
            retrievedAt: input.pools.retrievedAt ?? "",
          }
        : null,
      others: input.pools.pools
        .slice(1)
        .map((p) => ({ poolName: p.poolName, reserveUsd: p.reserveInUsd }))
        .slice(0, 4),
      absent: poolAbsent,
      provider: input.pools.provider,
      readAt: input.pools.retrievedAt,
    },
    notional: {
      total: positioned.length === 0 ? null : amountLabel(totals.total),
      yes: positioned.length === 0 ? null : amountLabel(totals.yes),
      no: positioned.length === 0 ? null : amountLabel(totals.no),
      positioned: positioned.length,
      takes: input.takes.length,
      note:
        positioned.length === 0
          ? input.takes.length === 0
            ? "no Take on this token carries a notional position, because no Take is on record"
            : "no notional position is attached to any Take on this token"
          : `${positioned.length} of the ${input.takes.length} root Takes listed here carry a notional position`,
      label: NOTIONAL_LABEL,
    },
    wrapper,
    about: { facts, profile },
    discussion: { rows: discussionRows, count: discussionRows.length },
    next: {
      publish: `/new?token=${encodeURIComponent(token.id)}`,
      readTake: capital ? { id: capital.id, title: capital.title } : null,
      poolHref: positionedTake ? `/take/${positionedTake.id}#pool` : "/vault",
      poolLabel: positionedTake ? "Open the notional pool on this Take" : "Open the vault",
    },
    factsLine: takeRatio(input.takeCounts),
  };
}

function attentionOfTake(t: TokenPageTake): number {
  return t.endorse + t.challenge + t.fork;
}

function summaryLine(input: TokenPageInput, takeCount: number): string {
  const parts = [
    `${takeCount} root ${takeCount === 1 ? "Take" : "Takes"}`,
    `${input.counts.forks} ${input.counts.forks === 1 ? "fork" : "forks"}`,
    `${input.counts.events} ${input.counts.events === 1 ? "event" : "events"}`,
    `${input.counts.marketDays} market ${input.counts.marketDays === 1 ? "day" : "days"}`,
  ];
  return parts.join(", ");
}
