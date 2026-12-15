/**
 * The token page's honesty rules, as reads.
 *
 * Every assertion here is a property the page must hold when the database says
 * something inconvenient: a token with no Takes, a token with no stored market
 * read, a token whose only activity is one sourced event. Those states cannot be
 * reached reliably against a live database, so the view model is assembled from
 * fixtures and the page is rendered from it, the same way `ceramic-render.test.ts`
 * checks the landing page.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ConvictionChart } from "../components/conviction-chart";
import { visibleText } from "../eval/visible-text.mjs";
import { renderedEmDashes } from "./copy-guard";
import { timelinePopulations } from "./market-population";
import { TokenPageBody } from "../components/ceramic/token-page-view";
import { NOTIONAL_LABEL } from "./pool-view";
import {
  assembleTokenPage,
  marketFigures,
  parseTakeSort,
  sortTakes,
  toTokenPageTake,
  type TokenPageInput,
  type TokenPageMarketRead,
} from "./token-page";
import type { FeedItem, TokenFeedCounts } from "./feed";
import type { TakeCounts } from "./counts";
import type { Evaluation, TakeWithMeta, Token } from "./types";
import type { PoolContextView } from "./pools";
import type { ConvictionChartModel } from "./conviction";

const NOW = Date.parse("2026-12-15T05:00:00Z");

function token(over: Partial<Token> = {}): Token {
  return {
    id: "tok_JUP",
    network: "solana-mainnet-beta",
    address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    symbol: "JUP",
    name: "Jupiter",
    coingecko_id: "jupiter-exchange-solana",
    decimals: 6,
    metadata_source: "coingecko",
    is_demo: false,
    asset_class: "crypto",
    underlying_symbol: null,
    ...over,
  };
}

function take(id: string, over: Partial<TakeWithMeta> = {}): TakeWithMeta {
  return {
    id,
    token_id: "tok_JUP",
    author_type: "human",
    author_id: "acc_1",
    title: "JUP fees do not follow volume the way the deck claims",
    body: "Observed: volume fell 18% week over week while the take-deck said fees were holding. Interpretation: the fee switch is priced for volume that is not there.",
    stance: "bearish",
    horizon_type: "duration",
    horizon_value: "28",
    horizon_at: "2027-01-12T00:00:00Z",
    invalidation_conditions_json: JSON.stringify(["fees grow for a full month", "volume recovers above the 30 day mean"]),
    forecast_spec_json: JSON.stringify({ metric: "price_usd", operator: "<", target: 0.16, quote_unit: "USD" }),
    forecast_compiled_json: null,
    baseline_snapshot_id: null,
    status: "open",
    parent_take_id: null,
    version_of_take_id: null,
    is_demo: false,
    created_at: "2026-12-14T00:00:00Z",
    author_name: "0xada…9f2c",
    author_wallet: null,
    token_symbol: "JUP",
    token_name: "Jupiter",
    token_address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    token_network: "solana-mainnet-beta",
    coingecko_id: "jupiter-exchange-solana",
    endorsement_count: 3,
    challenge_count: 1,
    fork_count: 0,
    baseline_price: 0.19,
    baseline_retrieved_at: "2026-12-14T00:00:00Z",
    last_activity_at: "2026-12-14T12:00:00Z",
    agent_name: null,
    agent_operator_name: null,
    ...over,
  };
}

function market(over: Partial<TokenPageMarketRead> = {}): TokenPageMarketRead {
  return {
    provider: "CoinGecko",
    freshness: "cached",
    retrievedAt: "2026-12-15T04:59:00Z",
    observedAt: "2026-12-15T04:55:00Z",
    error: null,
    priceUsd: 0.1831,
    change24hPct: -8.44,
    change7dPct: -9.6,
    marketCapUsd: 608_030_000,
    volume24hUsd: 39_580_000,
    ...over,
  };
}

const COUNTS: TokenFeedCounts = {
  rootTakes: 2,
  events: 2,
  marketUpdates: 80,
  marketDays: 28,
  challenges: 2,
  forks: 1,
  endorsements: 6,
};

const POOLS: PoolContextView = {
  provider: "GeckoTerminal",
  sourceEndpoint: null,
  freshness: "cached",
  retrievedAt: "2026-12-15T04:58:00Z",
  deepestPool: {
    poolAddress: "pool_1",
    poolName: "JUP / USDC",
    dex: "Orca",
    reserveInUsd: 4_120_000,
    volume24hUsd: 1_180_000,
    observedAt: "2026-12-15T04:50:00Z",
  },
  pools: [
    {
      poolAddress: "pool_1",
      poolName: "JUP / USDC",
      dex: "Orca",
      reserveInUsd: 4_120_000,
      volume24hUsd: 1_180_000,
      observedAt: "2026-12-15T04:50:00Z",
    },
    {
      poolAddress: "pool_2",
      poolName: "JUP / SOL",
      dex: "Raydium",
      reserveInUsd: 900_000,
      volume24hUsd: 220_000,
      observedAt: "2026-12-15T04:50:00Z",
    },
  ],
  error: null,
};

function marketDay(
  day: string,
  changePct: number | null,
  prior: { priceUsd: number; provider: string; sourceEndpoint: string; at: string } | null = null,
  priorSeam = false,
): Extract<FeedItem, { kind: "market_update" }> {
  const at = `${day}T23:59:00Z`;
  const update = {
    snapshotId: `snap_${day}`,
    provider: "CoinGecko",
    sourceEndpoint: "/coins/markets",
    retrievedAt: at,
    observedAt: at,
    ageSeconds: 60,
    stale: false,
    priceUsd: 0.1831,
    change24hPct: changePct,
    volume24hUsd: 39_000_000,
    marketCapUsd: 608_000_000,
  };
  return {
    kind: "market_update",
    id: `market-day:${day}`,
    at,
    provenance: {
      kind: "sourced",
      provider: "CoinGecko",
      sourceEndpoint: "/coins/markets",
      sourceRef: null,
      sourceUrl: null,
      observedAt: at,
      retrievedAt: at,
      isDemo: false,
    },
    day: {
      day,
      windowStart: `${day}T00:00:00Z`,
      windowEnd: `${day}T23:59:59Z`,
      observations: 14,
      first: update,
      last: update,
      prior: prior
        ? {
            snapshotId: `snap_prior_${day}`,
            provider: prior.provider,
            sourceEndpoint: prior.sourceEndpoint,
            retrievedAt: prior.at,
            observedAt: prior.at,
            ageSeconds: 60,
            stale: false,
            priceUsd: prior.priceUsd,
            change24hPct: null,
            volume24hUsd: null,
            marketCapUsd: null,
          }
        : null,
      intervalSeconds: prior ? 86_400 : null,
      changePct,
      priorSeam,
    },
    update,
  };
}

function eventItem(id: string): FeedItem {
  return {
    kind: "token_event",
    id,
    at: "2026-12-13T10:00:00Z",
    provenance: {
      kind: "sourced",
      provider: "Solana Foundation",
      sourceEndpoint: null,
      sourceRef: "ref_1",
      sourceUrl: "https://example.org/notice",
      observedAt: "2026-12-13T09:00:00Z",
      retrievedAt: "2026-12-13T10:00:00Z",
      isDemo: false,
    },
    event: {
      id,
      token_id: "tok_JUP",
      event_type: "governance",
      title: "On-chain supply is 1,483,132,223.52 JUP",
      summary: "A supply read from the mint account and its authority.",
      source_provider: "Solana Foundation",
      source_ref: "ref_1",
      source_url: "https://example.org/notice",
      occurred_at: "2026-12-13T09:00:00Z",
      published_at: null,
      retrieved_at: "2026-12-13T10:00:00Z",
      payload_json: null,
      is_demo: false,
    },
  };
}

function takeItem(t: TakeWithMeta): FeedItem {
  return {
    kind: "take",
    id: t.id,
    at: t.created_at,
    provenance: {
      kind: "attributed",
      authorType: t.author_type,
      authorId: t.author_id,
      authorName: t.author_name,
      authorWallet: null,
      agentName: t.agent_name,
      agentOperatorName: t.agent_operator_name,
      publishedAt: t.created_at,
      isDemo: false,
    },
    linkedEventIds: [],
    take: t,
  };
}

/**
 * The token's Take figures, supplied as `lib/counts.ts` reads them.
 *
 * The page no longer counts the rows it fetched: `rows` is capped for display, so
 * a figure derived from it is a count of the view. The default here is the two
 * root Takes below.
 */
function takeCounts(over: Partial<TakeCounts> = {}): TakeCounts {
  return {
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
    ...over,
  };
}

function baseInput(over: Partial<TokenPageInput> = {}): TokenPageInput {
  return {
    token: token(),
    nowMs: NOW,
    market: market(),
    series: [
      { t: NOW - 86_400_000, p: 0.198 },
      { t: NOW, p: 0.1831 },
    ],
    seriesNote: null,
    takes: [take("t1"), take("t2", { stance: "bullish", title: "JUP is the cheapest venue in the stack", endorsement_count: 7 })],
    takeCounts: takeCounts(),
    counts: COUNTS,
    evaluations: new Map(),
    pots: new Map(),
    timeline: [marketDay("2026-12-14", -8.44), eventItem("ev1"), takeItem(take("t1")), takeItem(take("t2"))],
    marketRowsOmitted: 0,
    marketPopulations: { readDays: 1, fixtureDays: 0 },
    pools: POOLS,
    wrapper: null,
    profile: null,
    sort: "latest",
    ...over,
  };
}

/** A conviction model with one price segment and one engagement point. */
function convictionModel(over: Record<string, unknown> = {}): ConvictionChartModel {
  const start = "2026-11-16T00:00:00.000Z";
  const day = "2026-12-14";
  return {
    window: { kind: 30, label: "last 30 days", startIso: start, endIso: "2026-12-15T00:00:00.000Z", days: 30, truncatedToHistory: false },
    empty: false,
    emptyReason: null,
    daily: [{ day, takes: 1, endorsements: 2, challenges: 1, forks: 0, total: 4 }],
    counts: { takes: 1, endorsements: 2, challenges: 1, forks: 0 },
    price: {
      segments: [[{ t: Date.parse(start), index: 100 }, { t: Date.parse("2026-12-14T00:00:00.000Z"), index: 96 }]],
      points: [{ t: Date.parse(start), index: 100 }, { t: Date.parse("2026-12-14T00:00:00.000Z"), index: 96 }],
      breaks: 0,
    },
    engagement: {
      mode: "rolling",
      spanDays: 7,
      points: [{ t: Date.parse("2026-12-14T00:00:00.000Z"), index: 120, value: 4 }],
      base: 0,
      leadInDays: 0,
    },
    omitted: [],
    ...over,
  } as ConvictionChartModel;
}

const render = (input: TokenPageInput, conviction: ConvictionChartModel = convictionModel()) =>
  renderToStaticMarkup(createElement(TokenPageBody, { view: assembleTokenPage(input), conviction, nowMs: NOW }));

/* ------------------------------------------------------------------ sorts */

test("the count line reads the record, not the page of rows", () => {
  // Twelve rows on record, two of them fetched for the list: the defect was a
  // page printing the fetched length as the record ("5 root Takes" over five
  // rendered rows), which named the display and called it the record.
  const view = assembleTokenPage(
    baseInput({
      takeCounts: takeCounts({ roots: 11, forks: 1, onRecord: 12, open: 9, openRoots: 8 }),
    }),
  );
  assert.equal(view.takes.rows.length, 2);
  assert.equal(view.factsLine, "9 open of 12 on record");
  const text = visibleText(render(baseInput({ takeCounts: takeCounts({ roots: 11, forks: 1, onRecord: 12, open: 9, openRoots: 8 }) })));
  assert.ok(text.includes("11 root Takes and 1 fork"), "the split is named once, beside the list");
  assert.ok(text.includes("9 open of 12 on record"), "the count line prints the record's figures");
  assert.ok(!text.includes("2 root Takes"), "the page of rows is never printed as the record");
});

test("the two sorts order the same Takes by recency and by attention", () => {
  const takes = [
    take("old", { created_at: "2026-12-01T00:00:00Z", endorsement_count: 0 }),
    take("new", { created_at: "2026-12-14T00:00:00Z", endorsement_count: 9 }),
  ];
  assert.deepEqual(
    sortTakes(takes, "latest").map((t) => t.id),
    ["new", "old"],
  );
  assert.deepEqual(
    sortTakes(takes, "active").map((t) => t.id),
    ["new", "old"],
  );
  const quiet = [take("loud", { created_at: "2026-12-01T00:00:00Z", endorsement_count: 12 }), take("fresh", { created_at: "2026-12-14T00:00:00Z" })];
  assert.deepEqual(
    sortTakes(quiet, "active").map((t) => t.id),
    ["loud", "fresh"],
    "attention, not recency, orders the active sort",
  );
  assert.deepEqual(sortTakes(quiet, "latest").map((t) => t.id), ["fresh", "loud"]);
});

test("an unknown sort falls back to newest rather than throwing", () => {
  assert.equal(parseTakeSort(undefined), "latest");
  assert.equal(parseTakeSort(["active"]), "active");
  assert.equal(parseTakeSort("engagement"), "latest");
});

/* ------------------------------------------------------------- evaluation */

test("a Take with no evaluation row is open, with the horizon named", () => {
  const view = assembleTokenPage(baseInput({ takes: [take("t1")] }));
  const row = view.takes.rows[0];
  assert.equal(row.evaluation.key, "open");
  assert.match(row.evaluation.detail, /closes 2027-01-12/);
});

test("a Take whose horizon has passed is not reported as open", () => {
  const view = assembleTokenPage(baseInput({ takes: [take("t1", { horizon_at: "2026-12-01T00:00:00Z" })] }));
  assert.equal(view.takes.rows[0].evaluation.key, "horizon_passed");
  assert.match(view.takes.rows[0].evaluation.detail, /no evaluation is stored/);
});

test("an evaluation row shows its own result and observed value, never an inferred one", () => {
  const evaluation: Evaluation = {
    id: "eval_1",
    take_id: "t1",
    evaluation_policy_version: "tc-eval-2",
    baseline_snapshot_id: null,
    evaluation_snapshot_id: null,
    metric: "price_usd",
    operator: "<",
    target: "0.16",
    baseline_value: 0.19,
    observed_value: 0.1831,
    result: "not_met",
    methodology_json: "{}",
    evaluated_at: "2026-12-14T00:00:00Z",
  };
  const view = assembleTokenPage(baseInput({ evaluations: new Map([["t1", evaluation]]) }));
  const row = view.takes.rows.find((t) => t.id === "t1")!;
  assert.equal(row.evaluation.label, "not met");
  assert.match(row.evaluation.detail, /observed 0\.1831/);
});

/* ----------------------------------------------------------------- market */

test("every market figure carries the read time that produced it", () => {
  const figures = marketFigures(token(), market());
  assert.equal(figures.length, 5);
  for (const f of figures) {
    assert.equal(f.readAt, "2026-12-15T04:59:00Z", `${f.key} must carry its read time`);
    assert.equal(f.observedAt, "2026-12-15T04:55:00Z");
    assert.equal(f.value === null, f.absent !== null, `${f.key} has either a figure or a named absence`);
  }
});

test("a tokenized equity names the on-chain window and the equity session separately", () => {
  const equity = token({ symbol: "NVDAx", name: "NVIDIA xStock", asset_class: "tokenized_equity", underlying_symbol: "NVDA" });
  const figures = marketFigures(equity, market({ priceUsd: 124.2 }));
  const day = figures.find((f) => f.key === "day")!;
  assert.match(day.window, /on-chain/);
  assert.match(day.window, /00:00 to 00:00 UTC/);
  const view = assembleTokenPage(baseInput({ token: equity }));
  assert.match(view.market.sessionsNote!, /09:30–16:00 ET/);
  assert.match(view.market.sessionsNote!, /NVDA shares only trade/);
  // A crypto token has one clock, so it carries no second-session sentence.
  assert.equal(assembleTokenPage(baseInput()).market.sessionsNote, null);
});

test("a figure the stored read does not carry is named, never printed as zero", () => {
  const read = market({ marketCapUsd: null, volume24hUsd: null });
  const figures = marketFigures(token(), read);
  const cap = figures.find((f) => f.key === "cap")!;
  assert.equal(cap.value, null);
  assert.match(cap.absent!, /no market cap for this token/);
  assert.equal(figures.find((f) => f.key === "volume")!.value, null);
  const html = render(baseInput({ market: read }));
  assert.doesNotMatch(html, /\$0\.00/);
});

test("with no stored market read the page prints the absence and no price", () => {
  const read = market({
    freshness: "unavailable",
    retrievedAt: null,
    observedAt: null,
    priceUsd: null,
    change24hPct: null,
    change7dPct: null,
    marketCapUsd: null,
    volume24hUsd: null,
    error: "provider rate limited",
  });
  const view = assembleTokenPage(baseInput({ market: read, series: [] }));
  assert.match(view.market.absent!, /no market read is stored/);
  const html = render(baseInput({ market: read, series: [] }));
  assert.match(html, /no price stored/);
  assert.match(html, /rather than a zero/);
});

/* ---------------------------------------------------------------- timeline */

test("a demo fixture day is not drawn as the day before a provider read", () => {
  // The JUP timeline printed a fixture close ($0.8319) directly above a provider
  // read ($0.1860) as consecutive days. Withholding the change across the seam was
  // right and not enough: the two rows still read as one series falling 78%.
  const fixture = marketDay("2026-12-14", null);
  const fixtureWithProvenance: FeedItem = {
    ...fixture,
    provenance: {
      ...fixture.provenance,
      provider: "demo-fixture",
      sourceEndpoint: "/coins/markets#demo-backfill",
    },
  };
  const read = marketDay("2026-12-15", -6.71);
  const mixed = baseInput({
    timeline: [read, fixtureWithProvenance],
    marketPopulations: { readDays: 1, fixtureDays: 1 },
  });
  const view = assembleTokenPage(mixed);

  assert.deepEqual(
    view.timeline.rows.filter((row) => row.kind === "market").map((row) => row.key),
    ["market:2026-12-15"],
    "only the provider day is on the page",
  );
  assert.equal(view.timeline.fixtureDaysOmitted, 1);
  assert.equal(view.timeline.providerDays, 1);
  // The "from N market days" disclosure counts the days the list draws, not the
  // stored total, which would describe a set one row of which is not there.
  assert.equal(view.timeline.marketDays, 1);
  // No day is counted twice: the fixture day is left out for its population, and
  // the one drawn day is the one the page shows, so nothing is "held back" too.
  assert.equal(view.timeline.omitted, 0);

  const text = visibleText(render(mixed));
  assert.match(text, /1 demo day is left out, because this token also has 1 day of provider reads/);
  assert.match(text, /Those stored rows are unchanged and none was deleted/);
});

test("a token with no provider history keeps its fixture days and says nothing about leaving one out", () => {
  const fixture = marketDay("2026-12-14", -1.2);
  const withProvenance: FeedItem = {
    ...fixture,
    provenance: {
      ...fixture.provenance,
      provider: "demo-fixture",
      sourceEndpoint: "/coins/markets#demo-backfill",
    },
  };
  const only = baseInput({ timeline: [withProvenance], marketPopulations: { readDays: 0, fixtureDays: 1 } });
  const view = assembleTokenPage(only);
  assert.deepEqual(view.timeline.rows.map((row) => row.key), ["market:2026-12-14"]);
  assert.equal(view.timeline.fixtureDaysOmitted, 0);
  assert.doesNotMatch(visibleText(render(only)), /demo day is left out/);
});

test("the day close decides the population, so a mixed day follows its last observation", () => {
  const counted = timelinePopulations([
    { day: "2026-12-14", provider: "CoinGecko", endpoint: "/coins/markets", at: "2026-12-14T01:00:00.000Z", id: "snap_a" },
    { day: "2026-12-14", provider: "demo-fixture", endpoint: "#demo-backfill", at: "2026-12-14T23:00:00.000Z", id: "snap_b" },
    { day: "2026-12-15", provider: "CoinGecko", endpoint: "/coins/markets", at: "2026-12-15T23:00:00.000Z", id: "snap_c" },
  ]);
  assert.deepEqual(counted, { readDays: 1, fixtureDays: 1 });
});


test("the timeline names the five kinds the page can show", () => {
  const view = assembleTokenPage(baseInput());
  assert.deepEqual(
    view.timeline.rows.map((r) => r.kind),
    ["market", "event", "take", "take"],
  );
});

test("a day of market observations is one row and names its observation count", () => {
  const view = assembleTokenPage(baseInput());
  const row = view.timeline.rows[0];
  assert.equal(row.kind, "market");
  assert.match(row.detail!, /14 observations in the UTC day/);
  assert.match(row.head, /closed at \$0\.18/);
  assert.match(row.head, /down 8\.44%/);
});

test("a token whose only activity is one event still has a record", () => {
  const view = assembleTokenPage(
    baseInput({ takes: [], timeline: [eventItem("ev1")], counts: { ...COUNTS, rootTakes: 0, events: 1, marketDays: 0, challenges: 0, forks: 0 } }),
  );
  assert.equal(view.timeline.rows.length, 1);
  assert.equal(view.timeline.rows[0].kind, "event");
  assert.equal(view.takes.rows.length, 0);
  const html = render(
    baseInput({ takes: [], timeline: [eventItem("ev1")], counts: { ...COUNTS, rootTakes: 0, events: 1, marketDays: 0, challenges: 0, forks: 0 } }),
  );
  assert.match(html, /No Take is on record for JUP/);
  assert.match(html, /Write the first Take on JUP/);
});

test("the row label the eval reads is adjacent to its kind badge", () => {
  const html = render(baseInput());
  assert.match(html, /class="cjt-time cjt-tnum">[^<]*<\/span><span class="cjt-kind">market</);
  assert.match(html, /class="cjt-time cjt-tnum">[^<]*<\/span><span class="cjt-kind">event</);
  assert.match(html, /class="cjt-time cjt-tnum">[^<]*<\/span><span class="cjt-kind">take</);
});

/* ------------------------------------------------------------------- pool */

test("the deepest pool prints its reserve, its volume and the provider it came from", () => {
  const view = assembleTokenPage(baseInput());
  assert.equal(view.pool.deepest!.poolName, "JUP / USDC");
  const html = render(baseInput());
  assert.match(html, /\$4,120,000/);
  assert.match(html, /24 h volume \$1,180,000/);
  assert.match(html, /On-chain data provided by GeckoTerminal/);
  assert.ok(html.includes('href="https://www.geckoterminal.com/"'));
});

test("with no pool read the page says so instead of printing a zero depth", () => {
  const pools: PoolContextView = { ...POOLS, deepestPool: null, pools: [], freshness: "unavailable", retrievedAt: null, error: null };
  const html = render(baseInput({ pools }));
  assert.match(html, /no pool read is stored/);
  assert.doesNotMatch(html, /\$0(?![\d.])/);
});

test("a notional amount never appears without the sentence that says no funds move", () => {
  const pots = new Map([["t1", { total: 1240.5, yes: 800, no: 440.5 }]]);
  const html = render(baseInput({ pots }));
  assert.match(html, /1,240\.50/);
  assert.ok(html.includes(NOTIONAL_LABEL));
  assert.match(html, /1 of the 2 root Takes listed here carry a notional position/);
});

test("with no position attached, the page states the absence and prints no amount", () => {
  const view = assembleTokenPage(baseInput());
  assert.equal(view.notional.total, null);
  assert.match(view.notional.note, /no notional position is attached/);
  const html = render(baseInput());
  assert.doesNotMatch(html, /notional USDC/);
});

/* ---------------------------------------------------------------- wrapper */

test("the wrapper comparison is absent unless a sibling over the same equity exists", () => {
  const view = assembleTokenPage(baseInput());
  assert.equal(view.wrapper, null);
  assert.doesNotMatch(render(baseInput()), /Wrappers over/);
});

test("two wrappers print both prices, the signed basis, and that a basis is not a share price", () => {
  const nvdax = token({ symbol: "NVDAx", name: "NVIDIA xStock", asset_class: "tokenized_equity", underlying_symbol: "NVDA" });
  const wrapper = {
    underlying: "NVDA",
    self: { symbol: "NVDAx", name: "NVIDIA xStock", priceUsd: 124.2, observedAt: "2026-12-15T04:55:00Z", retrievedAt: "2026-12-15T04:59:00Z" },
    siblings: [
      { symbol: "NVDAon", name: "NVIDIA (Ondo Tokenized)", priceUsd: 124.59, observedAt: "2026-12-15T04:55:00Z", retrievedAt: "2026-12-15T04:59:00Z" },
    ],
  };
  // The reference row is the page's own read of NVDAx, the same figure the
  // header prints, so the table cannot disagree with the price above it.
  const read = {
    provider: "CoinGecko",
    freshness: "live" as const,
    retrievedAt: "2026-12-15T04:59:00Z",
    observedAt: "2026-12-15T04:55:00Z",
    error: null,
    priceUsd: 124.2,
    change24hPct: 0.4,
    change7dPct: -1.2,
    marketCapUsd: 3_000_000_000,
    volume24hUsd: 40_000_000,
  };
  const view = assembleTokenPage(baseInput({ token: nvdax, wrapper, market: read }));
  assert.equal(view.wrapper!.siblings.length, 1);
  assert.ok(Math.abs(view.wrapper!.siblings[0].basisPct! - -0.313) < 0.01);
  const html = render(baseInput({ token: nvdax, wrapper, market: read }));
  assert.match(html, /\$124\.20/);
  assert.match(html, /\$124\.59/);
  assert.match(html, /-0\.31%/);
  assert.match(html, /not a share price/);
});

/* ------------------------------------------------------------------ about */

test("about the token prints its mint, its network, and the equity it wraps", () => {
  const nvdax = token({ symbol: "NVDAx", name: "NVIDIA xStock", asset_class: "tokenized_equity", underlying_symbol: "NVDA" });
  const html = render(baseInput({ token: nvdax }));
  assert.match(html, /About NVDAx/);
  assert.match(html, /NVDA shares/);
  assert.match(html, /the name the issuer publishes/);
  assert.ok(html.includes("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"));
});

test("a token with no cached profile says so rather than showing an empty block", () => {
  const html = render(baseInput());
  assert.match(html, /no profile is cached/);
});

/* ------------------------------------------------------------- discussion */

test("a challenge is listed against the Take it answers, one level deep", () => {
  const challenge: FeedItem = {
    kind: "challenge",
    id: "ch_1",
    at: "2026-12-14T11:00:00Z",
    provenance: {
      kind: "attributed",
      authorType: "human",
      authorId: "acc_2",
      authorName: "0xb0b…1a2b",
      authorWallet: null,
      agentName: null,
      agentOperatorName: null,
      publishedAt: "2026-12-14T11:00:00Z",
      isDemo: false,
    },
    take_id: "t1",
    challenge: {
      id: "ch_1",
      take_id: "t1",
      author_type: "human",
      author_id: "acc_2",
      body: "The volume comparison uses a 30 day mean that includes the launch week.",
      evidence_refs_json: null,
      evidenceRefs: [],
      response: null,
      is_demo: false,
      created_at: "2026-12-14T11:00:00Z",
      take_title: "JUP fees do not follow volume the way the deck claims",
      take_stance: "bearish",
      author_name: "0xb0b…1a2b",
      author_wallet: null,
      agent_name: null,
      agent_operator_name: null,
      attribution: "attributed",
    },
  };
  const view = assembleTokenPage(baseInput({ timeline: [challenge] }));
  assert.equal(view.discussion.count, 1);
  assert.equal(view.discussion.rows[0].takeId, "t1");
  const html = render(baseInput({ timeline: [challenge] }));
  assert.match(html, /Discussion/);
  assert.match(html, /launch week/);
});

test("no challenge on record prints an absence with the right action", () => {
  const html = render(baseInput());
  assert.match(html, /No challenge is on record for JUP/);
});

/* --------------------------------------------------------------- the whole */

test("the rendered page carries both provider attributions as links", () => {
  const html = render(baseInput());
  assert.match(html, /Data provided by/);
  assert.ok(html.includes('href="https://www.coingecko.com/"'));
  assert.match(html, /On-chain data provided by/);
  assert.ok(html.includes('href="https://www.geckoterminal.com/"'));
});

test("no rendered copy carries an em dash", () => {
  const html = render(baseInput({ pots: new Map([["t1", { total: 10, yes: 6, no: 4 }]]) }));
  assert.equal(renderedEmDashes(html), 0);
});

test("the page denies a canonical Take instead of implying one", () => {
  const html = render(baseInput());
  // Every mention of a canonical Take is the denial of one.
  const mentions = html.match(/canonical Take/gi) ?? [];
  const denials = html.match(/no canonical Take/gi) ?? [];
  assert.ok(mentions.length > 0, "the page says out loud that there is no canonical Take");
  assert.equal(mentions.length, denials.length);
  assert.match(html, /none of them is the token&#x27;s official view/);
});

test("the page carries the five regions the eval reads", () => {
  const html = render(baseInput());
  assert.match(html, /About JUP/);
  assert.match(html, /Timeline/);
  assert.match(html, /Discussion/);
  assert.match(html, /Spot trade/);
  assert.match(html, /Where to go next/);
});

test("an agent author discloses the operator on its card", () => {
  const agentTake = take("a1", {
    author_type: "agent",
    agent_name: "kestrel",
    agent_operator_name: "0xoper…77ab",
    author_name: null,
  });
  const view = assembleTokenPage(baseInput({ takes: [agentTake] }));
  const row = view.takes.rows[0];
  assert.equal(row.authorLabel, "kestrel, an agent");
  assert.equal(row.operatorLabel, "0xoper…77ab");
  const html = render(baseInput({ takes: [agentTake] }));
  assert.match(html, /operated by 0xoper…77ab/);
});

test("a Take's notional chip and the pool total agree on what they count", () => {
  const pots = new Map([["t1", { total: 500, yes: 500, no: 0 }]]);
  const view = assembleTokenPage(baseInput({ pots, takes: [take("t1")] }));
  assert.equal(view.takes.rows[0].notional, "500.00");
  assert.equal(view.notional.total, "500.00");
  assert.equal(toTokenPageTake(take("t1"), pots, undefined, NOW).notional, "500.00");
});

test("a market day measured across two records states the seam instead of a crash", () => {
  const seam = marketDay("2026-12-14", null, {
    priceUsd: 0.83,
    provider: "demo-fixture",
    sourceEndpoint: "/coins/markets?ids=jupiter-exchange-solana#demo-backfill",
    at: "2026-12-13T12:00:00Z",
  }, true);
  const view = assembleTokenPage(baseInput({ timeline: [seam] }));
  const row = view.timeline.rows[0];
  assert.equal(row.head.includes("%"), false, "no percentage is printed across the seam");
  assert.match(row.head, /previous close came from a different source/);
  assert.match(row.head, /no change is measured across that seam/);
});

test("a wrapper read at a different time from the page's own read says so", () => {
  const nvdax = token({ symbol: "NVDAx", name: "NVIDIA xStock", asset_class: "tokenized_equity", underlying_symbol: "NVDA" });
  const read = {
    provider: "CoinGecko",
    freshness: "live" as const,
    retrievedAt: "2026-12-15T16:26:00Z",
    observedAt: "2026-12-15T16:25:00Z",
    error: null,
    priceUsd: 121.89,
    change24hPct: 0.4,
    change7dPct: -1.2,
    marketCapUsd: 3_000_000_000,
    volume24hUsd: 40_000_000,
  };
  const wrapper = {
    underlying: "NVDA",
    self: { symbol: "NVDAx", name: "NVIDIA xStock", priceUsd: 121.77, observedAt: "2026-12-15T16:19:00Z", retrievedAt: "2026-12-15T16:19:00Z" },
    siblings: [
      { symbol: "NVDAon", name: "NVIDIA (Ondo Tokenized)", priceUsd: 121.77, observedAt: "2026-12-15T16:19:00Z", retrievedAt: "2026-12-15T16:19:00Z" },
    ],
  };
  const view = assembleTokenPage(baseInput({ token: nvdax, wrapper, market: read }));
  // The reference row is the header's own figure, read at the header's own time.
  assert.equal(view.wrapper!.self.priceUsd, 121.89);
  assert.equal(view.wrapper!.self.readAt, "2026-12-15T16:26:00Z");
  assert.match(view.wrapper!.timingNote ?? "", /NVDAon was read 7 minutes before NVDAx/);
  const html = render(baseInput({ token: nvdax, wrapper, market: read }));
  assert.match(html, /\$121\.89/);
  assert.match(html, /NVDAon was read 7 minutes before NVDAx/);
});

/* ------------------------------------------------------- the conviction chart */

test("the chart is on the token page, between the Takes and the record", () => {
  const html = render(baseInput());
  assert.match(html, /Engagement against price/);
  assert.match(html, /Indexed, 100 at each series’ first observation, log scale/);
  assert.match(html, /NEW EVENTS PER UTC DAY/);
  // The order is the argument: the Takes, then how the room responded, then the
  // dated record. A chart placed after the timeline would answer a question the
  // reader has already left.
  const takes = html.indexOf('id="takes"');
  const chart = html.indexOf("Engagement against price");
  const record = html.indexOf('id="timeline"');
  assert.ok(takes > 0 && chart > takes, "the chart follows the Takes");
  assert.ok(record > chart, "and precedes the timeline");
});

test("the chart carries the window it covers and attributes its price line", () => {
  const html = render(baseInput());
  assert.match(html, /Window: last 30 days/);
  assert.match(html, /from 2026-11-16T00:00:00\.000Z \(UTC\)/);
  assert.match(html, /Data provided by[\s\S]{0,120}CoinGecko/);
});

test("the chart says which series it could not draw rather than leaving a gap unexplained", () => {
  const model = convictionModel({
    price: null,
    omitted: [{ series: "price", reason: "no price observation in the window" }],
  });
  const html = render(baseInput(), model);
  assert.match(html, /price line not drawn: no price observation in the window/);
  // Read as a person reads it: the legend's "not drawn" sits in its own node.
  assert.match(visibleText(html), /price \(not drawn\)/);

  // A chart with no price line attributes nothing to CoinGecko: read on the
  // chart alone, because the page around it carries its own attribution.
  const chartOnly = renderToStaticMarkup(createElement(ConvictionChart, { model }));
  assert.doesNotMatch(chartOnly, /Data provided by/);
  const withPrice = renderToStaticMarkup(createElement(ConvictionChart, { model: convictionModel() }));
  assert.match(withPrice, /Data provided by[\s\S]{0,120}CoinGecko/);
});

test("the chart states that engagement is a count and not a score", () => {
  const html = render(baseInput());
  assert.match(html, /popularity is not accuracy/);
  assert.match(html, /it can fall: a quiet week is visible as a fall/);
});

test("the chart's controls keep the page's sort, and the sort keeps the chart's window", () => {
  const seen: string[] = [];
  const html = renderToStaticMarkup(
    createElement(TokenPageBody, {
      view: assembleTokenPage(baseInput()),
      conviction: convictionModel(),
      nowMs: NOW,
      hrefFor: (patch: { sort?: string; window?: string; series?: string }) => {
        const qs = new URLSearchParams(
          Object.entries(patch).filter(([, v]) => v) as [string, string][],
        ).toString();
        seen.push(qs);
        return `/token/x?${qs}`;
      },
    }),
  );
  // Three window pills and two engagement pills, plus one sort link per sort.
  assert.ok(seen.includes("window=7"));
  assert.ok(seen.includes("window=all"));
  assert.ok(seen.includes("series=cumulative"));
  assert.ok(html.includes("?window=7"));
});

test("a provider description is quoted, marked, and never edited to match our style", () => {
  // CoinGecko's own xStocks copy carries dashes. On a page whose claim is that
  // it does not put words in anyone's mouth, the description is printed as a
  // quotation and marked, and the rule-9 scan steps over exactly that block.
  const description = "It has been complicated, costly, and \u2014 for millions \u2014 out of reach.";
  const profile = {
    tokenId: "tok_JUP",
    provider: "CoinGecko",
    sourceEndpoint: "/coins/{id}",
    observedAt: "2026-12-14T00:00:00Z",
    retrievedAt: "2026-12-14T00:00:00Z",
    description,
    descriptionPreview: description,
    descriptionTruncated: false,
    categories: ["Solana Ecosystem"],
    links: { homepage: ["https://example.org"], twitterUrl: null, twitterHandle: null, explorers: [], chat: [] },
    genesisDate: null,
    athUsd: null,
    athDate: null,
    atlUsd: null,
    atlDate: null,
    circulatingSupply: null,
    totalSupply: null,
    maxSupply: null,
    marketCapRank: null,
    sentimentVotesUpPct: null,
    watchlistUsers: null,
  } as never;

  const html = render(baseInput({ profile }));
  assert.match(html, /<blockquote[^>]*data-provider-quote="coingecko"/);
  assert.match(html, /quoted from the CoinGecko profile/);
  assert.equal(html.match(/\u2014/g)?.length, 2, "the provider's own dashes are printed as published");
  assert.equal(renderedEmDashes(html), 0, "and none of them are counted against our copy");
});
