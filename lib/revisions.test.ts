import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import { insertTakeTx, type CreateTakeInput } from "./repo";
import { parseForecast, parseInvalidations } from "./types";
import {
  checkRevisionTarget,
  revisionHorizonDays,
  revisionPrefill,
  type RevisionSource,
} from "./revisions";

/* ------------------------------------------------------------------ helpers */

/**
 * A real PostgreSQL schema in memory (pg-mem). The revision rule is expressed
 * in SQL — an INSERT plus a single-column UPDATE — so a test that asserts on
 * plain objects would not prove it. This runs the same statement text the app
 * runs, against the same schema file.
 */
async function memoryDb(): Promise<Pick<PoolClient, "query">> {
  const db = newDb();
  db.public.none(fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8"));
  const pg = db.adapters.createPg();
  const client = new pg.Client();
  await client.connect();
  await client.query(
    `INSERT INTO tokens (id, network, address, symbol, name, metadata_source)
     VALUES ('tok_1','solana-mainnet-beta','mint1','JUP','Jupiter','test')`,
  );
  await client.query("INSERT INTO accounts (id, display_name) VALUES ('acc_author','author')");
  return client as unknown as Pick<PoolClient, "query">;
}

function originalTake(overrides: Partial<CreateTakeInput> = {}): CreateTakeInput {
  return {
    tokenId: "tok_1",
    authorType: "human",
    authorId: "acc_author",
    title: "JUP rallies into the Jupuary unlock",
    body: "The unlock is priced in: borrow demand has fallen for three weeks while fees held.",
    stance: "bullish",
    horizonAt: "2027-01-15T00:00:00.000Z",
    invalidationConditions: ["Unlock exceeds 5% of circulating supply"],
    forecast: { metric: "price", operator: ">=", target: 1.25, quote_unit: "USD" },
    baselineSnapshotId: null,
    evidence: [
      {
        kind: "market_metric",
        claim: "7d volume up 40% while price fell 18%",
        provider: "CoinGecko",
        source_ref: "coingecko:jupiter-exchange-solana",
        source_url: "https://www.coingecko.com/en/coins/jupiter-exchange-solana",
        observed_at: "2026-12-01T00:00:00.000Z",
        retrieved_at: "2026-12-01T00:00:00.000Z",
      },
    ],
    ...overrides,
  };
}

/* ---------------------------------------------------- publishing a revision */

test("publishing a revision is a new row linked to the version it supersedes", async () => {
  const client = await memoryDb();
  const originalId = await insertTakeTx(client, originalTake(), "take_v1", "2026-12-01T00:00:00.000Z");

  const revisionId = await insertTakeTx(
    client,
    originalTake({
      title: "JUP rallies into the Jupuary unlock, a tighter case",
      versionOfTakeId: originalId,
    }),
    "take_v2",
    "2026-12-05T00:00:00.000Z",
  );

  const revision = (
    await client.query("SELECT * FROM takes WHERE id = $1", [revisionId])
  ).rows[0];

  assert.equal(revision.status, "open");
  assert.equal(revision.version_of_take_id, originalId);
  assert.equal(revision.parent_take_id, null);
});

test("the prior version is marked superseded and its content is untouched", async () => {
  const client = await memoryDb();
  const originalId = await insertTakeTx(client, originalTake(), "take_v1", "2026-12-01T00:00:00.000Z");

  const before = (await client.query("SELECT * FROM takes WHERE id = $1", [originalId])).rows[0];
  const evidenceBefore = (
    await client.query("SELECT * FROM take_evidence WHERE take_id = $1 ORDER BY id", [originalId])
  ).rows;

  await insertTakeTx(
    client,
    originalTake({
      title: "A revised headline",
      body: "A revised argument that says something different about the same token.",
      stance: "bearish",
      versionOfTakeId: originalId,
    }),
    "take_v2",
    "2026-12-05T00:00:00.000Z",
  );

  const after = (await client.query("SELECT * FROM takes WHERE id = $1", [originalId])).rows[0];
  const evidenceAfter = (
    await client.query("SELECT * FROM take_evidence WHERE take_id = $1 ORDER BY id", [originalId])
  ).rows;

  assert.equal(after.status, "superseded");
  assert.equal(after.version_of_take_id, null, "a superseded version does not itself revise anything");

  // Every other column must be identical, including the ones a careless
  // implementation would overwrite: body, stance, forecast, invalidations.
  const { status: _beforeStatus, ...beforeRest } = before;
  const { status: _afterStatus, ...afterRest } = after;
  assert.deepEqual(afterRest, beforeRest);
  assert.deepEqual(evidenceAfter, evidenceBefore);
  assert.equal(after.body, before.body);
  assert.equal(after.stance, before.stance);
});

test("a revision against a missing prior version writes nothing", async () => {
  const client = await memoryDb();
  await assert.rejects(
    insertTakeTx(client, originalTake({ versionOfTakeId: "take_absent" }), "take_v2"),
    /foreign key|violates/i,
  );
});

/* -------------------------------------------------------------- revision rules */

const original: RevisionSource = {
  id: "take_v1",
  token_id: "tok_1",
  author_type: "human",
  author_id: "acc_author",
  status: "open",
};

test("the original author may revise their own Take", () => {
  assert.deepEqual(
    checkRevisionTarget({ original, accountId: "acc_author", tokenId: "tok_1" }),
    { ok: true },
  );
});

test("another account may not revise someone else's Take", () => {
  const check = checkRevisionTarget({ original, accountId: "acc_other", tokenId: "tok_1" });
  assert.equal(check.ok, false);
  assert.equal(check.ok === false && check.status, 403);
});

test("an agent-authored Take is not revisable through a human session", () => {
  const check = checkRevisionTarget({
    original: { ...original, author_type: "agent", author_id: "acc_author" },
    accountId: "acc_author",
    tokenId: "tok_1",
  });
  assert.equal(check.ok === false && check.status, 403);
});

test("a missing original is a 404, not a silent new root Take", () => {
  const check = checkRevisionTarget({ original: undefined, accountId: "acc_author", tokenId: "tok_1" });
  assert.equal(check.ok === false && check.status, 404);
});

test("a revision of an already-superseded version is refused", () => {
  const check = checkRevisionTarget({
    original: { ...original, status: "superseded" },
    accountId: "acc_author",
    tokenId: "tok_1",
  });
  assert.equal(check.ok === false && check.status, 409);
});

test("a version that already has a revision is not revised twice", () => {
  const check = checkRevisionTarget({
    original,
    accountId: "acc_author",
    tokenId: "tok_1",
    existingRevisionId: "take_v2",
  });
  assert.equal(check.ok === false && check.status, 409);
});

test("a fork and a revision are never the same new Take", () => {
  const check = checkRevisionTarget({
    original,
    accountId: "acc_author",
    tokenId: "tok_1",
    parentTakeId: "take_parent",
  });
  assert.equal(check.ok === false && check.status, 400);
});

test("a revision must stay on its token", () => {
  const check = checkRevisionTarget({ original, accountId: "acc_author", tokenId: "tok_2" });
  assert.equal(check.ok === false && check.status, 400);
});

/* --------------------------------------------------------------- prefill */

test("revision prefill copies the prior version's fields verbatim", () => {
  const prefill = revisionPrefill({
    take: {
      id: "take_v1",
      title: originalTake().title,
      body: originalTake().body,
      stance: "bullish",
      horizon_at: "2027-01-15T00:00:00.000Z",
    },
    invalidationConditions: ["Unlock exceeds 5% of circulating supply"],
    forecast: originalTake().forecast,
    evidence: ["7d volume up 40% while price fell 18%"],
    nowMs: Date.parse("2026-12-15T00:00:00.000Z"),
  });

  assert.equal(prefill.takeId, "take_v1");
  assert.equal(prefill.title, originalTake().title);
  assert.equal(prefill.body, originalTake().body);
  assert.equal(prefill.stance, "bullish");
  assert.deepEqual(prefill.invalidationConditions, ["Unlock exceeds 5% of circulating supply"]);
  assert.deepEqual(prefill.forecast, originalTake().forecast);
  assert.deepEqual(prefill.evidence, ["7d volume up 40% while price fell 18%"]);
  assert.equal(prefill.horizonDays, 31);
});

test("a revision defaults to one day when the prior horizon has passed", () => {
  assert.equal(revisionHorizonDays("2026-01-01T00:00:00.000Z", Date.parse("2026-12-15T00:00:00.000Z")), 1);
});

/* ---------------------------------------------------- stored jsonb parsing */

test("a forecast read back from jsonb is not mistaken for no forecast", () => {
  // The pg driver hands jsonb back as an object; only the text shape used to
  // parse, so a revision opened with its declared forecast silently dropped.
  assert.deepEqual(parseForecast({ metric: "price", operator: ">=", target: 1.25, quote_unit: "USD" }), {
    metric: "price",
    operator: ">=",
    target: 1.25,
    quote_unit: "USD",
  });
  assert.deepEqual(parseForecast('{"metric":"price","operator":">=","target":1.25,"quote_unit":"USD"}'), {
    metric: "price",
    operator: ">=",
    target: 1.25,
    quote_unit: "USD",
  });
  assert.equal(parseForecast(null), null);
  assert.equal(parseForecast({}), null);
});

test("invalidation conditions read back from jsonb are not mistaken for none", () => {
  assert.deepEqual(parseInvalidations(["Unlock exceeds 5% of supply"]), ["Unlock exceeds 5% of supply"]);
  assert.deepEqual(parseInvalidations('["Unlock exceeds 5% of supply"]'), ["Unlock exceeds 5% of supply"]);
  assert.deepEqual(parseInvalidations(null), []);
  assert.deepEqual(parseInvalidations({ nope: true }), []);
});

test("a withdrawn Take is not quietly un-retracted by a revision", () => {
  const check = checkRevisionTarget({
    original: { ...original, status: "withdrawn" },
    accountId: "acc_author",
    tokenId: "tok_1",
  });
  assert.equal(check.ok === false && check.status, 409);
});
