import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CAPTURE_PROVIDER,
  STOCK_CAPTURE_FILE,
  capturedPoolId,
  capturedSnapshotId,
  capturedSnapshotRows,
  isDailySeries,
  parseStockCapture,
  readStockCapture,
  type CapturedToken,
} from "./stock-capture";

const DAY_MS = 86_400_000;

/**
 * The seeded universe is real provider data, and these tests are what stops it
 * turning into a fixture again by accident.
 *
 * The seed used to write its history as a curve scaled off one live price and
 * labelled it "CoinGecko (demo backfill)". That label was honest about a fixture
 * and would be a lie about the captured closes that replaced it. So the labels
 * are asserted here, along with the two times a row has to carry: the instant the
 * observation belongs to (`observed_at`, three months of them) and the one
 * retrieval they arrived in (`retrieved_at`, one capture time). A single
 * retrieval holding 90 observations is exactly the case where those two collapse
 * into the same number and nobody notices.
 */

const capture = readStockCapture();

test("the committed capture holds the six Solana tokenized equities", () => {
  assert.equal(capture.tokens.length, 6, "six tokenized equities, not five and not seven");
  assert.deepEqual(
    capture.tokens.map((t) => t.symbol).sort(),
    ["CRCLx", "GOOGLx", "MSTRx", "NVDAon", "NVDAx", "TSLAx"],
  );
  for (const token of capture.tokens) {
    assert.equal(token.network, "solana-mainnet-beta", `${token.symbol} is on Solana mainnet`);
    assert.match(token.address, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/, `${token.symbol} carries a real base58 mint`);
    assert.ok(token.coingeckoId.length > 0, `${token.symbol} names the provider id it was read by`);
    assert.ok(token.priceUsd > 0, `${token.symbol} has a positive captured price`);
  }
  const mints = new Set(capture.tokens.map((t) => t.address));
  assert.equal(mints.size, capture.tokens.length, "no two tokens share a mint");
});

test("every captured token has a daily close series, oldest first, one per UTC day", () => {
  for (const token of capture.tokens) {
    assert.ok(token.dailyCloses.length >= 90, `${token.symbol}: expected ~90 closes, got ${token.dailyCloses.length}`);
    assert.equal(isDailySeries(token), true, `${token.symbol}: closes are one per UTC day with the quote last`);
    for (const [ms, price] of token.dailyCloses) {
      assert.ok(Number.isFinite(ms) && Number.isFinite(price) && price > 0, `${token.symbol}: real point`);
    }
    // The last point is the capture's live quote; the rest sit on UTC midnights.
    const historic = token.dailyCloses.slice(0, -1);
    for (const [ms] of historic) {
      assert.equal(ms % DAY_MS, 0, `${token.symbol}: historical closes are stamped 00:00 UTC`);
    }
    const [quoteMs] = token.dailyCloses[token.dailyCloses.length - 1];
    const [priorMs] = token.dailyCloses[token.dailyCloses.length - 2];
    assert.ok(quoteMs > priorMs, `${token.symbol}: the quote comes after the last close`);
    assert.ok(quoteMs - priorMs <= DAY_MS, `${token.symbol}: the quote belongs to the final day`);
  }
});

test("two issuers wrap the same equity at two different prices", () => {
  const x = capture.tokens.find((t) => t.symbol === "NVDAx");
  const on = capture.tokens.find((t) => t.symbol === "NVDAon");
  assert.ok(x && on, "both NVDA wrappers are in the captured universe");
  assert.notEqual(x.priceUsd, on.priceUsd, "the same equity at two prices is the interesting fact");
  assert.equal(x.address === on.address, false, "different mints, not the same token twice");
});

/* ---------------------------------------------------------------- the rows */

const rows = capturedSnapshotRows(capture.tokens[0], capture.capturedAt);

test("seeded rows carry the provider that produced them, never a fixture label", () => {
  assert.equal(CAPTURE_PROVIDER, "CoinGecko");
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.equal(row.provider, "CoinGecko", "a captured close is CoinGecko data");
    assert.doesNotMatch(row.provider, /demo|fixture|backfill/i, "a real observation is never labelled a fixture");
    assert.match(row.endpoint, /^\/coins\/nvidia-xstock\/market_chart/);
  }
  const providers = new Set(capture.tokens.flatMap((t) => capturedSnapshotRows(t, capture.capturedAt).map((r) => r.provider)));
  assert.deepEqual([...providers], ["CoinGecko"]);
});

test("one retrieval, many observations: observed_at varies, retrieved_at does not", () => {
  const retrieved = new Set(rows.map((r) => r.retrievedAt));
  assert.deepEqual([...retrieved], [capture.capturedAt], "every row came from the same capture");
  const observed = new Set(rows.map((r) => r.observedAt));
  assert.equal(observed.size, rows.length, "each close keeps its own observation time");

  const historic = rows.filter((r) => !r.isQuote);
  for (const row of historic) {
    assert.notEqual(row.observedAt, row.retrievedAt, "a 90-day-old close is not this morning's quote");
    assert.ok(Date.parse(row.observedAt) < Date.parse(row.retrievedAt), "the observation precedes the retrieval");
  }

  const quote = rows.find((r) => r.isQuote);
  assert.ok(quote, "exactly one live quote");
  assert.equal(rows.filter((r) => r.isQuote).length, 1);
  assert.equal(quote.observedAt, rows[rows.length - 1].observedAt, "the quote is the last observation");
});

test("a historical close states a change derived from two stored closes, and nothing it did not observe", () => {
  const token = capture.tokens[0];
  const points = token.dailyCloses;
  for (const [index, row] of rows.entries()) {
    if (row.isQuote) continue;
    assert.equal(row.payload.market_cap, null, "the capture did not observe market cap per day; it is not invented");
    assert.equal(row.payload.total_volume, null);
    assert.equal(row.payload.high_24h, null);
    const expected =
      index === 0 ? null : ((points[index][1] - points[index - 1][1]) / points[index - 1][1]) * 100;
    if (expected === null) {
      assert.equal(row.payload.price_change_percentage_24h, null, "the first point has nothing to move from");
    } else {
      assert.ok(
        Math.abs((row.payload.price_change_percentage_24h ?? NaN) - expected) < 1e-9,
        "the 24h change is the two stored closes, not an estimate",
      );
    }
    if (index < 7) {
      assert.equal(
        row.payload.price_change_percentage_7d_in_currency,
        null,
        "no 7d change is claimed before seven closes exist",
      );
    }
  }
});

test("the quote carries the market row the capture observed", () => {
  const token = capture.tokens[0];
  const quote = rows[rows.length - 1];
  assert.equal(quote.payload.current_price, token.priceUsd);
  assert.equal(quote.payload.market_cap, token.marketCapUsd);
  assert.equal(quote.payload.total_volume, token.volume24hUsd);
  assert.equal(quote.payload.price_change_percentage_24h, token.change24hPct);
  assert.equal(quote.payload.price_change_percentage_7d_in_currency, token.change7dPct);
  assert.equal(quote.payload.last_updated, quote.observedAt);
});

/* ------------------------------------------------------------- validation */

test("a capture that would seed half a universe fails loudly instead of skipping", () => {
  const raw = { capturedAt: "2026-12-15T03:35:56Z", tokens: [{ symbol: "NVDAx" }] };
  assert.throws(() => parseStockCapture(raw), /NVDAx\.address: missing mint address/);

  const noTimestamp = { capturedAt: "not-a-time", tokens: [] };
  assert.throws(() => parseStockCapture(noTimestamp), /capturedAt/);

  const empty = { capturedAt: "2026-12-15T03:35:56Z", tokens: [] };
  assert.throws(() => parseStockCapture(empty), /no tokens captured/);

  const short: CapturedToken = {
    ...capture.tokens[0],
    dailyCloses: capture.tokens[0].dailyCloses.slice(0, 4),
  };
  assert.throws(
    () => parseStockCapture({ capturedAt: capture.capturedAt, tokens: [short] }),
    /a 7d change needs at least 8/,
  );
});

test("a failed pool read is no pool data, never a pool with zero liquidity", () => {
  const withPoolError = parseStockCapture({
    ...JSON.parse(JSON.stringify({ capturedAt: capture.capturedAt, tokens: capture.tokens })),
    tokens: [
      {
        ...capture.tokens[5],
        pools: [{ error: "HTTP Error 429: Too Many Requests" }],
      },
    ],
  });
  assert.equal(withPoolError.tokens[0].pools.length, 0, "an error row is not a pool");
  assert.equal(capture.tokens[5].symbol, "CRCLx");
  assert.equal(capture.tokens[5].pools.length, 0, "the capture's CRCLx read failed, and it stores no pool for it");
});

test("the capture file the seed reads is the one this test read", () => {
  assert.equal(STOCK_CAPTURE_FILE, "data/tokenized-stocks-capture-2026-12-15.json");
});

test("every captured row gets its own id, and the same row gets the same id on a reload", () => {
  const token = capture.tokens[0];
  const rows = capturedSnapshotRows(token, capture.capturedAt);
  assert.ok(rows.length > 1, "the capture holds more than one observation per token");

  const ids = rows.map((row) => capturedSnapshotId("tok_example", rows[0].retrievedAt, row.observedAt));
  assert.equal(new Set(ids).size, rows.length, "one retrieval, many observations, one id each");

  // Stability is what makes a reload an update instead of a second copy.
  assert.equal(
    capturedSnapshotId("tok_example", rows[0].retrievedAt, rows[0].observedAt),
    ids[0],
  );
  assert.notEqual(
    capturedSnapshotId("tok_other", rows[0].retrievedAt, rows[0].observedAt),
    ids[0],
    "the token is part of the identity",
  );

  const pools = capture.tokens.filter((t) => t.pools.length > 0);
  const poolIds = pools.flatMap((t) =>
    t.pools.map((pool) => capturedPoolId(`tok_${t.symbol}`, capture.capturedAt, pool.address)),
  );
  assert.ok(poolIds.length > 1);
  assert.equal(new Set(poolIds).size, poolIds.length, "three pools under one token are three rows");
});

test("the id does not carry the price, so a corrected payload updates the same row", () => {
  const a = capturedSnapshotId("tok_example", "2026-12-15T03:35:56.000Z", "2026-12-01T00:00:00.000Z");
  const b = capturedSnapshotId("tok_example", "2026-12-15T03:35:56.000Z", "2026-12-01T00:00:00.000Z");
  assert.equal(a, b);
  assert.match(a, /^snap_cap_[0-9a-f]{24}$/);
});

test("the full capture produces as many ids as it has observations", () => {
  const ids = capture.tokens.flatMap((token: CapturedToken) => {
    const rows = capturedSnapshotRows(token, capture.capturedAt);
    return rows.map((row) => capturedSnapshotId(`tok_${token.symbol}`, row.retrievedAt, row.observedAt));
  });
  const observations = capture.tokens.reduce((n, token) => n + token.dailyCloses.length, 0);
  assert.equal(ids.length, observations, "one id per captured observation");
  assert.equal(new Set(ids).size, ids.length, "no two observations share an id");
  assert.ok(ids.length > 500, `the capture holds ${ids.length} observations, which is a series and not a point`);
});
