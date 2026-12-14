import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pool, type QueryResultRow } from "pg";
import { newDb } from "pg-mem";
import type { MarketSnapshotPayload } from "./coingecko";
import type { SnapshotDeps, SnapshotToken } from "./snapshots";
import {
  SCHEDULED_PROVIDER,
  SNAPSHOT_CAPTURE,
  captureHourlySnapshots,
  scheduledEndpoint,
  scheduledSnapshotId,
  snapshotEnvGate,
  snapshotStoreFor,
  utcHourBucket,
} from "./snapshots";

/**
 * Scheduled market snapshots (#63).
 *
 * The point of the module is that a Take on a metric with no published history series can
 * settle from a capture taken at its horizon rather than from a page view that happened
 * to be nearby. So the assertions that matter are:
 *
 *   - a run writes exactly one row per token, marked `capture_kind = 'scheduled'`;
 *   - a second run inside the same UTC hour writes nothing and leaves the first row
 *     untouched — idempotent, proven by counting rows and reading `retrieved_at`;
 *   - the next hour writes new rows, so a horizon has captures around it;
 *   - a token the provider cannot answer for is reported and never stored as a zero;
 *   - the step skips rather than fails when its environment is missing.
 *
 * The suite runs on pg-mem by default. Setting `SNAPSHOT_TEST_DATABASE_URL` (or
 * `POOL_LEDGER_TEST_DATABASE_URL`) runs the same assertions against a real PostgreSQL
 * database, which is how the idempotency evidence in the pull request was produced.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const REAL_DB_URL = process.env.SNAPSHOT_TEST_DATABASE_URL ?? process.env.POOL_LEDGER_TEST_DATABASE_URL;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const HOUR = 3_600_000;
let seq = 0;

interface Harness {
  deps: SnapshotDeps;
  /** Every row this suite writes is scoped to these ids, so a shared database stays clean. */
  tokenIds: string[];
  /** Provider calls this harness made, to prove a repeat run does not need the provider. */
  fetches: { count: number };
  clock: { value: number };
  rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  count: (sql: string, params?: unknown[]) => Promise<number>;
  close: () => Promise<void>;
}

function payloadFor(coingeckoId: string, price: number): MarketSnapshotPayload {
  return {
    id: coingeckoId,
    symbol: coingeckoId.toUpperCase(),
    name: coingeckoId,
    current_price: price,
    market_cap: price * 1_000_000,
    market_cap_rank: 42,
    fully_diluted_valuation: price * 1_200_000,
    total_volume: 5_000,
    high_24h: price * 1.1,
    low_24h: price * 0.9,
    price_change_percentage_24h: 1.5,
    circulating_supply: 1_000_000,
    total_supply: 1_200_000,
    max_supply: null,
    ath: price * 5,
    ath_change_percentage: -80,
    last_updated: "2026-12-14T21:59:00.000Z",
  };
}

async function harness(opts: { tokens: SnapshotToken[]; fetch?: SnapshotDeps["fetchSnapshot"] }): Promise<Harness> {
  let rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  let close: () => Promise<void>;
  let run: (sql: string, params?: unknown[]) => Promise<number>;

  if (REAL_DB_URL) {
    // Its own schema per harness, so a run against a real database neither sees nor leaves
    // rows from another run — the counts below are whole-table counts on purpose.
    const schemaName = `snapshot_test_${RUN}${(seq += 1)}`;
    const pool = new Pool({ connectionString: REAL_DB_URL, max: 4 });
    const client = await pool.connect();
    await client.query(`CREATE SCHEMA IF NOT EXISTS ${schemaName}`);
    await client.query(`SET search_path TO ${schemaName}`);
    await client.query(schema);
    rows = async (sql, params = []) => (await client.query(sql, params as unknown[])).rows;
    run = async (sql, params = []) => (await client.query(sql, params as unknown[])).rowCount ?? 0;
    close = async () => {
      await client.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
      client.release();
      await pool.end();
    };
  } else {
    const mem = newDb();
    mem.public.none(schema);
    const { Pool: MemPool } = mem.adapters.createPg();
    const pool = new MemPool();
    const client = await pool.connect();
    rows = async (sql, params = []) => (await client.query(sql, params as unknown[])).rows;
    run = async (sql, params = []) => (await client.query(sql, params as unknown[])).rowCount ?? 0;
    close = async () => {
      client.release();
      await pool.end();
    };
  }

  for (const token of opts.tokens) {
    // A per-run suffix keeps repeated runs against one real database clean; this delete
    // only matters when the same ids are reused within a process (each test builds its
    // own harness) or after an interrupted run.
    await rows("DELETE FROM tokens WHERE id = $1", [token.id]);
    await rows(
      `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, metadata_source)
       VALUES ($1, 'solana-mainnet-beta', $2, $3, $3, $4, 'test')`,
      [token.id, `addr_${token.id}_${RUN}`, token.symbol, token.coingecko_id],
    );
  }

  const snapshotRunners = {
    query: async <T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) =>
      (await rows(sql, params)) as T[],
    execute: run,
  };
  const store = snapshotStoreFor(snapshotRunners, async () => opts.tokens);

  const available = opts.tokens.filter((t) => t.coingecko_id);
  const provided =
    opts.fetch ??
    (async (coingeckoId: string) => {
      const index = available.findIndex((t) => t.coingecko_id === coingeckoId);
      return payloadFor(coingeckoId, 1 + index);
    });
  const fetches = { count: 0 };
  const fetchSnapshot: SnapshotDeps["fetchSnapshot"] = async (coingeckoId) => {
    fetches.count += 1;
    return provided(coingeckoId);
  };

  const clock = { value: Date.parse("2026-12-14T22:31:07.482Z") };
  const deps: SnapshotDeps = { store, fetchSnapshot, now: () => clock.value };

  const count = async (sql: string, params: unknown[] = []) => (await rows(sql, params)).length;

  return { deps, tokenIds: opts.tokens.map((t) => t.id), fetches, clock, rows, count, close };
}

async function withHarness(
  opts: { tokens: SnapshotToken[]; fetch?: SnapshotDeps["fetchSnapshot"] },
  fn: (h: Harness) => Promise<void>,
): Promise<void> {
  const h = await harness(opts);
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

const tokens = (): SnapshotToken[] => [
  { id: `tok_sol_${RUN}`, symbol: "SOL", coingecko_id: "solana" },
  { id: `tok_jup_${RUN}`, symbol: "JUP", coingecko_id: "jupiter-exchange-solana" },
  { id: `tok_unknown_${RUN}`, symbol: "NEW", coingecko_id: null },
];

/* ------------------------------------------------------------------- the hour */

test("the capture hour is the UTC hour an instant falls in", () => {
  assert.equal(utcHourBucket(Date.parse("2026-12-14T22:31:07.482Z")), "2026-12-14T22:00:00.000Z");
  assert.equal(utcHourBucket(Date.parse("2026-12-14T22:00:00.000Z")), "2026-12-14T22:00:00.000Z");
  assert.equal(utcHourBucket(Date.parse("2026-12-14T23:00:00.000Z")), "2026-12-14T23:00:00.000Z");
  assert.equal(utcHourBucket(Date.parse("2026-12-14T23:59:59.999Z")), "2026-12-14T23:00:00.000Z");
  assert.equal(utcHourBucket(Date.parse("2027-01-01T00:00:01.000Z")), "2027-01-01T00:00:00.000Z");
});

test("a capture id is fixed by token and hour, so two runs in an hour cannot both write", () => {
  const bucket = utcHourBucket(Date.parse("2026-12-14T22:31:07.482Z"));
  const id = scheduledSnapshotId("tok_jup", bucket);
  assert.equal(id, scheduledSnapshotId("tok_jup", utcHourBucket(Date.parse("2026-12-14T22:59:00.000Z"))));
  assert.notEqual(id, scheduledSnapshotId("tok_jup", utcHourBucket(Date.parse("2026-12-14T23:00:00.000Z"))));
  assert.notEqual(id, scheduledSnapshotId("tok_sol", bucket));
  assert.match(id, /^snap_sched_2026121422_tok_jup$/);
});

/* ---------------------------------------------------------------------- writes */

test("one scheduled row per token, marked as a scheduled capture", async () => {
  await withHarness({ tokens: tokens() }, async (h) => {
    const report = await captureHourlySnapshots(h.deps);

    assert.equal(report.bucket, "2026-12-14T22:00:00.000Z");
    assert.equal(report.attempted, 2, "the token with no CoinGecko id cannot be captured");
    assert.equal(report.written, 2);
    assert.equal(report.unchanged, 0);
    assert.deepEqual(report.failed, []);
    assert.deepEqual(report.noProviderId.map((t) => t.symbol), ["NEW"]);

    const stored = await h.rows(
      "SELECT * FROM market_snapshots WHERE token_id = ANY($1::text[]) ORDER BY token_id",
      [h.tokenIds],
    );
    assert.equal(stored.length, 2);
    for (const row of stored) {
      assert.equal(row.capture_kind, SNAPSHOT_CAPTURE.scheduled);
      assert.equal(row.provider, SCHEDULED_PROVIDER);
      assert.equal(new Date(row.retrieved_at as string).toISOString(), "2026-12-14T22:31:07.482Z");
      assert.equal(new Date(row.observed_at as string).toISOString(), "2026-12-14T21:59:00.000Z");
      assert.match(String(row.source_endpoint), /^\/coins\/markets\?ids=/);
      assert.equal(
        (row.payload_json as MarketSnapshotPayload).market_cap_rank,
        42,
        "the payload is stored whole, so rank, FDV and supply are all readable from it",
      );
    }
    assert.equal(scheduledEndpoint("solana"), "/coins/markets?ids=solana");
  });
});

test("a second run inside the same UTC hour writes nothing and touches nothing", async () => {
  await withHarness({ tokens: tokens() }, async (h) => {
    const first = await captureHourlySnapshots(h.deps);
    assert.equal(first.written, 2);
    assert.equal(h.fetches.count, 2, "one provider read per token");

    const before = await h.rows(
      "SELECT * FROM market_snapshots WHERE token_id = ANY($1::text[]) ORDER BY id",
      [h.tokenIds],
    );
    assert.equal(before.length, 2);

    // Seven minutes later, still inside the same hour.
    h.clock.value = Date.parse("2026-12-14T22:38:44.101Z");
    const second = await captureHourlySnapshots(h.deps);

    assert.equal(second.bucket, first.bucket);
    assert.equal(second.written, 0, "the hour is already captured");
    assert.equal(second.unchanged, 2);
    assert.equal(second.attempted, 2);
    assert.equal(h.fetches.count, 2, "a captured hour is not fetched again, so a repeat run needs no provider");

    const after = await h.rows(
      "SELECT * FROM market_snapshots WHERE token_id = ANY($1::text[]) ORDER BY id",
      [h.tokenIds],
    );
    assert.equal(after.length, 2, "no second row for the same hour");
    assert.deepEqual(after, before, "the first run's rows are untouched, including retrieved_at");
  });
});

test("the next hour appends a new row per token rather than replacing the last one", async () => {
  await withHarness({ tokens: tokens() }, async (h) => {
    await captureHourlySnapshots(h.deps);
    h.clock.value = Date.parse("2026-12-14T23:00:12.000Z");
    const second = await captureHourlySnapshots(h.deps);

    assert.equal(second.bucket, "2026-12-14T23:00:00.000Z");
    assert.equal(second.written, 2);

    const perToken = await h.rows(
      `SELECT token_id, COUNT(*)::int AS n FROM market_snapshots
        WHERE token_id = ANY($1::text[]) GROUP BY token_id ORDER BY token_id`,
      [h.tokenIds],
    );
    assert.deepEqual(perToken.map((r) => Number(r.n)), [2, 2], "two hours, two rows each — the series accumulates");
    assert.equal(
      await h.count(
        "SELECT id FROM market_snapshots WHERE capture_kind = 'scheduled' AND token_id = ANY($1::text[])",
        [h.tokenIds],
      ),
      4,
    );
  });
});

test("a provider failure is reported and never stored, and does not stop the other tokens", async () => {
  const failing = new Set(["solana"]);
  await withHarness(
    {
      tokens: tokens(),
      fetch: async (coingeckoId: string) => {
        if (failing.has(coingeckoId)) throw new Error("429 Too Many Requests");
        return payloadFor(coingeckoId, 2);
      },
    },
    async (h) => {
      const report = await captureHourlySnapshots(h.deps);

      assert.equal(report.attempted, 2);
      assert.equal(report.written, 1, "the token that answered is still captured");
      assert.equal(report.failed.length, 1);
      assert.equal(report.failed[0].symbol, "SOL");
      assert.match(report.failed[0].error, /429/);

      const stored = await h.rows(
        "SELECT token_id FROM market_snapshots WHERE token_id = ANY($1::text[])",
        [h.tokenIds],
      );
      assert.equal(stored.length, 1);
      assert.notEqual(stored[0].token_id, `tok_sol_${RUN}`);
    },
  );
});

test("page-view writes keep their own provenance, so the two sources stay distinguishable", async () => {
  await withHarness({ tokens: tokens() }, async (h) => {
    await captureHourlySnapshots(h.deps);
    // The page-view path (`insertSnapshot`) never mentions capture_kind; the column's
    // default is what keeps an existing reader's snapshot labelled honestly.
    await h.rows(
      `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint)
       VALUES ($1, $2, 'CoinGecko', '{}'::jsonb, NULL, $3, '/coins/markets?ids=solana')`,
      [`snap_page_${RUN}`, `tok_sol_${RUN}`, "2026-12-14T22:20:00.000Z"],
    );

    const kinds = await h.rows(
      `SELECT capture_kind, COUNT(*)::int AS n FROM market_snapshots
        WHERE token_id = ANY($1::text[]) GROUP BY capture_kind ORDER BY capture_kind`,
      [h.tokenIds],
    );
    assert.deepEqual(
      kinds.map((r) => [r.capture_kind, Number(r.n)]),
      [
        ["page_view", 1],
        ["scheduled", 2],
      ],
    );
  });
});

/* ------------------------------------------------------------------ env gate */

test("the step skips when its environment is missing, naming what is missing", () => {
  const empty = snapshotEnvGate({});
  assert.equal(empty.ready, false);
  assert.deepEqual(empty.missing.map((m) => m.name), ["DATABASE_URL", "COINGECKO_API_KEY"]);

  const half = snapshotEnvGate({ DATABASE_URL: "postgresql://x", COINGECKO_API_KEY: "   " });
  assert.equal(half.ready, false);
  assert.deepEqual(half.missing.map((m) => m.name), ["COINGECKO_API_KEY"]);

  const ready = snapshotEnvGate({ DATABASE_URL: "postgresql://x", COINGECKO_API_KEY: "cg-demo-key-123456" });
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.missing, []);
});
