import assert from "node:assert/strict";
import { test } from "node:test";
import type { MarketSnapshotPayload } from "./coingecko";
import { marketForToken, type MarketDeps } from "./market";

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
