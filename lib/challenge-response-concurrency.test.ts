import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DataType, newDb } from "pg-mem";
import { respondToChallenge, type ResponseQueryable, type TransactionalResponseQueryable } from "./challenge-response";
import { testDatabase } from "./test-database";

/**
 * Concurrency proof for the one-response rule (#16, amended).
 *
 * Two responses to the same challenge are sent at the same instant. The claim is
 * not "usually one wins": the invariant is that exactly one can exist, because
 * `challenge_responses.challenge_id` is UNIQUE and each writer decides and writes
 * inside one transaction. The test asserts the count of winning writes and the
 * row count, so a regression that turned this back into a read-then-write check
 * would produce two successes and fail here.
 *
 * Runs on pg-mem always. When a database is configured the same race is run against
 * PostgreSQL too, in a schema of its own per harness (`lib/test-database.ts`), with
 * separate connections, which is the only way to exercise PostgreSQL's own unique-index
 * arbitration.
 */

const SCHEMA_SQL = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const DB = testDatabase("lib/challenge-response-concurrency.test.ts");

const FIXTURE_SQL = `
INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo)
VALUES ('tok_sol','solana-mainnet-beta','So11111111111111111111111111111111111111112','SOL','Solana','solana',9,'coingecko',false);
INSERT INTO accounts (id, display_name)
VALUES ('acc_author','Author'), ('acc_challenger','Challenger'), ('acc_bystander','Bystander');
INSERT INTO takes
  (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
   horizon_at, invalidation_conditions_json, status, created_at)
VALUES
  ('take_human','tok_sol','human','acc_author','Human Take','Body text','bullish','timestamp','2027-01-01T00:00:00.000Z','2027-01-01T00:00:00.000Z','[]'::jsonb,'open','2026-12-12T10:00:00.000Z');
INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, created_at)
VALUES ('chal_1','take_human','human','acc_challenger','Volume does not prove exhaustion.','[]'::jsonb,'2026-12-12T11:00:00.000Z');
`;

async function createMemDb(): Promise<ResponseQueryable> {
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
  const db = (await pool.connect()) as unknown as ResponseQueryable;
  await db.query(FIXTURE_SQL);
  return db;
}

function race(handle: TransactionalResponseQueryable | ResponseQueryable) {
  return Promise.all([
    respondToChallenge({
      takeId: "take_human",
      challengeId: "chal_1",
      accountId: "acc_author",
      body: "First answer, arriving from one request.",
      db: handle,
      now: () => "2026-12-12T12:00:00.000Z",
    }),
    respondToChallenge({
      takeId: "take_human",
      challengeId: "chal_1",
      accountId: "acc_author",
      body: "Second answer, arriving from a second request at the same instant.",
      db: handle,
      now: () => "2026-12-12T12:00:00.000Z",
    }),
  ]);
}

async function assertSingleWinner(db: ResponseQueryable, results: Awaited<ReturnType<typeof race>>) {
  const winners = results.filter((r) => r.ok);
  const losers = results.filter((r) => !r.ok);
  assert.equal(winners.length, 1, `expected exactly one accepted response, got ${winners.length}`);
  assert.equal(losers.length, 1);
  const loser = losers[0];
  if (!loser.ok) {
    assert.equal(loser.status, 409);
    assert.equal(loser.code, "challenge_floor_closed");
    assert.match(loser.forkUrl ?? "", /^\/new\?parent=take_human/);
  }

  const rows = await db.query<{ n: number }>(
    "SELECT COUNT(*)::int AS n FROM challenge_responses WHERE challenge_id = 'chal_1'",
  );
  assert.equal(Number(rows.rows[0]?.n), 1, "the record holds exactly one response");
}

test("two simultaneous responses to one challenge: exactly one is accepted (pg-mem)", async () => {
  const db = await createMemDb();
  const results = await race(db);
  await assertSingleWinner(db, results);
});

test("a non-author racing the author cannot take the floor (pg-mem)", async () => {
  const db = await createMemDb();
  const results = await Promise.all([
    respondToChallenge({
      takeId: "take_human",
      challengeId: "chal_1",
      accountId: "acc_author",
      body: "The author's answer.",
      db,
    }),
    respondToChallenge({
      takeId: "take_human",
      challengeId: "chal_1",
      accountId: "acc_bystander",
      body: "A bystander trying to answer.",
      db,
    }),
  ]);
  const answers = results.filter((r) => r.ok);
  assert.equal(answers.length, 1, "only one account can answer");
  assert.equal(answers[0]?.ok && answers[0].responderAccountId, "acc_author");
  const rows = await db.query<{ responder_account_id: string }>(
    "SELECT responder_account_id FROM challenge_responses WHERE challenge_id = 'chal_1'",
  );
  assert.deepEqual(
    rows.rows.map((r) => r.responder_account_id),
    ["acc_author"],
  );
});

test("two simultaneous responses on PostgreSQL: exactly one is accepted", { skip: DB.skip }, async () => {
  const { Pool } = await import("pg");
  // Its own schema, so the fixture below is the only data in it and nothing has to be
  // truncated to make room for it.
  const own = await DB.schema();
  const pool = new Pool({ connectionString: own.url, max: 4 });
  try {
    await pool.query(SCHEMA_SQL);
    await pool.query(FIXTURE_SQL);

    // A real pool hands each call its own connection, so the two transactions
    // overlap on the server and PostgreSQL arbitrates the unique index.
    const results = await Promise.all([
      respondToChallenge({
        takeId: "take_human",
        challengeId: "chal_1",
        accountId: "acc_author",
        body: "First answer from connection one.",
        db: pool as unknown as TransactionalResponseQueryable,
        now: () => "2026-12-12T12:00:00.000Z",
      }),
      respondToChallenge({
        takeId: "take_human",
        challengeId: "chal_1",
        accountId: "acc_author",
        body: "Second answer from connection two.",
        db: pool as unknown as TransactionalResponseQueryable,
        now: () => "2026-12-12T12:00:00.000Z",
      }),
    ]);

    const winners = results.filter((r) => r.ok);
    const losers = results.filter((r) => !r.ok);
    assert.equal(winners.length, 1, `expected exactly one accepted response, got ${winners.length}`);
    assert.equal(losers.length, 1);
    if (!losers[0].ok) {
      assert.equal(losers[0].status, 409);
      assert.equal(losers[0].code, "challenge_floor_closed");
    }

    const rows = await pool.query<{ n: number }>(
      "SELECT COUNT(*)::int AS n FROM challenge_responses WHERE challenge_id = 'chal_1'",
    );
    assert.equal(Number(rows.rows[0]?.n), 1);
  } finally {
    await pool.end();
    await own.drop();
  }
});
