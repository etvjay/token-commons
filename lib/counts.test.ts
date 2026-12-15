/**
 * The count module, tested where a count can lie.
 *
 * Four claims:
 *
 *   1. The devnet test token is excluded from every market figure and named in
 *      the same sentence that excludes it, so the stored total and the printed
 *      total can never differ in silence.
 *   2. The instrument split adds up to the number it is introduced by, including
 *      when a read is unusable.
 *   3. Root Takes, forks and revisions are disjoint, and `onRecord` is their sum.
 *   4. The SQL agrees with the pure functions on a real Postgres, including a
 *      Take that is both a fork and a revision (counted once, as a revision).
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { testDatabase } from "./test-database";
import {
  MARKET_INSTRUMENT_SQL,
  countInstruments,
  devnetNote,
  hasUsableRead,
  instrumentSentence,
  isDevnetTestToken,
  readRecordCounts,
  readTakeCounts,
  takeBreakdown,
  takeKindOf,
  takeRatio,
  takeSentence,
  type InstrumentRow,
  type TakeCounts,
} from "./counts";

const DB = testDatabase("lib/counts.test.ts");
const ROOT = process.cwd();
const EM_DASH = /\u2014/;
const SHORT = /\bshort(ing|ed|s)?\b(?!\w)/i;

function row(over: Partial<InstrumentRow> = {}): InstrumentRow {
  return {
    network: "solana-mainnet-beta",
    assetClass: "crypto",
    currentPrice: 1.23,
    retrievedAt: "2026-12-15T03:35:56.000Z",
    hasPoolRead: false,
    ...over,
  };
}

function takes(over: Partial<TakeCounts> = {}): TakeCounts {
  return {
    roots: 0,
    forks: 0,
    revisions: 0,
    onRecord: 0,
    open: 0,
    openRoots: 0,
    resolved: 0,
    withdrawn: 0,
    superseded: 0,
    challenges: 0,
    replies: 0,
    ...over,
  };
}

test("the devnet test token is stored but is not a market instrument", () => {
  const counts = countInstruments([
    row({ assetClass: "tokenized_equity" }),
    row({ assetClass: "tokenized_equity" }),
    row({ assetClass: "crypto" }),
    row({ network: "solana-devnet", assetClass: "crypto" }),
  ]);
  assert.equal(counts.stored, 4);
  assert.equal(counts.devnet, 1);
  assert.equal(counts.market, 3);
  assert.equal(counts.equities, 2);
  assert.equal(counts.crypto, 1);
  assert.equal(counts.equities + counts.crypto, counts.market);
});

test("the sentence that excludes the test token says so, in the same sentence", () => {
  const counts = countInstruments([
    row({ assetClass: "tokenized_equity" }),
    row({ network: "solana-devnet" }),
  ]);
  const sentence = instrumentSentence(counts);
  assert.match(sentence, /^1 market instrument is stored: 1 tokenized equity/);
  assert.doesNotMatch(sentence, /0 crypto/);
  assert.match(sentence, /\(plus 1 devnet test token that exists so the swap widget has a pool\)/);
  assert.equal(devnetNote(counts)?.split(".")[0], "1 devnet test token is stored so the swap widget has a pool");
  assert.doesNotMatch(sentence, EM_DASH);
  assert.doesNotMatch(sentence, SHORT);
});

test("an unusable read is a separate figure, never a third bucket in the split", () => {
  const counts = countInstruments([
    row({ assetClass: "tokenized_equity", currentPrice: null }),
    row({ assetClass: "crypto", retrievedAt: null }),
    row({ assetClass: "crypto" }),
  ]);
  assert.equal(counts.market, 3);
  assert.equal(counts.equities, 1);
  assert.equal(counts.crypto, 2);
  assert.equal(counts.equities + counts.crypto, counts.market);
  assert.equal(counts.unreadable, 2);
  assert.equal(counts.withRead, 1);
  assert.match(instrumentSentence(counts), /; 2 of them have no readable market read/);
});

test("a read with no clock is not usable, and an empty record says so without a zero", () => {
  assert.equal(hasUsableRead({ currentPrice: 1, retrievedAt: null }), false);
  assert.equal(hasUsableRead({ currentPrice: Number.NaN, retrievedAt: "2026-12-15T00:00:00Z" }), false);
  assert.equal(hasUsableRead({ currentPrice: 0, retrievedAt: "2026-12-15T00:00:00Z" }), true);
  const empty = countInstruments([]);
  assert.equal(instrumentSentence(empty), "No market instrument is stored");
  assert.equal(devnetNote(empty), null);
});

test("a token is a root, a fork or a revision, and never two", () => {
  assert.equal(takeKindOf({ parent_take_id: null, version_of_take_id: null }), "root");
  assert.equal(takeKindOf({ parent_take_id: "take_a", version_of_take_id: null }), "fork");
  assert.equal(takeKindOf({ parent_take_id: null, version_of_take_id: "take_a" }), "revision");
  // A revision of a fork is still one row and one kind: the revision wins.
  assert.equal(takeKindOf({ parent_take_id: "take_a", version_of_take_id: "take_b" }), "revision");
});

test("open of on record is one set and one subtraction", () => {
  const c = takes({ roots: 5, forks: 1, revisions: 0, onRecord: 6, open: 6, openRoots: 5 });
  assert.equal(takeRatio(c), "6 open of 6 on record");
  assert.equal(takeSentence(c), "6 of 6 Takes are open");
  assert.equal(takeBreakdown(c), "5 root Takes and 1 fork");
  assert.equal(takeSentence(takes()), "No Take is on record");
  assert.equal(takeBreakdown(takes({ roots: 1, onRecord: 1, open: 1, openRoots: 1 })), "1 root Take");
});

test("a failed read is named, not printed as a count of zero", () => {
  assert.equal(instrumentSentence(null), "The stored instrument count could not be read");
  assert.equal(takeRatio(null), "The Take count could not be read");
  assert.equal(takeSentence(null), "The Take count could not be read");
  assert.equal(takeBreakdown(null), "its split could not be read");
  assert.equal(devnetNote(null), null);
});

test("every phrase the module prints is free of em dashes and of the barred word", () => {
  const shapes = [
    countInstruments([]),
    countInstruments([row(), row({ network: "solana-devnet" })]),
    countInstruments([row({ currentPrice: null, retrievedAt: null })]),
  ];
  const phrases = shapes.flatMap((c) => [instrumentSentence(c), devnetNote(c) ?? ""]);
  const takeShapes = [takes(), takes({ roots: 1, onRecord: 1 }), takes({ roots: 4, forks: 2, revisions: 1, onRecord: 7, open: 3 })];
  phrases.push(...takeShapes.flatMap((c) => [takeRatio(c), takeSentence(c), takeBreakdown(c)]));
  for (const phrase of phrases) {
    assert.doesNotMatch(phrase, EM_DASH);
    assert.doesNotMatch(phrase, SHORT);
  }
});

/* --------------------------------------------------------------- real Postgres */

async function harness() {
  const own = await DB.schema();
  const pool = new Pool({ connectionString: own.url, max: 2 });
  const client = await pool.connect();
  await client.query(readFileSync(join(ROOT, "lib", "schema.sql"), "utf8"));
  return {
    db: { query: (sql: string, params?: unknown[]) => pool.query(sql, params) },
    client,
    close: async () => {
      client.release();
      await pool.end();
      await own.drop();
    },
  };
}

test("the SQL splits the stored record the way the definitions say", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await h.client.query(
      `INSERT INTO tokens (id, network, address, symbol, name, metadata_source, asset_class, is_demo) VALUES
         ('tok_nvda', 'solana-mainnet-beta', 'mint_nvda', 'NVDAx', 'NVIDIA xStock', 'coingecko', 'tokenized_equity', false),
         ('tok_jup', 'solana-mainnet-beta', 'mint_jup', 'JUP', 'Jupiter', 'coingecko', 'crypto', false),
         ('tok_test', 'solana-devnet', 'mint_test', 'TEST', 'Devnet test token', 'seeded', 'crypto', true)`,
    );
    await h.client.query(
      `INSERT INTO market_snapshots (id, token_id, provider, payload_json, retrieved_at, source_endpoint) VALUES
         ('snap_nvda', 'tok_nvda', 'CoinGecko', '{"current_price": 124.2}'::jsonb, now(), '/coins/markets'),
         ('snap_jup', 'tok_jup', 'CoinGecko', '{"current_price": null}'::jsonb, now(), '/coins/markets'),
         ('snap_test', 'tok_test', 'seeded', '{"current_price": 1}'::jsonb, now(), '/seed')`,
    );
    await h.client.query(
      `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value, horizon_at, status, parent_take_id, version_of_take_id) VALUES
         ('take_r1', 'tok_nvda', 'human', 'acc_1', 'Root one', 'body', 'bullish', 'timestamp', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 'open', NULL, NULL),
         ('take_r2', 'tok_nvda', 'human', 'acc_1', 'Root two', 'body', 'bearish', 'timestamp', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 'resolved', NULL, NULL),
         ('take_f1', 'tok_nvda', 'agent', 'agid_1', 'Fork one', 'body', 'neutral', 'timestamp', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 'open', 'take_r1', NULL),
         ('take_v1', 'tok_nvda', 'human', 'acc_1', 'Revision one', 'body', 'bullish', 'timestamp', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 'superseded', 'take_r1', 'take_r1'),
         ('take_j1', 'tok_jup', 'human', 'acc_2', 'JUP root', 'body', 'bullish', 'timestamp', '2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z', 'open', NULL, NULL)`,
    );
    await h.client.query(
      `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, response_body) VALUES
         ('ch_1', 'take_r1', 'human', 'acc_2', 'objection', 'answer'),
         ('ch_2', 'take_r1', 'human', 'acc_2', 'objection two', NULL)`,
    );

    // The listing rule and the counting rule are the same rule, so a page that
    // lists this set and a page that counts it cannot disagree.
    const listed = await h.db.query(
      `SELECT COUNT(*)::int AS n FROM tokens k WHERE ${MARKET_INSTRUMENT_SQL}`,
    );
    assert.equal(Number(listed.rows[0].n), 2, "a list built with the SQL rule leaves the test token out");

    const counts = await readRecordCounts(h.db);
    assert.equal(counts.instruments.stored, 3);
    assert.equal(counts.instruments.devnet, 1);
    assert.equal(counts.instruments.market, 2);
    assert.equal(counts.instruments.equities, 1);
    assert.equal(counts.instruments.crypto, 1);
    assert.equal(counts.instruments.unreadable, 1);
    assert.equal(counts.instruments.withRead, 1);
    assert.deepEqual(counts.takes, await readTakeCounts(h.db));
    assert.equal(counts.takes.roots, 3);
    assert.equal(counts.takes.forks, 1);
    assert.equal(counts.takes.revisions, 1);
    assert.equal(counts.takes.onRecord, 5);
    assert.equal(counts.takes.open, 3);
    assert.equal(counts.takes.openRoots, 2);
    assert.equal(counts.takes.resolved, 1);
    assert.equal(counts.takes.superseded, 1);
    assert.equal(counts.takes.challenges, 2);
    assert.equal(counts.takes.replies, 1);
    assert.equal(takeRatio(counts.takes), "3 open of 5 on record");

    const one = await readTakeCounts(h.db, "tok_nvda");
    assert.equal(one.onRecord, 4);
    assert.equal(one.open, 2);
    assert.equal(one.forks, 1);
    assert.equal(one.revisions, 1);
    assert.equal(one.replies, 1);
    // The per-token figures are the same definition as the whole record, so a
    // token page and the index cannot disagree about the same token.
    assert.equal(
      one.open + (await readTakeCounts(h.db, "tok_jup")).open,
      counts.takes.open,
    );
  } finally {
    await h.close();
  }
});

test("an empty record reads as an empty record, not as a failed read", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    const counts = await readRecordCounts(h.db);
    assert.equal(counts.instruments.stored, 0);
    assert.equal(counts.takes.onRecord, 0);
    assert.equal(takeSentence(counts.takes), "No Take is on record");
    assert.equal(isDevnetTestToken({ network: "solana-mainnet-beta" }), false);
  } finally {
    await h.close();
  }
});
