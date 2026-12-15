import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { newDb } from "pg-mem";
import {
  assembleNoticePage,
  loadEndorsementRows,
  loadNoticePage,
  loadNotificationRows,
  loadSupportReceivedRows,
  loadVerdictRows,
  noticeStoreForClient,
  type NoticeStore,
  type NotificationSourceRow,
  type SupportAssetView,
} from "./notifications-page";
import { testDatabase } from "./test-database";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { NotificationsPageBody } from "../components/ceramic/notifications-page-view";

/**
 * `/notifications`, proved against the rows the page reads.
 *
 * The page makes one claim per kind of item and this suite checks each one:
 *
 *   - a challenge, a fork or a response is read from `notifications`, scoped to
 *     the recipient, with the read state the row stores;
 *   - a verdict, a support payment and an endorsement are read from the record
 *     and carry no read state at all;
 *   - an endorsement is a count and nothing else, and support amounts are
 *     withheld rather than guessed when the asset cannot be priced;
 *   - another account's rows never appear, and signed out there is no list;
 *   - a Take that is no longer in the record is named in words instead of
 *     rendering a link that leads nowhere.
 *
 * A configured database runs the same reads against PostgreSQL, in a schema of its own
 * per harness (`lib/test-database.ts`).
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const DB = testDatabase("lib/notifications-page.test.ts");
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const SUPPORT_MINT = "2j76mnkJEBxbYv8T9c76PbsGzf5XuhpRoK1kwwTg9MpY";
const ASSET: SupportAssetView = { mint: SUPPORT_MINT, symbol: "TEST", decimals: 6 };

interface Harness {
  store: NoticeStore;
  rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  close: () => Promise<void>;
}

async function harness(): Promise<Harness> {
  if (DB.configured) {
    const own = await DB.schema();
    const pool = new Pool({ connectionString: own.url, max: 4 });
    const client = await pool.connect();
    await client.query(schema);
    return {
      store: noticeStoreForClient(client),
      rows: async (sql, params = []) => (await client.query(sql, params as unknown[])).rows,
      close: async () => {
        client.release();
        await pool.end();
        await own.drop();
      },
    };
  }
  const mem = newDb();
  mem.public.none(schema);
  const { Pool: MemPool } = mem.adapters.createPg();
  const pool = new MemPool();
  const client = await pool.connect();
  return {
    store: noticeStoreForClient(client),
    rows: async (sql, params = []) => (await client.query(sql, params as unknown[])).rows,
    close: async () => {
      client.release();
      await pool.end();
    },
  };
}

let counter = 0;

async function withDb(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await harness();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

/**
 * One account with a Take, and a second account to act on it. Ids carry the run
 * suffix so a real database shared by several runs does not collide.
 */
async function seed(h: Harness) {
  const tag = `${RUN}${(counter += 1)}`;
  const account = async (label: string) => {
    const id = `acc_${label}_${tag}`;
    await h.rows("INSERT INTO accounts (id, display_name) VALUES ($1, $2)", [id, label]);
    return id;
  };
  const mine = await account("owner");
  const other = await account("challenger");
  const tokenId = `tok_${tag}`;
  await h.rows(
    `INSERT INTO tokens (id, network, address, symbol, name, metadata_source)
     VALUES ($1, 'solana-mainnet-beta', $2, 'JUP', 'Jupiter', 'seed')`,
    [tokenId, `addr_${tokenId}`],
  );
  const take = async (title = "JUP above 100", author: { type: string; id: string } = { type: "human", id: mine }) => {
    const id = `take_${tag}_${(counter += 1)}`;
    await h.rows(
      `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance,
                          horizon_type, horizon_value, horizon_at, invalidation_conditions_json, created_at)
       VALUES ($1, $2, $3, $4, $5, 'body', 'bullish', 'timestamp',
               '2026-12-10T00:00:00.000Z'::text, '2026-12-10T00:00:00.000Z'::timestamptz,
               '[]'::jsonb, '2026-12-01T00:00:00.000Z'::timestamptz)`,
      [id, tokenId, author.type, author.id, title],
    );
    return id;
  };
  return { mine, other, tokenId, take, tag };
}

async function notify(
  h: Harness,
  args: { id: string; recipient: string; actor: string; takeId: string; kind: string; createdAt: string; readAt?: string | null },
) {
  await h.rows(
    `INSERT INTO notifications (id, recipient_account_id, kind, actor_account_id, take_id, read_at, created_at)
     VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz)`,
    [args.id, args.recipient, args.kind, args.actor, args.takeId, args.readAt ?? null, args.createdAt],
  );
}

/* ------------------------------------------------------------------- assembly */

function notificationRow(over: Partial<NotificationSourceRow> = {}): NotificationSourceRow {
  return {
    id: "ntf_1",
    kind: "challenge",
    take_id: "take_1",
    actor_account_id: "acc_actor",
    actor_name: "Rival",
    take_title: "JUP above 100",
    token_symbol: "JUP",
    read_at: null,
    created_at: "2026-12-14T10:00:00.000Z",
    ...over,
  };
}

test("an item in the list names the Take, what happened and when", () => {
  const view = assembleNoticePage({
    accountId: "acc_me",
    notifications: [notificationRow()],
    verdicts: [],
    support: [],
    endorsements: [],
    supportAsset: ASSET,
    nowMs: NOW,
  });
  assert.equal(view.signedIn, true);
  if (!view.signedIn) return;

  assert.equal(view.total, 1);
  const item = view.items[0];
  assert.equal(item.kind, "challenge");
  assert.equal(item.kindLabel, "Challenge");
  assert.equal(item.actor, "Rival");
  assert.equal(item.takeTitle, "JUP above 100");
  assert.equal(item.href, "/take/take_1");
  assert.equal(item.symbol, "JUP");
  assert.equal(item.at, "2026-12-14T10:00:00.000Z");
  assert.equal(item.atLabel, "1d ago");
  assert.equal(item.unread, true, "a notification with no read_at is unread");
  assert.equal(view.unreadCount, 1);
});

test("only the rows written for you carry an unread mark", () => {
  const view = assembleNoticePage({
    accountId: "acc_me",
    notifications: [notificationRow({ id: "ntf_2", read_at: "2026-12-14T11:00:00.000Z" })],
    verdicts: [
      {
        take_id: "take_2",
        result: "met",
        evaluated_at: "2026-12-15T09:00:00.000Z",
        take_title: "JUP above 100",
        token_symbol: "JUP",
        agent_name: null,
      },
    ],
    support: [
      {
        id: "sup_1",
        take_id: "take_2",
        take_title: "JUP above 100",
        token_symbol: "JUP",
        payer_name: "Reader",
        amount_atomic: "2500000",
        token_mint: SUPPORT_MINT,
        confirmed_at: "2026-12-15T10:00:00.000Z",
      },
    ],
    endorsements: [
      { take_id: "take_2", n: 4, latest: "2026-12-15T11:00:00.000Z", take_title: "JUP above 100", token_symbol: "JUP", agent_name: null },
    ],
    supportAsset: ASSET,
    nowMs: NOW,
  });
  if (!view.signedIn) throw new Error("expected a signed-in view");

  assert.equal(view.unreadCount, 0, "the one notification was already read");
  const byKind = new Map(view.items.map((item) => [item.kind, item]));
  assert.equal(byKind.get("challenge")?.unread, false);
  assert.equal(byKind.get("verdict")?.unread, null, "a verdict has no stored read state");
  assert.equal(byKind.get("support")?.unread, null);
  assert.equal(byKind.get("endorsement")?.unread, null);

  // Newest first, across both sources.
  assert.deepEqual(
    view.items.map((item) => item.kind),
    ["endorsement", "support", "verdict", "challenge"],
  );
  assert.equal(view.counts.verdict, 1);
  assert.equal(view.counts.endorsement, 1);
  assert.equal(view.counts.support, 1);
});

test("an endorsement is a count, and support is an amount in the asset's own decimals", () => {
  const view = assembleNoticePage({
    accountId: "acc_me",
    notifications: [],
    verdicts: [],
    support: [
      {
        id: "sup_1",
        take_id: "take_2",
        take_title: "JUP above 100",
        token_symbol: "JUP",
        payer_name: "Reader",
        amount_atomic: "2500000",
        token_mint: SUPPORT_MINT,
        confirmed_at: "2026-12-15T10:00:00.000Z",
      },
    ],
    endorsements: [
      { take_id: "take_2", n: 7, latest: "2026-12-15T11:00:00.000Z", take_title: "JUP above 100", token_symbol: "JUP", agent_name: null },
    ],
    supportAsset: ASSET,
    nowMs: NOW,
  });
  if (!view.signedIn) throw new Error("expected a signed-in view");

  const endorsement = view.items.find((item) => item.kind === "endorsement");
  assert.equal(endorsement?.count, 7);
  assert.equal(endorsement?.amount, null, "an endorsement never prints money");
  const support = view.items.find((item) => item.kind === "support");
  assert.equal(support?.amount, "2.5 TEST");
  assert.equal(support?.count, null);
});

test("support in a mint this page cannot price withholds the amount and says why", () => {
  const base = {
    accountId: "acc_me",
    notifications: [],
    verdicts: [],
    endorsements: [],
    nowMs: NOW,
  };
  const row = {
    id: "sup_1",
    take_id: "take_2",
    take_title: "JUP above 100",
    token_symbol: "JUP",
    payer_name: "Reader",
    amount_atomic: "2500000",
    token_mint: "SomeOtherMint111111111111111111111111111111",
    confirmed_at: "2026-12-15T10:00:00.000Z",
  };

  const otherMint = assembleNoticePage({ ...base, support: [row], supportAsset: ASSET });
  if (!otherMint.signedIn) throw new Error("expected a signed-in view");
  assert.equal(otherMint.items[0].amount, null);
  assert.match(otherMint.items[0].amountNote ?? "", /cannot price/);

  const noDecimals = assembleNoticePage({
    ...base,
    support: [{ ...row, token_mint: SUPPORT_MINT }],
    supportAsset: { mint: SUPPORT_MINT, symbol: "TEST", decimals: null },
  });
  if (!noDecimals.signedIn) throw new Error("expected a signed-in view");
  assert.equal(noDecimals.items[0].amount, null);
  assert.match(noDecimals.items[0].amountNote ?? "", /decimals could not be read/);

  const noAsset = assembleNoticePage({ ...base, support: [row], supportAsset: null });
  if (!noAsset.signedIn) throw new Error("expected a signed-in view");
  assert.equal(noAsset.items[0].amount, null);
  assert.match(noAsset.items[0].amountNote ?? "", /no support asset is configured/);
});

test("a notification whose Take left the record is named, never linked", () => {
  const view = assembleNoticePage({
    accountId: "acc_me",
    notifications: [notificationRow({ take_title: null, token_symbol: null })],
    verdicts: [],
    support: [],
    endorsements: [],
    supportAsset: ASSET,
    nowMs: NOW,
  });
  if (!view.signedIn) throw new Error("expected a signed-in view");
  assert.equal(view.items[0].href, null);
  assert.equal(view.items[0].takeTitle, null);
  assert.equal(view.items[0].takeId, "take_1", "the id is still carried, so the row is checkable");
});

test("the list is capped and the cap is stated rather than silent", () => {
  const notifications = Array.from({ length: 5 }, (_, i) =>
    notificationRow({
      id: `ntf_${i}`,
      created_at: `2026-12-1${i}T10:00:00.000Z`,
    }),
  );
  const view = assembleNoticePage({
    accountId: "acc_me",
    notifications,
    verdicts: [],
    support: [],
    endorsements: [],
    supportAsset: ASSET,
    nowMs: NOW,
    limit: 2,
  });
  if (!view.signedIn) throw new Error("expected a signed-in view");
  assert.equal(view.items.length, 2);
  assert.equal(view.total, 5);
  assert.equal(view.truncated, true);
});

/* ---------------------------------------------------------------- the loaders */

test("the reads are scoped to the account and carry the stored read state", async () => {
  await withDb(async (h) => {
    const { mine, other, take } = await seed(h);
    const mineTake = await take();
    const otherTake = await take("someone else's Take");
    await notify(h, {
      id: `ntf_a_${RUN}`,
      recipient: mine,
      actor: other,
      takeId: mineTake,
      kind: "challenge",
      createdAt: "2026-12-14T09:00:00.000Z",
    });
    await notify(h, {
      id: `ntf_b_${RUN}`,
      recipient: mine,
      actor: other,
      takeId: mineTake,
      kind: "fork",
      createdAt: "2026-12-14T08:00:00.000Z",
      readAt: "2026-12-14T09:30:00.000Z",
    });
    await notify(h, {
      id: `ntf_c_${RUN}`,
      recipient: other,
      actor: mine,
      takeId: otherTake,
      kind: "challenge",
      createdAt: "2026-12-14T07:00:00.000Z",
    });

    const rows = await loadNotificationRows(mine, { store: h.store });
    assert.equal(rows.length, 2, "the other account's notification is not this account's to read");
    assert.equal(rows[0].kind, "challenge");
    assert.equal(rows[0].take_title, "JUP above 100");
    assert.equal(rows[0].actor_name, "challenger");
    assert.equal(rows[0].read_at, null);
    assert.equal(rows[1].kind, "fork");
    assert.equal(rows[1].read_at, "2026-12-14T09:30:00.000Z");

    const view = await loadNoticePage({ accountId: mine, supportAsset: ASSET, nowMs: NOW, store: h.store });
    if (!view.signedIn) throw new Error("expected a signed-in view");
    assert.equal(view.unreadCount, 1);
    assert.equal(view.counts.challenge, 1);
    assert.equal(view.counts.fork, 1);
  });
});

test("a read state written to the row is what the page reads back", async () => {
  await withDb(async (h) => {
    const { mine, other, take } = await seed(h);
    const id = await take();
    await notify(h, {
      id: `ntf_r_${RUN}`,
      recipient: mine,
      actor: other,
      takeId: id,
      kind: "challenge",
      createdAt: "2026-12-14T09:00:00.000Z",
    });

    const before = await loadNoticePage({ accountId: mine, supportAsset: ASSET, nowMs: NOW, store: h.store });
    if (!before.signedIn) throw new Error("expected a signed-in view");
    assert.equal(before.unreadCount, 1);
    assert.equal(before.items[0].unread, true);

    // The same statement `markNotificationRead` runs, scoped by recipient.
    await h.rows(
      "UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND recipient_account_id = $2",
      [`ntf_r_${RUN}`, mine],
    );

    const after = await loadNoticePage({ accountId: mine, supportAsset: ASSET, nowMs: NOW, store: h.store });
    if (!after.signedIn) throw new Error("expected a signed-in view");
    assert.equal(after.unreadCount, 0);
    assert.equal(after.items[0].unread, false);
    assert.ok(after.items[0].readAt, "the page reports the stored read time");

    // Scoped: another account's write cannot touch this row.
    await h.rows(
      "UPDATE notifications SET read_at = NULL WHERE id = $1 AND recipient_account_id = $2",
      [`ntf_r_${RUN}`, other],
    );
    const unchanged = await loadNoticePage({ accountId: mine, supportAsset: ASSET, nowMs: NOW, store: h.store });
    if (!unchanged.signedIn) throw new Error("expected a signed-in view");
    assert.equal(unchanged.unreadCount, 0, "the wrong recipient's update changed nothing");
  });
});

test("a verdict is read from the record, and only for Takes this account owns or operates", async () => {
  await withDb(async (h) => {
    const { mine, other, take, tag } = await seed(h);
    const mineTake = await take("mine");
    const otherTake = await take("theirs", { type: "human", id: other });

    // An agent this account operates, with its own Take.
    const agentId = `agt_${tag}`;
    await h.rows(
      `INSERT INTO agents (id, name, operator_account_id, description, model_label)
       VALUES ($1, 'Desk agent', $2, 'an agent', 'GLM-5.3-Flash')`,
      [agentId, mine],
    );
    const agentTake = await take("an agent Take", { type: "agent", id: agentId });

    for (const id of [mineTake, otherTake, agentTake]) {
      await h.rows(
        `INSERT INTO take_evaluations
           (id, take_id, evaluation_policy_version, result, methodology_json, evaluated_at)
         VALUES ($1, $2, 'tc-eval-2', 'met', '{"policy":"tc-eval-2"}'::jsonb, '2026-12-12T00:00:00.000Z'::timestamptz)`,
        [`eval_${id}_${tag}`, id],
      );
    }

    const rows = await loadVerdictRows(mine, { store: h.store });
    const ids = rows.map((row) => row.take_id).sort();
    assert.deepEqual(ids, [mineTake, agentTake].sort(), "another account's Take is not this record");
    assert.equal(rows.find((row) => row.take_id === agentTake)?.agent_name, "Desk agent");
  });
});

test("support counts only confirmed payments that reached this account", async () => {
  await withDb(async (h) => {
    const { mine, other, take, tag } = await seed(h);
    const id = await take();
    const insert = async (suffix: string, status: string, recipient: string, atomic: string, confirmed: string | null) =>
      h.rows(
        `INSERT INTO support_intents (id, payer_account_id, payer_wallet_address, target_type, target_take_id,
                                      recipient_account_id, recipient_wallet_address, network, token_mint,
                                      amount_atomic, status, confirmed_at)
         VALUES ($1, $2, $3, 'take', $4, $5, $6, 'solana-devnet', $7, $8::numeric, $9, $10::timestamptz)`,
        [
          `sup_${suffix}_${tag}`,
          other,
          `payer_wallet_${suffix}`,
          id,
          recipient,
          `recipient_wallet_${suffix}`,
          SUPPORT_MINT,
          atomic,
          status,
          confirmed,
        ],
      );

    await insert("a", "confirmed", mine, "1500000", "2026-12-14T10:00:00.000Z");
    await insert("b", "awaiting_signature", mine, "9000000", null);
    await insert("c", "failed", mine, "7000000", null);

    const rows = await loadSupportReceivedRows(mine, { store: h.store });
    assert.equal(rows.length, 1, "an unsigned or failed intent is not money received");
    assert.equal(rows[0].amount_atomic, "1500000");
    assert.equal(rows[0].take_id, id);

    const view = await loadNoticePage({ accountId: mine, supportAsset: ASSET, nowMs: NOW, store: h.store });
    if (!view.signedIn) throw new Error("expected a signed-in view");
    const support = view.items.find((item) => item.kind === "support");
    assert.equal(support?.amount, "1.5 TEST");
  });
});

test("endorsements are counted per Take the account published", async () => {
  await withDb(async (h) => {
    const { mine, other, take, tag } = await seed(h);
    const first = await take("one");
    const second = await take("two");
    const third = await take("someone else's", { type: "human", id: other });

    const endorse = async (takeId: string, accountId: string) =>
      h.rows("INSERT INTO take_endorsements (take_id, account_id, created_at) VALUES ($1, $2, now())", [
        takeId,
        accountId,
      ]);

    await endorse(first, other);
    await endorse(second, other);
    await endorse(third, mine);
    // A second endorser on the first Take, so the count is not just "one per row".
    const thirdAcc = `acc_third_${tag}`;
    await h.rows("INSERT INTO accounts (id, display_name) VALUES ($1, 'third')", [thirdAcc]);
    await endorse(first, thirdAcc);

    const rows = await loadEndorsementRows(mine, { store: h.store });
    assert.equal(rows.length, 2, "only this account's Takes");
    const byTake = new Map(rows.map((row) => [row.take_id, Number(row.n)]));
    assert.equal(byTake.get(first), 2);
    assert.equal(byTake.get(second), 1);

    const view = await loadNoticePage({ accountId: mine, supportAsset: ASSET, nowMs: NOW, store: h.store });
    if (!view.signedIn) throw new Error("expected a signed-in view");
    const firstItem = view.items.find((item) => item.kind === "endorsement" && item.takeId === first);
    assert.equal(firstItem?.count, 2);
  });
});

test("an account with nothing at all reads as empty rather than as an error", async () => {
  await withDb(async (h) => {
    const { mine } = await seed(h);
    const view = await loadNoticePage({ accountId: mine, supportAsset: null, nowMs: NOW, store: h.store });
    if (!view.signedIn) throw new Error("expected a signed-in view");
    assert.equal(view.empty, true);
    assert.equal(view.total, 0);
    assert.deepEqual(view.items, []);
    assert.equal(view.unreadCount, 0);
  });
});

test("the signed-out legend counts its own rows rather than naming a number in copy", () => {
  const view = { signedIn: false } as const;
  // The signed-out panel offers the wallet control, which calls `useRouter`.
  const router = {
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  };
  const html = renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: router as never },
      createElement(NotificationsPageBody, { view }),
    ),
  );
  const heading = html.match(/<h2 id="cjm-signedout-h"[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? "";
  const rows = html.match(/<dt/g)?.length ?? 0;
  assert.equal(rows, 4, "four groups are rendered, however many the copy mentions");
  assert.match(heading, /The four things that can appear here/);
  assert.doesNotMatch(heading, /six/);
});
