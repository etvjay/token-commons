import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DataType, newDb } from "pg-mem";
import {
  MAX_REPORT_DETAIL_CHARS,
  REPORT_REASONS,
  ReportSchema,
  submitReport,
} from "./reports";

/**
 * Reporting tests.
 *
 * The record has to answer who reported what, when and why, and it must never
 * count one account twice on one item. Those two claims are asserted against
 * the stored rows, not against the return value alone.
 */

const SCHEMA_SQL = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");

type TestDb = {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
};

async function createDb() {
  const mem = newDb();
  mem.public.registerFunction({
    name: "timezone",
    args: [DataType.text, DataType.timestamptz],
    returns: DataType.timestamp,
    implementation: (_tz: string, d: Date) => d,
  });
  mem.public.registerFunction({
    name: "to_char",
    args: [DataType.timestamp, DataType.text],
    returns: DataType.text,
    implementation: (d: Date) => d.toISOString(),
  });
  mem.public.none(SCHEMA_SQL);
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const db = (await pool.connect()) as unknown as TestDb;
  await db.query(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo)
     VALUES ('tok_sol','solana-mainnet-beta','So11111111111111111111111111111111111111112','SOL','Solana','solana',9,'coingecko',false)`,
  );
  await db.query(
    `INSERT INTO accounts (id, display_name) VALUES
       ('acc_author','Author'), ('acc_reader','Reader'), ('acc_other','Other Reader'), ('acc_mod','Moderator')`,
  );
  await db.query("UPDATE accounts SET role = 'moderator' WHERE id = 'acc_mod'");
  await db.query(
    `INSERT INTO takes
       (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
        horizon_at, invalidation_conditions_json, status, created_at)
     VALUES
       ('take_1','tok_sol','human','acc_author','A Take','Body text','bullish','timestamp','2027-01-01T00:00:00.000Z','2027-01-01T00:00:00.000Z','[]'::jsonb,'open','2026-12-12T10:00:00.000Z')`,
  );
  await db.query(
    `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, created_at)
     VALUES ('chal_1','take_1','human','acc_reader','An objection.','[]'::jsonb,'2026-12-12T11:00:00.000Z')`,
  );
  return db;
}

test("a report records who, what, when and why, and is not public data", async () => {
  const db = await createDb();
  const result = await submitReport({
    targetType: "take",
    targetId: "take_1",
    reporterAccountId: "acc_reader",
    reason: "market_manipulation",
    detail: "The market cap figure was edited after publication.",
    db,
    now: () => "2026-12-15T09:00:00.000Z",
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;

  const rows = await db.query<{
    target_type: string;
    target_id: string;
    reporter_account_id: string;
    reason: string;
    detail: string;
    created_at: string;
  }>("SELECT * FROM reports");
  assert.equal(rows.rows.length, 1);
  assert.deepEqual(
    {
      target_type: rows.rows[0]?.target_type,
      target_id: rows.rows[0]?.target_id,
      reporter_account_id: rows.rows[0]?.reporter_account_id,
      reason: rows.rows[0]?.reason,
      detail: rows.rows[0]?.detail,
    },
    {
      target_type: "take",
      target_id: "take_1",
      reporter_account_id: "acc_reader",
      reason: "market_manipulation",
      detail: "The market cap figure was edited after publication.",
    },
  );
  assert.equal(new Date(rows.rows[0]?.created_at ?? 0).toISOString(), "2026-12-15T09:00:00.000Z");
});

test("one report per account per item: a second is refused and nothing is counted twice", async () => {
  const db = await createDb();
  const first = await submitReport({
    targetType: "take",
    targetId: "take_1",
    reporterAccountId: "acc_reader",
    reason: "spam",
    db,
  });
  assert.equal(first.ok, true);

  const second = await submitReport({
    targetType: "take",
    targetId: "take_1",
    reporterAccountId: "acc_reader",
    reason: "abuse",
    db,
  });
  assert.equal(second.ok, false);
  if (!second.ok) {
    assert.equal(second.status, 409);
    assert.equal(second.code, "already_reported");
  }

  const count = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM reports");
  assert.equal(Number(count.rows[0]?.n), 1);

  // Another account reporting the same item is a second report, not a conflict.
  const other = await submitReport({
    targetType: "take",
    targetId: "take_1",
    reporterAccountId: "acc_other",
    reason: "abuse",
    db,
  });
  assert.equal(other.ok, true);
  const after = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM reports");
  assert.equal(Number(after.rows[0]?.n), 2);
});

test("a report against an id that does not exist is refused and writes nothing", async () => {
  const db = await createDb();
  for (const [targetType, targetId] of [
    ["take", "take_missing"],
    ["challenge", "chal_missing"],
    ["account", "acc_missing"],
  ] as const) {
    const result = await submitReport({
      targetType,
      targetId,
      reporterAccountId: "acc_reader",
      reason: "spam",
      db,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 404);
      assert.equal(result.code, "unknown_target");
      assert.match(result.error, new RegExp(targetType === "take" ? "Take" : targetType));
    }
  }
  const count = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM reports");
  assert.equal(Number(count.rows[0]?.n), 0);
});

test("the reason comes from a fixed list and the detail has a ceiling", () => {
  assert.deepEqual([...REPORT_REASONS], [
    "spam",
    "abuse",
    "market_manipulation",
    "impersonation",
    "other",
  ]);
  assert.equal(ReportSchema.safeParse({ reason: "spam" }).success, true);
  assert.equal(ReportSchema.safeParse({ reason: "dislike" }).success, false);
  assert.equal(ReportSchema.safeParse({}).success, false);
  assert.equal(
    ReportSchema.safeParse({ reason: "other", detail: "x".repeat(MAX_REPORT_DETAIL_CHARS) }).success,
    true,
  );
  assert.equal(
    ReportSchema.safeParse({ reason: "other", detail: "x".repeat(MAX_REPORT_DETAIL_CHARS + 1) }).success,
    false,
  );
});

test("challenges and accounts are reportable targets too, and each has its own count", async () => {
  const db = await createDb();
  const challenge = await submitReport({
    targetType: "challenge",
    targetId: "chal_1",
    reporterAccountId: "acc_reader",
    reason: "abuse",
    db,
  });
  const account = await submitReport({
    targetType: "account",
    targetId: "acc_author",
    reporterAccountId: "acc_reader",
    reason: "impersonation",
    db,
  });
  assert.equal(challenge.ok, true);
  assert.equal(account.ok, true);

  const rows = await db.query<{ target_type: string }>(
    "SELECT target_type FROM reports ORDER BY target_type",
  );
  assert.deepEqual(
    rows.rows.map((r) => r.target_type),
    ["account", "challenge"],
  );
});
