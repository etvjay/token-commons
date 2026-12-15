import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { DataType, newDb } from "pg-mem";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ModerationSignedOut } from "../components/ceramic/moderation-view";
import { NotFoundBody } from "../components/ceramic/not-found-body";
import { buildTokenFeed } from "./feed";
import { hideTarget, isModerator, loadModerationQueue, liveHideFor, releaseTarget } from "./moderation";
import { loadOwnTakes } from "./profile";
import { submitReport } from "./reports";
import type { MarketView } from "./market";
import type { Token } from "./types";

/**
 * Moderation tests.
 *
 * The claims under test are the ones that make a takedown trustworthy: only a
 * moderator can act, hiding changes visibility rather than the row, the reason
 * is on the record, the act is reversible with both halves kept, and every
 * surface that shows the item says it was hidden instead of pretending it never
 * existed.
 */

const SCHEMA_SQL = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");

type TestDb = {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
};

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

const STUB_MARKET: MarketView = {
  payload: null,
  retrievedAt: null,
  freshness: "unavailable",
  error: null,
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
  mem.public.registerFunction({
    name: "left",
    args: [DataType.text, DataType.integer],
    returns: DataType.text,
    implementation: (text: string, n: number) => text.slice(0, n),
  });
  mem.public.registerFunction({
    name: "right",
    args: [DataType.text, DataType.integer],
    returns: DataType.text,
    implementation: (text: string, n: number) => text.slice(-n),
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
       ('acc_author','Author'), ('acc_reader','Reader'), ('acc_other','Other Reader'), ('acc_mod','Moderator'), ('acc_mod2','Second Moderator')`,
  );
  await db.query("UPDATE accounts SET role = 'moderator' WHERE id IN ('acc_mod','acc_mod2')");
  await db.query(
    `INSERT INTO takes
       (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
        horizon_at, invalidation_conditions_json, status, created_at)
     VALUES
       ('take_1','tok_sol','human','acc_author','A Take','Body text for the Take','bullish','timestamp','2027-01-01T00:00:00.000Z','2027-01-01T00:00:00.000Z','[]'::jsonb,'open','2026-12-12T10:00:00.000Z'),
       ('take_2','tok_sol','human','acc_author','Another Take','Body text for the second Take','bearish','timestamp','2027-01-01T00:00:00.000Z','2027-01-01T00:00:00.000Z','[]'::jsonb,'open','2026-12-12T10:05:00.000Z')`,
  );
  await db.query(
    `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, created_at)
     VALUES ('chal_1','take_1','human','acc_reader','An objection.','[]'::jsonb,'2026-12-12T11:00:00.000Z')`,
  );
  return db;
}

test("only an account holding the moderator role can hide an item", async () => {
  const db = await createDb();
  assert.equal(await isModerator("acc_mod", db), true);
  assert.equal(await isModerator("acc_reader", db), false);
  assert.equal(await isModerator(null, db), false);

  const refused = await hideTarget({
    targetType: "take",
    targetId: "take_1",
    moderatorAccountId: "acc_reader",
    reason: "spam",
    db,
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.status, 403);
    assert.equal(refused.code, "not_a_moderator");
  }
  const rows = await db.query<{ n: number }>("SELECT COUNT(*)::int AS n FROM moderation_hides");
  assert.equal(Number(rows.rows[0]?.n), 0, "a refused act writes nothing");
});

test("hiding records who, when and why, leaves the row intact, and is reversible with both halves kept", async () => {
  const db = await createDb();
  const hidden = await hideTarget({
    targetType: "take",
    targetId: "take_1",
    moderatorAccountId: "acc_mod",
    reason: "Market manipulation attempt: the evidence links were rewritten.",
    db,
    now: () => "2026-12-15T10:00:00.000Z",
  });
  assert.equal(hidden.ok, true);

  // The Take row is untouched.
  const take = await db.query<{ title: string; body: string }>(
    "SELECT title, body FROM takes WHERE id = 'take_1'",
  );
  assert.equal(take.rows[0]?.title, "A Take");
  assert.equal(take.rows[0]?.body, "Body text for the Take");

  const live = await liveHideFor("take", "take_1", db);
  assert.equal(live?.reason, "Market manipulation attempt: the evidence links were rewritten.");
  assert.equal(live?.moderatorAccountId, "acc_mod");
  assert.equal(live?.hiddenAt, "2026-12-15T10:00:00.000Z");
  assert.equal(live?.moderatorLabel, "Moderator");

  const twice = await hideTarget({
    targetType: "take",
    targetId: "take_1",
    moderatorAccountId: "acc_mod2",
    reason: "second takedown",
    db,
  });
  assert.equal(twice.ok, false);
  if (!twice.ok) {
    assert.equal(twice.status, 409);
    assert.equal(twice.code, "already_hidden");
  }

  const released = await releaseTarget({
    targetType: "take",
    targetId: "take_1",
    moderatorAccountId: "acc_mod2",
    reason: "mistaken takedown, restored",
    db,
    now: () => "2026-12-15T11:00:00.000Z",
  });
  assert.equal(released.ok, true);
  assert.equal(await liveHideFor("take", "take_1", db), null);
  const stillThere = await db.query<{ title: string }>("SELECT title FROM takes WHERE id = 'take_1'");
  assert.equal(stillThere.rows[0]?.title, "A Take");

  const history = await db.query<{
    moderator_account_id: string;
    released_by_account_id: string;
    release_reason: string;
    hidden_at: string;
    released_at: string;
  }>("SELECT * FROM moderation_hides");
  assert.equal(history.rows.length, 1, "a release does not erase the hide");
  assert.equal(history.rows[0]?.moderator_account_id, "acc_mod");
  assert.equal(history.rows[0]?.released_by_account_id, "acc_mod2");
  assert.equal(history.rows[0]?.release_reason, "mistaken takedown, restored");

  const again = await releaseTarget({
    targetType: "take",
    targetId: "take_1",
    moderatorAccountId: "acc_mod",
    db,
  });
  assert.equal(again.ok, false);
  if (!again.ok) assert.equal(again.code, "not_hidden");
});

test("a hidden Take leaves the public feed and the token list but keeps its page and its profile row", async () => {
  const db = await createDb();
  const before = await buildTokenFeed(TOKEN.network, TOKEN.address, "latest", { limit: 25 }, {
    db,
    getToken: async () => TOKEN,
    marketForToken: async () => STUB_MARKET,
    now: () => Date.parse("2026-12-15T12:00:00.000Z"),
  });
  assert.deepEqual(
    before?.timeline.map((i) => i.id).sort(),
    ["chal_1", "take_1", "take_2"],
  );

  await hideTarget({
    targetType: "take",
    targetId: "take_1",
    moderatorAccountId: "acc_mod",
    reason: "Spam: the Take repeats itself with no evidence.",
    db,
  });

  const after = await buildTokenFeed(TOKEN.network, TOKEN.address, "latest", { limit: 25 }, {
    db,
    getToken: async () => TOKEN,
    marketForToken: async () => STUB_MARKET,
    now: () => Date.parse("2026-12-15T12:00:00.000Z"),
  });
  assert.deepEqual(
    after?.timeline.map((i) => i.id).sort(),
    ["take_2"],
    "the hidden Take and the challenge attached to it are out of the public stream",
  );

  // The page still resolves, because it has to be able to say it was hidden.
  const stillThere = await db.query<{ title: string }>("SELECT title FROM takes WHERE id = 'take_1'");
  assert.equal(stillThere.rows[0]?.title, "A Take");

  // The author's profile keeps the item and says it was hidden.
  const profileDb = {
    query: async (sql: string, params?: unknown[]) => (await db.query(sql, params)).rows,
    queryOne: async (sql: string, params?: unknown[]) => (await db.query(sql, params)).rows[0],
    execute: async (sql: string, params?: unknown[]) =>
      ((await db.query(sql, params)) as { rowCount?: number }).rowCount ?? 0,
  } as unknown as Parameters<typeof loadOwnTakes>[1];
  const own = await loadOwnTakes("acc_author", profileDb);
  const hiddenRow = own.find((t) => t.id === "take_1");
  assert.ok(hiddenRow);
  assert.equal(hiddenRow?.hidden?.reason, "Spam: the Take repeats itself with no evidence.");
  assert.equal(own.find((t) => t.id === "take_2")?.hidden, null);
});

test("a hidden challenge shows as hidden on its Take without losing the Take", async () => {
  const db = await createDb();
  await hideTarget({
    targetType: "challenge",
    targetId: "chal_1",
    moderatorAccountId: "acc_mod",
    reason: "Abuse: the objection targets the author, not the argument.",
    db,
  });
  const { listChallenges } = await import("./repo");
  const challenges = await listChallenges("take_1", db);
  assert.equal(challenges.length, 1);
  assert.equal(challenges[0]?.hidden?.reason, "Abuse: the objection targets the author, not the argument.");
  assert.equal(challenges[0]?.body, "An objection.", "the row is kept");
});

test("the queue counts reports by account, summarises the reason mix and keeps the item history", async () => {
  const db = await createDb();
  await submitReport({
    targetType: "take",
    targetId: "take_1",
    reporterAccountId: "acc_reader",
    reason: "spam",
    detail: "Repeats the same paragraph four times.",
    db,
    now: () => "2026-12-14T09:00:00.000Z",
  });
  await submitReport({
    targetType: "take",
    targetId: "take_1",
    reporterAccountId: "acc_other",
    reason: "spam",
    db,
    now: () => "2026-12-14T10:00:00.000Z",
  });
  await submitReport({
    targetType: "challenge",
    targetId: "chal_1",
    reporterAccountId: "acc_reader",
    reason: "market_manipulation",
    db,
    now: () => "2026-12-15T08:00:00.000Z",
  });

  const before = await loadModerationQueue(db);
  assert.equal(before.length, 2);
  const takeItem = before[0];
  assert.equal(takeItem?.targetType, "take");
  assert.equal(takeItem?.targetId, "take_1");
  assert.equal(takeItem?.reportCount, 2);
  assert.equal(takeItem?.reporterCount, 2);
  assert.deepEqual(
    takeItem?.reasons.map((r) => [r.reason, r.count, r.share]),
    [["spam", 2, 1]],
  );
  assert.equal(takeItem?.target?.title, "A Take");
  assert.equal(takeItem?.target?.authorLabel, "Author");
  assert.equal(takeItem?.hidden, null);

  await hideTarget({
    targetType: "take",
    targetId: "take_1",
    moderatorAccountId: "acc_mod",
    reason: "Spam confirmed.",
    db,
    now: () => "2026-12-15T11:00:00.000Z",
  });
  await releaseTarget({
    targetType: "take",
    targetId: "take_1",
    moderatorAccountId: "acc_mod2",
    reason: "Restored after the author edited it.",
    db,
    now: () => "2026-12-15T12:00:00.000Z",
  });

  const after = await loadModerationQueue(db);
  const again = after.find((i) => i.targetId === "take_1");
  assert.equal(again?.hidden, null, "a released item is not shown as hidden");
  const kinds = again?.history.map((h) => h.kind) ?? [];
  assert.deepEqual(kinds, ["released", "hidden", "report", "report"]);
  assert.equal(again?.history[0]?.detail, "Restored after the author edited it.");
  assert.equal(again?.history[1]?.detail, "Spam confirmed.");

  const challengeItem = after.find((i) => i.targetType === "challenge");
  assert.equal(challengeItem?.reportCount, 1);
  assert.equal(challengeItem?.target?.title, "Challenge on A Take");
  assert.equal(challengeItem?.reasons[0]?.label, "Market manipulation attempt");
});

test("a signed-out moderator is told they are signed out, not that their URL is wrong", () => {
  // `/moderation` answered a reader with no session with the app's 404, which reads
  // as a malformed address ("a token is addressed by its network and mint", "check
  // the Take id"). None of that is true of a signed-out visitor, so the page states
  // the one fact it has. The queue itself still shows nothing.
  const html = renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      {
        value: {
          push: () => {},
          replace: () => {},
          refresh: () => {},
          back: () => {},
          forward: () => {},
          prefetch: () => {},
        } as never,
      },
      createElement(ModerationSignedOut),
    ),
  );
  assert.match(html, /You are signed out/);
  assert.match(html, /nothing in the URL is wrong/);
  assert.match(html, /read with the account signed in on this browser/);

  const notFoundHtml = renderToStaticMarkup(createElement(NotFoundBody));
  assert.doesNotMatch(html, /No record is stored for this URL/);
  assert.doesNotMatch(html, /check the mint and the network segment/);
  assert.match(notFoundHtml, /check the mint and the network segment/, "the 404 still explains a wrong address");

  // The queue's own rows are never in this state, and the route hands a session
  // to the role check before it renders anything.
  assert.doesNotMatch(html, /The queue/);
  const page = fs.readFileSync(path.join(process.cwd(), "app", "(app)", "moderation", "page.tsx"), "utf8");
  const signedOutAt = page.indexOf("<ModerationSignedOut />");
  const roleCheckAt = page.indexOf("isModerator(accountId)");
  assert.ok(signedOutAt > 0, "the route renders the signed-out screen");
  assert.ok(signedOutAt < roleCheckAt, "the session is checked before the role");
});
