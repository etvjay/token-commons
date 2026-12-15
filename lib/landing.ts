import type { MarketSnapshotPayload, PricePoint } from "./coingecko";
import type { ForecastSpec, TakeWithMeta, Token } from "./types";
import { parseJsonColumn, recentTakes } from "./repo";
import { query } from "./db";
import {
  MARKET_INSTRUMENT_SQL,
  readRecordCounts,
  type InstrumentCounts,
  type RecordCounts,
  type TakeCounts,
} from "./counts";
import { compileForecast } from "./compile-forecast";
import { deSlug } from "./record-labels";
import { buildAttestTakeArgs, toHex } from "./attestation";
import {
  buildWrapperComparison,
  isTokenizedEquity,
  type WrapperComparison,
} from "./tokenized-equity";
import {
  DISPUTE_WINDOW_MS,
  RAKE_BPS,
  VAULT_ACCOUNT_ID,
  depositWindow,
  formatAmount,
  planSettlement,
  settlementPostings,
  type PoolDeposit,
  type SettlementDistribution,
} from "./pool-ledger";

/**
 * The landing page's view model.
 *
 * Two functions, deliberately separated: `assembleLanding` turns reads into the
 * page's model and is pure, and `landingView` is the only part that touches the
 * database. That split is what lets the honesty rules be tested without a
 * database — the same seam `lib/market.ts` uses.
 *
 * Three rules govern everything here:
 *
 *   1. Nothing is invented. Every figure comes from a stored snapshot, a Take
 *      row, a pool row, or the pool policy's own constants. Where a figure
 *      cannot be read, the model says so and the page prints the absence instead
 *      of a number that would look real.
 *   2. A stored figure carries its clock. `observedAt` (when the market moved)
 *      and `retrievedAt` (when we read it) travel with the value, because a
 *      daily close from a 90-day capture and a live quote can share one
 *      retrieval time (`lib/wrapper-comparison.ts` records that trap).
 *   3. The landing page never calls a market provider. It reads what is stored,
 *      so a page view cannot invent data, spend a rate limit, or imply a live
 *      read it did not make.
 */

/* ------------------------------------------------------------------ types */

export interface LandingQuote {
  tokenId: string;
  symbol: string;
  name: string;
  address: string;
  network: string;
  assetClass: "crypto" | "tokenized_equity";
  underlying: string | null;
  priceUsd: number;
  change24hPct: number | null;
  change7dPct: number | null;
  marketCapUsd: number | null;
  observedAt: string | null;
  retrievedAt: string;
  provider: string;
  /** True when the row is one of the app's own fixtures, not a provider read. */
  fixture: boolean;
}

export interface LandingUnreadable {
  symbol: string;
  why: string;
}

export interface LandingTake {
  id: string;
  symbol: string;
  tokenAddress: string;
  tokenNetwork: string;
  stance: "bullish" | "bearish" | "neutral";
  title: string;
  /** Three to five lines, for the lead and the rail. */
  excerpt: string;
  /** Two or three lines, for a role card in the grid. */
  excerptBrief: string;
  /** The predicate the Take compiled to, or why it compiled to nothing. */
  predicate: { kind: "compiled"; summary: string } | { kind: "not_evaluable"; summary: string };
  horizonAt: string;
  horizonLabel: string;
  /** When this Take stops accepting notional deposits, from its own horizon. */
  depositCutoffAt: string | null;
  invalidationCount: number;
  endorse: number;
  challenge: number;
  fork: number;
  /** Notional pot across both sides, base units as a decimal string; null when no pool exists. */
  notionalPot: string | null;
  /** SHA-256 of the canonical Take payload, for the record card. */
  contentHash: string | null;
  /** `null` when the Take's own row carries no state past `open`. */
  state: string;
  fixture: boolean;
  authorType: "human" | "agent";
}

export interface LandingSeries {
  /** Both wrappers' stored closes, oldest first. Empty when the record has none. */
  a: PricePoint[];
  b: PricePoint[];
  observedFrom: string | null;
}

export interface LandingBasisColumn {
  symbol: string;
  name: string;
  priceUsd: number;
  change24hPct: number | null;
  change7dPct: number | null;
  retrievedAt: string;
  /** How many pool reads are stored for this mint. Zero is printed as zero. */
  poolReads: number;
}

export interface LandingBasis {
  underlying: string;
  a: LandingBasisColumn;
  b: LandingBasisColumn;
  /** Signed gap of `a` against `b`, in percent. Negative means `a` is cheaper. */
  gapPct: number;
  series: LandingSeries;
}

export interface LandingDepth {
  symbol: string;
  name: string;
  address: string;
  network: string;
  priceUsd: number;
  change24hPct: number | null;
  poolName: string;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  provider: string;
  retrievedAt: string;
  series: PricePoint[];
}

export interface LandingSettlementRow {
  label: string;
  sub: string;
  value: string;
}

export interface LandingSettlement {
  kind: "recorded" | "illustration";
  policy: string;
  rows: LandingSettlementRow[];
  /** True only when the postings this page computed actually sum to zero. */
  sumsToZero: boolean;
  disputeWindowHours: number;
}

/** A Take's notional pool, in whole USDC per side. Base units stay in the ledger. */
export interface LandingPot {
  total: number;
  yes: number;
  no: number;
}

/**
 * The record's size, as `lib/counts.ts` defines it, plus the pool policy's own
 * constants.
 *
 * The instrument figures arrive as one object rather than as loose numbers
 * because the hero sentence introduced the total and then broke it down, and the
 * breakdown stopped adding up: the sentence counted every stored token, including
 * the devnet test token and the rows whose read could not be used, while naming
 * only the readable ones.
 */
export interface LandingFacts {
  /** Null when the count query failed: the page then says so rather than 0. */
  instruments: InstrumentCounts | null;
  takes: TakeCounts | null;
  rakePct: number;
  disputeWindowHours: number;
}

export interface LandingView {
  quotes: LandingQuote[];
  unreadable: LandingUnreadable[];
  /** The latest retrieval time among the quotes drawn on the page. */
  capturedAt: string | null;
  featured: LandingTake | null;
  /** The featured Take's notional pool, when it holds one. */
  featuredPot: LandingPot | null;
  feed: LandingTake[];
  /**
   * The Take figures the footer and the hero print, from `lib/counts.ts`.
   *
   * Not derived from `feed`: that array is capped at seven cards, and the footer
   * once printed its length as "7 Takes on record" over twelve stored rows. The
   * field carries the whole set (roots, forks, revisions) so the page can print
   * one numerator and one denominator instead of picking a set silently.
   */
  takes: TakeCounts | null;
  /** How many of the record's Takes the feed above printed. */
  feedLength: number;
  basis: LandingBasis | null;
  depth: LandingDepth | null;
  settlement: LandingSettlement;
  facts: LandingFacts;
  /** Stored closes per token symbol, oldest first, for the cards that draw one. */
  closesBySymbol: Record<string, PricePoint[]>;
}

/* ------------------------------------------------------------- pure helpers */

const DAY_MS = 86_400_000;

/** `28-day horizon`: the span the Take declared, from its own two timestamps. */
export function horizonLabel(horizonAt: string, createdAt: string, nowMs: number): string {
  const horizon = Date.parse(horizonAt);
  const created = Date.parse(createdAt);
  if (!Number.isFinite(horizon)) return "horizon unreadable";
  if (horizon <= nowMs) return "horizon passed";
  const days = Number.isFinite(created) ? Math.max(1, Math.round((horizon - created) / DAY_MS)) : null;
  return days === null ? "open horizon" : `${days}-day horizon`;
}

/**
 * The first `max` characters of a body, cut at a word boundary.
 *
 * Never splits mid-word and never adds an ellipsis to text that already ended:
 * a truncated sentence with no marker reads as the author's own ending.
 */
export function excerptOf(body: string, max: number): string {
  const text = body.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const at = cut.lastIndexOf(" ");
  const head = (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.—-]+$/, "");
  return `${head}…`;
}

/**
 * What a Take's forecast compiled to, as the chip a card carries.
 *
 * A Take with no forecast is not a defect — it resolves as `not_evaluable` and
 * the card says exactly that rather than showing an empty chip. A forecast that
 * fails to compile is quoted with its rejection code for the same reason: the
 * page reports the outcome of the compiler, it does not paper over it.
 *
 * The horizon handed to the compiler is the Take's own `horizon_at -
 * created_at`, so a card's chip is the predicate the Take was compiled with at
 * publication rather than one recomputed against today's clock.
 */
export function predicateOf(
  take: { forecast_spec_json: string | null; horizon_at: string; created_at: string },
): LandingTake["predicate"] {
  if (!take.forecast_spec_json) {
    return { kind: "not_evaluable", summary: "no forecast declared" };
  }
  const spec = parseJsonColumn<ForecastSpec>(take.forecast_spec_json);
  if (!spec) {
    return { kind: "not_evaluable", summary: "forecast unreadable" };
  }
  const horizon = Date.parse(take.horizon_at);
  const created = Date.parse(take.created_at);
  const declaredDays = Number.isFinite(horizon) && Number.isFinite(created)
    ? Math.max(1, Math.round((horizon - created) / DAY_MS))
    : 1;
  const compiled = compileForecast(spec, declaredDays);
  if (!compiled.ok) {
    // The code is a schema value ("unit_mismatch"); the card prints it as words.
    return { kind: "not_evaluable", summary: `did not compile: ${deSlug(compiled.code).toLowerCase()}` };
  }
  return { kind: "compiled", summary: compiled.predicate.summary };
}

/** The depth a Claim card is ranked and chosen by. Endorsement is display only. */
export function engagementOf(take: TakeWithMeta): number {
  return take.endorsement_count + take.challenge_count + take.fork_count;
}

/**
 * The featured Take: the most engaged open root Take that declares a forecast
 * and at least one invalidation condition.
 *
 * The rule is stated rather than tuned. It is deliberately *not* "the newest" —
 * a page whose hero is whatever was written last will show a three-minute-old
 * Take beside nine-month-old evidence — and it is not a judgement of quality:
 * engagement only ranks Takes that already qualify, and a Take that is merely
 * popular never qualifies on that alone.
 */
export function pickFeatured(takes: TakeWithMeta[]): TakeWithMeta | null {
  const eligible = takes.filter(
    (t) =>
      t.parent_take_id === null &&
      t.status === "open" &&
      t.forecast_spec_json !== null &&
      invalidationCount(t) > 0,
  );
  if (eligible.length === 0) return null;
  return [...eligible].sort((a, b) => {
    const byEngagement = engagementOf(b) - engagementOf(a);
    if (byEngagement !== 0) return byEngagement;
    return Date.parse(b.created_at) - Date.parse(a.created_at);
  })[0];
}

export function invalidationCount(take: Pick<TakeWithMeta, "invalidation_conditions_json">): number {
  const list = parseJsonColumn<unknown[]>(take.invalidation_conditions_json);
  return Array.isArray(list) ? list.length : 0;
}

function cutoffOf(take: Pick<TakeWithMeta, "horizon_at" | "created_at">): string | null {
  try {
    return depositWindow({ horizon_at: take.horizon_at, created_at: take.created_at }).cutoffAt;
  } catch {
    return null;
  }
}

function toTake(
  take: TakeWithMeta,
  nowMs: number,
  potByTake: Map<string, LandingPot>,
): LandingTake {
  let contentHash: string | null = null;
  try {
    contentHash = toHex(buildAttestTakeArgs(take).args.contentHash);
  } catch {
    contentHash = null;
  }
  return {
    id: take.id,
    symbol: take.token_symbol,
    tokenAddress: take.token_address,
    tokenNetwork: take.token_network,
    stance: take.stance,
    title: take.title,
    excerpt: excerptOf(take.body, 340),
    excerptBrief: excerptOf(take.body, 170),
    predicate: predicateOf(take),
    horizonAt: new Date(take.horizon_at).toISOString(),
    horizonLabel: horizonLabel(take.horizon_at, take.created_at, nowMs),
    depositCutoffAt: cutoffOf(take),
    invalidationCount: invalidationCount(take),
    endorse: take.endorsement_count,
    challenge: take.challenge_count,
    fork: take.fork_count,
    notionalPot:
      potByTake.get(take.id) === undefined
        ? null
        : amountLabel(potByTake.get(take.id)!.total),
    contentHash,
    state: take.status,
    fixture: take.is_demo,
    authorType: take.author_type,
  };
}

/**
 * The settlement the page prints.
 *
 * When a settlement exists it is the stored one, reported as recorded. With no
 * settlement to report, the page still has to explain the rule, so it runs the
 * shipping settlement arithmetic (`planSettlement`) over a stated example pot and
 * labels the result an illustration — never as something that happened. The
 * rows' entry total is the sum of the real postings, so "sums to zero" is
 * computed here rather than asserted in copy.
 */
export function settlementView(
  recorded: { policy: string; distribution: SettlementDistribution } | null,
  nowMs: number,
): LandingSettlement {
  // A stated example pot, split across two accounts on the winning side so the
  // pro-rata rule is exercised rather than asserted: 420 + 200 on yes, 380 on no.
  const at = new Date(nowMs).toISOString();
  const exampleDeposits: PoolDeposit[] = [
    { id: "example-yes-a", take_id: "illustration", account_id: "example:a", side: "yes", amount: formatAmount(420_000_000), created_at: at },
    { id: "example-yes-b", take_id: "illustration", account_id: "example:b", side: "yes", amount: formatAmount(200_000_000), created_at: at },
    { id: "example-no-c", take_id: "illustration", account_id: "example:c", side: "no", amount: formatAmount(380_000_000), created_at: at },
  ];
  const plan = planSettlement({ outcome: "met", deposits: exampleDeposits });
  const postings = settlementPostings(plan, "illustration");
  const entryTotal = postings.reduce((sum, p) => sum + p.units, 0);
  const payouts = plan.distribution.payouts.reduce((sum, p) => sum + Number(p.payout), 0);

  const rows: LandingSettlementRow[] =
    recorded === null
      ? [
          { label: "pot debited", sub: "pool → settlement", value: `-${amountLabel(plan.distribution.totals.pot)}` },
          { label: "payouts credited, yes side", sub: "pro-rata from the losing side", value: `+${amountLabel(String(payouts))}` },
          { label: "rake credited", sub: `vault:${vaultName()}`, value: `+${amountLabel(plan.distribution.rake)}` },
          { label: "entry total", sub: "debits + credits", value: amountLabel(String(entryTotal / 1_000_000)) },
        ]
      : recordedRows(recorded.distribution);

  return {
    kind: recorded === null ? "illustration" : "recorded",
    policy: recorded?.policy ?? plan.distribution.policy,
    rows,
    sumsToZero: recorded === null ? entryTotal === 0 : recordedSumsToZero(recorded.distribution),
    disputeWindowHours: Math.round(DISPUTE_WINDOW_MS / 3_600_000),
  };
}

/**
 * `1000.000000` → `1,000.00`. Display only: the ledger keeps base units.
 *
 * A value that will not parse prints as the absence it is, in the same words the
 * rest of the page uses for a missing read, rather than as a dash that reads as
 * "approximately zero" in a column of amounts.
 */
export function amountLabel(decimal: string | number): string {
  const n = typeof decimal === "number" ? decimal : Number(decimal);
  if (!Number.isFinite(n)) return "no figure";
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function vaultName(): string {
  const parts = VAULT_ACCOUNT_ID.split(":");
  return parts.length > 1 ? parts[1] : VAULT_ACCOUNT_ID;
}

function recordedRows(d: SettlementDistribution): LandingSettlementRow[] {
  const payouts = d.payouts.reduce((sum, p) => sum + Number(p.payout), 0);
  const credits = payouts + Number(d.rake);
  return [
    { label: "pot debited", sub: "pool → settlement", value: `-${amountLabel(d.totals.pot)}` },
    { label: `payouts credited, ${d.winning_side ?? "no"} side`, sub: "pro-rata from the losing side", value: `+${amountLabel(payouts)}` },
    { label: "rake credited", sub: `vault:${vaultName()}`, value: `+${amountLabel(d.rake)}` },
    { label: "entry total", sub: "debits + credits", value: amountLabel(credits - Number(d.totals.pot)) },
  ];
}

function recordedSumsToZero(d: SettlementDistribution): boolean {
  const payouts = d.payouts.reduce((sum, p) => sum + Number(p.payout), 0);
  return Math.abs(payouts + Number(d.rake) - Number(d.totals.pot)) < 0.000001;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A retrieval time as the page prints it: `15 Dec 2026, 03:35:56 UTC`.
 *
 * The clock is part of the figure, not decoration — a stored quote read three
 * days ago and one read this morning look identical without it.
 */
export function stampLabel(iso: string | null): string {
  if (!iso) return "no stored read";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "no stored read";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${pad(d.getUTCHours())}:${pad(
    d.getUTCMinutes(),
  )}:${pad(d.getUTCSeconds())} UTC`;
}

/* --------------------------------------------------------------- assembly */

export interface LandingSnapshotRow {
  token: Token;
  payload: MarketSnapshotPayload | null;
  observedAt: string | null;
  retrievedAt: string | null;
  provider: string | null;
}

export interface LandingPoolRow {
  symbol: string;
  poolName: string;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  provider: string;
  retrievedAt: string;
}

export interface LandingInput {
  snapshots: LandingSnapshotRow[];
  takes: TakeWithMeta[];
  /**
   * The record's size, from `lib/counts.ts`. Required rather than derived: a
   * landing page that counts the rows it happened to fetch is the defect this
   * field exists to remove.
   */
  counts: RecordCounts | null;
  pools: LandingPoolRow[];
  /** Stored daily closes per token id, oldest first. */
  closes: Map<string, PricePoint[]>;
  recordedSettlement: { policy: string; distribution: SettlementDistribution } | null;
  /** Notional pot per Take id, in whole USDC. */
  pots: Map<string, LandingPot>;
  nowMs: number;
}

export const MARKET_PROVIDER = "CoinGecko";

function isFixtureProvider(provider: string | null): boolean {
  return (provider ?? "").trim().toLowerCase() !== MARKET_PROVIDER.toLowerCase();
}

function toQuote(row: LandingSnapshotRow): LandingQuote | null {
  const price = row.payload?.current_price;
  if (typeof price !== "number" || !Number.isFinite(price) || !row.retrievedAt) return null;
  const p = row.payload!;
  return {
    tokenId: row.token.id,
    symbol: row.token.symbol,
    name: row.token.name,
    address: row.token.address,
    network: row.token.network,
    assetClass: isTokenizedEquity(row.token) ? "tokenized_equity" : "crypto",
    underlying: row.token.underlying_symbol ?? null,
    priceUsd: price,
    change24hPct: typeof p.price_change_percentage_24h === "number" ? p.price_change_percentage_24h : null,
    change7dPct:
      typeof p.price_change_percentage_7d_in_currency === "number"
        ? p.price_change_percentage_7d_in_currency
        : null,
    marketCapUsd: typeof p.market_cap === "number" ? p.market_cap : null,
    observedAt: row.observedAt,
    retrievedAt: row.retrievedAt,
    provider: row.provider ?? "unlabelled",
    fixture: isFixtureProvider(row.provider),
  };
}

function whyUnreadable(row: LandingSnapshotRow): string {
  if (!row.payload) return "no stored market snapshot";
  if (typeof row.payload.current_price !== "number") return "stored snapshot carries no price";
  return "stored snapshot has no retrieval time";
}

/**
 * The wrapper pair with the most siblings, and within it the deeper market as
 * the left column. The choice is stated so it can be argued with: two wrappers
 * of one equity, ordered so the column a reader meets first is the one with the
 * deeper stored pool, falling back to alphabetical order when neither has a pool.
 */
function pickBasis(quotes: LandingQuote[], pools: LandingPoolRow[]): LandingBasis | null {
  const byUnderlying = new Map<string, LandingQuote[]>();
  for (const q of quotes) {
    if (q.assetClass !== "tokenized_equity") continue;
    const u = q.underlying?.trim();
    if (!u) continue;
    byUnderlying.set(u, [...(byUnderlying.get(u) ?? []), q]);
  }
  const pairs = [...byUnderlying.entries()].filter(([, list]) => list.length >= 2);
  if (pairs.length === 0) return null;
  const [underlying, list] = pairs.sort((a, b) => b[1].length - a[1].length)[0];
  const sorted = [...list].sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));

  const reserveOf = (symbol: string) => {
    const rows = pools.filter((p) => p.symbol === symbol && p.reserveUsd !== null);
    return rows.length === 0 ? -1 : Math.max(...rows.map((p) => p.reserveUsd!));
  };
  const deeper = reserveOf(sorted[1].symbol) > reserveOf(sorted[0].symbol) ? sorted[1] : sorted[0];
  const other = sorted.find((q) => q.symbol !== deeper.symbol)!;

  const comparison: WrapperComparison | null = buildWrapperComparison(
    underlying,
    list.map((q) => ({
      symbol: q.symbol,
      name: q.name,
      priceUsd: q.priceUsd,
      observedAt: q.observedAt,
      retrievedAt: q.retrievedAt,
    })),
    deeper.symbol,
  );
  if (!comparison) return null;
  const sibling = comparison.siblings.find((s) => s.symbol === other.symbol) ?? comparison.siblings[0];
  const gapPct = ((deeper.priceUsd - sibling.priceUsd) / sibling.priceUsd) * 100;
  if (!Number.isFinite(gapPct)) return null;

  return {
    underlying,
    a: {
      symbol: deeper.symbol,
      name: deeper.name,
      priceUsd: deeper.priceUsd,
      change24hPct: deeper.change24hPct,
      change7dPct: deeper.change7dPct,
      retrievedAt: deeper.retrievedAt,
      poolReads: pools.filter((p) => p.symbol === deeper.symbol).length,
    },
    b: {
      symbol: sibling.symbol,
      name: sibling.name,
      priceUsd: sibling.priceUsd,
      change24hPct: other.change24hPct,
      change7dPct: other.change7dPct,
      retrievedAt: other.retrievedAt,
      poolReads: pools.filter((p) => p.symbol === other.symbol).length,
    },
    gapPct,
    series: { a: [], b: [], observedFrom: null },
  };
}

/**
 * Turn stored rows into the page's model. Pure: the same input always produces
 * the same page, which is what makes the degradation rules testable.
 */
export function assembleLanding(input: LandingInput): LandingView {
  const quotes: LandingQuote[] = [];
  const unreadable: LandingUnreadable[] = [];
  for (const row of input.snapshots) {
    const q = toQuote(row);
    if (q) quotes.push(q);
    else unreadable.push({ symbol: row.token.symbol, why: whyUnreadable(row) });
  }
  quotes.sort((a, b) => (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0));

  const capturedAt =
    quotes.length === 0
      ? null
      : quotes.map((q) => q.retrievedAt).sort((a, b) => Date.parse(b) - Date.parse(a))[0];

  const sortedTakes = [...input.takes].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const featuredRow = pickFeatured(sortedTakes);
  const featured = featuredRow ? toTake(featuredRow, input.nowMs, input.pots) : null;
  const featuredPot = featuredRow ? input.pots.get(featuredRow.id) ?? null : null;

  // The feed is the lead argument plus its peers: root Takes only, so a fork is
  // read on its parent's card rather than appearing as a second voice.
  const rootTakes = sortedTakes.filter((t) => t.parent_take_id === null);
  const feedRows = [
    ...(featuredRow ? [featuredRow] : []),
    ...rootTakes.filter((t) => t.id !== featuredRow?.id),
  ].slice(0, 7);
  const feed = feedRows.map((t) => toTake(t, input.nowMs, input.pots));

  const basis = pickBasis(quotes, input.pools);
  if (basis) {
    const aToken = input.snapshots.find((s) => s.token.symbol === basis.a.symbol);
    const bToken = input.snapshots.find((s) => s.token.symbol === basis.b.symbol);
    const a = aToken ? input.closes.get(aToken.token.id) ?? [] : [];
    const b = bToken ? input.closes.get(bToken.token.id) ?? [] : [];
    const firstT = [a[0]?.t, b[0]?.t].filter((t): t is number => typeof t === "number");
    basis.series = {
      a,
      b,
      observedFrom: firstT.length > 0 ? new Date(Math.min(...firstT)).toISOString() : null,
    };
  }

  const depthRow = [...input.pools]
    .filter((p) => p.reserveUsd !== null && quotes.some((q) => q.symbol === p.symbol))
    .sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0))[0];
  const depthQuote = depthRow ? quotes.find((q) => q.symbol === depthRow.symbol)! : null;
  const depthSnapshot = depthRow ? input.snapshots.find((s) => s.token.symbol === depthRow.symbol) : null;
  const depth: LandingDepth | null =
    depthRow && depthQuote
      ? {
          symbol: depthQuote.symbol,
          name: depthQuote.name,
          address: depthQuote.address,
          network: depthQuote.network,
          priceUsd: depthQuote.priceUsd,
          change24hPct: depthQuote.change24hPct,
          poolName: depthRow.poolName,
          reserveUsd: depthRow.reserveUsd,
          volume24hUsd: depthRow.volume24hUsd,
          provider: depthRow.provider,
          retrievedAt: depthRow.retrievedAt,
          series: depthSnapshot ? input.closes.get(depthSnapshot.token.id) ?? [] : [],
        }
      : null;

  return {
    quotes,
    unreadable,
    capturedAt,
    featured,
    featuredPot,
    feed,
    takes: input.counts?.takes ?? null,
    feedLength: feed.length,
    basis,
    depth,
    settlement: settlementView(input.recordedSettlement, input.nowMs),
    closesBySymbol: Object.fromEntries(
      input.snapshots.map((row) => [row.token.symbol, input.closes.get(row.token.id) ?? []]),
    ),
    facts: {
      instruments: input.counts?.instruments ?? null,
      takes: input.counts?.takes ?? null,
      rakePct: RAKE_BPS / 100,
      disputeWindowHours: Math.round(DISPUTE_WINDOW_MS / 3_600_000),
    },
  };
}

/* ------------------------------------------------------------------ reads */

export interface LandingDeps {
  snapshotRows: () => Promise<LandingSnapshotRow[]>;
  takes: (limit: number) => Promise<TakeWithMeta[]>;
  counts: () => Promise<RecordCounts>;
  poolRows: () => Promise<LandingPoolRow[]>;
  closes: (tokenIds: string[]) => Promise<Map<string, PricePoint[]>>;
  recordedSettlement: () => Promise<{ policy: string; distribution: SettlementDistribution } | null>;
  pots: () => Promise<Map<string, LandingPot>>;
  now: () => number;
}

interface SnapshotJoinRow {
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
}

const iso = (v: string | Date | null | undefined): string | null =>
  v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v);

/**
 * One row per token with its latest stored quote.
 *
 * The ordering is the load-bearing part and it is the same one
 * `latestSnapshotForToken` uses: a single capture writes 90 daily closes and one
 * live quote under one `retrieved_at`, so `observed_at` has to break the tie or
 * a three-month-old close comes back as the current price.
 */
async function readSnapshotRows(): Promise<LandingSnapshotRow[]> {
  const rows = await query<SnapshotJoinRow>(
    `SELECT k.id, k.network, k.address, k.symbol, k.name, k.coingecko_id, k.decimals,
            k.metadata_source, k.is_demo, k.asset_class, k.underlying_symbol,
            s.payload_json, s.observed_at, s.retrieved_at, s.provider
       FROM tokens k
       LEFT JOIN LATERAL (
         SELECT payload_json, observed_at, retrieved_at, provider
           FROM market_snapshots
          WHERE token_id = k.id
          ORDER BY retrieved_at DESC, observed_at DESC NULLS LAST
          LIMIT 1
       ) s ON true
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
  }));
}

async function poolRows(): Promise<LandingPoolRow[]> {
  const rows = await query<{
    symbol: string;
    pool_name: string;
    reserve_in_usd: string | number | null;
    volume_24h_usd: string | number | null;
    provider: string;
    retrieved_at: string | Date;
  }>(
    `SELECT k.symbol, p.pool_name, p.reserve_in_usd, p.volume_24h_usd, p.provider, p.retrieved_at
       FROM tokens k
       JOIN LATERAL (
         SELECT pool_name, reserve_in_usd, volume_24h_usd, provider, retrieved_at
           FROM pool_snapshots
          WHERE token_id = k.id
          ORDER BY retrieved_at DESC, reserve_in_usd DESC NULLS LAST
          LIMIT 8
       ) p ON true`,
  );
  const num = (v: string | number | null) => {
    if (v === null) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return rows.map((r) => ({
    symbol: r.symbol,
    poolName: r.pool_name,
    reserveUsd: num(r.reserve_in_usd),
    volume24hUsd: num(r.volume_24h_usd),
    provider: r.provider,
    retrievedAt: iso(r.retrieved_at)!,
  }));
}

async function closesFor(tokenIds: string[]): Promise<Map<string, PricePoint[]>> {
  const out = new Map<string, PricePoint[]>();
  if (tokenIds.length === 0) return out;
  const rows = await query<{ token_id: string; observed_at: string | Date; payload_json: unknown }>(
    `SELECT token_id, observed_at, payload_json
       FROM market_snapshots
      WHERE token_id = ANY($1::text[]) AND observed_at IS NOT NULL
      ORDER BY observed_at ASC`,
    [tokenIds],
  );
  for (const row of rows) {
    const payload = parseJsonColumn<MarketSnapshotPayload>(row.payload_json);
    const price = payload?.current_price;
    if (typeof price !== "number" || !Number.isFinite(price)) continue;
    const t = row.observed_at instanceof Date ? row.observed_at.getTime() : Date.parse(String(row.observed_at));
    if (!Number.isFinite(t)) continue;
    const list = out.get(row.token_id) ?? [];
    list.push({ t, p: price });
    out.set(row.token_id, list);
  }
  return out;
}

async function latestSettlement(): Promise<{ policy: string; distribution: SettlementDistribution } | null> {
  const rows = await query<{ distribution_json: unknown }>(
    `SELECT distribution_json
       FROM pool_settlements
      WHERE settled_at IS NOT NULL AND distribution_json IS NOT NULL
      ORDER BY settled_at DESC
      LIMIT 1`,
  );
  const distribution = parseJsonColumn<SettlementDistribution>(rows[0]?.distribution_json);
  if (!distribution) return null;
  return { policy: distribution.policy, distribution };
}

async function potsByTake(): Promise<Map<string, LandingPot>> {
  const rows = await query<{ take_id: string; side: string; total: string | null }>(
    `SELECT take_id, side, total_amount::text AS total
       FROM take_pools
      WHERE total_amount > 0`,
  );
  const out = new Map<string, LandingPot>();
  for (const row of rows) {
    const n = Number(row.total);
    if (!Number.isFinite(n)) continue;
    const current = out.get(row.take_id) ?? { total: 0, yes: 0, no: 0 };
    if (row.side === "yes") current.yes += n;
    else current.no += n;
    current.total = current.yes + current.no;
    out.set(row.take_id, current);
  }
  return out;
}

export const defaultLandingDeps: LandingDeps = {
  snapshotRows: readSnapshotRows,
  takes: (limit) => recentTakes(limit),
  counts: () => readRecordCounts(),
  poolRows,
  closes: closesFor,
  recordedSettlement: latestSettlement,
  pots: potsByTake,
  now: () => Date.now(),
};

/**
 * The landing page's live read.
 *
 * Every read is allowed to fail on its own: a pool table that is empty, a
 * settlement that does not exist, an unreachable database — each one degrades
 * the surface it belongs to and leaves the rest of the page standing, because a
 * marketing page that renders nothing because one query failed is a page that
 * cannot tell a reader what it does.
 */
export async function landingView(deps: LandingDeps = defaultLandingDeps): Promise<LandingView> {
  const nowMs = deps.now();
  const settle = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };

  const [snapshots, takes, counts, pools, settlement, pots] = await Promise.all([
    settle(deps.snapshotRows, [] as LandingSnapshotRow[]),
    settle(() => deps.takes(120), [] as TakeWithMeta[]),
    settle(deps.counts, null),
    settle(deps.poolRows, [] as LandingPoolRow[]),
    settle(deps.recordedSettlement, null),
    settle(deps.pots, new Map<string, LandingPot>()),
  ]);

  const ids = snapshots.map((s) => s.token.id);
  const closes = await settle(() => deps.closes(ids), new Map<string, PricePoint[]>());

  return assembleLanding({
    snapshots,
    takes,
    counts,
    pools,
    closes,
    recordedSettlement: settlement,
    pots,
    nowMs,
  });
}
