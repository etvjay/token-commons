import type { MarketSnapshotPayload } from "./coingecko";

/**
 * Deterministic 30-day demo timeline & embedded price series for `scripts/seed.ts` (#40).
 *
 * Why this exists:
 *   - The conviction chart (#37) buckets activity by UTC day and refuses to draw
 *     a trend from a single day.
 *   - Stamping every demo Take, endorsement, challenge, and snapshot at `now()`
 *     leaves a fresh seed showing the empty chart state.
 *   - Keeping the schedule and price curves pure here makes every causal
 *     ordering invariant (endorsement > take, challenge > take, fork > parent)
 *     and the intentional data gap directly testable with zero DB or network.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/**
 * Offline fallback market row for the one crypto token in the seeded universe,
 * used when no CoinGecko credential is configured (#40). The tokenized equities
 * are not fixtures: they are seeded from the captured CoinGecko dataset in
 * `lib/stock-capture.ts`, which needs no provider call either.
 */
export const EMBEDDED_DEMO_MARKETS: Record<string, MarketSnapshotPayload> = {
  "jupiter-exchange-solana": {
    id: "jupiter-exchange-solana",
    symbol: "jup",
    name: "Jupiter",
    current_price: 0.842,
    market_cap: 1_136_700_000,
    market_cap_rank: 68,
    fully_diluted_valuation: 8_420_000_000,
    total_volume: 112_500_000,
    high_24h: 0.861,
    low_24h: 0.824,
    price_change_percentage_24h: 2.14,
    price_change_percentage_7d_in_currency: -4.81,
    circulating_supply: 1_350_000_000,
    total_supply: 10_000_000_000,
    max_supply: 10_000_000_000,
    ath: 2.0,
    ath_change_percentage: -57.9,
    last_updated: null,
  },
};

/**
 * Deliberate 2-day gap (days -12 and -11) so the chart surfaces a real missing
 * observation window honestly rather than drawing an artificially dense line (#40).
 */
export const DEMO_GAP_DAYS_AGO = new Set([12, 11]);

/**
 * 30-day relative price multipliers (index 0 = 29 days ago, index 29 = today = 1.000).
 * Each token gets a distinct, deterministic shape anchored to day 0's real price.
 */
const MULTIPLIERS_BY_SYMBOL: Record<string, number[]> = {
  JUP: [
    0.91, 0.92, 0.905, 0.93, 0.95, 0.99, 1.03, 1.06, 1.04, 1.02,
    1.05, 1.08, 1.09, 1.07, 1.04, 1.02, 1.01, 0.99, 1.02, 1.05,
    1.07, 1.06, 1.05, 1.03, 1.02, 1.0, 0.98, 0.975, 0.988, 1.0,
  ],
};

function roundPrice(v: number): number {
  if (v >= 100) return Math.round(v * 100) / 100;
  if (v >= 1) return Math.round(v * 1000) / 1000;
  return Number(v.toPrecision(4));
}

export interface DemoDailySnapshot {
  daysAgo: number;
  retrievedAt: string;
  observedAt: string;
  priceUsd: number;
  payload: MarketSnapshotPayload;
}

/**
 * Build ~27 backdated daily snapshots (days -29..-1, skipping `DEMO_GAP_DAYS_AGO`)
 * scaled to `anchorMarket.current_price`. Day 0 is inserted separately as the
 * live/anchor snapshot so the latest point always matches the current price.
 */
export function buildBackdatedDemoSnapshots(
  sym: string,
  anchorMarket: MarketSnapshotPayload,
  nowMs: number,
): DemoDailySnapshot[] {
  const anchorPrice = anchorMarket.current_price;
  if (anchorPrice === null || !Number.isFinite(anchorPrice) || anchorPrice <= 0) return [];

  const curve = MULTIPLIERS_BY_SYMBOL[sym.toUpperCase()] ?? MULTIPLIERS_BY_SYMBOL.JUP;
  const out: DemoDailySnapshot[] = [];

  for (let i = 0; i < curve.length - 1; i++) {
    const daysAgo = curve.length - 1 - i; // 29 down to 1
    if (DEMO_GAP_DAYS_AGO.has(daysAgo)) continue;

    // Place each historical snapshot at 12:00 UTC of that day so UTC-day bucketing is clean.
    const dayStartMs = Math.floor((nowMs - daysAgo * DAY_MS) / DAY_MS) * DAY_MS;
    const ts = new Date(dayStartMs + 12 * HOUR_MS).toISOString();
    const mult = curve[i];
    const priceUsd = roundPrice(anchorPrice * mult);
    const prevMult = i > 0 ? curve[i - 1] : mult;
    const change24h = ((mult - prevMult) / prevMult) * 100;
    // The 7 day change belongs to this day's place on the curve. Copying the
    // anchor's figure would have every fixture day claim today's week.
    const weekMult = i >= 7 ? curve[i - 7] : null;
    const change7d = weekMult === null ? null : ((mult - weekMult) / weekMult) * 100;

    out.push({
      daysAgo,
      retrievedAt: ts,
      observedAt: ts,
      priceUsd,
      payload: {
        ...anchorMarket,
        current_price: priceUsd,
        market_cap:
          anchorMarket.market_cap !== null
            ? Math.round(anchorMarket.market_cap * mult)
            : null,
        total_volume:
          anchorMarket.total_volume !== null
            ? Math.round(anchorMarket.total_volume * (0.75 + (i % 5) * 0.12))
            : null,
        price_change_percentage_24h: Math.round(change24h * 100) / 100,
        price_change_percentage_7d_in_currency:
          change7d === null ? null : Math.round(change7d * 100) / 100,
        last_updated: ts,
      },
    });
  }

  return out;
}

export function isoDaysAgo(nowMs: number, daysAgo: number, offsetHours = 0): string {
  return new Date(nowMs - daysAgo * DAY_MS + offsetHours * HOUR_MS).toISOString();
}

/**
 * Describe a measured price change in words that match its sign.
 *
 * Seeded Take prose is built from this, not from remembered direction words: a
 * demo Take once said "down sharply over the week" while the snapshot it cited
 * showed -0.12%, and a live agent run correctly refused to take it seriously.
 * Demo content has to agree with its own data.
 */
export function describeMove(
  pct: number | null | undefined,
  window: "24h" | "7d",
): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) {
    return `an unavailable ${window} change`;
  }
  const signed = `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
  if (Math.abs(pct) < 0.25) return `essentially flat (${signed})`;
  return `${pct > 0 ? "up" : "down"} ${Math.abs(pct).toFixed(2)}%`;
}

export interface DemoEngagementPlan {
  /** Key identifying a seeded Take (e.g. "sol_bull", "jup_fork"). */
  takeKey: string;
  sym: string;
  parentTakeKey?: string;
  /** Days before `nowMs` when this Take was published. */
  takeDaysAgo: number;
  /** Account indices (0..2) and daysAgo when they endorsed (strictly after takeDaysAgo). */
  endorsements: Array<{ personIndex: number; daysAgo: number; offsetHours?: number }>;
  /** Account indices and daysAgo when they challenged (strictly after takeDaysAgo). */
  challenges: Array<{ personIndex: number; daysAgo: number; offsetHours?: number; body: string }>;
}

/**
 * Clustered 30-day engagement schedule across the seeded universe: six Solana
 * tokenized equities and one crypto token as the long-tail contrast (#40).
 *
 * Designed with realistic bursts and quiet stretches while guaranteeing strict
 * causal ordering: every fork is after its parent Take, and every endorsement
 * or challenge is strictly after the Take it attaches to.
 */
export const DEMO_ENGAGEMENT_PLAN: readonly DemoEngagementPlan[] = [
  {
    takeKey: "nvdax_lag",
    sym: "NVDAx",
    takeDaysAgo: 22,
    endorsements: [
      { personIndex: 1, daysAgo: 20, offsetHours: 3 },
      { personIndex: 2, daysAgo: 15, offsetHours: 5 },
    ],
    challenges: [
      {
        personIndex: 2,
        daysAgo: 21,
        offsetHours: 4,
        body: "The claim rests on the two markets printing at different instants, which the page cannot show: there is no equity session series here to line the token up against. Until there is one, \"the token is not the share\" is true by construction and unfalsifiable.",
      },
    ],
  },
  {
    takeKey: "nvdax_lag_fork",
    sym: "NVDAx",
    parentTakeKey: "nvdax_lag",
    takeDaysAgo: 19,
    endorsements: [
      { personIndex: 0, daysAgo: 17, offsetHours: 2 },
      { personIndex: 1, daysAgo: 12, offsetHours: 5 },
    ],
    challenges: [
      {
        personIndex: 2,
        daysAgo: 16,
        offsetHours: 3,
        body: "Measuring the interval needs both clocks in the same series, and this page has one. The fork has made the claim better and no more testable than the Take it forks.",
      },
    ],
  },
  {
    takeKey: "nvdax_basis",
    sym: "NVDAx",
    takeDaysAgo: 16,
    endorsements: [
      { personIndex: 0, daysAgo: 14, offsetHours: 2 },
      { personIndex: 2, daysAgo: 9, offsetHours: 6 },
    ],
    challenges: [
      {
        personIndex: 1,
        daysAgo: 12,
        offsetHours: 3,
        body: "A basis between two wrappers is measurable, but its cause is not. Calling it issuer custody, redemption terms and pool reach is three explanations offered without a read that separates them.",
      },
    ],
  },
  {
    takeKey: "nvdaon_issuer",
    sym: "NVDAon",
    takeDaysAgo: 11,
    endorsements: [
      { personIndex: 0, daysAgo: 9, offsetHours: 4 },
      { personIndex: 1, daysAgo: 6, offsetHours: 2 },
    ],
    challenges: [
      {
        personIndex: 2,
        daysAgo: 8,
        offsetHours: 5,
        body: "Pool reserve at a single capture is a snapshot, not a property. A wrapper can be thin today and deep next week, and the premium is quoted at a different instant than the reserves.",
      },
    ],
  },
  {
    takeKey: "tslax_hold",
    sym: "TSLAx",
    takeDaysAgo: 18,
    endorsements: [
      { personIndex: 2, daysAgo: 17, offsetHours: 2 },
      { personIndex: 0, daysAgo: 12, offsetHours: 6 },
    ],
    challenges: [
      {
        personIndex: 1,
        daysAgo: 14,
        offsetHours: 4,
        body: "A daily on-chain print and a weekly one are two windows of different length over the same series, so their disagreement is not evidence about two different drivers.",
      },
    ],
  },
  {
    takeKey: "googlx_drag",
    sym: "GOOGLx",
    takeDaysAgo: 13,
    endorsements: [
      { personIndex: 1, daysAgo: 11, offsetHours: 3 },
      { personIndex: 2, daysAgo: 7, offsetHours: 1 },
    ],
    challenges: [
      {
        personIndex: 0,
        daysAgo: 10,
        offsetHours: 2,
        body: "Agreeing that the equity side is unmeasured is cheap. The Take could go further and say what would make the token's move informative on its own, and it does not.",
      },
    ],
  },
  {
    takeKey: "mstrx_beta",
    sym: "MSTRx",
    takeDaysAgo: 9,
    endorsements: [
      { personIndex: 0, daysAgo: 8, offsetHours: 4 },
      { personIndex: 2, daysAgo: 5, offsetHours: 2 },
    ],
    challenges: [
      {
        personIndex: 1,
        daysAgo: 6,
        offsetHours: 3,
        body: "Pool composition decides which quote is deepest, not which risk a holder carries. A SOL-quoted pool is a routing fact, and the Take treats it as an exposure claim.",
      },
    ],
  },
  {
    takeKey: "crclx_quiet",
    sym: "CRCLx",
    takeDaysAgo: 6,
    endorsements: [{ personIndex: 1, daysAgo: 4, offsetHours: 3 }],
    challenges: [],
  },
  {
    takeKey: "jup_bull",
    sym: "JUP",
    takeDaysAgo: 24,
    endorsements: [
      { personIndex: 1, daysAgo: 23, offsetHours: 2 },
      { personIndex: 0, daysAgo: 20, offsetHours: 6 },
    ],
    challenges: [
      {
        personIndex: 2,
        daysAgo: 21,
        offsetHours: 4,
        body: "Every crypto token trades around the clock, so \"trades its own hours\" is true of the whole category and distinguishes nothing. The comparison needs a measured difference, not a property.",
      },
    ],
  },
  {
    takeKey: "jup_bear",
    sym: "JUP",
    takeDaysAgo: 14,
    endorsements: [
      { personIndex: 2, daysAgo: 13, offsetHours: 3 },
      { personIndex: 0, daysAgo: 9, offsetHours: 5 },
      { personIndex: 1, daysAgo: 4, offsetHours: 2 },
    ],
    challenges: [],
  },
  {
    takeKey: "jup_fork",
    sym: "JUP",
    parentTakeKey: "jup_bull",
    takeDaysAgo: 6,
    endorsements: [{ personIndex: 0, daysAgo: 5, offsetHours: 2 }],
    challenges: [
      {
        personIndex: 1,
        daysAgo: 2,
        offsetHours: 3,
        body: "A month of relative measurement is cleaner, though it still needs an explicit benchmark pair to be falsifiable.",
      },
    ],
  },
];

/* ------------------------------------- seeded prose must agree with its data */

/**
 * A seeded Take's body is human-authored demo content that cites the snapshot it
 * was written against. Two kinds of drift make that content wrong, and both have
 * happened: a hardcoded price that no longer matches the stored snapshot, and a
 * past-tense movement assertion the stored data contradicts ("down sharply over
 * the week" against -0.12%). A reader — or the agent, which reads rival Takes as
 * evidence — is entitled to reject a Take like that, so the seed refuses to write
 * one.
 *
 * Forward-looking language is explicitly allowed: "SOL holds the range low into
 * year end" is falsifiable and asserts nothing about the present.
 */
export interface ProseSnapshot {
  price: number | null;
  change24h: number | null;
  change7d: number | null;
  high24h?: number | null;
  low24h?: number | null;
}

/** Every number the seeded corpus may cite, across tokens it refers to. */
export interface ProseBasket {
  prices: number[];
  change24h: number[];
  change7d: number[];
}

/**
 * A figure the seed derived from stored data without it being one of the
 * snapshot's own change fields — the wrapper basis between two tokens, for
 * instance, which is computed from two observed prices.
 *
 * It has to be declared with the number the seed computed, so a body can cite it
 * only if the seed actually measured it. This is the same rule as the rest of the
 * checker, not an exemption from it: prose may state a number only when the data
 * holds that number.
 */
export interface DerivedFigure {
  /** What the number is, for the failure message (e.g. "NVDAx to NVDAon basis"). */
  label: string;
  kind: "price" | "percent";
  value: number;
}

const UP_WORDS = /\b(up|rose|rise|rises|gain|gains|gained|green|higher|climbed|surged|rallied|advanced|positive)\b/i;
const DOWN_WORDS = /\b(down|fell|fall|falls|dropped|drop|declines?|declined|lower|red|negative|sank|slid|slumped|sold off)\b/i;
const DAY_WORDS = /\b(on the day|today|24h|24-hour|daily)\b/i;
/** Language that claims a big move. A "sharp" week of -0.12% is a contradiction. */
const STRONG_WORDS = /\b(sharply|sharp|steep|steeply|deep|deeply|severe|severely|heavily|plunged|plunge|slumped|slump|sold off|surged|surge|soared|collapsed|collapse|rout)\b/i;
/** Below this, a move is too small for "sharply" to be an honest description. */
const STRONG_MOVE_FLOOR_PCT = 2;
const WEEK_WORDS = /\b(the week|weekly|7d|7-day|this week)\b/i;

const PRICE_TOKEN = /\$\s?([\d,]+(?:\.\d+)?)/g;
const PERCENT_TOKEN = /(-?\d+\.\d+)%/g;

/** The nearest match of `re` to `index`, with its distance. */
function nearestMatch(text: string, re: RegExp, index: number): { start: number; end: number; text: string; dist: number } | null {
  let best: { start: number; end: number; text: string; dist: number } | null = null;
  for (const m of text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`))) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const dist = index < start ? start - index : index > end ? index - end : 0;
    if (!best || dist < best.dist) best = { start, end, text: m[0], dist };
  }
  return best;
}

/** Direction asserted by the nearest direction word to `index`, within `radius`. */
function directionNear(text: string, index: number, radius = 24): 1 | -1 | 0 {
  const up = nearestMatch(text, UP_WORDS, index);
  const down = nearestMatch(text, DOWN_WORDS, index);
  if (!up && !down) return 0;
  if (up && (!down || up.dist < down.dist)) return up.dist <= radius ? 1 : 0;
  if (down && (!up || down.dist < up.dist)) return down.dist <= radius ? -1 : 0;
  return 0;
}

function closeEnough(stated: number, actual: number): boolean {
  // The stated figure has to be a faithful rendering at its own precision, plus a
  // cent of slack for a price printed to two decimals.
  const decimals = (String(stated).split(".")[1] ?? "").length;
  const tolerance = Math.max(0.5 * Math.pow(10, -decimals), Math.abs(actual) * 0.0005) + 1e-9;
  return Math.abs(stated - actual) <= tolerance;
}

/**
 * Check one seeded Take's prose against the snapshot it cites.
 *
 * Returns human-readable problems; an empty array means the prose is consistent
 * with the stored data.
 */
export function checkSeededProse(args: {
  label: string;
  text: string;
  own: ProseSnapshot;
  basket: ProseBasket;
  /** Figures derived from stored data and passed in with their measured values. */
  derived?: DerivedFigure[];
}): string[] {
  const { label, text, own, basket } = args;
  const derived = args.derived ?? [];
  const problems: string[] = [];

  for (const m of text.matchAll(PRICE_TOKEN)) {
    const stated = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(stated)) continue;
    const allowed = [
      own.price,
      own.high24h ?? null,
      own.low24h ?? null,
      ...basket.prices,
      ...derived.filter((d) => d.kind === "price").map((d) => d.value),
    ].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (!allowed.some((v) => closeEnough(stated, v))) {
      problems.push(
        `${label}: states the price $${m[1]}, which is not the stored price (${own.price ?? "none"})`,
      );
    }
  }

  const percentages = [...text.matchAll(PERCENT_TOKEN)].map((m) => ({
    value: Number(m[1]),
    index: m.index ?? 0,
  }));
  const permitted = [
    own.change24h,
    own.change7d,
    ...basket.change24h,
    ...basket.change7d,
    ...derived.filter((d) => d.kind === "percent").map((d) => d.value),
  ].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  for (const p of percentages) {
    // "down 9.12%" writes a magnitude with the sign in words, exactly like the
    // product verifier accepts, so a magnitude matches only when a direction
    // word beside it agrees with the stored sign.
    const direct = permitted.some((v) => closeEnough(p.value, v));
    const dir = directionNear(text, p.index);
    const byMagnitude =
      p.value >= 0 && dir !== 0
        ? permitted.some((v) => closeEnough(p.value, Math.abs(v)) && Math.sign(v) === dir)
        : false;
    if (!direct && !byMagnitude) {
      problems.push(`${label}: states ${p.value.toFixed(2)}%, which no stored snapshot contains`);
    }
  }

  const directionAssertions = (window: "24h" | "7d") => {
    const windowRe = window === "24h" ? DAY_WORDS : WEEK_WORDS;
    const otherRe = window === "24h" ? WEEK_WORDS : DAY_WORDS;
    const actual = window === "24h" ? own.change24h : own.change7d;
    for (const word of text.matchAll(new RegExp(`${UP_WORDS.source}|${DOWN_WORDS.source}`, "gi"))) {
      const index = word.index ?? 0;
      // The window nearest to the direction word decides which move is being
      // asserted: "up 1.42% on the day and down 3.85% on the week" is one claim
      // per window, and the second "down" belongs to the week, not the day.
      // Anchor on the figure the direction word governs, not on the word: in
      // "down 0.79% on the week" the number sits between the adverb and its
      // window, and measuring from the adverb alone makes "on the day" look
      // nearer than it is.
      const figure = nearestMatch(text, PERCENT_TOKEN, index);
      const anchor = figure && figure.dist <= 24 ? figure.start + Math.floor((figure.end - figure.start) / 2) : index;
      const nearest = nearestMatch(text, windowRe, anchor);
      const nearestOther = nearestMatch(text, otherRe, anchor);
      if (!nearest) continue;
      if (nearest.dist > 60) continue;
      if (nearestOther && nearestOther.dist < nearest.dist) continue;

      const isUp = UP_WORDS.test(word[0]);
      const sign = isUp ? 1 : -1;
      if (actual === null || !Number.isFinite(actual)) {
        problems.push(`${label}: asserts a ${window} direction but the snapshot has no ${window} change`);
        continue;
      }
      const strong = nearestMatch(text, STRONG_WORDS, index);
      if (strong && strong.dist <= 40 && Math.abs(actual) < STRONG_MOVE_FLOOR_PCT) {
        problems.push(
          `${label}: calls the ${window} move "${strong.text}" while the stored ${window} change is ${actual.toFixed(2)}%`,
        );
      }
      if (Math.sign(actual) !== sign) {
        problems.push(
          `${label}: says "${word[0]} ... ${nearest.text}" while the stored ${window} change is ${actual.toFixed(2)}%`,
        );
      }
    }
  };
  directionAssertions("24h");
  directionAssertions("7d");

  return problems;
}

/** Build the basket a seeded Take may reference, from the payloads in hand. */
export function proseBasketOf(markets: MarketSnapshotPayload[]): ProseBasket {
  const prices: number[] = [];
  const change24h: number[] = [];
  const change7d: number[] = [];
  for (const m of markets) {
    if (typeof m.current_price === "number") prices.push(m.current_price);
    if (typeof m.price_change_percentage_24h === "number") change24h.push(m.price_change_percentage_24h);
    if (typeof m.price_change_percentage_7d_in_currency === "number") {
      change7d.push(m.price_change_percentage_7d_in_currency);
    }
  }
  return { prices, change24h, change7d };
}

/**
 * A cross-token figure, written as a signed number with no direction word.
 *
 * A Take about JTO that says "SOL is down 3.85% this week" puts a direction word
 * next to the wrong token, which is exactly the ambiguity the consistency check
 * cannot adjudicate. Numbers about another token are printed with their sign and
 * no adverb, so the claim is unambiguous and machine-checkable.
 */
export function signedPercent(pct: number | null | undefined): string {
  if (typeof pct !== "number" || !Number.isFinite(pct)) return "an unavailable change";
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`;
}

/** A price printed the way a person would write it, from the stored value. */
export function formatSeedPrice(v: number | null | undefined): string {
  if (typeof v !== "number" || !Number.isFinite(v)) return "an unavailable price";
  if (v >= 100) return `$${v.toFixed(2)}`;
  if (v >= 1) return `$${v.toFixed(3)}`;
  return `$${Number(v.toPrecision(4))}`;
}
