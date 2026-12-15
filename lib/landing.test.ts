/**
 * The landing page's view model, tested where it can lie.
 *
 * Three things decide whether this page is honest, and each one has a test that
 * goes red when the behaviour is removed:
 *
 *   1. what it does with a figure it cannot read — it must say so, and it must
 *      not print a number in its place;
 *   2. what a Take's chip says when the compiler refuses it — the rejection, not
 *      an empty space that looks like a predicate;
 *   3. that the settlement ledger's own postings sum to zero, so "sums to zero"
 *      is a computed read rather than copy.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  assembleLanding,
  excerptOf,
  horizonLabel,
  pickFeatured,
  predicateOf,
  settlementView,
  stampLabel,
  type LandingInput,
  type LandingSnapshotRow,
} from "./landing";
import type { RecordCounts } from "./counts";
import type { TakeWithMeta, Token } from "./types";
import type { MarketSnapshotPayload } from "./coingecko";

const NOW = Date.parse("2026-12-15T05:00:00Z");

function token(over: Partial<Token> & { symbol: string }): Token {
  return {
    id: `tok_${over.symbol}`,
    network: "solana-mainnet-beta",
    address: `addr_${over.symbol}`,
    name: `${over.symbol} name`,
    coingecko_id: `${over.symbol.toLowerCase()}-id`,
    decimals: 8,
    metadata_source: "coingecko",
    is_demo: false,
    asset_class: "tokenized_equity",
    underlying_symbol: over.symbol.replace(/on$|x$/, ""),
    ...over,
  };
}

function payload(over: Partial<MarketSnapshotPayload> = {}): MarketSnapshotPayload {
  return {
    id: "cg",
    symbol: "X",
    name: "X",
    current_price: 100,
    market_cap: 1_000_000,
    market_cap_rank: 1,
    fully_diluted_valuation: null,
    total_volume: 500_000,
    high_24h: 101,
    low_24h: 99,
    price_change_percentage_24h: -2.5,
    price_change_percentage_7d_in_currency: -6.5,
    circulating_supply: 1,
    total_supply: 1,
    max_supply: null,
    ath: 120,
    ath_change_percentage: -10,
    last_updated: "2026-12-15T03:35:56Z",
    ...over,
  };
}

function snapshotRow(over: Partial<LandingSnapshotRow> & { token: Token }): LandingSnapshotRow {
  return {
    payload: payload(),
    observedAt: "2026-12-15T03:34:40Z",
    retrievedAt: "2026-12-15T03:35:56Z",
    provider: "CoinGecko",
    ...over,
  };
}

function take(over: Partial<TakeWithMeta> & { id: string; title: string }): TakeWithMeta {
  return {
    token_id: "tok_NVDAx",
    author_type: "human",
    author_id: "acc_1",
    body: "NVDAx trades at $124.20 and the claim is about timing rather than direction.",
    stance: "bullish",
    horizon_type: "duration",
    horizon_value: "28",
    horizon_at: "2027-01-12T03:35:56Z",
    invalidation_conditions_json: JSON.stringify(["a week of matching moves"]),
    forecast_spec_json: JSON.stringify({ metric: "price_usd", operator: ">=", target: 134.14, quote_unit: "USD" }),
    forecast_compiled_json: null,
    baseline_snapshot_id: null,
    status: "open",
    parent_take_id: null,
    version_of_take_id: null,
    is_demo: false,
    created_at: "2026-12-15T03:35:56Z",
    author_name: null,
    author_wallet: null,
    token_symbol: "NVDAx",
    token_name: "NVIDIA xStock",
    token_address: "addr_NVDAx",
    token_network: "solana-mainnet-beta",
    coingecko_id: "nvidia-xstock",
    endorsement_count: 2,
    challenge_count: 1,
    fork_count: 1,
    baseline_price: 124.2,
    baseline_retrieved_at: "2026-12-15T03:35:56Z",
    last_activity_at: "2026-12-15T03:35:56Z",
    agent_name: null,
    agent_operator_name: null,
    ...over,
  };
}

/**
 * The record's size, supplied as `lib/counts.ts` would read it.
 *
 * The page no longer counts the rows it fetched, so every fixture has to say
 * what the record holds. The defaults match this fixture's two root Takes and
 * three equity instruments.
 */
function counts(over: Partial<RecordCounts> = {}): RecordCounts {
  return {
    instruments: {
      stored: 3,
      devnet: 0,
      market: 3,
      equities: 3,
      crypto: 0,
      unreadable: 0,
      withRead: 3,
      withPoolRead: 1,
    },
    takes: {
      roots: 2,
      forks: 0,
      revisions: 0,
      onRecord: 2,
      open: 2,
      openRoots: 2,
      resolved: 0,
      withdrawn: 0,
      superseded: 0,
      challenges: 0,
      replies: 0,
    },
    ...over,
  };
}

function input(over: Partial<LandingInput> = {}): LandingInput {
  const nvdax = token({ symbol: "NVDAx" });
  const nvdaon = token({ symbol: "NVDAon" });
  const equity = token({ symbol: "TSLAx" });
  return {
    snapshots: [
      snapshotRow({ token: nvdax, payload: payload({ current_price: 124.2 }) }),
      snapshotRow({ token: nvdaon, payload: payload({ current_price: 124.59 }) }),
      snapshotRow({ token: equity, payload: payload({ current_price: 363.62 }) }),
    ],
    takes: [
      take({ id: "t1", title: "NVDAx reprices the US session after it closes" }),
      take({ id: "t2", title: "A second claim", endorsement_count: 0, challenge_count: 0, fork_count: 0 }),
    ],
    counts: counts(),
    pools: [
      { symbol: "NVDAx", poolName: "NVDAx / USDC", reserveUsd: 2_204_781, volume24hUsd: 1_874_914, provider: "GeckoTerminal", retrievedAt: "2026-12-15T03:35:56Z" },
    ],
    closes: new Map([
      [nvdax.id, [{ t: NOW - 86_400_000, p: 128 }, { t: NOW, p: 124.2 }]],
      [nvdaon.id, [{ t: NOW - 86_400_000, p: 128.2 }, { t: NOW, p: 124.59 }]],
    ]),
    recordedSettlement: null,
    pots: new Map(),
    nowMs: NOW,
    ...over,
  };
}

test("the page reads every figure from the rows it was given", () => {
  const view = assembleLanding(input());
  assert.equal(view.quotes.length, 3);
  assert.equal(view.capturedAt, "2026-12-15T03:35:56Z");
  assert.equal(view.facts.instruments?.market, 3);
  assert.equal(view.facts.instruments?.equities, 3);
  assert.equal(view.facts.instruments?.crypto, 0);
  assert.equal(view.facts.rakePct, 20);
  assert.equal(view.facts.disputeWindowHours, 72);
  assert.equal(view.takes?.open, 2);
  assert.equal(view.feedLength, 2);
});

test("a token with no price is listed as unreadable, never dropped without a word", () => {
  const nvdax = token({ symbol: "NVDAx" });
  const broken = token({ symbol: "CRCLx" });
  const view = assembleLanding(
    input({
      snapshots: [
        snapshotRow({ token: nvdax }),
        snapshotRow({ token: broken, payload: null }),
        snapshotRow({ token: token({ symbol: "GOOGLx" }), payload: payload({ current_price: null }) }),
      ],
    }),
  );
  assert.deepEqual(view.quotes.map((q) => q.symbol), ["NVDAx"]);
  assert.deepEqual(
    view.unreadable.map((u) => u.symbol),
    ["CRCLx", "GOOGLx"],
  );
  assert.equal(view.unreadable[0].why, "no stored market snapshot");
  assert.equal(view.unreadable[1].why, "stored snapshot carries no price");
});

test("an empty database degrades every surface without inventing a figure", () => {
  const view = assembleLanding(
    input({
      snapshots: [],
      takes: [],
      pools: [],
      closes: new Map(),
      counts: counts({
        instruments: { stored: 0, devnet: 0, market: 0, equities: 0, crypto: 0, unreadable: 0, withRead: 0, withPoolRead: 0 },
        takes: { roots: 0, forks: 0, revisions: 0, onRecord: 0, open: 0, openRoots: 0, resolved: 0, withdrawn: 0, superseded: 0, challenges: 0, replies: 0 },
      }),
    }),
  );
  assert.deepEqual(view.quotes, []);
  assert.equal(view.capturedAt, null);
  assert.equal(view.featured, null);
  assert.deepEqual(view.feed, []);
  assert.equal(view.basis, null);
  assert.equal(view.depth, null);
  assert.equal(view.facts.instruments?.market, 0);
  assert.equal(view.takes?.onRecord, 0);
  // The settlement section still explains the rule, and still says it is an illustration.
  assert.equal(view.settlement.kind, "illustration");
  assert.equal(view.settlement.sumsToZero, true);
});

test("the featured Take is the most engaged root Take with a forecast and an invalidation condition", () => {
  const quiet = take({ id: "quiet", title: "Quiet", endorsement_count: 0, challenge_count: 0, fork_count: 0 });
  const loudNoForecast = take({
    id: "loud",
    title: "Loud but not evaluable",
    forecast_spec_json: null,
    endorsement_count: 40,
    challenge_count: 10,
    fork_count: 5,
  });
  const loudNoInvalidation = take({
    id: "no-invalidation",
    title: "Loud but no falsifier",
    invalidation_conditions_json: JSON.stringify([]),
    endorsement_count: 30,
  });
  const qualifying = take({ id: "q", title: "Qualifies", endorsement_count: 2 });
  const fork = take({ id: "fork", title: "A fork", parent_take_id: "q", endorsement_count: 99 });

  assert.equal(pickFeatured([quiet, loudNoForecast, loudNoInvalidation, qualifying, fork])?.id, "q");
});

test("a Take with no forecast says so in words rather than showing an empty chip", () => {
  const none = predicateOf({ forecast_spec_json: null, horizon_at: "2027-01-12T00:00:00Z", created_at: "2026-12-15T00:00:00Z" });
  assert.equal(none.kind, "not_evaluable");
  assert.equal(none.summary, "no forecast declared");
  assert.doesNotMatch(none.summary, /_/, "the chip carries no enum value");
});

test("a Take whose forecast the compiler refuses carries the rejection, not a predicate", () => {
  const bad = predicateOf({
    forecast_spec_json: JSON.stringify({ metric: "not_a_metric", operator: ">=", target: 1, quote_unit: "USD" }),
    horizon_at: "2027-01-12T00:00:00Z",
    created_at: "2026-12-15T00:00:00Z",
  });
  assert.equal(bad.kind, "not_evaluable");
  // The rejection reads as words: the compiler's own code stays out of the copy.
  assert.match(bad.summary, /did not compile: unknown metric/);
  assert.doesNotMatch(bad.summary, /unknown_metric/);
});

test("a compilable forecast reads as the predicate the app itself prints", () => {
  const good = predicateOf({
    forecast_spec_json: JSON.stringify({ metric: "price_usd", operator: ">=", target: 134.14, quote_unit: "USD" }),
    horizon_at: "2027-01-12T00:00:00Z",
    created_at: "2026-12-15T00:00:00Z",
  });
  assert.equal(good.kind, "compiled");
  assert.match(good.summary, /134\.14/);
});

test("the horizon label is measured between the Take's own two timestamps", () => {
  assert.equal(horizonLabel("2027-01-12T03:35:56Z", "2026-12-15T03:35:56Z", NOW), "28-day horizon");
  assert.equal(horizonLabel("2026-12-01T00:00:00Z", "2026-11-01T00:00:00Z", NOW), "horizon passed");
  assert.equal(horizonLabel("not-a-date", "2026-12-15T00:00:00Z", NOW), "horizon unreadable");
});

test("an excerpt cuts on a word boundary and only marks text it actually shortened", () => {
  const short = "One line.";
  assert.equal(excerptOf(short, 40), short);
  const long = "NVDAx trades on the on-chain day and the claim is about timing rather than direction.";
  const cut = excerptOf(long, 40);
  assert.ok(cut.endsWith("…"));
  assert.ok(!cut.includes("  "));
  assert.ok(long.startsWith(cut.slice(0, -1)));
  assert.ok(!/[\s,;:.—-]…$/.test(cut), "no dangling punctuation before the ellipsis");
});

test("a fixture row is labelled as a fixture, never as a provider read", () => {
  const view = assembleLanding(
    input({
      snapshots: [
        snapshotRow({ token: token({ symbol: "JUP", asset_class: "crypto", underlying_symbol: null }), provider: "demo-fixture" }),
      ],
      counts: counts({
        instruments: { stored: 1, devnet: 0, market: 1, equities: 0, crypto: 1, unreadable: 0, withRead: 1, withPoolRead: 0 },
      }),
    }),
  );
  assert.equal(view.quotes[0].fixture, true);
  assert.equal(view.facts.instruments?.crypto, 1);
});

test("the basis is the signed gap between two stored wrapper prices", () => {
  const view = assembleLanding(input());
  assert.ok(view.basis);
  assert.equal(view.basis!.underlying, "NVDA");
  assert.equal(view.basis!.a.symbol, "NVDAx", "the deeper stored pool is the left column");
  assert.equal(view.basis!.b.symbol, "NVDAon");
  const expected = ((124.2 - 124.59) / 124.59) * 100;
  assert.ok(Math.abs(view.basis!.gapPct - expected) < 1e-9);
  assert.ok(view.basis!.gapPct < 0, "NVDAx sits below NVDAon at this capture");
  assert.equal(view.basis!.a.poolReads, 1);
  assert.equal(view.basis!.b.poolReads, 0);
  assert.equal(view.basis!.series.a.length, 2);
});

test("the index entry takes the deepest stored pool and says which pool it is", () => {
  const view = assembleLanding(input());
  assert.ok(view.depth);
  assert.equal(view.depth!.symbol, "NVDAx");
  assert.equal(view.depth!.poolName, "NVDAx / USDC");
  assert.equal(view.depth!.reserveUsd, 2_204_781);
  assert.equal(view.depth!.provider, "GeckoTerminal");
});

test("a notional pot renders only when the Take's pool actually holds deposits", () => {
  const withPot = assembleLanding(
    input({ pots: new Map([["t1", { total: 1000, yes: 620, no: 380 }]]) }),
  );
  assert.equal(withPot.featured!.notionalPot, "1,000.00");
  assert.deepEqual(withPot.featuredPot, { total: 1000, yes: 620, no: 380 });

  const withoutPot = assembleLanding(input());
  assert.equal(withoutPot.featured!.notionalPot, null);
  assert.equal(withoutPot.featuredPot, null);
});

test("the settlement ledger's postings sum to zero, computed from the rows it prints", () => {
  const s = settlementView(null, NOW);
  assert.equal(s.kind, "illustration");
  assert.equal(s.sumsToZero, true);
  const values = s.rows.map((r) => Number(r.value.replace(/,/g, "")));
  assert.equal(s.rows.length, 4);
  assert.equal(values[0], -1000);
  assert.equal(values[1], 924);
  assert.equal(values[2], 76);
  assert.equal(values[3], 0);
  assert.equal(Math.round((values[0] + values[1] + values[2] + values[3]) * 100) / 100, 0);
});

test("a stored settlement is reported as recorded, and its payout plus rake is the pot", () => {
  const recorded = settlementView(
    {
      policy: "tc-pool-1",
      distribution: {
        policy: "tc-pool-1",
        kind: "sweep",
        outcome: "met",
        winning_side: "yes",
        rake_bps: 2000,
        totals: { yes: "620.000000", no: "380.000000", pot: "1000.000000" },
        swept: "304.000000",
        rake: "76.000000",
        payouts: [{ account_id: "acc_a", deposited: "620.000000", swept_share: "304.000000", payout: "924.000000" }],
        lines: [],
        forfeited: [],
        refunds: [],
      },
    },
    NOW,
  );
  assert.equal(recorded.kind, "recorded");
  assert.equal(recorded.sumsToZero, true);
  assert.equal(recorded.rows[1].value, "+924.00");
});

test("a retrieval stamp is printed as a date and a clock, not a bare timestamp", () => {
  assert.equal(stampLabel("2026-12-15T03:35:56Z"), "15 Dec 2026, 03:35:56 UTC");
  assert.equal(stampLabel(null), "no stored read");
  assert.equal(stampLabel("nonsense"), "no stored read");
});
