import { test } from "node:test";
import assert from "node:assert/strict";
import { toBoundedSnapshot } from "./snapshot";
import {
  buildAgentContext,
  contextNumbers,
  deriveSnapshotFacts,
  EMPTY_AGENT_CONTEXT,
  type AgentContext,
} from "./context";
import { AGENT_SYSTEM_PROMPT, buildPrompt, describeContext } from "./prompt";
import { verifyTake } from "./verify";
import { ModelOutputSchema, AGENT_FORECAST_METRICS, CITABLE_FIELDS, type ModelOutput } from "./types";
import { compileAgentForecast, decideOnEvidence, trimEvidence, MAX_EVIDENCE } from "./decide";
import { normalizeModelOutput } from "./normalize";
import { isModelTimeout } from "./model";
import { compileForecast, consistency } from "../compile-forecast";
import { metricDefinition } from "../metrics";
import type { MarketSnapshotPayload } from "../coingecko";
import type { TokenEvent } from "../types";
import type { PoolContextView } from "../pools";
import type { ModelAdapter } from "./model";
import { describeMove } from "../seed-timeline";

/**
 * The widened evidence layer (#28).
 *
 * The live model abstained on all five tokens because it was asked for a
 * directional view from price alone, and price was flat. These tests pin the
 * properties that make wider evidence honest rather than merely larger:
 *
 *   1. each layer is assembled from stored rows, and an empty layer stays empty;
 *   2. the prompt tells the model what kind of claim each layer is;
 *   3. a fabricated citation — headline, publisher, pool figure, date, URL —
 *      fails exactly the way a fabricated number fails;
 *   4. the loop still abstains when the evidence does not support a view, and a
 *      published Take always carries a forecast that compiles.
 */

const NOW = Date.parse("2026-12-14T12:00:00Z");

function payload(over: Partial<MarketSnapshotPayload> = {}): MarketSnapshotPayload {
  return {
    id: "jupiter-exchange-solana",
    symbol: "JUP",
    name: "Jupiter",
    current_price: 0.2022179,
    market_cap: 671_849_135,
    market_cap_rank: 78,
    fully_diluted_valuation: 1_400_000_000,
    total_volume: 56_700_000,
    high_24h: 0.2135,
    low_24h: 0.2019,
    price_change_percentage_24h: -0.3791,
    price_change_percentage_7d_in_currency: -0.2822,
    ath: 4.06,
    ath_change_percentage: -95.02,
    last_updated: "2026-12-14T11:59:00Z",
    ...over,
  } as MarketSnapshotPayload;
}

function snapshot(over: Partial<MarketSnapshotPayload> = {}) {
  return toBoundedSnapshot({
    snapshotId: "snap_jup",
    tokenId: "tok_jup",
    symbol: "JUP",
    name: "Jupiter",
    network: "solana-mainnet-beta",
    address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    provider: "CoinGecko",
    endpoint: "/coins/markets?ids=jupiter-exchange-solana",
    observedAt: "2026-12-14T11:59:00Z",
    retrievedAt: "2026-12-14T11:59:30Z",
    payload: payload(over),
  });
}

function event(over: Partial<TokenEvent> = {}): TokenEvent {
  return {
    id: "evt_1",
    token_id: "tok_jup",
    event_type: "protocol_update",
    title: "Jupiter ships a fee switch vote",
    summary: null,
    source_provider: "The Defiant",
    source_ref: "thedefiant:abc",
    source_url: "https://thedefiant.io/news/jupiter-fee-switch",
    occurred_at: null,
    published_at: "2026-12-13T09:00:00Z",
    retrieved_at: "2026-12-14T09:00:00Z",
    payload_json: null,
    matched_by: "rules",
    is_demo: false,
    ...over,
  };
}

function pool(): PoolContextView {
  return {
    provider: "GeckoTerminal",
    sourceEndpoint: "/onchain/networks/solana/tokens/x/pools",
    freshness: "cached",
    retrievedAt: "2026-12-14T11:55:00Z",
    deepestPool: null,
    pools: [
      {
        poolAddress: "pool_deep",
        poolName: "JUP / USDC",
        dex: "Meteora",
        reserveInUsd: 1_370_321,
        volume24hUsd: 812_004,
        observedAt: "2026-12-14T11:50:00Z",
      },
      {
        poolAddress: "pool_thin",
        poolName: "JUP / SOL",
        dex: "Orca",
        reserveInUsd: 84_500,
        volume24hUsd: 9_100,
        observedAt: "2026-12-14T11:50:00Z",
      },
    ],
    error: null,
  };
}

function rivalTake(over: Record<string, unknown> = {}) {
  return {
    id: "take_rival",
    author_name: "Ada",
    agent_name: null,
    stance: "bearish",
    title: "JUP fades into the unlock",
    body: "The marginal buyer is gone and the unlock adds supply into a thin book, so the path of least resistance is lower.",
    created_at: "2026-12-12T10:00:00Z",
    horizon_at: "2026-12-26T10:00:00Z",
    compiledForecast: { summary: "Price <= $0.19" },
    ...over,
  };
}

function context(over: Partial<Parameters<typeof buildAgentContext>[0]> = {}): AgentContext {
  return buildAgentContext({
    snapshot: snapshot(),
    events: [event()],
    pool: pool(),
    rivalTakes: [rivalTake()],
    ...over,
  });
}

function parsedTake(take: Record<string, unknown>): ModelOutput {
  return ModelOutputSchema.parse({
    decision: "publish",
    take: {
      title: "JUP is quiet, and the thin book is why",
      stance: "bearish",
      horizon_days: 14,
      thesis:
        "The 24h change is -0.3791% and the 7d change is -0.2822%, so the market is flat rather than rising, and the deepest pool holds a reserve that is small relative to the market cap.",
      invalidation_conditions: ["the 7d change turns positive while volume expands"],
      forecast: { metric: "price_usd", operator: "<=", expected_move_pct: 6, quote_unit: "USD" },
      evidence: [
        { field: "price_change_percentage_24h", note: "flat short window" },
        { source: "pool_1", note: "depth relative to market cap" },
      ],
      ...take,
    },
  });
}

/* ------------------------------------------------------- assembly, pure */

test("only routed events are presented as reported news", () => {
  const ctx = buildAgentContext({
    snapshot: snapshot(),
    events: [
      event({ id: "evt_routed", matched_by: "model:glm", title: "Routed headline" }),
      event({ id: "evt_unrouted", matched_by: null, title: "Unrouted observation" }),
    ],
  });
  assert.equal(ctx.news.length, 1);
  assert.equal(ctx.news[0].headline, "Routed headline");
  assert.equal(ctx.news[0].publisher, "The Defiant");
});

test("duplicate headlines collapse to one item", () => {
  const ctx = buildAgentContext({
    snapshot: snapshot(),
    events: [event({ id: "a" }), event({ id: "b" })],
  });
  assert.equal(ctx.news.length, 1);
});

test("an empty store yields an empty layer, never filler", () => {
  const ctx = buildAgentContext({ snapshot: snapshot(), events: [], pool: null, rivalTakes: [] });
  assert.deepEqual(ctx.news, []);
  assert.deepEqual(ctx.pools, []);
  assert.deepEqual(ctx.rivalTakes, []);
  assert.match(buildPrompt(snapshot(), 14, ctx), /none routed for this token/i);
});

test("derived facts are arithmetic over snapshot fields, and absent inputs produce nothing", () => {
  const facts = deriveSnapshotFacts(snapshot());
  const byKey = new Map(facts.map((f) => [f.key, f]));
  const price = 0.2022179;
  assert.ok(Math.abs((byKey.get("pct_from_24h_high")!.value) - (price / 0.2135 - 1) * 100) < 1e-9);
  assert.ok(Math.abs((byKey.get("pct_from_24h_low")!.value) - (price / 0.2019 - 1) * 100) < 1e-9);
  assert.ok(Math.abs(byKey.get("volume_to_market_cap")!.value - 56_700_000 / 671_849_135) < 1e-12);
  assert.match(byKey.get("pct_from_24h_high")!.printed, /^-\d+\.\d{4}%$/);

  // No range and no market cap: nothing is computable, so nothing is claimed.
  const noRange = deriveSnapshotFacts(snapshot({ high_24h: null, low_24h: null, market_cap: null }));
  assert.deepEqual(noRange.map((f) => f.key), []);

  // The ATH fact is derived only when the provider did not send its own field.
  const noAthField = deriveSnapshotFacts(snapshot({ ath_change_percentage: null }));
  assert.ok(noAthField.some((f) => f.key === "pct_from_ath"));
});

test("a position in a range is not printed as a signed change", () => {
  // `range_position_pct` is a place between the 24h low and high, not a move. It
  // was printed with the same formatter as a price change, so a price sitting at
  // 93% of its day's range printed as `+93.4132%` and read as a gain of 93%.
  const position = deriveSnapshotFacts(snapshot()).find((f) => f.key === "range_position_pct")!;
  assert.equal(position.printed, position.value.toFixed(4));
  assert.doesNotMatch(position.printed, /[+%-]/);
  assert.match(position.label, /0 = the 24h low, 100 = the 24h high/);

  // A change keeps its sign and its percent sign, so the fix is not a blanket
  // stripping of both.
  const change = deriveSnapshotFacts(snapshot()).find((f) => f.key === "pct_from_24h_high")!;
  assert.match(change.printed, /^-\d+\.\d{4}%$/);
  const share = deriveSnapshotFacts(snapshot()).find((f) => f.key === "volume_to_market_cap")!;
  assert.doesNotMatch(share.printed, /%/);

  // The prompt tells the model the same thing it now sees.
  assert.match(
    AGENT_SYSTEM_PROMPT,
    /A position in a range is printed as a bare figure with no sign and no percent sign/,
  );
  // The line the model reads carries the bare figure and the scale.
  assert.match(
    describeContext(context()),
    /range_position_pct: \d+\.\d{4} \| position in the 24h range \(0 = the 24h low, 100 = the 24h high\)/,
  );
});

test("derived facts are not duplicated when the provider already sends the ATH field", () => {
  const keys = deriveSnapshotFacts(snapshot()).map((f) => f.key);
  assert.ok(!keys.includes("pct_from_ath"), "ath_change_percentage is already a snapshot field");
});

test("pool and rival Takes carry their provenance and compiled predicate", () => {
  const ctx = context();
  assert.equal(ctx.pools.length, 2);
  assert.equal(ctx.pools[0].dex, "Meteora");
  assert.equal(ctx.pool.freshness, "cached");
  assert.equal(ctx.rivalTakes[0].stance, "bearish");
  assert.equal(ctx.rivalTakes[0].predicate, "Price <= $0.19");
  assert.equal(ctx.rivalTakes[0].authorName, "Ada");
});

test("the prompt prints each layer with stable ids and names what kind of claim it is", () => {
  const text = buildPrompt(snapshot(), 14, context());
  assert.match(text, /news_1 \| The Defiant \| 2026-12-13 \| "Jupiter ships a fee switch vote"/);
  assert.match(text, /pool_1 \| Meteora \| JUP \/ USDC \| reserves \$1,370,321/);
  assert.match(text, /derived_1 \| distance from the 24h high: -/);
  assert.match(text, /take_1 \| bearish by Ada \| predicate: Price <= \$0\.19/);
});

test("the prompt names every fact in words, and keeps column keys to the evidence block", () => {
  const text = buildPrompt(snapshot(), 14, context());
  const marker = "\nevidence field keys";
  const cut = text.indexOf(marker);
  assert.ok(cut > 0, "the prompt prints the evidence field keys once");
  const body = text.slice(0, cut);
  const keys = text.slice(cut);

  // The values are named the way a reader would name them, not by column.
  assert.match(body, /- price: \$0\.2022179/);
  assert.match(body, /- 24h change: -0\.3791%/);
  assert.match(body, /- 7d change: -0\.2822%/);

  // Every key a program reads is in the block below the prose, and not one of
  // them appears in the part of the prompt the model writes its sentences from.
  for (const field of CITABLE_FIELDS) assert.ok(keys.includes(field), field);
  const columnNames = [
    ...CITABLE_FIELDS,
    "pct_from_24h_high",
    "pct_from_24h_low",
    "range_position_pct",
    "volume_to_market_cap",
    "pct_from_ath",
    "reserve_in_usd",
    "volume_24h_usd",
  ];
  for (const name of columnNames) {
    assert.equal(body.includes(name), false, `a column name reached the prompt body: ${name}`);
  }
});

test("the system prompt frames reported facts honestly", () => {
  assert.match(AGENT_SYSTEM_PROMPT, /REPORTED facts, not verified truth/i);
  assert.match(AGENT_SYSTEM_PROMPT, /never by itself evidence of a price direction/i);
  assert.match(AGENT_SYSTEM_PROMPT, /ARGUMENTS on this token, not facts/i);
  assert.match(AGENT_SYSTEM_PROMPT, /paraphrase in quotation marks is a fabricated citation/i);
  // The honesty gates stay stated, not softened.
  assert.match(AGENT_SYSTEM_PROMPT, /Abstaining is a correct, honest answer/i);
});

/* ------------------------------------------------- new citation checks */

test("a derived fact may be cited in prose", () => {
  const ctx = context();
  const derived = deriveSnapshotFacts(snapshot()).find((d) => d.key === "pct_from_24h_high")!;
  const out = parsedTake({
    thesis: `Price sits ${Math.abs(derived.value).toFixed(4)}% below the 24h high, with the 24h change at -0.3791%, and the deepest pool reserve is small against the market cap.`,
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: ctx, extraAllowed: [14] });
  assert.deepEqual(r.problems, []);
});

test("a fabricated derived figure fails like any other invented number", () => {
  const out = parsedTake({
    thesis: "Price sits 42.9000% below the 24h high, which is a figure the run never supplied to this agent at all.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "unsupported_numeric" && p.detail.includes("42.9000")));
});

test("a pool reserve may be cited exactly or at three significant figures", () => {
  for (const shown of ["$1,370,321", "$1.37M"]) {
    const out = parsedTake({
      thesis: `The deepest Meteora pool holds ${shown} against a ${"$671,849,135"} market cap, so the 24h change of -0.3791% is a thin move in a thin book.`,
    });
    const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
    assert.deepEqual(r.problems, [], shown);
  }
});

test("an invented pool figure is rejected even though the pool layer is supplied", () => {
  const out = parsedTake({
    thesis: "The deepest Meteora pool holds $9,999,999 against the market cap, so the 24h change of -0.3791% happened in deep liquidity.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.detail.includes("9,999,999")));
});

test("citing a news id stores the publisher headline verbatim, rendered by the server", () => {
  const out = parsedTake({
    evidence: [
      { field: "price_change_percentage_24h", note: "flat short window" },
      { source: "news_1", note: "a vote was reported" },
    ],
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.deepEqual(r.problems, []);
  const news = r.evidence.find((e) => e.sourceId === "news_1")!;
  assert.equal(news.kind, "external_source");
  assert.equal(news.provider, "The Defiant");
  assert.match(news.claim, /^The Defiant reported on 2026-12-13: "Jupiter ships a fee switch vote"$/);
  assert.equal(news.sourceUrl, "https://thedefiant.io/news/jupiter-fee-switch");
});

test("citing a rival Take stores it as an argument, not a measurement", () => {
  const out = parsedTake({
    evidence: [
      { source: "take_1", note: "the rival case" },
      { field: "total_volume", note: "turnover" },
    ],
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.deepEqual(r.problems, []);
  const rival = r.evidence.find((e) => e.sourceId === "take_1")!;
  assert.equal(rival.kind, "author_claim");
  assert.match(rival.claim, /Ada argued bearish \(Price <= \$0\.19\)/);
});

test("an unknown source id is rejected, and the valid ids are named", () => {
  const out = parsedTake({
    evidence: [
      { field: "price_change_percentage_24h", note: "flat" },
      { source: "news_7", note: "invented" },
    ],
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.equal(r.ok, false);
  const p = r.problems.find((x) => x.code === "unknown_source")!;
  assert.match(p.detail, /news_1/);
});

test("a paraphrased headline in quotation marks is a fabricated citation", () => {
  const out = parsedTake({
    thesis:
      'The Defiant reported that "Jupiter users vote to turn on the fee switch" and the 24h change is -0.3791%, which the run never supplied as a verbatim headline.',
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "unsupported_citation"));
});

test("a verbatim headline may be quoted, and its internal numerals do not trip the guard", () => {
  const out = parsedTake({
    thesis:
      'The Defiant reported "Jupiter ships a fee switch vote", while the 24h change is -0.3791% and the 7d change is -0.2822%, so the direction is still flat on the snapshot.',
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.deepEqual(r.problems, [], JSON.stringify(r.problems));
});

test("a figure printed inside a supplied headline may be cited", () => {
  const ctx = buildAgentContext({
    snapshot: snapshot(),
    events: [event({ title: "Jupiter fee vote draws 1,200,000 ballots" })],
    pool: pool(),
  });
  const out = parsedTake({
    thesis:
      "The Defiant reported a vote drawing 1,200,000 ballots, while the 24h change is -0.3791% and the 7d change is -0.2822%, so price itself is flat.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: ctx, extraAllowed: [14] });
  assert.deepEqual(r.problems, [], JSON.stringify(r.problems));
});

test("a precise figure that appears in no supplied headline is still rejected", () => {
  const ctx = buildAgentContext({
    snapshot: snapshot(),
    events: [event({ title: "Jupiter fee vote draws 1,200,000 ballots" })],
    pool: pool(),
  });
  const out = parsedTake({
    thesis:
      "The vote drew $4.5M in ballots, while the 24h change is -0.3791% and the 7d change is -0.2822%, so price itself is flat.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: ctx, extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.detail.includes("4.5M")), JSON.stringify(r.problems));
});

test("an invented publisher in an attribution fails", () => {
  const out = parsedTake({
    thesis:
      "According to Bloomberg the fee switch is live, and the 24h change is -0.3791% with the 7d change at -0.2822%, which is a description of the snapshot.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "unsupported_citation" && /Bloomberg/.test(p.detail)));
});

test("a supplied publisher in an attribution passes", () => {
  const out = parsedTake({
    thesis:
      "According to The Defiant a vote was reported, and the 24h change is -0.3791% with the 7d change at -0.2822%, which describes the snapshot rather than asserting a cause.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.deepEqual(r.problems, []);
});

test("an event word with no reporting behind it still fails", () => {
  const out = parsedTake({
    thesis:
      "Following the announced partnership the 24h change is -0.3791%, a description padded out to satisfy the schema length floor for a thesis.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "unsupported_event"));
});

test("an event word is allowed when a supplied headline reports it", () => {
  const ctx = buildAgentContext({
    snapshot: snapshot(),
    events: [event({ title: "Jupiter partners with a Solana wallet on a fee switch" })],
    pool: pool(),
  });
  const out = parsedTake({
    thesis:
      "A partnership was reported for Jupiter, and the 24h change is -0.3791% with the 7d change at -0.2822%, so the snapshot itself is flat.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: ctx, extraAllowed: [14] });
  assert.deepEqual(r.problems, [], JSON.stringify(r.problems));
});

test("a supplied news URL may be repeated; any other URL is rejected", () => {
  const good = parsedTake({
    thesis:
      "The Defiant carried the story at https://thedefiant.io/news/jupiter-fee-switch while the 24h change is -0.3791% and the 7d change is -0.2822%.",
  });
  assert.deepEqual(
    verifyTake(good, { snapshot: snapshot(), context: context(), extraAllowed: [14] }).problems,
    [],
  );

  const bad = parsedTake({
    thesis:
      "The story is at https://example.com/jup-fees while the 24h change is -0.3791% and the 7d change is -0.2822%, which describes the snapshot.",
  });
  const r = verifyTake(bad, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.ok(r.problems.some((p) => p.code === "unsupported_url"));
});

test("a supplied publication date may be cited; an invented date may not", () => {
  const good = parsedTake({
    thesis:
      "The Defiant reported on 2026-12-13 that a vote was scheduled, while the 24h change is -0.3791% and the 7d change is -0.2822%, so price itself is flat.",
  });
  assert.deepEqual(
    verifyTake(good, { snapshot: snapshot(), context: context(), extraAllowed: [14] }).problems,
    [],
  );

  const bad = parsedTake({
    thesis:
      "The Defiant reported on 2019-05-01 that a vote was scheduled, while the 24h change is -0.3791% and the 7d change is -0.2822%.",
  });
  const r = verifyTake(bad, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.ok(r.problems.some((p) => p.code === "unsupported_citation" && /2019-05-01/.test(p.detail)));
});

test("without a context layer the old strict rules are unchanged", () => {
  const out = parsedTake({
    evidence: [
      { field: "price_change_percentage_24h", note: "flat" },
      { field: "price_change_percentage_7d_in_currency", note: "flat week" },
    ],
  });
  const r = verifyTake(out, { snapshot: snapshot(), extraAllowed: [14] });
  assert.deepEqual(r.problems, []);
  // A pool figure is not supplied in a context-less run.
  const leak = parsedTake({
    thesis: "The deepest pool holds $1,370,321 while the 24h change is -0.3791% and the 7d change is -0.2822%.",
  });
  assert.ok(
    verifyTake(leak, { snapshot: snapshot(), extraAllowed: [14] }).problems.some(
      (p) => p.code === "unsupported_numeric",
    ),
  );
});

/* ------------------------------------------------------- the decide loop */

function stubAdapter(text: string | ((req: { prompt: string }) => string), label = "stub"): ModelAdapter {
  return {
    label,
    isLanguageModel: false,
    async generate(req) {
      return {
        text: typeof text === "function" ? text(req) : text,
        adapter: label,
        latencyMs: 0,
      };
    },
  };
}

function publishJson(over: Record<string, unknown> = {}) {
  return JSON.stringify({
    decision: "publish",
    take: {
      title: "JUP is quiet, and the thin book is why",
      stance: "bearish",
      horizon_days: 14,
      thesis:
        "The 7d change is -0.2822% and the 24h change is -0.3791%, so price is flat rather than rising, and the deepest pool holds a reserve worth citing against the market cap.",
      invalidation_conditions: ["the 7d change turns positive while volume expands"],
      forecast: { metric: "price_usd", operator: "<=", expected_move_pct: 6, quote_unit: "USD" },
      evidence: [
        { field: "price_change_percentage_24h", note: "flat short window" },
        { source: "pool_1", note: "depth relative to market cap" },
      ],
      ...over,
    },
  });
}

test("the loop publishes a Take with a compiled forecast when the evidence supports it", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(publishJson()),
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
  assert.ok(outcome.take?.compiled, "the published Take must carry a compiled predicate");
  const compiled = compileForecast(outcome.take!.forecast!, outcome.take!.horizonDays);
  assert.equal(compiled.ok, true);
  if (compiled.ok) {
    assert.equal(compiled.predicate.metricId, "price_usd");
    assert.equal(compiled.predicate.horizonDays, 14);
    assert.equal(consistency(compiled.predicate, "bearish"), "consistent");
    assert.ok((compiled.predicate.target ?? 0) < 0.2022179);
  }
  assert.equal(outcome.evidence.length, 2);
});

test("the loop accepts a registry metric other than price and compiles it", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        forecast: { metric: "market_cap_usd", operator: "<=", expected_move_pct: 4, quote_unit: "USD" },
      }),
    ),
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
  assert.equal(outcome.take!.compiled!.metricId, "market_cap_usd");
  assert.ok((outcome.take!.compiled!.target ?? 0) < 671_849_135);
});

test("a forecast that cannot compile blocks publication instead of storing an unsettlable Take", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        // 24h high is a rolling window metric: compileForecast caps it at 30 days.
        horizon_days: 60,
        forecast: { metric: "high_24h_usd", operator: "<=", expected_move_pct: 5, quote_unit: "USD" },
      }),
    ),
  });
  assert.equal(outcome.status, "failed");
  assert.match(outcome.reason ?? "", /cannot be settled/);
  assert.equal(outcome.attempts, 2);
  assert.ok(outcome.attemptsLog.some((a) => a.outcome === "forecast_uncompilable"));
});

test("every metric the agent may forecast still resolves in the registry", () => {
  for (const id of AGENT_FORECAST_METRICS) {
    assert.ok(metricDefinition(id), `${id} is not in the metric registry`);
  }
});

test("an honest abstention passes through the loop untouched", async () => {
  const reason =
    "Even with the news, the pool and the rival Take, nothing in the supplied evidence points up or down: price is within 0.4% of where it was a week ago and the reported vote has no settled direction.";
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(JSON.stringify({ decision: "abstain", abstain_reason: reason })),
  });
  assert.equal(outcome.status, "abstained");
  assert.equal(outcome.reason, reason);
  assert.equal(outcome.take, null);
});

test("the loop rejects a fabricated citation and records the verifier's reason", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        thesis:
          'According to Bloomberg, "JUP holders approve the fee switch immediately", and the 24h change is -0.3791% with the 7d change at -0.2822%.',
      }),
    ),
  });
  assert.equal(outcome.status, "failed");
  assert.match(outcome.reason ?? "", /do not trace to snapshot/);
  assert.ok(outcome.problems.some((p) => p.code === "unsupported_citation"));
});

test("a context-free run still bans every event word, as before", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: EMPTY_AGENT_CONTEXT,
    adapter: stubAdapter(
      publishJson({
        thesis:
          "After the announced partnership the price changed -0.3791% on the day and -0.2822% on the week, which describes the snapshot without claiming a direction.",
        evidence: [
          { field: "price_change_percentage_24h", note: "flat" },
          { field: "price_change_percentage_7d_in_currency", note: "flat week" },
        ],
      }),
    ),
  });
  assert.equal(outcome.status, "failed");
  assert.ok(outcome.problems.some((p) => p.code === "unsupported_event"));
});

test("context numbers are exactly the derived and pool figures", () => {
  const ctx = context();
  const nums = contextNumbers(ctx);
  assert.equal(nums.length, deriveSnapshotFacts(snapshot()).length + 4);
  assert.ok(nums.includes(1_370_321));
  assert.ok(nums.includes(812_004));
});

test("compileAgentForecast derives the target from the snapshot, never from model text", () => {
  const res = compileAgentForecast(
    { metric: "price_usd", operator: "<=", expected_move_pct: 10, quote_unit: "USD" },
    14,
    snapshot(),
  );
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.spec.target, 0.182);
});

/* ------------------------------------------- storage: the Take that ships */

test("an agent Take stores its compiled predicate and mixed evidence kinds", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { newDb } = await import("pg-mem");
  const { insertTakeTx } = await import("../repo");
  const { parseCompiledPredicate } = await import("../compile-forecast");

  const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
  const db = newDb();
  db.public.none(schema);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const client = await pool.connect();
  await client.query(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo)
     VALUES ('tok_jup','solana-mainnet-beta','JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN','JUP','Jupiter','jupiter-exchange-solana',6,'coingecko',false)`,
  );

  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        evidence: [
          { source: "news_1", note: "a vote was reported" },
          { source: "pool_1", note: "depth" },
          { source: "take_1", note: "the rival case" },
        ],
      }),
    ),
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));

  await insertTakeTx(
    client as never,
    {
      tokenId: "tok_jup",
      authorType: "agent",
      authorId: "agent_1",
      title: outcome.take!.title,
      body: outcome.take!.thesis,
      stance: outcome.take!.stance,
      horizonAt: "2026-12-28T00:00:00.000Z",
      invalidationConditions: outcome.take!.invalidationConditions,
      forecast: outcome.take!.forecast,
      forecastCompiled: outcome.take!.compiled,
      baselineSnapshotId: null,
      evidence: outcome.evidence.map((e) => ({
        kind: e.kind,
        claim: e.claim,
        provider: e.provider,
        source_ref: e.sourceRef,
        source_url: e.sourceUrl,
        observed_at: e.observedAt,
        retrieved_at: "2026-12-14T12:00:00Z",
        payload_json: JSON.stringify({ field: e.field, source_id: e.sourceId }),
      })),
      isDemo: false,
    },
    "take_agent_1",
  );

  const take = await client.query("SELECT * FROM takes WHERE id = 'take_agent_1'");
  const row = take.rows[0] as Record<string, unknown>;
  assert.equal(row.stance, "bearish");
  assert.ok(row.forecast_spec_json, "forecast spec persisted");
  const predicate = parseCompiledPredicate(row.forecast_compiled_json);
  assert.equal(predicate?.metricId, "price_usd");
  assert.equal(predicate?.operator, "<=");
  assert.ok((predicate?.target ?? 0) > 0);

  const ev = await client.query("SELECT kind, source_ref FROM take_evidence WHERE take_id = 'take_agent_1' ORDER BY kind");
  const kinds = (ev.rows as { kind: string }[]).map((r) => r.kind);
  assert.deepEqual(kinds, ["author_claim", "external_source", "onchain_metric"]);
  await client.end();
});

/* ------------------------------- length and schema: mechanical, never fatal */

/**
 * A Take must not die on a character count, an empty evidence array, or a bare
 * integer in a note. All three consumed live attempts on 14 Dec while carrying no
 * semantic content: SOL's view was destroyed three times by string lengths.
 */

test("a 300-character evidence note publishes truncated, not abstained", async () => {
  const longNote = `${"The deepest pool is small against the market cap ".repeat(8)}done.`;
  assert.ok(longNote.length > 300);
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        evidence: [
          { source: "pool_1", note: longNote },
          { field: "price_change_percentage_24h", note: "flat short window" },
        ],
      }),
    ),
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
});

test("an over-long title, thesis and invalidation condition are truncated too", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        title: `JUP is quiet ${"and the book is thin ".repeat(12)}`,
        thesis: `The 24h change is -0.3791% and the 7d change is -0.2822%. ${"This sentence is padding for length. ".repeat(160)}`,
        invalidation_conditions: [`the 7d change turns positive ${"while volume expands ".repeat(20)}`],
      }),
    ),
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
  assert.ok((outcome.take?.title.length ?? 0) <= 160);
  assert.ok((outcome.take?.thesis.length ?? 0) <= 4000);
  assert.ok((outcome.take?.invalidationConditions[0].length ?? 0) <= 240);
});

test("enum spellings and registry aliases are canonicalised, not rejected", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(
      JSON.stringify({
        decision: "Publish",
        take: {
          title: "JUP is quiet and the book is thin",
          stance: "Bear",
          horizon_days: 14,
          thesis:
            "The 24h change is -0.3791% and the 7d change is -0.2822%, so price is flat rather than rising and the pool is thin against the market cap.",
          invalidation_conditions: ["the 7d change turns positive"],
          // Alias metric, unicode operator, lowercase unit: all the same values.
          forecast: { metric: "price", operator: "≤", expected_move_pct: -6, quote_unit: "usd" },
          evidence: [
            { field: "price_change_percentage_24h", note: "flat short window" },
            { source: "pool_1", note: "depth relative to market cap" },
          ],
        },
      }),
    ),
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
  assert.equal(outcome.take!.stance, "bearish");
  assert.equal(outcome.take!.compiled!.metricId, "price_usd");
  assert.equal(outcome.take!.forecast!.operator, "<=");
  assert.ok((outcome.take!.compiled!.target ?? 0) < 0.2022179);
});

test("a publish with no evidence array abstains instead of failing the schema", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(publishJson({ evidence: [] })),
  });
  assert.equal(outcome.status, "abstained");
  assert.equal(outcome.reason, "model published without evidence");
});

test("a bare integer in a note is prose; an invented decimal price is not", () => {
  const ok = verifyTake(
    parsedTake({
      evidence: [
        { field: "price_change_percentage_24h", note: "top 100 holders, 100% of the float, 24 sessions" },
        { source: "pool_1", note: "depth" },
      ],
    }),
    { snapshot: snapshot(), context: context(), extraAllowed: [14] },
  );
  assert.deepEqual(ok.problems, [], JSON.stringify(ok.problems));

  const bad = verifyTake(
    parsedTake({
      evidence: [
        { field: "price_change_percentage_24h", note: "the price printed $0.2876 in the book" },
        { source: "pool_1", note: "depth" },
      ],
    }),
    { snapshot: snapshot(), context: context(), extraAllowed: [14] },
  );
  assert.equal(bad.ok, false);
  assert.ok(bad.problems.some((p) => p.detail.includes("0.2876")));
});

test("a rival Take's premise may be named without asserting the event happened", () => {
  // The live JUP run was rejected for the word "unlock" while describing exactly
  // this rival: "the unlock adds supply into a thin book".
  const out = parsedTake({
    thesis:
      "The rival Take argues an unlock adds supply into a thin book, but the 7d change is -0.2822% and the 24h change is -0.3791%, so the snapshot shows no move for that supply to explain.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.deepEqual(r.problems, [], JSON.stringify(r.problems));
});

test("an event word in no supplied headline and no rival Take still fails", () => {
  const out = parsedTake({
    thesis:
      "After the announced partnership the 24h change is -0.3791% and the 7d change is -0.2822%, which is a description padded to meet the length floor.",
  });
  const r = verifyTake(out, { snapshot: snapshot(), context: context(), extraAllowed: [14] });
  assert.ok(r.problems.some((p) => p.code === "unsupported_event"));
});

/* --------------------------------------- a signed forecast is not a zero move */

/**
 * The live model wrote a bearish forecast with `expected_move_pct: -3`, which the
 * normaliser read as "no view" and turned into an abstention. Every bearish Take
 * was being destroyed on the way out. These pin the sign contract and the
 * inversion trap: a bearish forecast must size *down* from spot.
 */

function signedSnapshot(price = 57) {
  return snapshot(payload({ current_price: price }));
}

test("a bearish forecast written as -3% publishes with a target below spot", async () => {
  const outcome = await decideOnEvidence({
    snapshot: signedSnapshot(57),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        stance: "bearish",
        forecast: { metric: "price_usd", operator: "<=", expected_move_pct: -3, quote_unit: "USD" },
      }),
    ),
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
  const target = outcome.take!.compiled!.target!;
  assert.ok(target < 57, `bearish target ${target} must be below the 57 base`);
  assert.ok(target > 50, `a 3% bearish move should not overshoot: ${target}`);
  assert.equal(outcome.take!.forecast!.operator, "<=");
  assert.equal(target, 55.29, "3% below a 57 base");
  const normalised = outcome.attemptsLog.find((a) => a.outcome === "forecast_sign_normalised");
  assert.ok(normalised, JSON.stringify(outcome.attemptsLog));
  assert.match(normalised!.detail ?? "", /expected_move_pct=-3; sized at 3%/);
});

test("a negative move with an upside operator is a contradiction, not a silent flip", async () => {
  const outcome = await decideOnEvidence({
    snapshot: signedSnapshot(57),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        stance: "bullish",
        forecast: { metric: "price_usd", operator: ">=", expected_move_pct: -3, quote_unit: "USD" },
      }),
    ),
  });
  assert.equal(outcome.status, "abstained");
  assert.match(outcome.reason ?? "", /contradicts the direction it stated/);
  assert.doesNotMatch(outcome.reason ?? "", /zero expected move/);
  const detail = outcome.attemptsLog.find((a) => a.outcome === "publish_downgraded_to_abstain")?.detail ?? "";
  assert.match(detail, /expected_move_pct=-3/);
});

test("a real zero still abstains with the zero reason", async () => {
  const n = normalizeModelOutput({
    decision: "publish",
    take: {
      title: "x",
      stance: "bearish",
      horizon_days: 14,
      thesis: "t",
      invalidation_conditions: ["c"],
      forecast: { metric: "price_usd", operator: "<=", expected_move_pct: 0, quote_unit: "USD" },
      evidence: [{ field: "current_price", note: "n" }],
    },
  }) as { decision: string; abstain_reason: string };
  assert.equal(n.decision, "abstain");
  assert.equal(n.abstain_reason, "model forecast a zero expected move");
});

test("a positive magnitude with <= is untouched, and a bullish forecast is unchanged", () => {
  const bearish = normalizeModelOutput({
    decision: "publish",
    take: {
      title: "x",
      stance: "bearish",
      horizon_days: 14,
      thesis: "t",
      invalidation_conditions: ["c"],
      forecast: { metric: "price_usd", operator: "<=", expected_move_pct: 3, quote_unit: "USD" },
      evidence: [{ field: "current_price", note: "n" }],
    },
  }) as { take: { forecast: { expected_move_pct: number } } };
  assert.equal(bearish.take.forecast.expected_move_pct, 3);

  const bullish = normalizeModelOutput({
    decision: "publish",
    take: {
      title: "x",
      stance: "bullish",
      horizon_days: 14,
      thesis: "t",
      invalidation_conditions: ["c"],
      forecast: { metric: "price_usd", operator: ">=", expected_move_pct: 5, quote_unit: "USD" },
      evidence: [{ field: "current_price", note: "n" }],
    },
  }) as { decision: string; take: { forecast: { expected_move_pct: number } } };
  assert.equal(bullish.decision, "publish");
  assert.equal(bullish.take.forecast.expected_move_pct, 5);
});

test("compileAgentForecast never inverts a negative magnitude", () => {
  const res = compileAgentForecast(
    { metric: "price_usd", operator: "<=", expected_move_pct: -3, quote_unit: "USD" },
    14,
    signedSnapshot(57),
  );
  assert.equal(res.ok, true);
  if (res.ok) assert.ok(res.spec.target! < 57, `target ${res.spec.target} must be below 57`);
});

/* -------------------------------------------- over-long citations, timeouts */

test("an over-long evidence array is trimmed to the most specific six, order preserved", () => {
  const raw = {
    decision: "publish",
    take: {
      evidence: [
        { field: "current_price", note: "a" },
        { field: "market_cap", note: "b" },
        { field: "total_volume", note: "c" },
        { source: "pool_1", note: "d" },
        { field: "high_24h", note: "e" },
        { field: "low_24h", note: "f" },
        { field: "ath", note: "g" },
      ],
    },
  };
  const { value, dropped } = trimEvidence(raw);
  const kept = (value as typeof raw).take.evidence;
  assert.equal(dropped, 1);
  assert.equal(kept.length, MAX_EVIDENCE);
  // The pool citation outranks plain fields, and the model's order survives.
  assert.deepEqual(
    kept.map((e) => ("source" in e ? e.source : e.field)),
    ["current_price", "market_cap", "total_volume", "pool_1", "high_24h", "low_24h"],
  );
});

test("nothing is trimmed at or below the limit, and a malformed body is left alone", () => {
  const six = { decision: "publish", take: { evidence: Array.from({ length: 6 }, (_, i) => ({ field: "ath", note: `n${i}` })) } };
  assert.equal(trimEvidence(six).dropped, 0);
  assert.deepEqual(trimEvidence({ decision: "abstain" }).value, { decision: "abstain" });
  assert.deepEqual(trimEvidence("nope").value, "nope");
});

test("a model that cites seven things publishes six and records the trim", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        evidence: [
          { source: "news_1", note: "reported event" },
          { source: "pool_1", note: "depth" },
          { source: "take_1", note: "rival case" },
          { source: "derived_1", note: "distance from high" },
          { field: "price_change_percentage_24h", note: "daily" },
          { field: "price_change_percentage_7d_in_currency", note: "weekly" },
          { field: "total_volume", note: "turnover" },
        ],
      }),
    ),
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
  assert.equal(outcome.evidence.length, MAX_EVIDENCE);
  assert.ok(outcome.attemptsLog.some((a) => a.outcome === "evidence_trimmed"));
});

test("a timeout is retried rather than recorded as a failed run", async () => {
  let calls = 0;
  const flaky: ModelAdapter = {
    label: "flaky",
    isLanguageModel: false,
    async generate() {
      calls++;
      if (calls === 1) {
        const err = new Error("The operation was aborted due to timeout");
        err.name = "TimeoutError";
        throw err;
      }
      return { text: publishJson(), adapter: "flaky", latencyMs: 1 };
    },
  };
  const outcome = await decideOnEvidence({ snapshot: snapshot(), context: context(), adapter: flaky });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
  assert.equal(calls, 2);
  assert.equal(outcome.attemptsLog[0].outcome, "model_timeout");
  assert.match(outcome.attemptsLog[0].detail ?? "", /retrying once/);
});

test("a second timeout still fails the run, honestly", async () => {
  const dead: ModelAdapter = {
    label: "dead",
    isLanguageModel: false,
    async generate() {
      const err = new Error("The operation was aborted due to timeout");
      err.name = "TimeoutError";
      throw err;
    },
  };
  const outcome = await decideOnEvidence({ snapshot: snapshot(), context: context(), adapter: dead });
  assert.equal(outcome.status, "failed");
  assert.match(outcome.reason ?? "", /timed? ?out|abort/i);
  assert.equal(outcome.attemptsLog.length, 2);
});

test("timeout detection reads both the error name and a matching message", () => {
  const byName = new Error("x");
  byName.name = "TimeoutError";
  assert.equal(isModelTimeout(byName), true);
  assert.equal(isModelTimeout(new Error("The operation was aborted due to timeout")), true);
  assert.equal(isModelTimeout(new Error("model endpoint 401: bad key")), false);
  assert.equal(isModelTimeout(null), false);
});

test("a publish downgraded for a zero move records what the model actually said", async () => {
  const outcome = await decideOnEvidence({
    snapshot: snapshot(),
    context: context(),
    adapter: stubAdapter(
      publishJson({
        forecast: { metric: "price_usd", operator: "<=", expected_move_pct: 0, quote_unit: "USD" },
      }),
    ),
  });
  assert.equal(outcome.status, "abstained");
  assert.equal(outcome.reason, "model forecast a zero expected move");
  const downgrade = outcome.attemptsLog.find((a) => a.outcome === "publish_downgraded_to_abstain");
  assert.ok(downgrade, JSON.stringify(outcome.attemptsLog));
  assert.match(downgrade!.detail ?? "", /expected_move_pct=0/);
  assert.match(downgrade!.detail ?? "", /bearish/);
  // The model's own reasoning is kept, because "zero move" alone explains nothing.
  assert.match(downgrade!.detail ?? "", /model's thesis: "The 7d change is/);
});

/* ---------------------------------------- the seeded demo agrees with itself */

test("describeMove states the direction the number actually has", () => {
  assert.equal(describeMove(-8.11, "7d"), "down 8.11%");
  assert.equal(describeMove(4.2, "24h"), "up 4.20%");
  assert.equal(describeMove(-0.1194, "7d"), "essentially flat (-0.12%)");
  assert.equal(describeMove(0.08, "24h"), "essentially flat (+0.08%)");
  assert.equal(describeMove(null, "7d"), "an unavailable 7d change");
});
