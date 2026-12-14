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
 * Offline fallback market rows used when CoinGecko is unreachable at seed time
 * so `npm run seed` works with zero live provider calls (#40).
 */
export const EMBEDDED_DEMO_MARKETS: Record<string, MarketSnapshotPayload> = {
  solana: {
    id: "solana",
    symbol: "sol",
    name: "Solana",
    current_price: 142.08,
    market_cap: 68_200_000_000,
    market_cap_rank: 6,
    fully_diluted_valuation: 84_500_000_000,
    total_volume: 3_120_000_000,
    high_24h: 145.4,
    low_24h: 138.9,
    price_change_percentage_24h: 1.42,
    price_change_percentage_7d_in_currency: -3.85,
    circulating_supply: 480_000_000,
    total_supply: 595_000_000,
    max_supply: null,
    ath: 293.31,
    ath_change_percentage: -51.56,
    last_updated: null,
  },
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
  "jito-governance-token": {
    id: "jito-governance-token",
    symbol: "jto",
    name: "Jito",
    current_price: 2.64,
    market_cap: 765_000_000,
    market_cap_rank: 95,
    fully_diluted_valuation: 2_640_000_000,
    total_volume: 64_000_000,
    high_24h: 2.75,
    low_24h: 2.58,
    price_change_percentage_24h: -2.45,
    price_change_percentage_7d_in_currency: -9.12,
    circulating_supply: 289_770_000,
    total_supply: 1_000_000_000,
    max_supply: 1_000_000_000,
    ath: 6.01,
    ath_change_percentage: -56.07,
    last_updated: null,
  },
  "pyth-network": {
    id: "pyth-network",
    symbol: "pyth",
    name: "Pyth Network",
    current_price: 0.348,
    market_cap: 1_260_000_000,
    market_cap_rank: 62,
    fully_diluted_valuation: 3_480_000_000,
    total_volume: 58_000_000,
    high_24h: 0.356,
    low_24h: 0.339,
    price_change_percentage_24h: 1.88,
    price_change_percentage_7d_in_currency: 3.21,
    circulating_supply: 3_620_000_000,
    total_supply: 10_000_000_000,
    max_supply: 10_000_000_000,
    ath: 1.15,
    ath_change_percentage: -69.74,
    last_updated: null,
  },
  helium: {
    id: "helium",
    symbol: "hnt",
    name: "Helium",
    current_price: 5.92,
    market_cap: 1_040_000_000,
    market_cap_rank: 74,
    fully_diluted_valuation: 1_320_000_000,
    total_volume: 21_500_000,
    high_24h: 6.05,
    low_24h: 5.79,
    price_change_percentage_24h: 0.65,
    price_change_percentage_7d_in_currency: 1.94,
    circulating_supply: 175_675_000,
    total_supply: 223_000_000,
    max_supply: 223_000_000,
    ath: 54.88,
    ath_change_percentage: -89.21,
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
  SOL: [
    0.94, 0.955, 0.97, 0.96, 0.985, 1.02, 1.045, 1.03, 1.055, 1.08,
    1.07, 1.06, 1.05, 1.04, 1.025, 1.01, 1.035, 1.05, 1.04, 1.02,
    1.03, 1.045, 1.06, 1.04, 1.025, 1.015, 0.995, 0.985, 0.992, 1.0,
  ],
  JUP: [
    0.91, 0.92, 0.905, 0.93, 0.95, 0.99, 1.03, 1.06, 1.04, 1.02,
    1.05, 1.08, 1.09, 1.07, 1.04, 1.02, 1.01, 0.99, 1.02, 1.05,
    1.07, 1.06, 1.05, 1.03, 1.02, 1.0, 0.98, 0.975, 0.988, 1.0,
  ],
  JTO: [
    1.14, 1.15, 1.13, 1.11, 1.12, 1.1, 1.08, 1.09, 1.07, 1.06,
    1.08, 1.05, 1.04, 1.03, 1.05, 1.07, 1.06, 1.04, 1.03, 1.05,
    1.08, 1.1, 1.09, 1.07, 1.05, 1.04, 1.03, 1.02, 1.015, 1.0,
  ],
  PYTH: [
    0.88, 0.89, 0.875, 0.895, 0.91, 0.905, 0.92, 0.935, 0.95, 0.94,
    0.93, 0.945, 0.96, 0.955, 0.97, 0.985, 0.975, 0.96, 0.95, 0.965,
    0.97, 0.96, 0.968, 0.975, 0.98, 0.972, 0.985, 0.99, 0.995, 1.0,
  ],
  HNT: [
    0.96, 0.95, 0.97, 0.98, 0.975, 0.99, 1.01, 1.0, 0.985, 0.97,
    0.96, 0.975, 0.99, 1.0, 1.015, 1.02, 1.01, 0.995, 0.98, 0.985,
    0.99, 0.98, 0.975, 0.985, 0.99, 0.995, 1.005, 0.992, 0.997, 1.0,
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

  const curve = MULTIPLIERS_BY_SYMBOL[sym.toUpperCase()] ?? MULTIPLIERS_BY_SYMBOL.SOL;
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
 * Clustered 30-day engagement schedule across SOL, JUP, JTO, and PYTH (#40).
 *
 * Designed with realistic bursts and quiet stretches while guaranteeing strict
 * causal ordering: every fork is after its parent Take, and every endorsement
 * or challenge is strictly after the Take it attaches to.
 */
export const DEMO_ENGAGEMENT_PLAN: readonly DemoEngagementPlan[] = [
  {
    takeKey: "sol_bull",
    sym: "SOL",
    takeDaysAgo: 26,
    endorsements: [
      { personIndex: 0, daysAgo: 25, offsetHours: 2 },
      { personIndex: 1, daysAgo: 24, offsetHours: 5 },
      { personIndex: 2, daysAgo: 18, offsetHours: 4 },
    ],
    challenges: [
      {
        personIndex: 2,
        daysAgo: 23,
        offsetHours: 3,
        body: "The evidence cited is a price snapshot and a direction. It does not establish that sellers are exhausted — that is an interpretation layered on top. I am not disputing the price, only the inference.",
      },
      {
        personIndex: 1,
        daysAgo: 15,
        offsetHours: 6,
        body: "Demo challenge: two weeks in, range-low bounces have faded on lower turnover. Worth watching whether the 21-day horizon is too short.",
      },
    ],
  },
  {
    takeKey: "sol_fork",
    sym: "SOL",
    parentTakeKey: "sol_bull",
    takeDaysAgo: 18,
    endorsements: [
      { personIndex: 1, daysAgo: 17, offsetHours: 1 },
      { personIndex: 0, daysAgo: 14, offsetHours: 4 },
    ],
    challenges: [],
  },
  {
    takeKey: "sol_neutral",
    sym: "SOL",
    takeDaysAgo: 7,
    endorsements: [
      { personIndex: 2, daysAgo: 6, offsetHours: 3 },
      { personIndex: 0, daysAgo: 3, offsetHours: 2 },
    ],
    challenges: [
      {
        personIndex: 0,
        daysAgo: 5,
        offsetHours: 1,
        body: "Demo challenge: calling a range after three weeks of chop is descriptive, but a 10% downside buffer still carries directional exposure.",
      },
    ],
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
        body: "Demo challenge: single-day relative strength against a weak basket reverses frequently at this liquidity tier.",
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
        body: "Demo challenge: four weeks of relative measurement is cleaner, though it still needs an explicit benchmark pair.",
      },
    ],
  },
  {
    takeKey: "jto_bear",
    sym: "JTO",
    takeDaysAgo: 20,
    endorsements: [
      { personIndex: 2, daysAgo: 19, offsetHours: 4 },
      { personIndex: 1, daysAgo: 13, offsetHours: 2 },
      { personIndex: 0, daysAgo: 6, offsetHours: 5 },
    ],
    challenges: [
      {
        personIndex: 0,
        daysAgo: 16,
        offsetHours: 3,
        body: "Demo challenge: a weekly print this small often reflects thin liquidity rather than a durable fundamental break.",
      },
      {
        personIndex: 1,
        daysAgo: 4,
        offsetHours: 1,
        body: "Demo challenge: trailing-week outperformance against SOL is noisy if SOL itself sells off.",
      },
    ],
  },
  {
    takeKey: "pyth_neutral",
    sym: "PYTH",
    takeDaysAgo: 15,
    endorsements: [
      { personIndex: 0, daysAgo: 14, offsetHours: 2 },
      { personIndex: 2, daysAgo: 8, offsetHours: 4 },
    ],
    challenges: [
      {
        personIndex: 1,
        daysAgo: 10,
        offsetHours: 2,
        body: "Demo challenge: beta divergence over one session is rarely statistically meaningful without volume confirmation.",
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
}): string[] {
  const { label, text, own, basket } = args;
  const problems: string[] = [];

  for (const m of text.matchAll(PRICE_TOKEN)) {
    const stated = Number(m[1].replace(/,/g, ""));
    if (!Number.isFinite(stated)) continue;
    const allowed = [
      own.price,
      own.high24h ?? null,
      own.low24h ?? null,
      ...basket.prices,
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
