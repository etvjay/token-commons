import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { newDb } from "pg-mem";
import { TakeFeedBody } from "../components/ceramic/take-feed-view";
import { emDashCount } from "./copy-guard";
import {
  FEED_DIVERSITY,
  FEED_PATH,
  TAKE_FEED_FILTERS,
  TAKE_FEED_PAGE_SIZE,
  decodeFeedCursor,
  encodeFeedCursor,
  feedDayLabel,
  feedHref,
  feedShareCap,
  composeDiversePage,
  feedPriceLabel,
  hydrateVerdicts,
  parseTakeFeedQuery,
  queryTakeFeedPage,
  takeFeedVerdict,
  toRow,
  type TakeFeedDiversity,
  type TakeFeedFilter,
  type TakeFeedQueryable,
  type TakeFeedRow,
} from "./take-feed";

/**
 * `/feed`, the reader's front page.
 *
 * The page's promise is that a stranger can read twenty claims in two minutes and
 * believe what the row says. So these tests are about the row being true rather
 * than about the layout: the price is the one stored when the claim was published
 * and not today's, a verdict is the newest evaluation and not the first, a
 * filter's count comes from a query and not from the length of the page, and a
 * page that is the last page says so instead of pretending there is more.
 *
 * The database tests run the real `lib/schema.sql` and the real SQL on pg-mem.
 */

const SCHEMA = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const NOW = Date.parse("2026-12-15T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 86_400_000;

const iso = (ms: number) => new Date(ms).toISOString();

async function db(): Promise<{ q: TakeFeedQueryable; close: () => Promise<void> }> {
  const mem = newDb();
  mem.public.none(SCHEMA);
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const client = await pool.connect();
  const q: TakeFeedQueryable = async (sql, params = []) =>
    (await client.query(sql, params as unknown[])).rows as Record<string, unknown>[];
  return {
    q,
    close: async () => {
      client.release();
      await pool.end();
    },
  };
}

async function token(
  q: TakeFeedQueryable,
  id: string,
  symbol: string,
  assetClass: "crypto" | "tokenized_equity" = "crypto",
): Promise<void> {
  await q(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, asset_class)
     VALUES ($1, 'solana-mainnet-beta', $2, $3, $4, $5, 6, 'coingecko', $6)
     ON CONFLICT (id) DO NOTHING`,
    [id, `addr_${id}`, symbol, `${symbol} token`, `${symbol}-id`, assetClass],
  );
}

async function account(q: TakeFeedQueryable, id: string, name: string, wallet: string): Promise<void> {
  await q(`INSERT INTO accounts (id, display_name) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`, [id, name]);
  await q(
    `INSERT INTO wallet_identities (id, account_id, network, wallet_address)
     VALUES ($1, $2, 'solana-mainnet-beta', $3) ON CONFLICT (id) DO NOTHING`,
    [`wi_${id}`, id, wallet],
  );
}

async function snapshot(
  q: TakeFeedQueryable,
  id: string,
  tokenId: string,
  price: number,
  retrievedAt: string,
): Promise<void> {
  await q(
    `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint)
     VALUES ($1, $2, 'CoinGecko', $3::jsonb, $4, $4, '/coins/markets')`,
    [id, tokenId, JSON.stringify({ current_price: price }), retrievedAt],
  );
}

interface TakeOpts {
  id: string;
  tokenId: string;
  createdAt: string;
  horizonAt: string;
  stance?: string;
  title?: string;
  status?: string;
  forecast?: boolean;
  parent?: string | null;
  versionOf?: string | null;
  authorType?: "human" | "agent";
  authorId?: string;
  baseline?: string | null;
}

async function take(q: TakeFeedQueryable, o: TakeOpts): Promise<void> {
  await q(
    `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance, horizon_type,
                        horizon_value, horizon_at, invalidation_conditions_json, forecast_spec_json,
                        baseline_snapshot_id, status, parent_take_id, version_of_take_id, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'duration', '30', $8, $9::jsonb, $10::jsonb, $11, $12, $13, $15, $14)`,
    [
      o.id,
      o.tokenId,
      o.authorType ?? "human",
      o.authorId ?? "acc_1",
      o.title ?? `Claim ${o.id}`,
      "The argument behind it, at sufficient length to be a real body.",
      o.stance ?? "bullish",
      o.horizonAt,
      JSON.stringify(["a level that would prove it wrong"]),
      o.forecast === false ? null : JSON.stringify({ metric: "price_usd", operator: ">=", target: 1, quote_unit: "USD" }),
      o.baseline === undefined ? null : o.baseline,
      o.status ?? "open",
      o.parent ?? null,
      o.createdAt,
      o.versionOf ?? null,
    ],
  );
}

async function verdict(
  q: TakeFeedQueryable,
  takeId: string,
  result: string,
  at: string,
  policy = "tc-eval-2",
): Promise<void> {
  await q(
    `INSERT INTO take_evaluations (id, take_id, evaluation_policy_version, result, methodology_json, evaluated_at)
     VALUES ($1, $2, $3, $4, '{}'::jsonb, $5)`,
    [`eval_${takeId}_${policy}`, takeId, policy, result, at],
  );
}

/* ------------------------------------------------------------- the query */

test("a filter is read from plain words, and an unknown one is said out loud", () => {
  assert.equal(parseTakeFeedQuery({}).filter, "everything");
  assert.equal(parseTakeFeedQuery({ filter: "resolved" }).filter, "resolved");
  assert.equal(parseTakeFeedQuery({ filter: ["equities"] }).filter, "equities");

  const unknown = parseTakeFeedQuery({ filter: "bullish" });
  assert.equal(unknown.filter, "everything");
  assert.match(unknown.notice ?? "", /not a filter here/);

  // Every filter the interface offers is one the parser understands, so a chip
  // cannot link to a filter that silently falls back to everything.
  for (const f of TAKE_FEED_FILTERS) {
    assert.equal(parseTakeFeedQuery({ filter: f.key }).filter, f.key, f.key);
    assert.equal(parseTakeFeedQuery({ filter: f.key }).notice, null);
  }
});

test("a cursor says which filter and which order it belongs to", () => {
  const raw = encodeFeedCursor({
    filter: "resolved",
    order: "created",
    at: iso(NOW),
    id: "take_a",
    held: [],
  });
  assert.deepEqual(decodeFeedCursor(raw), {
    filter: "resolved",
    order: "created",
    at: iso(NOW),
    id: "take_a",
    held: [],
  });
  assert.equal(decodeFeedCursor("not-a-cursor"), null);
  assert.equal(decodeFeedCursor(""), null);
  assert.equal(decodeFeedCursor(Buffer.from("{\"f\":\"nope\"}").toString("base64url")), null);

  // A cursor from another filter is refused with a reason rather than applied to
  // a list it was not built for.
  const foreign = parseTakeFeedQuery({ filter: "crypto", after: raw });
  assert.equal(foreign.cursor, null);
  assert.match(foreign.notice ?? "", /different filter/);

  const garbage = parseTakeFeedQuery({ filter: "resolved", after: "zzzz" });
  assert.equal(garbage.cursor, null);
  assert.match(garbage.notice ?? "", /no readable position/);
});

test("a link keeps the filter and moves the position", () => {
  assert.equal(feedHref("everything", null), FEED_PATH);
  assert.equal(feedHref("resolved", null), `${FEED_PATH}?filter=resolved`);
  assert.equal(feedHref("resolved", "abc"), `${FEED_PATH}?filter=resolved&after=abc`);
});

/* --------------------------------------------------------------- the SQL */

test("the list is newest first and a page of it is exactly one page", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    await account(q, "acc_1", "Mira Okonjo", "WalletMira1111111111111111111111111111111");
    for (let i = 0; i < TAKE_FEED_PAGE_SIZE + 5; i += 1) {
      await take(q, {
        id: `take_${String(i).padStart(2, "0")}`,
        tokenId: "tok_jup",
        createdAt: iso(NOW - i * HOUR),
        horizonAt: iso(NOW + DAY),
      });
    }

    const first = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    assert.equal(first.rows.length, TAKE_FEED_PAGE_SIZE);
    assert.equal(first.rows[0].id, "take_00");
    assert.equal(first.nextCursor !== null, true);

    // The count comes from a query, not from the array that was sliced for
    // display: the page holds twenty and the record holds twenty five.
    assert.equal(first.facts.onRecord, TAKE_FEED_PAGE_SIZE + 5);
    assert.equal(first.facts.matching, TAKE_FEED_PAGE_SIZE + 5);

    const second = await queryTakeFeedPage(q, {
      filter: "everything",
      cursor: first.nextCursor,
      nowMs: NOW,
    });
    assert.equal(second.rows.length, 5);
    assert.equal(second.nextCursor, null, "the last page says it is the last page");
    assert.deepEqual(
      second.rows.map((r) => r.id),
      ["take_20", "take_21", "take_22", "take_23", "take_24"],
    );
  } finally {
    await close();
  }
});

test("walking the pages visits every claim once and then stops", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    const total = TAKE_FEED_PAGE_SIZE * 2 + 3;
    for (let i = 0; i < total; i += 1) {
      await take(q, {
        id: `take_${String(i).padStart(3, "0")}`,
        tokenId: "tok_jup",
        createdAt: iso(NOW - i * 1000),
        horizonAt: iso(NOW + DAY),
      });
    }

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await queryTakeFeedPage(q, { filter: "everything", cursor, nowMs: NOW });
      seen.push(...page.rows.map((r) => r.id));
      cursor = page.nextCursor;
      pages += 1;
      assert.ok(pages < 10, "pagination must terminate");
    } while (cursor !== null);

    assert.equal(seen.length, total);
    assert.equal(new Set(seen).size, total, "no claim appears twice across pages");
    assert.equal(pages, 3);
  } finally {
    await close();
  }
});

test("resolved means a verdict is stored, not that the date has passed", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    await take(q, {
      id: "take_met",
      tokenId: "tok_jup",
      createdAt: iso(NOW - 3 * DAY),
      horizonAt: iso(NOW - DAY),
    });
    await take(q, {
      id: "take_due",
      tokenId: "tok_jup",
      createdAt: iso(NOW - 2 * DAY),
      horizonAt: iso(NOW - DAY),
    });
    await verdict(q, "take_met", "met", iso(NOW - DAY));

    const resolved = await queryTakeFeedPage(q, { filter: "resolved", cursor: null, nowMs: NOW });
    assert.deepEqual(resolved.rows.map((r) => r.id), ["take_met"]);
    assert.equal(resolved.rows[0].verdict.kind, "met");
    assert.equal(resolved.rows[0].verdict.settled, true);
    assert.equal(resolved.facts.matching, 1);
    assert.equal(resolved.facts.withVerdict, 1);

    // The unscored one is still in the record, and its row says why it has no
    // verdict rather than leaving the slot blank.
    const all = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    const due = all.rows.find((r) => r.id === "take_due");
    assert.equal(due?.verdict.kind, "overdue");
    assert.equal(due?.verdict.word, "Due");
  } finally {
    await close();
  }
});

test("the newest evaluation is the verdict, and a corrected one replaces the first", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    await take(q, {
      id: "take_x",
      tokenId: "tok_jup",
      createdAt: iso(NOW - 3 * DAY),
      horizonAt: iso(NOW - DAY),
    });
    // A policy upgrade can re-score a claim; the newest row is what the record
    // shows, and neither row is deleted.
    await verdict(q, "take_x", "not_met", iso(NOW - 2 * DAY), "tc-eval-1");
    await verdict(q, "take_x", "met", iso(NOW - HOUR), "tc-eval-2");

    const map = await hydrateVerdicts(q, ["take_x"]);
    assert.equal(map.get("take_x")?.result, "met");
  } finally {
    await close();
  }
});

test("the class filters split the two clocks, and an unlabelled token counts as crypto", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_nvda", "NVDAx", "tokenized_equity");
    await token(q, "tok_jup", "JUP", "crypto");
    await take(q, { id: "take_eq", tokenId: "tok_nvda", createdAt: iso(NOW), horizonAt: iso(NOW + DAY) });
    await take(q, { id: "take_cr", tokenId: "tok_jup", createdAt: iso(NOW - HOUR), horizonAt: iso(NOW + DAY) });

    const eq = await queryTakeFeedPage(q, { filter: "equities", cursor: null, nowMs: NOW });
    assert.deepEqual(eq.rows.map((r) => r.id), ["take_eq"]);
    const cr = await queryTakeFeedPage(q, { filter: "crypto", cursor: null, nowMs: NOW });
    assert.deepEqual(cr.rows.map((r) => r.id), ["take_cr"]);
  } finally {
    await close();
  }
});

test("resolving soon is soonest first, and only what a date can actually score", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    await take(q, { id: "take_far", tokenId: "tok_jup", createdAt: iso(NOW), horizonAt: iso(NOW + 60 * DAY) });
    await take(q, { id: "take_near", tokenId: "tok_jup", createdAt: iso(NOW), horizonAt: iso(NOW + 3 * DAY) });
    // A prose-only claim never resolves against a date, so it is not in a list
    // that is ordered by one.
    await take(q, {
      id: "take_prose",
      tokenId: "tok_jup",
      createdAt: iso(NOW),
      horizonAt: iso(NOW + DAY),
      forecast: false,
    });
    // An already decided claim is not still resolving.
    await take(q, { id: "take_done", tokenId: "tok_jup", createdAt: iso(NOW), horizonAt: iso(NOW + 2 * DAY) });
    await verdict(q, "take_done", "met", iso(NOW));
    // Neither is one whose date has passed.
    await take(q, { id: "take_past", tokenId: "tok_jup", createdAt: iso(NOW), horizonAt: iso(NOW - DAY) });

    const soon = await queryTakeFeedPage(q, { filter: "resolving", cursor: null, nowMs: NOW });
    assert.deepEqual(soon.rows.map((r) => r.id), ["take_near", "take_far"]);
    assert.equal(soon.rows[0].verdict.kind, "open");
    assert.equal(soon.rows[0].verdict.word, "Resolves");
    assert.equal(soon.rows[0].verdict.detail, "18 Dec 2026");
  } finally {
    await close();
  }
});

test("a fork is a reply and not a second row on the front page", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    await take(q, { id: "take_root", tokenId: "tok_jup", createdAt: iso(NOW - HOUR), horizonAt: iso(NOW + DAY) });
    await take(q, {
      id: "take_fork",
      tokenId: "tok_jup",
      createdAt: iso(NOW),
      horizonAt: iso(NOW + DAY),
      parent: "take_root",
    });

    const page = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    assert.deepEqual(page.rows.map((r) => r.id), ["take_root"]);
    // The fork is on the record and not in the list: two figures, both true, and
    // the page says which set each one counts.
    assert.equal(page.facts.roots, 1);
    assert.equal(page.facts.onRecord, 2);
  } finally {
    await close();
  }
});

test("an empty record and an empty filter are different pages", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_nvda", "NVDAx", "tokenized_equity");
    await take(q, { id: "take_eq", tokenId: "tok_nvda", createdAt: iso(NOW), horizonAt: iso(NOW + DAY) });

    const everything = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    assert.equal(everything.facts.onRecord, 1);
    assert.equal(everything.filterEmpty, false);

    const crypto = await queryTakeFeedPage(q, { filter: "crypto", cursor: null, nowMs: NOW });
    assert.equal(crypto.rows.length, 0);
    assert.equal(crypto.filterEmpty, true);
    assert.equal(crypto.facts.onRecord, 1, "the record is not empty, the filter is");
    assert.equal(crypto.facts.matching, 0);
  } finally {
    await close();
  }
});

/* -------------------------------------------------------------- the row */

test("the price on a row is the one stored when the claim was published", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    await account(q, "acc_1", "Mira Okonjo", "WalletMira1111111111111111111111111111111");
    await snapshot(q, "snap_then", "tok_jup", 0.18, iso(NOW - 3 * DAY));
    await snapshot(q, "snap_now", "tok_jup", 0.31, iso(NOW));
    await take(q, {
      id: "take_x",
      tokenId: "tok_jup",
      createdAt: iso(NOW - 3 * DAY),
      horizonAt: iso(NOW + DAY),
      baseline: "snap_then",
    });

    const page = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    assert.equal(page.rows[0].priceUsd, 0.18, "not the newer read");
    assert.equal(page.rows[0].priceLabel, "$0.18");
    assert.equal(page.rows[0].author, "Mira Okonjo");
    assert.equal(page.rows[0].publishedAgo, "3d ago");
    assert.equal(page.rows[0].byAgent, false);
  } finally {
    await close();
  }
});

test("an agent row is marked, and a wallet with no name is not printed as a blank", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    await account(q, "acc_1", "  ", "7xQ2abcdefghijklmnopqrst9abc");
    await q(
      `INSERT INTO agents (id, name, operator_account_id, description, model_label)
       VALUES ('agt_1', 'Commons Analyst', 'acc_1', 'reads the stored market', 'GLM-5.3-Flash')`,
    );
    await take(q, {
      id: "take_human",
      tokenId: "tok_jup",
      createdAt: iso(NOW - HOUR),
      horizonAt: iso(NOW + DAY),
      authorId: "acc_1",
    });
    await take(q, {
      id: "take_agent",
      tokenId: "tok_jup",
      createdAt: iso(NOW),
      horizonAt: iso(NOW + DAY),
      authorType: "agent",
      authorId: "agt_1",
    });

    const page = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    const agent = page.rows.find((r) => r.id === "take_agent");
    const human = page.rows.find((r) => r.id === "take_human");
    assert.equal(agent?.byAgent, true);
    assert.equal(agent?.author, "Commons Analyst");
    assert.equal(human?.byAgent, false);
    // A wallet address with no display name is shortened rather than printed in
    // full, and never rendered as an empty string.
    assert.equal(human?.author, "7xQ2…9abc");
  } finally {
    await close();
  }
});

test("a row carries no figure but the price", () => {
  const row: TakeFeedRow = {
    id: "take_x",
    title: "JUP holds above $0.19 through January",
    stance: "bullish",
    status: "open",
    created_at: iso(NOW - DAY),
    horizon_at: iso(NOW + DAY),
    has_forecast: true,
    symbol: "JUP",
    token_name: "Jupiter",
    network: "solana-mainnet-beta",
    address: "addr",
    asset_class: "crypto",
    author_name: "Mira Okonjo",
    author_wallet: "7xQ2abcdefghijklmnopqrst9abc",
    author_type: "human",
    author_id: "acc_1",
    agent_name: null,
    baseline_snapshot_id: "snap_then",
  };
  const view = toRow(row, null, { priceUsd: 0.18, retrievedAt: iso(NOW - DAY), provider: "CoinGecko" }, NOW);

  // The subtraction is the feature: counts, ranks and pot sizes are not in the
  // model at all, so a later edit cannot leak one back into the row.
  assert.deepEqual(Object.keys(view).sort(), [
    "author",
    "authorType",
    "byAgent",
    "claim",
    "horizonAt",
    "href",
    "id",
    "priceAbsent",
    "priceAt",
    "priceLabel",
    "priceUsd",
    "publishedAgo",
    "publishedAt",
    "stance",
    "stanceWord",
    "symbol",
    "tokenName",
    "verdict",
  ]);
  assert.equal(view.href, "/take/take_x");
  assert.equal(view.claim, row.title);
});

test("a take with no stored price says so instead of printing a zero", () => {
  const view = toRow(
    {
      id: "take_y",
      title: "Something about JUP",
      stance: "neutral",
      status: "open",
      created_at: iso(NOW),
      horizon_at: iso(NOW + DAY),
      has_forecast: false,
      symbol: "JUP",
      token_name: "Jupiter",
      network: "solana-mainnet-beta",
      address: "addr",
      asset_class: "crypto",
      author_name: null,
      author_wallet: null,
      author_type: "human",
      author_id: "acc_1",
      agent_name: null,
      baseline_snapshot_id: null,
    },
    null,
    null,
    NOW,
  );
  assert.equal(view.priceUsd, null);
  assert.equal(view.priceLabel, null);
  assert.match(view.priceAbsent ?? "", /no price was stored/);
  assert.equal(view.author, "an unnamed wallet");
  // No forecast means nothing will ever score it, and the row says that rather
  // than showing a date that will pass without a verdict.
  assert.equal(view.verdict.kind, "not_evaluable");
});

test("every verdict word a row can print is one of the four the product uses", () => {
  const base = {
    status: "open",
    hasForecast: true,
    horizonAt: iso(NOW + DAY),
    verdict: null,
    evaluatedAt: null,
    nowMs: NOW,
  };
  assert.equal(takeFeedVerdict({ ...base, verdict: "met", evaluatedAt: iso(NOW - DAY) }).word, "Met");
  assert.equal(takeFeedVerdict({ ...base, verdict: "not_met" }).word, "Not met");
  assert.equal(takeFeedVerdict({ ...base, verdict: "inconclusive" }).word, "Inconclusive");
  assert.equal(takeFeedVerdict({ ...base, verdict: "not_evaluable" }).word, "Not evaluable");

  const met = takeFeedVerdict({ ...base, verdict: "met", evaluatedAt: iso(NOW - 3 * DAY) });
  assert.equal(met.detail, "resolved 3d ago", "a resolved claim says when it was resolved");
  assert.equal(met.settled, true);
  assert.equal(takeFeedVerdict({ ...base, verdict: "inconclusive" }).settled, false);

  const open = takeFeedVerdict(base);
  assert.equal(open.kind, "open");
  assert.equal(open.detail, "16 Dec 2026", "an open claim carries the date it resolves");

  assert.equal(
    takeFeedVerdict({ ...base, status: "withdrawn" }).word,
    "Withdrawn",
    "a withdrawn claim is still on the record and is labelled as withdrawn",
  );
  assert.equal(takeFeedVerdict({ ...base, status: "superseded" }).word, "Superseded");
});

test("dates and prices read as a person writes them", () => {
  assert.equal(feedDayLabel(iso(NOW)), "15 Dec 2026");
  assert.equal(feedDayLabel("nonsense"), "no date");
  assert.equal(feedPriceLabel(0.18), "$0.18");
  assert.equal(feedPriceLabel(0.1834), "$0.1834");
  assert.equal(feedPriceLabel(124.2), "$124.20");
  assert.equal(feedPriceLabel(1234.567), "$1,234.57");
  assert.equal(feedPriceLabel(0.00004321), "$0.00004321");
});

/* ---------------------------------------------------------------- render */

function view(over: Partial<TakeFeedRow> = {}) {
  const row: TakeFeedRow = {
    id: "take_root",
    title: "JUP holds above $0.19 through January",
    stance: "bullish",
    status: "open",
    created_at: iso(NOW - 3 * DAY),
    horizon_at: iso(NOW + 17 * DAY),
    has_forecast: true,
    symbol: "JUP",
    token_name: "Jupiter",
    network: "solana-mainnet-beta",
    address: "addr",
    asset_class: "crypto",
    author_name: "Mira Okonjo",
    author_wallet: "7xQ2abcdefghijklmnopqrst9abc",
    author_type: "human",
    author_id: "acc_1",
    agent_name: null,
    baseline_snapshot_id: "snap_1",
    ...over,
  };
  return toRow(row, null, { priceUsd: 0.18, retrievedAt: iso(NOW - 3 * DAY), provider: "CoinGecko" }, NOW);
}

function render(
  rows: ReturnType<typeof view>[],
  over: {
    filter?: TakeFeedFilter;
    notice?: string | null;
    onRecord?: number;
    matching?: number;
    roots?: number;
    nextCursor?: string | null;
    diversity?: TakeFeedDiversity;
  } = {},
) {
  const filter = over.filter ?? "everything";
  const onRecord = over.onRecord ?? rows.length;
  const matching = over.matching ?? rows.length;
  const roots = over.roots ?? onRecord;
  return renderToStaticMarkup(
    createElement(TakeFeedBody, {
      page: {
        rows,
        filter,
        nextCursor: over.nextCursor ?? null,
        facts: { onRecord, roots, open: onRecord, matching, withVerdict: 0 },
        filterEmpty: rows.length === 0,
        diversity: over.diversity ?? {
          heldBack: 0,
          heldBackOf: null,
          heldBackBy: [],
          authors: 0,
          maxRun: FEED_DIVERSITY.maxRun,
          shareCap: feedShareCap(),
          shareRelaxed: false,
          runRelaxed: false,
        },
        error: null,
      },
      query: { filter, cursor: null },
      notice: over.notice ?? null,
    }),
  );
}

test("a stranger can read a claim without clicking anything", () => {
  const html = render([view()]);
  assert.match(html, /JUP holds above \$0\.19 through January/);
  assert.match(html, /JUP/, "the symbol is on the row");
  assert.match(html, /\$0\.18/, "the price at publish is on the row");
  assert.match(html, /Mira Okonjo/);
  assert.match(html, /Bullish/);
  assert.match(html, /3d ago/);
  assert.match(html, /Resolves/);
  assert.match(html, /href="\/take\/take_root"/, "the row is one click from the Take page");
});

test("a resolved claim leads with its verdict and is not buried", () => {
  const html = render([
    toRow(
      {
        id: "take_done",
        title: "JUP climbs back inside the top sixty",
        stance: "bullish",
        status: "resolved",
        created_at: iso(NOW - 9 * DAY),
        horizon_at: iso(NOW - 5 * DAY),
        has_forecast: true,
        symbol: "JUP",
        token_name: "Jupiter",
        network: "solana-mainnet-beta",
        address: "addr",
        asset_class: "crypto",
        author_name: "Mira Okonjo",
        author_wallet: null,
        author_type: "human",
        author_id: "acc_1",
        agent_name: null,
        baseline_snapshot_id: null,
      },
      { result: "not_met", evaluated_at: iso(NOW - 3 * DAY) },
      null,
      NOW,
    ),
  ]);
  assert.match(html, /Not met/);
  assert.match(html, /resolved 3d ago/, "the row says when it was resolved");
  assert.match(html, /cjf-word settled/, "a settled verdict is weighted, and it is not coloured");
});

test("an agent's claim is marked as an agent's", () => {
  const html = render([view({ author_type: "agent", agent_name: "Commons Analyst", author_name: null })]);
  assert.match(html, /Commons Analyst/);
  assert.match(html, /cjf-agent[^>]*>agent</);
});

test("five filters in plain words, with the current one marked", () => {
  const html = render([view()], { filter: "resolved" });
  assert.match(html, />Everything</);
  assert.match(html, />Resolving soon</);
  assert.match(html, />Resolved</);
  assert.match(html, />Equities</);
  assert.match(html, />Crypto</);
  assert.match(html, /aria-current="page"[^>]*href="\/feed\?filter=resolved"/);
  // Stance is not a reader filter: it is an analyst one, and the feed does not
  // offer it.
  assert.doesNotMatch(html, /Bullish<\/a>/);
});

test("the last page says it is the last page", () => {
  const html = render([view(), view({ id: "take_two" })]);
  assert.match(html, /That is every claim on the record\./);
  assert.match(html, /2 of the 2 root Takes/);
  assert.doesNotMatch(html, /Older claims/);
});

test("an empty record and an empty filter read differently, and both are honest", () => {
  const none = render([], { onRecord: 0 });
  assert.match(none, /No claim has been published on this deployment\./);
  assert.match(none, /Write the first claim/);

  const filtered = render([], { filter: "resolved", onRecord: 12 });
  assert.match(filtered, /No claim matches this filter\./);
  assert.match(filtered, /The record holds 12 claims/);

  const one = render([], { filter: "resolved", onRecord: 1 });
  assert.match(one, /The record holds 1 claim, and none/, "no plural brag on a single claim");
});

test("a bad page link is explained rather than silently corrected", () => {
  const html = render([view()], { notice: "That page link had no readable position in it, so this list starts at the newest claim." });
  assert.match(html, /cjf-notice/);
  assert.match(html, /no readable position/);
});

test("a failed read is named as a failed read, not shown as an empty record", () => {
  const html = renderToStaticMarkup(
    createElement(TakeFeedBody, {
      page: {
        rows: [],
        filter: "everything",
        nextCursor: null,
        facts: { onRecord: 0, roots: 0, open: 0, matching: 0, withVerdict: 0 },
        filterEmpty: true,
        diversity: {
          heldBack: 0,
          heldBackOf: null,
          heldBackBy: [],
          authors: 0,
          maxRun: FEED_DIVERSITY.maxRun,
          shareCap: feedShareCap(),
          shareRelaxed: false,
          runRelaxed: false,
        },
        error: "the read of the record did not complete, so this page cannot say what is on it",
      },
      query: { filter: "everything", cursor: null },
      notice: null,
    }),
  );
  assert.match(html, /could not be read just now/);
  assert.match(html, /This is a failed read, not an empty one/);
  // The two absences are different facts and must not share a page.
  assert.doesNotMatch(html, /No claim has been published/);
});

test("the rendered feed carries no em dash", () => {
  const html = render([view()]);
  assert.equal(emDashCount(html), 0);
});

/* ------------------------------------------------------------- diversity */

async function agentAuthor(q: TakeFeedQueryable, id: string, name: string): Promise<void> {
  await q(
    `INSERT INTO agents (id, name, description, model_label, is_demo)
     VALUES ($1, $2, 'writes about the record', 'deterministic-stub', true) ON CONFLICT (id) DO NOTHING`,
    [id, name],
  );
}

/** The author a page's row was actually written by, read back from the record. */
async function authorKeys(q: TakeFeedQueryable, ids: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const id of ids) {
    const [row] = await q(`SELECT author_type, author_id FROM takes WHERE id = $1`, [id]);
    out.push(`${row?.author_type}:${row?.author_id}`);
  }
  return out;
}

/** The longest stretch of consecutive rows by one author. */
function longestRun(keys: string[]): number {
  let longest = 0;
  let current = 0;
  let previous = "";
  for (const key of keys) {
    current = key === previous ? current + 1 : 1;
    previous = key;
    longest = Math.max(longest, current);
  }
  return longest;
}

function countOf(keys: string[], key: string): number {
  return keys.filter((k) => k === key).length;
}

async function burstRecord(q: TakeFeedQueryable, opts: {
  burstAuthorType: "human" | "agent";
  burstAuthorId: string;
  burstName: string;
  burstRows: number;
  peopleRows: number;
}): Promise<void> {
  // The burst author writes under one identity; the other three authors share
  // the days before it, so the record reads like the live one did.
  await token(q, "tok_nvda", "NVDAx", "tokenized_equity");
  await account(q, "acc_mira", "Mira Okonjo", "WalletMira1111111111111111111111111111111");
  await account(q, "acc_sana", "Sana Iqbal", "WalletSana2222222222222222222222222222222");
  await account(q, "acc_dele", "Dele Achebe", "WalletDele3333333333333333333333333333333");
  await account(q, "acc_quiet_a", "Ruth Adeyemi", "WalletQuietA11111111111111111111111111111");
  await account(q, "acc_quiet_b", "Tunde Bello", "WalletQuietB11111111111111111111111111111");
  await account(q, "acc_quiet_c", "Ngozi Eze", "WalletQuietC11111111111111111111111111111");
  for (let i = 0; i < opts.burstRows; i += 1) {
    await take(q, {
      id: `take_burst_${String(i).padStart(2, "0")}`,
      tokenId: "tok_nvda",
      createdAt: iso(NOW - i * 60_000),
      horizonAt: iso(NOW + 14 * DAY),
      authorType: opts.burstAuthorType,
      authorId: opts.burstAuthorId,
      stance: "bearish",
      title: `${opts.burstName} claim ${i}`,
    });
  }
  const people = ["acc_quiet_a", "acc_quiet_b", "acc_quiet_c"];
  for (let i = 0; i < opts.peopleRows; i += 1) {
    await take(q, {
      id: `take_person_${String(i).padStart(2, "0")}`,
      tokenId: "tok_nvda",
      createdAt: iso(NOW - DAY - i * HOUR),
      horizonAt: iso(NOW + 14 * DAY),
      authorType: "human",
      authorId: people[i % people.length],
    });
  }
}

test("twelve claims in one hour from one agent cannot take over the front page", async () => {
  const { q, close } = await db();
  try {
    await agentAuthor(q, "agt_commons", "Commons Analyst");
    await burstRecord(q, {
      burstAuthorType: "agent",
      burstAuthorId: "agt_commons",
      burstName: "Commons Analyst",
      burstRows: 12,
      peopleRows: 14,
    });

    const first = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    const keys = await authorKeys(q, first.rows.map((r) => r.id));
    const agent = countOf(keys, "agent:agt_commons");

    assert.equal(first.rows.length, TAKE_FEED_PAGE_SIZE, "the page is still a full page");
    assert.equal(agent, feedShareCap(), "the agent holds exactly the cap, not the page");
    assert.equal(longestRun(keys), FEED_DIVERSITY.maxRun, "never more than two in a row");
    assert.ok(
      keys.slice(0, 3).includes("agent:agt_commons"),
      "the agent is not suppressed: its newest claim leads the page",
    );
    assert.equal(first.diversity.heldBack, 12 - feedShareCap());
    assert.equal(first.diversity.heldBackBy[0].author, "Commons Analyst");
    assert.equal(first.diversity.shareRelaxed, false);
    assert.equal(first.diversity.runRelaxed, false);

    // The cap changes the order, never the record: walking the pages meets every
    // claim exactly once, the held ones included.
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await queryTakeFeedPage(q, { filter: "everything", cursor, nowMs: NOW });
      seen.push(...page.rows.map((r) => r.id));
      cursor = page.nextCursor;
      pages += 1;
      assert.ok(pages < 8, "pagination must terminate");
    } while (cursor !== null);
    assert.equal(seen.length, 26);
    assert.equal(new Set(seen).size, 26, "no claim is shown twice and none is lost");
    assert.ok(
      seen.includes("take_burst_11"),
      "the oldest claim of the burst reappears further down the feed",
    );
  } finally {
    await close();
  }
});

test("the withheld count plus the rows shown is the total the page states", async () => {
  const { q, close } = await db();
  try {
    await agentAuthor(q, "agt_commons", "Commons Analyst");
    // One voice with most of the record: the page fills to twenty and the rest of
    // the range is held back, which is the state the note describes.
    await burstRecord(q, {
      burstAuthorType: "agent",
      burstAuthorId: "agt_commons",
      burstName: "Commons Analyst",
      burstRows: 21,
      peopleRows: 11,
    });

    const page = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    assert.equal(page.rows.length, TAKE_FEED_PAGE_SIZE);
    assert.ok(page.diversity.heldBack > 0, "the cap withheld something");
    // The figures are the composition's, and they add up to the stated total.
    assert.equal(page.facts.matching, 32);
    assert.equal(page.diversity.heldBackOf, page.facts.matching);
    assert.equal(page.rows.length + page.diversity.heldBack, page.facts.matching);

    // The sentence a reader checks: N of the M, and M is the total the tail states.
    const html = render(page.rows, {
      diversity: page.diversity,
      matching: page.facts.matching,
      onRecord: page.facts.onRecord,
      nextCursor: page.nextCursor,
    });
    const note = html.match(/(\d+) of the (\d+) claims in this range are held back/);
    assert.ok(note, "the note states its count against the range's total");
    assert.equal(Number(note[1]), page.diversity.heldBack);
    assert.equal(Number(note[2]), page.facts.matching);
    assert.equal(Number(note[1]) + page.rows.length, Number(note[2]));
    assert.match(html, new RegExp(`Showing the first ${page.rows.length} of ${page.facts.matching}`));
  } finally {
    await close();
  }
});

test("a page that read only part of the range states no total beside the withheld count", async () => {
  const { q, close } = await db();
  try {
    // More rows than one window: the page cannot know the remainder, so it must not
    // print one. A remainder invented from the stated total is the defect.
    const total = TAKE_FEED_PAGE_SIZE + 40;
    await token(q, "tok_jup", "JUP");
    for (let i = 0; i < total; i += 1) {
      await take(q, {
        id: `take_${String(i).padStart(3, "0")}`,
        tokenId: "tok_jup",
        createdAt: iso(NOW - i * 1000),
        horizonAt: iso(NOW + DAY),
      });
    }
    const page = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    assert.equal(page.rows.length, TAKE_FEED_PAGE_SIZE);
    assert.equal(page.diversity.heldBack, 0, "one author at a time, nothing withheld by the cap");
    assert.equal(page.diversity.heldBackOf, null);
    assert.ok(page.rows.length + page.diversity.heldBack < page.facts.matching);
  } finally {
    await close();
  }
});

test("a revision is not listed as a root Take and does not inflate the stated total", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    for (let i = 0; i < TAKE_FEED_PAGE_SIZE - 1; i += 1) {
      await take(q, {
        id: `take_${String(i).padStart(2, "0")}`,
        tokenId: "tok_jup",
        createdAt: iso(NOW - i * HOUR),
        horizonAt: iso(NOW + DAY),
      });
    }
    // A revision of the newest root: a restatement, not a new claim. The feed lists
    // roots, and the page says so, so this row belongs in neither the list nor the
    // total the list is a page of.
    await token(q, "tok_other", "JUP");
    await take(q, {
      id: "take_revision",
      tokenId: "tok_jup",
      createdAt: iso(NOW - 30 * 60_000),
      horizonAt: iso(NOW + DAY),
      versionOf: "take_00",
    });

    const page = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    assert.equal(page.rows.some((r) => r.id === "take_revision"), false, "a revision is not a root Take");
    assert.equal(page.facts.matching, page.facts.roots, "one set, one total");
    assert.equal(page.facts.matching, TAKE_FEED_PAGE_SIZE - 1);
    assert.equal(page.nextCursor, null, "the last page is the whole set");

    const html = render(page.rows, {
      diversity: page.diversity,
      matching: page.facts.matching,
      roots: page.facts.roots,
      onRecord: page.facts.onRecord,
    });
    assert.match(html, new RegExp(`${page.facts.matching} of the ${page.facts.roots} root Takes`));
  } finally {
    await close();
  }
});

test("a person publishing in a burst is capped by the same rule", async () => {
  const { q, close } = await db();
  try {
    await burstRecord(q, {
      burstAuthorType: "human",
      burstAuthorId: "acc_mira",
      burstName: "Mira",
      burstRows: 12,
      peopleRows: 14,
    });

    const page = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    const keys = await authorKeys(q, page.rows.map((r) => r.id));
    assert.equal(page.rows.length, TAKE_FEED_PAGE_SIZE);
    assert.equal(countOf(keys, "human:acc_mira"), feedShareCap());
    assert.equal(longestRun(keys), FEED_DIVERSITY.maxRun);
    assert.equal(page.diversity.heldBack, 12 - feedShareCap());
    assert.equal(page.diversity.heldBackBy[0].author, "Mira Okonjo");

    // The same burst by an agent and by a person produces the same page shape,
    // which is what makes the rule impossible to read as suppressing agents.
    const html = render(page.rows, { diversity: page.diversity });
    assert.match(html, /held back from this page so one voice cannot take it over/);
    assert.match(html, /no more than 2 claims in a row, and no more than 6 of 20, from one author/);
  } finally {
    await close();
  }
});

test("a record with one voice shows it and says the cap could not be kept", async () => {
  const { q, close } = await db();
  try {
    await token(q, "tok_jup", "JUP");
    await account(q, "acc_only", "Only Author", "WalletOnly1111111111111111111111111111111");
    for (let i = 0; i < 25; i += 1) {
      await take(q, {
        id: `take_only_${String(i).padStart(2, "0")}`,
        tokenId: "tok_jup",
        createdAt: iso(NOW - i * HOUR),
        horizonAt: iso(NOW + 14 * DAY),
        authorId: "acc_only",
      });
    }
    const page = await queryTakeFeedPage(q, { filter: "everything", cursor: null, nowMs: NOW });
    assert.equal(page.rows.length, TAKE_FEED_PAGE_SIZE, "the page is never short of the record");
    assert.equal(page.diversity.runRelaxed, true);
    assert.equal(page.diversity.heldBack, 0);

    const html = render(page.rows, { onRecord: 25, diversity: page.diversity });
    assert.match(html, /Every claim in this range is by one author/);
  } finally {
    await close();
  }
});

test("two authors cannot meet the fraction, and the page says which rule gave way", () => {
  const row = (id: string, author: string): TakeFeedRow =>
    ({
      id,
      title: id,
      stance: "bullish",
      status: "open",
      created_at: iso(NOW),
      horizon_at: iso(NOW + DAY),
      has_forecast: true,
      symbol: "JUP",
      token_name: "Jupiter",
      network: "solana-mainnet-beta",
      address: "addr",
      asset_class: "crypto",
      author_name: author,
      author_wallet: null,
      author_type: "human",
      author_id: author,
      agent_name: null,
      baseline_snapshot_id: null,
    }) as TakeFeedRow;

  const rows = [
    ...Array.from({ length: 12 }, (_, i) => row(`a_${i}`, "a")),
    ...Array.from({ length: 12 }, (_, i) => row(`b_${i}`, "b")),
  ];
  const composed = composeDiversePage(rows, TAKE_FEED_PAGE_SIZE);
  assert.equal(composed.shown.length, TAKE_FEED_PAGE_SIZE);
  // Six of twenty each is twelve rows in a page of twenty; the rest of the page
  // comes from both authors, and the page reports that the fraction gave way.
  assert.equal(composed.shareRelaxed, true);
  assert.equal(composed.runRelaxed, false);
  assert.ok(longestRun(composed.shown.map((r) => String(r.author_id))) <= FEED_DIVERSITY.maxRun);
});

test("the rule is two in a row and six of twenty, and both are enforced", () => {
  const row = (id: string, author: string): TakeFeedRow =>
    ({
      id,
      title: id,
      stance: "bullish",
      status: "open",
      created_at: iso(NOW),
      horizon_at: iso(NOW + DAY),
      has_forecast: true,
      symbol: "JUP",
      token_name: "Jupiter",
      network: "solana-mainnet-beta",
      address: "addr",
      asset_class: "crypto",
      author_name: author,
      author_wallet: null,
      author_type: "human",
      author_id: author,
      agent_name: null,
      baseline_snapshot_id: null,
    }) as TakeFeedRow;

  // One author with thirty claims and three others with five each.
  const rows = [
    ...Array.from({ length: 30 }, (_, i) => row(`burst_${i}`, "loud")),
    ...Array.from({ length: 5 }, (_, i) => row(`a_${i}`, "a")),
    ...Array.from({ length: 5 }, (_, i) => row(`b_${i}`, "b")),
    ...Array.from({ length: 5 }, (_, i) => row(`c_${i}`, "c")),
  ];

  const composed = composeDiversePage(rows, TAKE_FEED_PAGE_SIZE);
  assert.equal(composed.shown.length, TAKE_FEED_PAGE_SIZE);
  assert.equal(composed.shown.filter((r) => r.author_id === "loud").length, feedShareCap());
  assert.equal(composed.shareRelaxed, false);

  // Held rows are the burst claims the page did not show, in record order, and
  // every held row is above the last row the page showed.
  assert.ok(composed.held.every((r) => r.author_id === "loud"));
  assert.equal(composed.held[0].id, "burst_6");

  // Nothing is invented and nothing is dropped: shown plus held plus the rows
  // left below the last shown row is every candidate.
  assert.equal(composed.shown.length + composed.held.length + composed.below, rows.length);

  // An unbalanced record can still leave a longer run at the very bottom of the
  // page. When it does, the composition says so rather than hiding it.
  const keys = composed.shown.map((r) => String(r.author_id));
  if (longestRun(keys) > FEED_DIVERSITY.maxRun) assert.equal(composed.runRelaxed, true);
  else assert.equal(composed.runRelaxed, false);
});
