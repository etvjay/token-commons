import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { openApiDocument } from "./openapi";
import { apiErrorBody, jsonError } from "./errors";
import {
  evaluationPayload,
  feedPayload,
  liquidityPayload,
  newsPayload,
  parseLimitParam,
  takeDetailPayload,
  thesisPayload,
  tokenDetailPayload,
  tokensPayload,
  apiTake,
  type ApiMarket,
} from "./v1";
import type { MarketView } from "../market";
import type { PoolContextView } from "../pools";
import type { NewsSourceHealthRow } from "../news";
import type { StoredSnapshot } from "../repo";
import type { MarketSnapshotPayload } from "../coingecko";
import type { Evaluation, Evidence, TakeWithMeta, Token, TokenEvent } from "../types";
import { FEED_ITEM_KINDS } from "../feed";
import type { TokenFeedPayload } from "../feed";

/**
 * The read API's honesty rules (#48).
 *
 * Two failures are expensive and both are asserted below: a response that
 * reports `freshness` without a reason when the provider failed, and a
 * multi-source response that collapses its sources into one provenance entry so
 * a fresh price vouches for a stale pool read.
 */

const NOW = "2026-12-14T12:00:00.000Z";

const TOKEN: Token = {
  id: "tok_sol",
  network: "solana-mainnet-beta",
  address: "So11111111111111111111111111111111111111112",
  symbol: "SOL",
  name: "Solana",
  coingecko_id: "solana",
  decimals: 9,
  metadata_source: "coingecko",
  is_demo: false,
};

function market(overrides: Partial<MarketView> = {}): MarketView {
  const payload = {
    id: "solana",
    symbol: "sol",
    name: "Solana",
    current_price: 56.63,
    market_cap: 31_000_000_000,
    market_cap_rank: 6,
    fully_diluted_valuation: null,
    total_volume: 1_200_000_000,
    high_24h: 58,
    low_24h: 55,
    price_change_percentage_24h: -2.3,
    price_change_percentage_7d_in_currency: 4.1,
    circulating_supply: null,
    total_supply: null,
    max_supply: null,
    ath: null,
    ath_change_percentage: null,
    last_updated: "2026-12-14T11:59:00.000Z",
  } as MarketSnapshotPayload;
  return {
    payload,
    retrievedAt: "2026-12-14T11:59:30.000Z",
    freshness: "cached",
    error: null,
    ...overrides,
  };
}

function snapshot(): StoredSnapshot {
  return {
    id: "snap_1",
    token_id: TOKEN.id,
    provider: "CoinGecko",
    payload_json: market().payload as unknown as Record<string, unknown>,
    observed_at: "2026-12-14T11:59:00.000Z",
    retrieved_at: "2026-12-14T11:59:30.000Z",
    source_endpoint: "/coins/markets?ids=solana",
    capture_kind: "page_view",
  };
}

function take(overrides: Partial<TakeWithMeta> = {}): TakeWithMeta {
  return {
    id: "take_sol_1",
    token_id: TOKEN.id,
    author_type: "human",
    author_id: "acc_1",
    title: "SOL holds the range low",
    body: "Body",
    stance: "bullish",
    horizon_type: "duration",
    horizon_value: "21d",
    horizon_at: "2027-01-04T00:00:00.000Z",
    invalidation_conditions_json: JSON.stringify(["Daily close below the range low"]),
    forecast_spec_json: JSON.stringify({
      metric: "price_usd",
      operator: ">=",
      target: 63.43,
      quote_unit: "USD",
    }),
    forecast_compiled_json: null,
    baseline_snapshot_id: "snap_1",
    status: "open",
    parent_take_id: null,
    version_of_take_id: null,
    is_demo: true,
    created_at: "2026-12-13T00:00:00.000Z",
    author_name: "Mira Okonjo",
    author_wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
    token_symbol: "SOL",
    token_name: "Solana",
    token_address: TOKEN.address,
    token_network: TOKEN.network,
    coingecko_id: "solana",
    endorsement_count: 2,
    challenge_count: 1,
    fork_count: 0,
    baseline_price: 56.63,
    baseline_retrieved_at: "2026-12-14T11:59:30.000Z",
    last_activity_at: "2026-12-14T09:00:00.000Z",
    agent_name: null,
    agent_operator_name: null,
    ...overrides,
  };
}

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    id: "ev_1",
    kind: "market_metric",
    claim: "Spot price $56.63",
    provider: "CoinGecko",
    source_ref: "coingecko:solana",
    source_url: "https://www.coingecko.com/en/coins/solana",
    observed_at: "2026-12-13T00:00:00.000Z",
    retrieved_at: "2026-12-13T00:00:00.000Z",
    ...overrides,
  };
}

function event(overrides: Partial<TokenEvent> = {}): TokenEvent {
  return {
    id: "evt_1",
    token_id: TOKEN.id,
    event_type: "protocol_update",
    title: "Validator client releases v2",
    summary: null,
    source_provider: "The Defiant",
    source_ref: "thedefiant:abc",
    source_url: "https://thedefiant.io/x",
    occurred_at: null,
    published_at: "2026-12-14T08:00:00.000Z",
    retrieved_at: "2026-12-14T09:00:00.000Z",
    payload_json: null,
    matched_by: "rules",
    is_demo: false,
    ...overrides,
  };
}

function health(overrides: Partial<NewsSourceHealthRow> = {}): NewsSourceHealthRow {
  return {
    feed_id: "thedefiant",
    provider: "The Defiant",
    feed_url: "https://thedefiant.io/api/feed",
    status: "ok",
    items_fetched: 10,
    items_matched: 3,
    error_message: null,
    checked_at: "2026-12-14T09:00:00.000Z",
    ...overrides,
  };
}

function pools(overrides: Partial<PoolContextView> = {}): PoolContextView {
  return {
    provider: "GeckoTerminal",
    sourceEndpoint: "/onchain/networks/solana/tokens/x/pools",
    freshness: "cached",
    retrievedAt: "2026-12-14T11:00:00.000Z",
    deepestPool: {
      poolAddress: "pool_1",
      poolName: "SOL/USDC",
      dex: "Meteora",
      reserveInUsd: 1_370_321,
      volume24hUsd: 900_000,
      observedAt: "2026-12-14T10:00:00.000Z",
    },
    pools: [],
    error: null,
    ...overrides,
  };
}

/* ---------------------------------------------------------------- tokens */

test("the token list carries provenance for the registry read", () => {
  const payload = tokensPayload([TOKEN], NOW);
  assert.equal(payload.count, 1);
  assert.equal(payload.tokens[0].coingecko_id, "solana");
  assert.equal(payload.provenance.tokens.provider, "token-commons");
  assert.equal(payload.provenance.tokens.freshness, "cached");
  assert.equal(payload.provenance.tokens.retrieved_at, NOW);
});

test("a token detail exposes the stored snapshot and keeps each source separate", () => {
  const payload = tokenDetailPayload({
    token: TOKEN,
    market: market(),
    stored: snapshot(),
    profile: null,
    nowIso: NOW,
  });

  assert.equal(payload.latest_snapshot?.price_usd, 56.63);
  assert.equal(payload.market.freshness, "cached");
  assert.equal(payload.provenance.market.provider, "CoinGecko");
  // A profile that was never cached is unavailable with a reason, not null silently.
  assert.equal(payload.provenance.profile.freshness, "unavailable");
  assert.match(String(payload.provenance.profile.reason), /never fetches a profile/);
  assert.equal(payload.profile, null);
});

test("a failed provider read is unavailable with the provider's reason", () => {
  const failed = market({ payload: null, retrievedAt: null, freshness: "unavailable", error: "429 from CoinGecko" });
  const payload = tokenDetailPayload({
    token: TOKEN,
    market: failed,
    stored: undefined,
    profile: null,
    nowIso: NOW,
  });

  assert.equal(payload.market.freshness, "unavailable");
  assert.equal(payload.market.price_usd, null);
  assert.equal(payload.latest_snapshot, null);
  assert.equal(payload.provenance.market.freshness, "unavailable");
  assert.equal(payload.provenance.market.reason, "429 from CoinGecko");
  assert.equal(payload.provenance.market.retrieved_at, null);
});

/* ---------------------------------------------------------------- thesis */

test("thesis provenance is per source, never one blanket entry", () => {
  const payload = thesisPayload({ token: TOKEN, takes: [take(), take({ id: "take_2", stance: "bearish" })], market: market(), nowIso: NOW });

  assert.deepEqual(payload.counts, { root_takes: 2, bullish: 1, bearish: 1, neutral: 0 });
  assert.deepEqual(Object.keys(payload.provenance).sort(), ["market", "takes"]);
  assert.equal(payload.provenance.takes.provider, "token-commons");
  assert.equal(payload.provenance.market.freshness, "cached");
  assert.equal(payload.thesis[0].compiled_predicate?.summary, "Price >= $63.43");
  assert.equal(payload.thesis[0].stance_consistency, "consistent");
  assert.deepEqual(payload.thesis[0].counts, { endorsements: 2, challenges: 1, forks: 0 });
});

test("a Take with no forecast compiles to null rather than a guessed predicate", () => {
  const parsed = apiTake(take({ forecast_spec_json: null, stance: "neutral" }));
  assert.equal(parsed.forecast, null);
  assert.equal(parsed.compiled_predicate, null);
  assert.equal(parsed.stance_consistency, "unknown");
});

/* ---------------------------------------------------------------- feed */

function feedFixture(overrides: Partial<TokenFeedPayload> = {}): TokenFeedPayload {
  return {
    token: TOKEN,
    sort: "latest",
    generatedAt: NOW,
    market: {
      provider: "CoinGecko",
      retrievedAt: "2026-12-14T11:59:30.000Z",
      freshness: "live",
      error: null,
      priceUsd: 56.63,
      change24hPct: -2.3,
      change7dPct: 4.1,
      volume24hUsd: 1_200_000_000,
      marketCapUsd: 31_000_000_000,
      observedAt: "2026-12-14T11:59:00.000Z",
    },
    marketUpdates: [],
    events: [event()],
    takes: [],
    forks: [],
    challenges: [],
    timeline: [],
    page: { limit: 25, cursor: null, nextCursor: null, hasMore: false, marketRowsOmitted: 0 },
    counts: {
      rootTakes: 0,
      events: 1,
      marketUpdates: 0,
      marketDays: 0,
      challenges: 0,
      forks: 0,
      endorsements: 0,
    },
    dataNotes: [],
    ...overrides,
  };
}

test("feed provenance reports the market freshness and one entry per publisher", () => {
  const payload = feedPayload(
    feedFixture({ events: [event(), event({ id: "evt_2", source_provider: "Cointelegraph" })] }),
    NOW,
  );

  const keys = Object.keys(payload.provenance).sort();
  assert.deepEqual(keys, ["events:cointelegraph", "events:the-defiant", "market", "takes"]);
  assert.equal(payload.provenance.market.freshness, "live");
  assert.equal(payload.provenance["events:the-defiant"].retrieved_at, "2026-12-14T09:00:00.000Z");
  // The feed itself is untouched: the API adds provenance, it does not rebuild.
  assert.equal(payload.timeline.length, 0);
  assert.equal(payload.counts.events, 1);
});

/* ---------------------------------------------------------------- liquidity */

test("liquidity unavailable is an explicit reason, never a zero", () => {
  const view = pools({ freshness: "unavailable", retrievedAt: null, deepestPool: null, pools: [], error: "onchain pool liquidity is only tracked for Solana mainnet tokens (not solana-devnet)" });
  const payload = liquidityPayload({ ...TOKEN, network: "solana-devnet" }, view);

  assert.equal(payload.freshness, "unavailable");
  assert.equal(payload.pools.length, 0);
  assert.equal(payload.deepest_pool, null);
  assert.match(String(payload.reason), /only tracked for Solana mainnet/);
  assert.equal(payload.provenance.liquidity.reason, payload.reason);
});

/* ---------------------------------------------------------------- news */

test("news provenance names each publisher", () => {
  const payload = newsPayload({ token: TOKEN, events: [event()], health: [health()] });
  assert.equal(payload.count, 1);
  assert.equal(payload.news[0].publisher, "The Defiant");
  assert.equal(payload.news[0].matched_by, "rules");
  assert.equal(payload.provenance["news:the-defiant"].freshness, "cached");
});

test("an empty news list says why it is empty", () => {
  const never = newsPayload({ token: TOKEN, events: [], health: [] });
  assert.equal(never.count, 0);
  assert.equal(never.provenance.news.freshness, "unavailable");
  assert.match(String(never.provenance.news.reason), /no news ingestion has run/);

  const broken = newsPayload({
    token: TOKEN,
    events: [],
    health: [health({ status: "error", error_message: "403" })],
  });
  assert.equal(broken.provenance.news.freshness, "unavailable");
  assert.match(String(broken.provenance.news.reason), /every configured news feed last reported an error/);

  const quiet = newsPayload({ token: TOKEN, events: [], health: [health()] });
  assert.equal(quiet.provenance.news.freshness, "cached");
  assert.match(String(quiet.provenance.news.reason), /matched no stored headline/);
});

/* ---------------------------------------------------------------- takes */

function evaluation(overrides: Partial<Evaluation> = {}): Evaluation {
  return {
    id: "eval_1",
    take_id: "take_sol_1",
    evaluation_policy_version: "tc-eval-2",
    baseline_snapshot_id: "snap_1",
    evaluation_snapshot_id: "snap_2",
    metric: "price_usd",
    operator: ">=",
    target: ">= 63.43",
    baseline_value: 56.63,
    observed_value: 64.1,
    result: "met",
    methodology_json: JSON.stringify({
      policy: "tc-eval-2",
      metric: "price_usd",
      field_path: "market_snapshot.payload_json.current_price",
      observed: { value: 64.1, endpoint: "/coins/solana/market_chart/range" },
      evaluated_at: "2026-12-20T00:00:00.000Z",
    }),
    evaluated_at: "2026-12-20T00:00:00.000Z",
    ...overrides,
  };
}

test("a Take carries evidence provenance per provider and the verdict's criterion source", () => {
  const payload = takeDetailPayload({
    take: take(),
    evidence: [evidence(), evidence({ id: "ev_2", provider: "CoinGecko Onchain" })],
    linkedEvents: [],
    evaluation: evaluation(),
    nowIso: NOW,
  });

  const keys = Object.keys(payload.provenance).sort();
  assert.deepEqual(keys, ["criterion", "evaluation", "evidence:coingecko", "evidence:coingecko-onchain", "take"]);
  assert.equal(payload.provenance.evaluation.freshness, "cached");
  assert.equal(payload.provenance.criterion.freshness, "cached");
  assert.equal(payload.evaluation?.methodology?.policy, "tc-eval-2");
  assert.equal(payload.evidence[0].claim, "Spot price $56.63");
});

test("an inconclusive verdict marks its criterion unavailable with the stored reason", () => {
  const payload = evaluationPayload({
    takeId: "take_sol_1",
    evaluation: evaluation({
      result: "inconclusive",
      observed_value: null,
      target: null,
      methodology_json: JSON.stringify({
        policy: "tc-eval-2",
        reason: "no_horizon_data",
        detail: "no point at the horizon inside tolerance",
      }),
    }),
  });

  assert.equal(payload.result, "inconclusive");
  assert.equal(payload.provenance.evaluation.freshness, "cached");
  assert.equal(payload.provenance.criterion.freshness, "unavailable");
  assert.equal(payload.provenance.criterion.reason, "no_horizon_data");
  assert.equal(payload.evaluation?.result, "inconclusive");
});

test("a Take whose horizon has not been reached reports the absence, not a zero", () => {
  const payload = evaluationPayload({ takeId: "take_sol_1", evaluation: undefined });
  assert.equal(payload.result, null);
  assert.equal(payload.evaluation, null);
  assert.equal(payload.provenance.evaluation.freshness, "unavailable");
  assert.match(String(payload.provenance.evaluation.reason), /horizon has not been reached/);
});

/* ---------------------------------------------------------------- query & errors */

test("limit parsing refuses nonsense instead of coercing it", () => {
  assert.deepEqual(parseLimitParam(new URLSearchParams(""), 50, 100), { ok: true, limit: 50 });
  assert.deepEqual(parseLimitParam(new URLSearchParams("limit=7"), 50, 100), { ok: true, limit: 7 });
  assert.equal(parseLimitParam(new URLSearchParams("limit=0"), 50, 100).ok, false);
  assert.equal(parseLimitParam(new URLSearchParams("limit=101"), 50, 100).ok, false);
  assert.equal(parseLimitParam(new URLSearchParams("limit=2.5"), 50, 100).ok, false);
  assert.equal(parseLimitParam(new URLSearchParams("limit=abc"), 50, 100).ok, false);
});

test("every error uses one shape and is itself unavailable with a reason", async () => {
  const body = apiErrorBody({
    code: "unknown_token",
    error: "unknown token",
    detail: "no registered token for solana-mainnet-beta/nope",
    source: "token",
  });

  assert.deepEqual(Object.keys(body).sort(), ["code", "detail", "error", "provenance"]);
  assert.equal(body.code, "unknown_token");
  assert.equal(body.provenance.token.freshness, "unavailable");
  assert.equal(body.provenance.token.reason, "unknown token");

  const res = jsonError(429, {
    code: "rate_limited",
    error: "rate limited",
    detail: "retry after 12s",
    source: "rate_limit",
    headers: { "retry-after": "12" },
  });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "12");
  const parsed = (await res.json()) as { error: string; code: string };
  assert.equal(parsed.code, "rate_limited");
});

/* ---------------------------------------------------------------- openapi */

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) routeFiles(full, out);
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

function pathOf(routeFile: string, appDir: string): string {
  const rel = path.relative(appDir, routeFile).replace(/\/route\.ts$/, "");
  return `/${rel}`.replace(/\[([^\]]+)\]/g, "{$1}");
}

test("the OpenAPI document parses and covers every route file", () => {
  const doc = openApiDocument();
  // Must survive a JSON round trip: it is served as JSON, not just an object.
  const parsed = JSON.parse(JSON.stringify(doc)) as {
    openapi: string;
    info: { title: string; version: string };
    paths: Record<string, Record<string, unknown>>;
  };

  assert.equal(parsed.openapi, "3.1.0");
  assert.equal(parsed.info.version, "1.0.0");

  const appDir = path.join(process.cwd(), "app");
  const routes = routeFiles(path.join(appDir, "api/v1"));
  assert.ok(routes.length >= 9, `expected at least 9 route files, found ${routes.length}`);

  for (const file of routes) {
    const routePath = pathOf(file, appDir);
    assert.ok(parsed.paths[routePath], `route ${routePath} is missing from the OpenAPI document`);
    const ops = parsed.paths[routePath];
    for (const [method, op] of Object.entries(ops)) {
      assert.ok(["get", "post", "put", "patch", "delete"].includes(method));
      const responses = (op as { responses?: Record<string, unknown> }).responses;
      assert.ok(responses && Object.keys(responses).length > 0, `${method} ${routePath} has no responses`);
    }
  }

  // Every $ref must resolve inside the document.
  const refs = new Set<string>();
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "$ref" && typeof value === "string") refs.add(value);
      else walk(value);
    }
  };
  walk(doc);
  assert.ok(refs.size > 0);
  for (const ref of refs) {
    const parts = ref.replace(/^#\//, "").split("/");
    let node: unknown = doc;
    for (const part of parts) {
      node = (node as Record<string, unknown> | undefined)?.[part];
    }
    assert.ok(node, `unresolved $ref ${ref}`);
  }
});

test("the feed's kind parameter is documented with exactly the kinds the stream emits", () => {
  const doc = openApiDocument() as unknown as {
    paths: Record<string, { get: { parameters: Array<{ name: string; in: string; schema?: { type?: string; items?: { enum?: string[] } } }> } }>;
  };
  const params = doc.paths["/api/v1/tokens/{network}/{address}/feed"].get.parameters;
  const kind = params.find((p) => p.name === "kind" && p.in === "query");
  assert.ok(kind, "the feed route must document a kind query parameter");
  assert.equal(kind.schema?.type, "array");
  assert.deepEqual(kind.schema?.items?.enum, [...FEED_ITEM_KINDS]);
});
