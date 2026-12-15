import assert from "node:assert/strict";
import { test } from "node:test";
import type { MarketSnapshotPayload } from "./coingecko";
import { marketForToken, priceSeriesForToken, type MarketDeps, type PriceSeriesDeps } from "./market";
import { marketPopulation, samePopulation, seamSentence } from "./market-population";

/**
 * Freshness rules (BUILD_PLAN §6).
 *
 * The failure this guards is the expensive one: a CoinGecko read that fails and
 * is rendered anyway — as a zero, or as yesterday's snapshot presented as
 * current. Each case below asserts the returned `freshness`, `retrievedAt` and
 * `error`, which is exactly what the UI copies onto the page.
 */

const NOW = Date.parse("2026-12-11T09:30:00.000Z");

const TOKEN = {
  id: "tok_1",
  network: "solana-mainnet-beta",
  address: "So11111111111111111111111111111111111111112",
  symbol: "SOL",
  name: "Solana",
  coingecko_id: "solana",
  decimals: 9,
  metadata_source: "coingecko",
  is_demo: false,
};

function snapshot(price: number): MarketSnapshotPayload {
  return {
    id: "solana",
    symbol: "sol",
    name: "Solana",
    current_price: price,
    market_cap: 1,
    market_cap_rank: 6,
    fully_diluted_valuation: 1,
    total_volume: 1,
    high_24h: 1,
    low_24h: 1,
    price_change_percentage_24h: 1,
    price_change_percentage_7d_in_currency: 1,
    circulating_supply: 1,
    total_supply: 1,
    max_supply: null,
    ath: 1,
    ath_change_percentage: 1,
    last_updated: "2026-12-11T09:00:00.000Z",
  };
}

function deps(over: {
  cachedAt?: string | null;
  cachedPayload?: MarketSnapshotPayload;
  failFetch?: boolean;
}): { deps: MarketDeps; inserts: unknown[]; counter: { fetches: number } } {
  const inserts: unknown[] = [];
  const counter = { fetches: 0 };
  const d: MarketDeps = {
    getTokenById: async () => TOKEN,
    latestSnapshotForToken: async () =>
      over.cachedAt
        ? {
            id: "snap_cached",
            token_id: "tok_1",
            provider: "CoinGecko",
            payload_json: JSON.stringify(over.cachedPayload ?? snapshot(99)),
            observed_at: "2026-12-09T00:00:00.000Z",
            retrieved_at: over.cachedAt,
            source_endpoint: "/coins/markets",
            capture_kind: "page_view",
          }
        : undefined,
    insertSnapshot: async (args) => {
      inserts.push(args);
      return "snap_new";
    },
    fetchSnapshot: async () => {
      counter.fetches += 1;
      if (over.failFetch) throw new Error("CoinGecko /coins/markets -> 429: rate limited");
      return snapshot(150.25);
    },
    now: () => NOW,
  };
  return { deps: d, inserts, counter };
}

test("a failed fetch with no stored snapshot is unavailable and carries no price", async () => {
  const { deps: d, inserts } = deps({ failFetch: true });
  const view = await marketForToken("tok_1", d);
  assert.equal(view.freshness, "unavailable");
  assert.equal(view.payload, null);
  assert.equal(view.retrievedAt, null);
  assert.match(view.error ?? "", /429/);
  assert.equal(inserts.length, 0, "nothing is stored for a read that failed");
});

test("a failed fetch with a stored snapshot is cached, keeps its original retrieval time and says why", async () => {
  const { deps: d } = deps({ failFetch: true, cachedAt: "2026-12-09T23:59:00.000Z" });
  const view = await marketForToken("tok_1", d);
  assert.equal(view.freshness, "cached");
  assert.equal(view.retrievedAt, "2026-12-09T23:59:00.000Z");
  assert.equal(view.payload?.current_price, 99);
  assert.match(view.error ?? "", /429/);
});

test("a successful fetch is live, timestamped now and stored as a snapshot", async () => {
  const { deps: d, inserts, counter } = deps({});
  const view = await marketForToken("tok_1", d);
  assert.equal(view.freshness, "live");
  assert.equal(view.retrievedAt, "2026-12-11T09:30:00.000Z");
  assert.equal(view.payload?.current_price, 150.25);
  assert.equal(view.error, null);
  assert.equal(counter.fetches, 1);
  assert.equal(inserts.length, 1);
});

test("a snapshot inside the cache window is served as cached, never relabelled live", async () => {
  const { deps: d, counter } = deps({ cachedAt: "2026-12-11T09:29:30.000Z" });
  const view = await marketForToken("tok_1", d);
  assert.equal(view.freshness, "cached");
  assert.equal(view.error, null);
  assert.equal(counter.fetches, 0, "a fresh cached read must not spend a CoinGecko call");
});

test("a token with no CoinGecko id is unavailable rather than fetched by ticker", async () => {
  const { deps: d, counter } = deps({});
  const noId = { ...d, getTokenById: async () => ({ ...TOKEN, coingecko_id: null }) } as MarketDeps;
  const view = await marketForToken("tok_1", noId);
  assert.equal(view.freshness, "unavailable");
  assert.equal(view.payload, null);
  assert.equal(counter.fetches, 0);
});

/* ------------------------------------------------------- price series line */

/**
 * The chart's fallback. A tokenized stock holds three months of captured closes;
 * a provider that answers 429 is a reason to draw the record the page already
 * has, not a reason to render an empty box — as long as the caller is told which
 * of the two it is looking at.
 */
function seriesDeps(over: {
  fail?: boolean;
  points?: number;
  stored?: Array<{ t: number; p: number; fixture?: boolean }>;
}): PriceSeriesDeps {
  return {
    getTokenById: async () => TOKEN,
    fetchPriceSeries: async () => {
      if (over.fail) throw new Error("CoinGecko /coins/solana/market_chart -> 429");
      const n = over.points ?? 3;
      return Array.from({ length: n }, (_, i) => ({ t: NOW - (n - i) * 3_600_000, p: 100 + i }));
    },
    storedPrices: async () => over.stored ?? [],
    now: () => NOW,
  };
}

test("a live provider series is labelled as one", async () => {
  const view = await priceSeriesForToken("tok_1", 7, seriesDeps({}));
  assert.equal(view.source, "provider");
  assert.equal(view.error, null);
  assert.equal(view.series.length, 3);
  assert.equal(view.observedFrom, null);
});

test("a failed provider read draws the stored observations and says what they are", async () => {
  const view = await priceSeriesForToken(
    "tok_1",
    7,
    seriesDeps({
      fail: true,
      stored: [
        { t: Date.parse("2026-12-09T00:00:00.000Z"), p: 124.2 },
        { t: Date.parse("2026-12-10T00:00:00.000Z"), p: 128.06 },
        { t: Date.parse("2026-12-11T00:00:00.000Z"), p: 123.99 },
      ],
    }),
  );
  assert.equal(view.source, "stored");
  assert.match(view.error ?? "", /429/, "the provider failure is still reported");
  assert.equal(view.series.length, 3);
  assert.equal(view.observedFrom, "2026-12-09T00:00:00.000Z");
});

test("a failed read with nothing stored is still an empty chart, never an invented line", async () => {
  const empty = await priceSeriesForToken("tok_1", 7, seriesDeps({ fail: true, stored: [] }));
  assert.equal(empty.source, "none");
  assert.deepEqual(empty.series, []);
  assert.match(empty.error ?? "", /429/);

  const onePoint = await priceSeriesForToken(
    "tok_1",
    7,
    seriesDeps({ fail: true, stored: [{ t: NOW, p: 100 }] }),
  );
  assert.equal(onePoint.source, "none", "one point is not a series");
});

test("a provider that answers with a single point is not a series either", async () => {
  const view = await priceSeriesForToken("tok_1", 7, seriesDeps({ points: 1 }));
  assert.equal(view.source, "none");
  assert.deepEqual(view.series, []);
});


/* ------------------------------------------------- records and their seams */

test("a generated row and a provider read are told apart by the row's own provenance", () => {
  assert.equal(marketPopulation({ provider: "demo-fixture" }), "fixture");
  assert.equal(
    marketPopulation({ provider: "CoinGecko (demo backfill)", endpoint: "/coins/markets?ids=jup" }),
    "fixture",
    "a scaled backfill is still generated, whatever the anchor was",
  );
  assert.equal(
    marketPopulation({ provider: "CoinGecko", endpoint: "/coins/markets?ids=jup#demo-backfill" }),
    "fixture",
    "the backfill suffix marks the row even under the provider's name",
  );
  assert.equal(marketPopulation({ provider: "CoinGecko", endpoint: "/coins/markets?ids=jup" }), "read");
});

test("a move is only measured between two observations of one record", () => {
  const fixture = { provider: "demo-fixture" };
  const read = { provider: "CoinGecko", endpoint: "/coins/markets?ids=jup" };
  assert.equal(samePopulation(fixture, fixture), true);
  assert.equal(samePopulation(read, read), true);
  assert.equal(samePopulation(fixture, read), false);
  assert.match(seamSentence(fixture, read), /demo fixture/);
  assert.match(seamSentence(fixture, read), /provider read/);
});

test("a live read and a cached read name the same record, so a change stays measurable", async () => {
  const cached = await marketForToken("tok_1", deps({ cachedAt: "2026-12-11T09:29:30.000Z" }).deps);
  const live = await marketForToken("tok_1", deps({}).deps);
  assert.equal(marketPopulation(cached), "read");
  assert.equal(
    samePopulation(cached, live),
    true,
    "a cached provider read and a fresh one are one record, not two populations",
  );
});

test("a stored line is drawn from one record, so a fixture is never joined to a live read", async () => {
  const view = await priceSeriesForToken(
    "tok_1",
    7,
    seriesDeps({
      fail: true,
      stored: [
        { t: Date.parse("2026-12-09T00:00:00.000Z"), p: 0.83, fixture: true },
        { t: Date.parse("2026-12-10T00:00:00.000Z"), p: 0.9, fixture: true },
        { t: Date.parse("2026-12-11T00:00:00.000Z"), p: 0.1845, fixture: false },
        { t: Date.parse("2026-12-11T03:00:00.000Z"), p: 0.1851, fixture: false },
      ],
    }),
  );
  assert.equal(view.source, "stored");
  assert.deepEqual(
    view.series.map((p) => p.p),
    [0.1845, 0.1851],
    "the fixture points are not joined to the provider reads",
  );
  assert.equal(view.fixtureObservationsDropped, 2);
  assert.equal(view.observedFrom, "2026-12-11T00:00:00.000Z");

  // With no provider read after them, the fixtures are the only record and are
  // drawn as themselves: one record, no seam.
  const fixturesOnly = await priceSeriesForToken(
    "tok_1",
    7,
    seriesDeps({
      fail: true,
      stored: [
        { t: Date.parse("2026-12-09T00:00:00.000Z"), p: 0.83, fixture: true },
        { t: Date.parse("2026-12-10T00:00:00.000Z"), p: 0.9, fixture: true },
      ],
    }),
  );
  assert.equal(fixturesOnly.series.length, 2);
  assert.equal(fixturesOnly.fixtureObservationsDropped, 0);
});
