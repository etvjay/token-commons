import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import { insertTakeTx, type CreateTakeInput } from "./repo";

/**
 * Competing root Takes on one token (BUILD_PLAN §6, PRODUCT §11, D-011).
 *
 * "A token may have many simultaneous, contradictory root Takes." That is a
 * property of the storage path, not a comment: these insert through the real
 * `insertTakeTx` against the real `lib/schema.sql`, borrowed into an in-process
 * Postgres (pg-mem) so the assertion is about the schema and the insert, not a
 * mock.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");

async function freshDb(): Promise<Pick<PoolClient, "query">> {
  const db = newDb();
  db.public.none(schema);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const client = await pool.connect();
  await client.query(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo)
     VALUES ('tok_1','solana-mainnet-beta','So11111111111111111111111111111111111111112','SOL','Solana','solana',9,'coingecko',false)`,
  );
  return client as unknown as Pick<PoolClient, "query">;
}

function take(over: Partial<CreateTakeInput> = {}): CreateTakeInput {
  return {
    tokenId: "tok_1",
    authorType: "human",
    authorId: "acc_1",
    title: "SOL holds the range low",
    body: "The marginal seller has already sold; the range low is the level that would prove this reading wrong.",
    stance: "bullish",
    horizonAt: "2027-01-01T00:00:00.000Z",
    invalidationConditions: ["Daily close below the prior week's low"],
    forecast: null,
    baselineSnapshotId: null,
    evidence: [],
    ...over,
  };
}

async function rootCount(client: Pick<PoolClient, "query">): Promise<number> {
  const res = await client.query(
    "SELECT COUNT(*)::int AS n FROM takes WHERE token_id = 'tok_1' AND parent_take_id IS NULL",
  );
  return (res.rows[0] as { n: number }).n;
}

test("two contradictory root Takes are both stored for one token", async () => {
  const client = await freshDb();
  await insertTakeTx(client, take({ authorId: "acc_1", stance: "bullish" }), "t1");
  await insertTakeTx(
    client,
    take({
      authorId: "acc_2",
      stance: "bearish",
      title: "SOL loses the range low",
      invalidationConditions: ["Weekly close back above the range high"],
    }),
    "t2",
  );
  assert.equal(await rootCount(client), 2);
});

test("the same author may hold contradictory root Takes on one token", async () => {
  const client = await freshDb();
  await insertTakeTx(client, take({ stance: "bullish" }), "t1");
  await insertTakeTx(client, take({ stance: "bearish" }), "t2");
  assert.equal(await rootCount(client), 2);
});

test("a fork is a new Take and leaves its parent as a root", async () => {
  const client = await freshDb();
  await insertTakeTx(client, take(), "parent");
  await insertTakeTx(
    client,
    take({
      parentTakeId: "parent",
      authorId: "acc_2",
      stance: "bearish",
      title: "Fork: the range low is the thesis",
      invalidationConditions: ["Weekly close back above the range high"],
    }),
    "fork",
  );
  assert.equal(await rootCount(client), 1);
  const rows = await client.query("SELECT id FROM takes ORDER BY created_at");
  assert.deepEqual(
    rows.rows.map((r) => (r as { id: string }).id).sort(),
    ["fork", "parent"],
  );
});

test("every stored Take carries at least one invalidation condition", async () => {
  const client = await freshDb();
  await insertTakeTx(client, take(), "t1");
  const res = await client.query(
    "SELECT invalidation_conditions_json AS j FROM takes WHERE id = 't1'",
  );
  const json = (res.rows[0] as { j: unknown }).j;
  const list = typeof json === "string" ? JSON.parse(json) : json;
  assert.ok(Array.isArray(list) && list.length >= 1);
});
