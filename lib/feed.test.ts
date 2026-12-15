import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pool, type QueryResultRow } from "pg";
import { DataType, newDb } from "pg-mem";
import {
  buildTokenFeed,
  decodeFeedCursor,
  DEFAULT_FEED_LIMIT,
  encodeFeedCursor,
  FEED_ITEM_KINDS,
  FEED_STREAM_ACTIVE_SQL,
  FEED_STREAM_LATEST_SQL,
  MAX_FEED_LIMIT,
  MARKET_ROWS_PER_PAGE_MAX,
  parseFeedQueryParams,
  type DecodeCursorResult,
  type FeedDeps,
  type FeedItem,
  type FeedQueryable,
} from "./feed";
import type { MarketView } from "./market";
import { testDatabase } from "./test-database";
import type { Token } from "./types";

/**
 * Token feed payload tests (PRODUCT §8 layer 2, §10 #1; ARCHITECTURE §4, §5; D-017; #14).
 *
 * Every database test runs the real `lib/schema.sql` and the exact SQL queries
 * from `lib/feed.ts` inside an in-process PostgreSQL instance (pg-mem) so
 * keyset pagination, multi-kind hydration, provenance preservation, and
 * endorsement exclusion is verified against the real storage path.
 */

const SCHEMA_SQL = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const REPO_SRC = fs.readFileSync(path.join(process.cwd(), "lib", "repo.ts"), "utf8");

const TOKEN_1: Token = {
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

const TOKEN_2: Token = {
  id: "tok_jup",
  network: "solana-mainnet-beta",
  address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  symbol: "JUP",
  name: "Jupiter",
  coingecko_id: "jupiter-exchange-solana",
  decimals: 6,
  metadata_source: "coingecko",
  is_demo: false,
};

const FIXED_NOW = Date.parse("2026-12-12T16:00:00.000Z");

const STUB_MARKET: MarketView = {
  payload: {
    id: "solana",
    symbol: "sol",
    name: "Solana",
    current_price: 142.08,
    market_cap: 70_000_000_000,
    market_cap_rank: 5,
    fully_diluted_valuation: 80_000_000_000,
    total_volume: 3_200_000_000,
    high_24h: 145.0,
    low_24h: 138.0,
    price_change_percentage_24h: 2.4,
    price_change_percentage_7d_in_currency: 6.1,
    circulating_supply: 490_000_000,
    total_supply: 580_000_000,
    max_supply: null,
    ath: 293.31,
    ath_change_percentage: -51.5,
    last_updated: "2026-12-12T15:58:00.000Z",
  },
  retrievedAt: "2026-12-12T15:59:00.000Z",
  freshness: "cached",
  error: null,
};

async function createFeedDb(): Promise<{ db: FeedQueryable; deps: Partial<FeedDeps> }> {
  const mem = newDb();
  // Register the two standard PostgreSQL UTC formatting functions used by the
  // stream queries so pg-mem executes the exact production SQL text. `to_char`
  // honours the two formats lib/feed.ts uses — the day key `YYYY-MM-DD` and the
  // microsecond cursor stamp — because a stub that ignored the format would make
  // the harness assert a different stream id from production (#70).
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
    implementation: (d: Date, format: string) =>
      format === "YYYY-MM-DD" ? new Date(d).toISOString().slice(0, 10) : new Date(d).toISOString(),
  });
  mem.public.none(SCHEMA_SQL);

  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const client = (await pool.connect()) as unknown as FeedQueryable;

  for (const tok of [TOKEN_1, TOKEN_2]) {
    await client.query(
      `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        tok.id,
        tok.network,
        tok.address,
        tok.symbol,
        tok.name,
        tok.coingecko_id,
        tok.decimals,
        tok.metadata_source,
        tok.is_demo,
      ],
    );
  }

  await client.query("INSERT INTO accounts (id, display_name) VALUES ('acc_ada', 'Ada')");
  await client.query("INSERT INTO accounts (id, display_name) VALUES ('acc_bo', NULL)");
  await client.query("INSERT INTO accounts (id, display_name) VALUES ('acc_op', 'Operator')");
  // Give Ada two verified wallets (mainnet + devnet) to confirm hydration never
  // duplicates a Take or Challenge row for multi-wallet accounts.
  await client.query(
    `INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at)
     VALUES ('wid_ada_1','acc_ada','solana-mainnet-beta','7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU','2026-12-01T00:00:00.000Z'),
            ('wid_ada_2','acc_ada','solana-devnet','9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM','2026-12-02T00:00:00.000Z'),
            ('wid_bo_1','acc_bo','solana-mainnet-beta','3xJjKzCkFbLmMkUzLhNcz4eZQ2RZk1oRnY5aQf6zXy7b','2026-12-01T00:00:00.000Z'),
            ('wid_op_1','acc_op','solana-mainnet-beta','5xOpWalletAddress1111111111111111111111111111','2026-12-01T00:00:00.000Z')`,
  );
  await client.query(
    `INSERT INTO agents (id, name, operator_account_id, description, model_label, is_demo)
     VALUES ('agt_1', 'Commons Analyst', 'acc_op', 'Bounded analyst', 'stub', false)`,
  );

  const deps: Partial<FeedDeps> = {
    db: client,
    getToken: async (network, address) =>
      [TOKEN_1, TOKEN_2].find((t) => t.network === network && t.address === address),
    marketForToken: async () => STUB_MARKET,
    now: () => FIXED_NOW,
  };

  return { db: client, deps };
}

async function insertSnapshotRow(
  db: FeedQueryable,
  args: {
    id: string;
    tokenId?: string;
    price?: number;
    retrievedAt: string;
    observedAt?: string | null;
    /** `demo-fixture` marks a generated row; the default is a provider read. */
    provider?: string;
    endpoint?: string;
  },
) {
  await db.query(
    `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint)
     VALUES ($1,$2,$6,$3::jsonb,$4,$5,$7)`,
    [
      args.id,
      args.tokenId ?? TOKEN_1.id,
      JSON.stringify({
        current_price: args.price ?? 142.08,
        price_change_percentage_24h: 2.4,
        total_volume: 3_200_000_000,
        market_cap: 70_000_000_000,
      }),
      args.observedAt ?? args.retrievedAt,
      args.retrievedAt,
      args.provider ?? "CoinGecko",
      args.endpoint ?? "/coins/markets?ids=solana",
    ],
  );
}

async function insertEventRow(
  db: FeedQueryable,
  args: {
    id: string;
    tokenId?: string;
    title?: string;
    occurredAt?: string | null;
    publishedAt?: string | null;
    retrievedAt: string;
    isDemo?: boolean;
  },
) {
  await db.query(
    `INSERT INTO token_events
       (id, token_id, event_type, title, summary, source_provider, source_ref, source_url,
        occurred_at, published_at, retrieved_at, is_demo)
     VALUES ($1,$2,'security',$3,'Verified at slot 123','Solana RPC',$4,'https://explorer.solana.com/address/So11',$5,$6,$7,$8)`,
    [
      args.id,
      args.tokenId ?? TOKEN_1.id,
      args.title ?? `Event ${args.id}`,
      `rpc:${args.id}`,
      args.occurredAt ?? null,
      args.publishedAt ?? null,
      args.retrievedAt,
      args.isDemo ?? false,
    ],
  );
}

async function insertTakeRow(
  db: FeedQueryable,
  args: {
    id: string;
    tokenId?: string;
    authorType?: "human" | "agent";
    authorId?: string;
    title?: string;
    stance?: "bullish" | "bearish" | "neutral";
    parentTakeId?: string | null;
    baselineSnapshotId?: string | null;
    createdAt: string;
    isDemo?: boolean;
  },
) {
  await db.query(
    `INSERT INTO takes
       (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
        horizon_at, invalidation_conditions_json, baseline_snapshot_id, status, parent_take_id, is_demo, created_at)
     VALUES ($1,$2,$3,$4,$5,'Thesis body text',$6,'timestamp','2027-01-01T00:00:00.000Z','2027-01-01T00:00:00.000Z',
             '["Daily close below range low"]'::jsonb,$7,'open',$8,$9,$10)`,
    [
      args.id,
      args.tokenId ?? TOKEN_1.id,
      args.authorType ?? "human",
      args.authorId ?? "acc_ada",
      args.title ?? `Take ${args.id}`,
      args.stance ?? "bullish",
      args.baselineSnapshotId ?? null,
      args.parentTakeId ?? null,
      args.isDemo ?? false,
      args.createdAt,
    ],
  );
}

async function insertChallengeRow(
  db: FeedQueryable,
  args: {
    id: string;
    takeId: string;
    authorType?: "human" | "agent";
    authorId?: string;
    body?: string;
    createdAt: string;
    isDemo?: boolean;
  },
) {
  await db.query(
    `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, is_demo, created_at)
     VALUES ($1,$2,$3,$4,$5,'[]'::jsonb,$6,$7)`,
    [
      args.id,
      args.takeId,
      args.authorType ?? "human",
      args.authorId ?? "acc_bo",
      args.body ?? `Challenge ${args.id}`,
      args.isDemo ?? false,
      args.createdAt,
    ],
  );
}

/* ------------------------------------------- five kinds & provenance fields */

test("a page of the feed carries all five kinds with lineage and provenance intact", async () => {
  const { db, deps } = await createFeedDb();

  await insertSnapshotRow(db, {
    id: "snap_01",
    price: 142.08,
    retrievedAt: "2026-12-12T15:50:00.000Z",
    observedAt: "2026-12-12T15:49:00.000Z",
  });
  await insertEventRow(db, {
    id: "evt_01",
    title: "Mint authority revoked",
    occurredAt: "2026-12-12T15:40:00.000Z",
    retrievedAt: "2026-12-12T15:41:00.000Z",
  });
  await insertTakeRow(db, {
    id: "take_root_01",
    authorId: "acc_ada",
    title: "SOL holds range low",
    baselineSnapshotId: "snap_01",
    createdAt: "2026-12-12T15:10:00.000Z",
  });
  await insertTakeRow(db, {
    id: "take_fork_01",
    authorId: "acc_bo",
    title: "Fork: longer horizon on range low",
    parentTakeId: "take_root_01",
    baselineSnapshotId: "snap_01",
    createdAt: "2026-12-12T15:20:00.000Z",
  });
  await insertChallengeRow(db, {
    id: "chal_human_01",
    takeId: "take_root_01",
    authorType: "human",
    authorId: "acc_bo",
    body: "Spot volume alone does not establish seller exhaustion.",
    createdAt: "2026-12-12T15:30:00.000Z",
  });
  await insertChallengeRow(db, {
    id: "chal_agent_01",
    takeId: "take_fork_01",
    authorType: "agent",
    authorId: "agt_1",
    body: "Horizon extends past the observed snapshot window.",
    createdAt: "2026-12-12T15:35:00.000Z",
  });
  // Unrelated token rows must never leak into SOL's feed or counts.
  await insertTakeRow(db, {
    id: "take_other_tok",
    tokenId: TOKEN_2.id,
    createdAt: "2026-12-12T15:59:00.000Z",
  });

  const feed = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", { limit: 25 }, deps);
  assert.ok(feed);

  // All 5 kinds appear on the page, ordered newest-first, with zero duplicate rows.
  // The single 2026-12-12 snapshot is one day entry, and it sits where its
  // observation does (#70).
    assert.equal(feed.timeline.length, 6);
  const kinds = new Set(feed.timeline.map((i) => i.kind));
  assert.deepEqual(
    kinds,
    new Set(["token_event", "market_update", "take", "fork", "challenge"]),
  );
  assert.deepEqual(
    feed.timeline.map((i) => i.id),
    ["market-day:2026-12-12", "evt_01", "chal_agent_01", "chal_human_01", "take_fork_01", "take_root_01"],
  );

  // Market update provenance preserved.
  const marketItem = feed.timeline.find((i) => i.kind === "market_update");
  assert.ok(marketItem && marketItem.kind === "market_update");
  assert.equal(marketItem.provenance.kind, "sourced");
  assert.equal(marketItem.provenance.provider, "CoinGecko");
  assert.equal(marketItem.provenance.sourceEndpoint, "/coins/markets?ids=solana");
  assert.equal(marketItem.provenance.observedAt, "2026-12-12T15:49:00.000Z");
  assert.equal(marketItem.provenance.retrievedAt, "2026-12-12T15:50:00.000Z");
  assert.equal(marketItem.update.priceUsd, 142.08);
  assert.equal(marketItem.update.stale, false);
  assert.equal(marketItem.provenance.sourceRef, "market-day:2026-12-12");

  // The entry states the window it summarises, and refuses to invent a move
  // from this single observation with no previous day behind it.
  assert.equal(marketItem.day.day, "2026-12-12");
  assert.equal(marketItem.day.windowStart, "2026-12-12T00:00:00.000Z");
  assert.equal(marketItem.day.windowEnd, "2026-12-13T00:00:00.000Z");
  assert.equal(marketItem.day.observations, 1);
  assert.equal(marketItem.day.first.snapshotId, "snap_01");
  assert.equal(marketItem.day.last.snapshotId, "snap_01");
  assert.equal(marketItem.day.prior, null);
  assert.equal(marketItem.day.intervalSeconds, null);
  assert.equal(marketItem.day.changePct, null);

  // Token event provenance preserved.
  const eventItem = feed.timeline.find((i) => i.kind === "token_event");
  assert.ok(eventItem && eventItem.kind === "token_event");
  assert.equal(eventItem.provenance.kind, "sourced");
  assert.equal(eventItem.provenance.provider, "Solana RPC");
  assert.equal(eventItem.provenance.sourceRef, "rpc:evt_01");
  assert.equal(eventItem.provenance.sourceUrl, "https://explorer.solana.com/address/So11");
  assert.equal(eventItem.event.occurred_at, "2026-12-12T15:40:00.000Z");
  assert.equal(eventItem.event.retrieved_at, "2026-12-12T15:41:00.000Z");

  // Fork carries parent_take_id and parent lineage metadata directly in the stream.
  const forkItem = feed.timeline.find((i) => i.kind === "fork");
  assert.ok(forkItem && forkItem.kind === "fork");
  assert.equal(forkItem.parent_take_id, "take_root_01");
  assert.equal(forkItem.fork.parent_take_id, "take_root_01");
  assert.equal(forkItem.fork.parent_take_title, "SOL holds range low");
  assert.equal(forkItem.fork.parent_take_author_name, "Ada");
  assert.equal(forkItem.fork.author_name, "3xJj…Xy7b");
  assert.equal(forkItem.provenance.kind, "attributed");

  // Human challenge carries take_id, author, and is attributed — never "verified".
  const humanChallenge = feed.timeline.find(
    (i) => i.kind === "challenge" && i.id === "chal_human_01",
  );
  assert.ok(humanChallenge && humanChallenge.kind === "challenge");
  assert.equal(humanChallenge.take_id, "take_root_01");
  assert.equal(humanChallenge.challenge.take_id, "take_root_01");
  assert.equal(humanChallenge.challenge.take_title, "SOL holds range low");
  assert.equal(humanChallenge.challenge.author_type, "human");
  assert.equal(humanChallenge.challenge.author_id, "acc_bo");
  assert.equal(humanChallenge.challenge.author_name, "3xJj…Xy7b");
  assert.equal(humanChallenge.challenge.attribution, "attributed");
  assert.equal(humanChallenge.provenance.kind, "attributed");
  assert.doesNotMatch(JSON.stringify(humanChallenge), /"verified"/i);

  // Agent challenge carries agent name and disclosed operator.
  const agentChallenge = feed.timeline.find(
    (i) => i.kind === "challenge" && i.id === "chal_agent_01",
  );
  assert.ok(agentChallenge && agentChallenge.kind === "challenge");
  assert.equal(agentChallenge.take_id, "take_fork_01");
  assert.equal(agentChallenge.challenge.author_type, "agent");
  assert.equal(agentChallenge.challenge.agent_name, "Commons Analyst");
  assert.equal(agentChallenge.challenge.agent_operator_name, "Operator");
  assert.equal(agentChallenge.provenance.kind, "attributed");

  // Counts cover the whole token (excluding TOKEN_2).
  assert.deepEqual(feed.counts, {
    rootTakes: 1,
    forks: 1,
    challenges: 2,
    events: 1,
    marketUpdates: 1,
    marketDays: 1,
    endorsements: 0,
  });
  assert.equal(feed.page.hasMore, false);
  assert.equal(feed.page.nextCursor, null);
});

/* ------------------------------------------- 200-item keyset pagination */

async function seed200MixedItems(db: FeedQueryable): Promise<string[]> {
  // Base root Takes (40) + forks (40) + challenges (40) + events (40) + snapshots (40) = 200 items.
  // Deliberately create timestamp ties every 10th index so the `(at, id)` tie-breaker
  // is exercised across page boundaries.
  const baseMs = Date.parse("2026-12-01T00:00:00.000Z");
  const ids: string[] = [];

  for (let i = 0; i < 40; i += 1) {
    const step = i * 5;
    const ts = (offset: number) => {
      // Every 2nd group shares an exact timestamp between two consecutive items.
      const bucket = i % 2 === 0 && offset === 4 ? step + 3 : step + offset;
      return new Date(baseMs + bucket * 60_000).toISOString();
    };

    const takeId = `take_${String(i).padStart(3, "0")}`;
    const forkId = `fork_${String(i).padStart(3, "0")}`;
    const chalId = `chal_${String(i).padStart(3, "0")}`;
    const evtId = `evt_${String(i).padStart(3, "0")}`;
    const snapId = `snap_${String(i).padStart(3, "0")}`;

    await insertTakeRow(db, { id: takeId, createdAt: ts(0) });
    await insertTakeRow(db, { id: forkId, parentTakeId: takeId, createdAt: ts(1) });
    await insertChallengeRow(db, { id: chalId, takeId, createdAt: ts(2) });
    await insertEventRow(db, { id: evtId, occurredAt: ts(3), retrievedAt: ts(3) });
    await insertSnapshotRow(db, { id: snapId, retrievedAt: ts(4) });

    ids.push(takeId, forkId, chalId, evtId, snapId);
  }
  return ids;
}

/**
 * `seed200MixedItems` writes its 40 snapshots inside one UTC day, so the stream
 * carries one `market-day` entry for them instead of 40 rows (#70). Every other
 * seeded row keeps its own entry.
 */
const SEEDED_MARKET_DAY_ID = "market-day:2026-12-01";

function coalescedIds(ids: readonly string[]): string[] {
  return [...ids.filter((id) => !id.startsWith("snap_")), SEEDED_MARKET_DAY_ID];
}

test("paging a 200-item feed with items inserted mid-page yields every original item exactly once", async () => {
  const { db, deps } = await createFeedDb();
  const originalIds = await seed200MixedItems(db);
  assert.equal(originalIds.length, 200);

  const seen: string[] = [];
  let cursorStr: string | null = null;
  let pages = 0;

  while (true) {
    const currentCursor: string | null = cursorStr;
    const decoded: DecodeCursorResult | null = currentCursor
      ? decodeFeedCursor(currentCursor, "latest")
      : null;
    if (decoded) assert.equal(decoded.ok, true);

    const feed = await buildTokenFeed(
      TOKEN_1.network,
      TOKEN_1.address,
      "latest",
      {
        limit: 25,
        cursor: decoded && decoded.ok ? decoded.cursor : null,
        rawCursor: currentCursor,
      },
      deps,
    );
    assert.ok(feed);
    pages += 1;
    for (const item of feed.timeline) seen.push(item.id);

    // Mid-page insertions after page 1 and page 4 at the top of the stream
    // (where offset pagination would duplicate boundary items).
    if (pages === 1) {
      await insertTakeRow(db, {
        id: "take_inserted_after_p1",
        createdAt: "2026-12-12T15:55:00.000Z",
      });
      await insertChallengeRow(db, {
        id: "chal_inserted_after_p1",
        takeId: "take_inserted_after_p1",
        createdAt: "2026-12-12T15:56:00.000Z",
      });
    }
    if (pages === 4) {
      await insertEventRow(db, {
        id: "evt_inserted_after_p4",
        occurredAt: "2026-12-12T15:57:00.000Z",
        retrievedAt: "2026-12-12T15:57:00.000Z",
      });
    }

    if (!feed.page.hasMore) {
      assert.equal(feed.page.nextCursor, null);
      break;
    }
    assert.ok(feed.page.nextCursor);
    cursorStr = feed.page.nextCursor;
    assert.ok(pages < 20, "pagination must terminate");
  }

  const expected = coalescedIds(originalIds);
  assert.equal(pages, 7);
  assert.equal(
    seen.length,
    expected.length,
    "every seeded entry exactly once; the 40 same-day snapshots are one entry",
  );
  assert.equal(new Set(seen).size, expected.length, "every yielded id must be unique");
  assert.deepEqual([...seen].sort(), [...expected].sort());
});

test("paging a 200-item feed with an item inserted behind the cursor yields all 201 items once", async () => {
  const { db, deps } = await createFeedDb();
  const originalIds = await seed200MixedItems(db);

  const seen: string[] = [];
  let cursorStr: string | null = null;
  let pages = 0;
  const insertedId = "evt_inserted_in_tail";

  while (true) {
    const currentCursor: string | null = cursorStr;
    const decoded: DecodeCursorResult | null = currentCursor
      ? decodeFeedCursor(currentCursor, "latest")
      : null;
    const feed = await buildTokenFeed(
      TOKEN_1.network,
      TOKEN_1.address,
      "latest",
      {
        limit: 30,
        cursor: decoded && decoded.ok ? decoded.cursor : null,
        rawCursor: currentCursor,
      },
      deps,
    );
    assert.ok(feed);
    pages += 1;
    for (const item of feed.timeline) seen.push(item.id);

    // Insert a backdated event that falls strictly behind Page 1's cursor.
    if (pages === 1) {
      await insertEventRow(db, {
        id: insertedId,
        occurredAt: "2026-12-01T00:00:30.000Z",
        retrievedAt: "2026-12-01T00:00:30.000Z",
      });
    }

    if (!feed.page.hasMore) break;
    cursorStr = feed.page.nextCursor;
  }

  const expected = coalescedIds(originalIds);
  assert.equal(seen.length, expected.length + 1);
  assert.equal(new Set(seen).size, expected.length + 1);
  assert.deepEqual([...seen].sort(), [...expected, insertedId].sort());
});

test("exact timestamp ties across a page boundary split deterministically on id", async () => {
  const { db, deps } = await createFeedDb();
  const sameTime = "2026-12-12T15:00:00.000Z";

  await insertTakeRow(db, { id: "take_a", createdAt: sameTime });
  await insertTakeRow(db, { id: "take_b", createdAt: sameTime });
  await insertTakeRow(db, { id: "fork_a", parentTakeId: "take_a", createdAt: sameTime });
  await insertChallengeRow(db, { id: "chal_a", takeId: "take_a", createdAt: sameTime });
  await insertEventRow(db, { id: "evt_a", occurredAt: sameTime, retrievedAt: sameTime });
  await insertSnapshotRow(db, { id: "snap_a", retrievedAt: sameTime });
  await insertSnapshotRow(db, { id: "snap_b", retrievedAt: sameTime });

  const collected: string[] = [];
  let cursorStr: string | null = null;
  const pageSizes: number[] = [];

  while (true) {
    const currentCursor: string | null = cursorStr;
    const decoded: DecodeCursorResult | null = currentCursor
      ? decodeFeedCursor(currentCursor, "latest")
      : null;
    const feed = await buildTokenFeed(
      TOKEN_1.network,
      TOKEN_1.address,
      "latest",
      {
        limit: 3,
        cursor: decoded && decoded.ok ? decoded.cursor : null,
        rawCursor: currentCursor,
      },
      deps,
    );
    assert.ok(feed);
    pageSizes.push(feed.timeline.length);
    for (const item of feed.timeline) collected.push(item.id);
    if (!feed.page.hasMore) break;
    cursorStr = feed.page.nextCursor;
  }

  assert.deepEqual(pageSizes, [3, 3]);
  assert.deepEqual(collected, [
    "take_b",
    "take_a",
    "market-day:2026-12-12",
    "fork_a",
    "evt_a",
    "chal_a",
  ]);
});

test("paging a 200-item feed under sort=active with mid-page insert yields every original item once", async () => {
  const { db, deps } = await createFeedDb();
  const originalIds = await seed200MixedItems(db);

  const seen: string[] = [];
  let cursorStr: string | null = null;
  let pages = 0;

  while (true) {
    const currentCursor: string | null = cursorStr;
    const decoded: DecodeCursorResult | null = currentCursor
      ? decodeFeedCursor(currentCursor, "active")
      : null;
    const feed = await buildTokenFeed(
      TOKEN_1.network,
      TOKEN_1.address,
      "active",
      {
        limit: 25,
        cursor: decoded && decoded.ok ? decoded.cursor : null,
        rawCursor: currentCursor,
      },
      deps,
    );
    assert.ok(feed);
    pages += 1;
    for (const item of feed.timeline) seen.push(item.id);

    if (pages === 2) {
      await insertTakeRow(db, {
        id: "take_active_mid_insert",
        createdAt: "2026-12-12T15:58:00.000Z",
      });
    }

    if (!feed.page.hasMore) break;
    cursorStr = feed.page.nextCursor;
    assert.ok(pages < 20);
  }

  const expected = coalescedIds(originalIds);
  assert.equal(seen.length, expected.length);
  assert.equal(new Set(seen).size, expected.length);
  assert.deepEqual([...seen].sort(), [...expected].sort());
});

test("an empty token feed returns empty collections and hasMore=false", async () => {
  const { deps } = await createFeedDb();
  const feed = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", {}, deps);
  assert.ok(feed);
  assert.deepEqual(feed.timeline, []);
  assert.deepEqual(feed.takes, []);
  assert.deepEqual(feed.forks, []);
  assert.deepEqual(feed.challenges, []);
  assert.deepEqual(feed.events, []);
  assert.deepEqual(feed.marketUpdates, []);
  assert.deepEqual(feed.page, {
    limit: DEFAULT_FEED_LIMIT,
    cursor: null,
    nextCursor: null,
    hasMore: false,
    marketRowsOmitted: 0,
  });
  assert.deepEqual(feed.counts, {
    rootTakes: 0,
    forks: 0,
    challenges: 0,
    events: 0,
    marketUpdates: 0,
    marketDays: 0,
    endorsements: 0,
  });
});

/* --------------------------- sort=active & no endorsement in ordering */

test("endorsements never affect sort=active or sort=latest ordering", async () => {
  const { db, deps } = await createFeedDb();

  await insertTakeRow(db, { id: "take_older", authorId: "acc_ada", createdAt: "2026-12-12T10:00:00.000Z" });
  await insertTakeRow(db, { id: "take_newer", authorId: "acc_bo", createdAt: "2026-12-12T11:00:00.000Z" });

  // Pile endorsements onto take_older at much newer timestamps.
  await db.query(
    `INSERT INTO take_endorsements (take_id, account_id, created_at)
     VALUES ('take_older', 'acc_bo', '2026-12-12T14:00:00.000Z'),
            ('take_older', 'acc_op', '2026-12-12T14:05:00.000Z')`,
  );
  const activeBefore = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "active", {}, deps);
  const latestBefore = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", {}, deps);
  assert.ok(activeBefore && latestBefore);

  assert.deepEqual(
    activeBefore.timeline.map((i) => i.id),
    ["take_newer", "take_older"],
    "endorsements must not bump an older Take in sort=active",
  );
  assert.deepEqual(
    latestBefore.timeline.map((i) => i.id),
    ["take_newer", "take_older"],
  );

  // Display metadata still reports the endorsements honestly.
  assert.equal(activeBefore.counts.endorsements, 2);
  const olderItem = activeBefore.timeline.find((i) => i.id === "take_older");
  assert.ok(olderItem && olderItem.kind === "take");
  assert.equal(olderItem.take.endorsement_count, 2);
  assert.equal(olderItem.take.last_activity_at, "2026-12-12T10:00:00.000Z");

  // Real activity — a challenge on take_older — DOES bump take_older in sort=active,
  // while sort=latest keeps take_older at its publication time.
  await insertChallengeRow(db, {
    id: "chal_bump",
    takeId: "take_older",
    createdAt: "2026-12-12T12:00:00.000Z",
  });

  const activeAfterChallenge = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "active", {}, deps);
  const latestAfterChallenge = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", {}, deps);
  assert.ok(activeAfterChallenge && latestAfterChallenge);

  assert.deepEqual(
    activeAfterChallenge.timeline.map((i) => i.id),
    ["take_older", "chal_bump", "take_newer"],
  );
  assert.deepEqual(
    latestAfterChallenge.timeline.map((i) => i.id),
    ["chal_bump", "take_newer", "take_older"],
  );

  // Real activity — a fork of take_newer — bumps take_newer above take_older in sort=active.
  await insertTakeRow(db, {
    id: "fork_bump",
    parentTakeId: "take_newer",
    createdAt: "2026-12-12T13:00:00.000Z",
  });

  const activeAfterFork = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "active", {}, deps);
  assert.ok(activeAfterFork);
  assert.deepEqual(
    activeAfterFork.timeline.map((i) => i.id),
    ["take_newer", "fork_bump", "take_older", "chal_bump"],
  );

  // Real activity — a new sourced event — lands at the top of sort=active.
  await insertEventRow(db, {
    id: "evt_new",
    occurredAt: "2026-12-12T15:00:00.000Z",
    retrievedAt: "2026-12-12T15:00:00.000Z",
  });
  const activeAfterEvent = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "active", {}, deps);
  assert.ok(activeAfterEvent);
  assert.equal(activeAfterEvent.timeline[0]?.id, "evt_new");
});

test("no ordering SQL path references an endorsement table or column", () => {
  assert.doesNotMatch(FEED_STREAM_LATEST_SQL, /endorsement/i);
  assert.doesNotMatch(FEED_STREAM_ACTIVE_SQL, /endorsement/i);

  // Guard TAKE_META_SELECT.last_activity_at in lib/repo.ts too.
  const match = REPO_SRC.match(/GREATEST\([\s\S]*?AS last_activity_at/);
  assert.ok(match, "expected last_activity_at expression in lib/repo.ts");
  assert.doesNotMatch(match[0], /endorsement/i);
});

/* ------------------------------------------- cursor & query validation */

test("opaque cursor round-trips and refuses malformed or mismatched-sort tokens", () => {
  const encoded = encodeFeedCursor({
    sort: "latest",
    at: "2026-12-12T15:00:00.123456Z",
    id: "take_abc",
  });
  assert.equal(encoded.includes("take_abc"), false, "cursor is opaque");

  const ok = decodeFeedCursor(encoded, "latest");
  assert.deepEqual(ok, {
    ok: true,
    cursor: {
      v: 1,
      sort: "latest",
      at: "2026-12-12T15:00:00.123456Z",
      id: "take_abc",
    },
  });

  const wrongSort = decodeFeedCursor(encoded, "active");
  assert.equal(wrongSort.ok, false);

  for (const bad of ["", "   ", "not!valid!base64", Buffer.from("{}").toString("base64url")]) {
    assert.equal(decodeFeedCursor(bad).ok, false);
  }
});

test("parseFeedQueryParams validates sort, limit, and cursor strictly", () => {
  const defaults = parseFeedQueryParams(new URLSearchParams());
  assert.deepEqual(defaults, {
    ok: true,
    sort: "latest",
    limit: DEFAULT_FEED_LIMIT,
    cursor: null,
    rawCursor: null,
  });

  const maxOk = parseFeedQueryParams(new URLSearchParams(`sort=active&limit=${MAX_FEED_LIMIT}`));
  assert.equal(maxOk.ok, true);
  if (maxOk.ok) {
    assert.equal(maxOk.sort, "active");
    assert.equal(maxOk.limit, MAX_FEED_LIMIT);
  }

  for (const qs of [
    "sort=popular",
    "limit=0",
    "limit=-1",
    `limit=${MAX_FEED_LIMIT + 1}`,
    "limit=12.5",
    "limit=abc",
    "cursor=garbage",
  ]) {
    const res = parseFeedQueryParams(new URLSearchParams(qs));
    assert.equal(res.ok, false, `expected '${qs}' to be rejected`);
  }

  const latestCursor = encodeFeedCursor({
    sort: "latest",
    at: "2026-12-12T15:00:00.000Z",
    id: "take_1",
  });
  assert.equal(
    parseFeedQueryParams(new URLSearchParams(`sort=active&cursor=${latestCursor}`)).ok,
    false,
    "a latest cursor must be refused for sort=active",
  );
  assert.equal(
    parseFeedQueryParams(new URLSearchParams(`sort=latest&cursor=${latestCursor}`)).ok,
    true,
  );
});

/* ------------------------------------------------------------ kind filter */

test("parseFeedQueryParams accepts kind repeated and comma-separated, and names the valid set on a typo", () => {
  const kindsOf = (qs: string) => {
    const res = parseFeedQueryParams(new URLSearchParams(qs));
    assert.equal(res.ok, true, `expected '${qs}' to be accepted`);
    return res.ok ? res.kinds : null;
  };

  assert.deepEqual(kindsOf("kind=take"), ["take"]);
  assert.deepEqual(kindsOf("kind=take&kind=fork"), ["take", "fork"]);
  assert.deepEqual(kindsOf("kind=take,fork"), ["take", "fork"]);
  assert.deepEqual(kindsOf("kind=take,fork&kind=take"), ["take", "fork"], "duplicates collapse");
  assert.deepEqual(kindsOf("kind=take%2Cfork&kind=challenge"), ["take", "fork", "challenge"]);
  assert.deepEqual(kindsOf("kind=take,fork, "), ["take", "fork"], "trailing blank entries are ignored");

  // Absent and blank both mean "no filter", so the field is not set at all and
  // a caller that always sends the parameter behaves like one that never does.
  assert.equal(kindsOf(""), undefined);
  assert.equal(kindsOf("kind="), undefined);
  assert.equal(kindsOf("kind=%20"), undefined);

  const bad = parseFeedQueryParams(new URLSearchParams("kind=banana"));
  assert.equal(bad.ok, false);
  if (!bad.ok) {
    assert.match(bad.error, /unknown kind "banana"/);
    for (const kind of FEED_ITEM_KINDS) {
      assert.ok(bad.error.includes(kind), `the error must name the valid kind '${kind}'`);
    }
  }

  const badInCommaList = parseFeedQueryParams(new URLSearchParams("kind=take,banana"));
  assert.equal(badInCommaList.ok, false, "one unknown entry rejects the whole parameter");
});

async function seedKindFilterFeed(db: FeedQueryable) {
  // 30 events sit at the top of the timeline; the three Takes, two forks and two
  // challenges are all older. A filter applied after the page was cut would
  // therefore return nothing for `kind=take` at `limit=3`.
  for (let i = 0; i < 30; i += 1) {
    const at = new Date(Date.parse("2026-12-12T15:30:00.000Z") + i * 60_000).toISOString();
    await insertEventRow(db, { id: `evt_k${String(i).padStart(2, "0")}`, occurredAt: at, retrievedAt: at });
  }
  for (let i = 0; i < 3; i += 1) {
    const at = new Date(Date.parse("2026-12-12T14:00:00.000Z") + i * 60_000).toISOString();
    await insertTakeRow(db, { id: `take_k${i}`, title: `Root take ${i}`, createdAt: at });
  }
  for (let i = 0; i < 2; i += 1) {
    const at = new Date(Date.parse("2026-12-12T13:00:00.000Z") + i * 60_000).toISOString();
    await insertTakeRow(db, { id: `fork_k${i}`, parentTakeId: "take_k0", createdAt: at });
  }
  for (let i = 0; i < 2; i += 1) {
    const at = new Date(Date.parse("2026-12-12T12:00:00.000Z") + i * 60_000).toISOString();
    await insertChallengeRow(db, { id: `chal_k${i}`, takeId: "take_k0", createdAt: at });
  }
}

test("kind narrows the timeline inside the query, before the page is cut", async () => {
  const { db, deps } = await createFeedDb();
  await seedKindFilterFeed(db);

  const takes = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", { limit: 3, kinds: ["take"] }, deps);
  assert.ok(takes);
  assert.deepEqual(takes.timeline.map((item) => item.kind), ["take", "take", "take"]);
  assert.deepEqual(takes.takes.map((t) => t.id), ["take_k2", "take_k1", "take_k0"]);

  const both = await buildTokenFeed(
    TOKEN_1.network,
    TOKEN_1.address,
    "latest",
    { limit: 10, kinds: ["take", "challenge"] },
    deps,
  );
  assert.ok(both);
  assert.deepEqual(
    both.timeline.map((item) => item.kind),
    ["take", "take", "take", "challenge", "challenge"],
  );
  assert.equal(both.events.length, 0);
  assert.equal(both.marketUpdates.length, 0);
  assert.equal(both.forks.length, 0);

  const forks = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "active", { kinds: ["fork"] }, deps);
  assert.ok(forks);
  assert.deepEqual(forks.timeline.map((item) => item.kind), ["fork", "fork"]);

  // The token-level counts are display metadata for the token, not for the
  // page, so a filtered page reports the same counts as an unfiltered one.
  const all = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", {}, deps);
  assert.ok(all);
  assert.deepEqual(takes.counts, all.counts);
});

test("both feed routes hand `kind` to the stream, so a narrowed page is never cut first (#59, #70)", () => {
  for (const file of [
    path.join("app", "api", "tokens", "[network]", "[address]", "feed", "route.ts"),
    path.join("app", "api", "v1", "tokens", "[network]", "[address]", "feed", "route.ts"),
  ]) {
    const src = fs.readFileSync(path.join(process.cwd(), file), "utf8");
    assert.match(
      src,
      /kinds:\s*parsed\.kinds/,
      `${file} must pass the parsed kinds through: a route that parses kind and then drops it answers a different question than it was asked`,
    );
  }
});

test("repeatable and comma-separated kind produce the same page", async () => {
  const { db, deps } = await createFeedDb();
  await seedKindFilterFeed(db);

  const build = async (qs: string) => {
    const parsed = parseFeedQueryParams(new URLSearchParams(qs));
    assert.equal(parsed.ok, true);
    if (!parsed.ok) throw new Error("unreachable");
    return buildTokenFeed(
      TOKEN_1.network,
      TOKEN_1.address,
      parsed.sort,
      { limit: parsed.limit, cursor: parsed.cursor, rawCursor: parsed.rawCursor, kinds: parsed.kinds },
      deps,
    );
  };

  const repeated = await build("kind=take&kind=fork");
  const comma = await build("kind=take,fork");
  assert.ok(repeated && comma);
  assert.deepEqual(repeated.timeline.map((i) => i.id), comma.timeline.map((i) => i.id));
  assert.equal(JSON.stringify(repeated), JSON.stringify(comma));
  assert.deepEqual(
    [...new Set(repeated.timeline.map((i) => i.kind))].sort(),
    ["fork", "take"],
  );
});

test("no kind is byte-identical to the pre-filter route, and paging a filtered stream stays filtered", async () => {
  const { db, deps } = await createFeedDb();
  await seedKindFilterFeed(db);

  const unfiltered = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", { limit: 5 }, deps);
  const emptyFilter = await buildTokenFeed(
    TOKEN_1.network,
    TOKEN_1.address,
    "latest",
    { limit: 5, kinds: [] },
    deps,
  );
  assert.ok(unfiltered && emptyFilter);
  assert.equal(JSON.stringify(emptyFilter), JSON.stringify(unfiltered));
  assert.deepEqual(
    unfiltered.timeline.map((i) => i.kind),
    ["token_event", "token_event", "token_event", "token_event", "token_event"],
  );

  let cursorStr: string | null = null;
  const seen: string[] = [];
  do {
    const decoded: DecodeCursorResult | null = cursorStr ? decodeFeedCursor(cursorStr, "latest") : null;
    if (decoded) assert.equal(decoded.ok, true);
    const page = await buildTokenFeed(
      TOKEN_1.network,
      TOKEN_1.address,
      "latest",
      {
        limit: 2,
        cursor: decoded && decoded.ok ? decoded.cursor : null,
        rawCursor: cursorStr,
        kinds: ["take"],
      },
      deps,
    );
    assert.ok(page);
    for (const item of page.timeline) {
      assert.equal(item.kind, "take");
      seen.push(item.id);
    }
    cursorStr = page.page.nextCursor;
  } while (cursorStr);

  assert.deepEqual(seen, ["take_k2", "take_k1", "take_k0"], "every Take once, no event leaks in");
});

/* --------------------------------------- day coalescing & page composition (#70) */

function marketEntries(items: readonly FeedItem[]): Extract<FeedItem, { kind: "market_update" }>[] {
  return items.filter(
    (item): item is Extract<FeedItem, { kind: "market_update" }> => item.kind === "market_update",
  );
}

/**
 * PostgreSQL harness for the two day-membership assertions pg-mem cannot make.
 *
 * pg-mem keeps an instant as a JS Date, so it cannot hold the microsecond-precision
 * row this reads for: the day a row falls in is decided by a day window, and the
 * defect it closes was a row that never matched its own millisecond-truncated stamp.
 * These tests run when a database is configured and skip with a printed reason
 * otherwise, like every other database-backed suite here.
 */
const TEST_DB = testDatabase("lib/feed.test.ts");

interface PostgresFeedHarness {
  deps: Partial<FeedDeps>;
  insertSnapshot(args: {
    id: string;
    price: number;
    /** Full-precision instant, microseconds included. */
    observedAt: string;
    retrievedAt: string;
  }): Promise<void>;
  close(): Promise<void>;
}

async function createPostgresFeedDb(): Promise<PostgresFeedHarness> {
  const own = await TEST_DB.schema();
  const pool = new Pool({ connectionString: own.url, max: 2 });
  await pool.query(SCHEMA_SQL);
  await pool.query(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      TOKEN_1.id,
      TOKEN_1.network,
      TOKEN_1.address,
      TOKEN_1.symbol,
      TOKEN_1.name,
      TOKEN_1.coingecko_id,
      TOKEN_1.decimals,
      TOKEN_1.metadata_source,
      TOKEN_1.is_demo,
    ],
  );

  const db: FeedQueryable = {
    async query<T extends QueryResultRow>(sql: string, params: unknown[] = []) {
      const res = await pool.query(sql, params);
      return { rows: res.rows as T[] };
    },
  };

  return {
    deps: {
      db,
      getToken: async (network, address) =>
        [TOKEN_1, TOKEN_2].find((t) => t.network === network && t.address === address),
      marketForToken: async () => STUB_MARKET,
      now: () => FIXED_NOW,
    },
    async insertSnapshot(args) {
      await pool.query(
        `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint)
         VALUES ($1,$2,$3,$4::jsonb,$5::timestamptz,$6::timestamptz,$7)`,
        [
          args.id,
          TOKEN_1.id,
          "CoinGecko",
          JSON.stringify({ current_price: args.price }),
          args.observedAt,
          args.retrievedAt,
          "/coins/markets",
        ],
      );
    },
    async close() {
      await pool.end();
      await own.drop();
    },
  };
}

test(
  "a day whose boundary observation carries microseconds keeps its entry, drawn at that observation",
  { skip: TEST_DB.skip },
  async () => {
    const h = await createPostgresFeedDb();
    try {
      await h.insertSnapshot({
        id: "snap_prev_close",
        price: 100,
        observedAt: "2026-12-11T12:00:00.000000Z",
        retrievedAt: "2026-12-11T12:00:01.000000Z",
      });
      await h.insertSnapshot({
        id: "snap_um_open",
        price: 104,
        observedAt: "2026-12-12T09:00:00.000000Z",
        retrievedAt: "2026-12-12T09:00:01.000000Z",
      });
      await h.insertSnapshot({
        id: "snap_um_close",
        price: 110,
        observedAt: "2026-12-12T15:00:00.123456Z",
        retrievedAt: "2026-12-12T15:00:02.654321Z",
      });

      const feed = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", {}, h.deps);
      assert.ok(feed);

      const market = marketEntries(feed.timeline);
      assert.deepEqual(
        market.map((entry) => entry.id),
        ["market-day:2026-12-12", "market-day:2026-12-11"],
        "the day exists: its boundary row is selected by the day window, not by stamp equality",
      );

      const day = market[0];
      assert.equal(day.day.observations, 2);
      assert.equal(day.day.first.snapshotId, "snap_um_open");
      assert.equal(day.day.last.snapshotId, "snap_um_close", "the microsecond row is the day's close");
      assert.equal(day.update.snapshotId, "snap_um_close", "`update` is the row the day draws");
      assert.equal(day.day.last.priceUsd, 110);
      assert.equal(
        day.at,
        "2026-12-12T15:00:00.123456Z",
        "the entry sits at that observation, at the precision the stream orders by",
      );
      assert.equal(day.day.prior?.snapshotId, "snap_prev_close");
      assert.equal(day.day.changePct, 10, "100 at the prior close to 110 at this one");
    } finally {
      await h.close();
    }
  },
);

test(
  "no observation is counted in two days, and a row at midnight starts the day it opens",
  { skip: TEST_DB.skip },
  async () => {
    const h = await createPostgresFeedDb();
    try {
      await h.insertSnapshot({
        id: "snap_11_close",
        price: 100,
        observedAt: "2026-12-11T23:59:59.999999Z",
        retrievedAt: "2026-12-11T23:59:59.999999Z",
      });
      await h.insertSnapshot({
        id: "snap_12_midnight",
        price: 101,
        observedAt: "2026-12-12T00:00:00.000000Z",
        retrievedAt: "2026-12-12T00:00:00.000000Z",
      });
      await h.insertSnapshot({
        id: "snap_12_close",
        price: 102,
        observedAt: "2026-12-12T23:59:59.999999Z",
        retrievedAt: "2026-12-12T23:59:59.999999Z",
      });
      await h.insertSnapshot({
        id: "snap_13_open",
        price: 103,
        observedAt: "2026-12-13T00:00:00.000001Z",
        retrievedAt: "2026-12-13T00:00:00.000001Z",
      });

      const feed = await buildTokenFeed(
        TOKEN_1.network,
        TOKEN_1.address,
        "latest",
        { limit: 25, kinds: ["market_update"] },
        h.deps,
      );
      assert.ok(feed);

      const market = marketEntries(feed.timeline);
      assert.deepEqual(
        market.map((entry) => entry.id),
        ["market-day:2026-12-13", "market-day:2026-12-12", "market-day:2026-12-11"],
      );

      const byDay = new Map(market.map((entry) => [entry.day.day, entry.day]));
      assert.equal(byDay.get("2026-12-11")?.observations, 1);
      assert.equal(
        byDay.get("2026-12-12")?.observations,
        2,
        "the midnight row belongs to the day it starts, counted once",
      );
      assert.equal(byDay.get("2026-12-13")?.observations, 1);
      assert.equal(
        market.reduce((total, entry) => total + entry.day.observations, 0),
        4,
        "four stored observations, four counted: a shared boundary row would make this five",
      );

      assert.equal(byDay.get("2026-12-11")?.last.snapshotId, "snap_11_close");
      assert.equal(byDay.get("2026-12-12")?.first.snapshotId, "snap_12_midnight");
      assert.equal(byDay.get("2026-12-12")?.last.snapshotId, "snap_12_close");
      assert.equal(byDay.get("2026-12-13")?.first.snapshotId, "snap_13_open");
      assert.equal(byDay.get("2026-12-13")?.prior?.snapshotId, "snap_12_close");
      assert.equal(feed.counts.marketUpdates, 4);
      assert.equal(feed.counts.marketDays, 3);
    } finally {
      await h.close();
    }
  },
);

test("a fixture close beside a provider read states no move, because it compares two records", async () => {
  const { db, deps } = await createFeedDb();
  await insertSnapshotRow(db, {
    id: "snap_fixture",
    price: 0.83,
    retrievedAt: "2026-12-11T12:00:00.000Z",
    provider: "demo-fixture",
    endpoint: "/coins/markets?ids=solana#demo-backfill",
  });
  await insertSnapshotRow(db, { id: "snap_read", price: 0.1845, retrievedAt: "2026-12-12T09:00:00.000Z" });

  const feed = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", {}, deps);
  assert.ok(feed);
  const day = marketEntries(feed.timeline)[0];
  assert.equal(day.day.prior?.snapshotId, "snap_fixture", "the prior close is still reported");
  assert.equal(
    day.day.changePct,
    null,
    "a 77% fall between a fixture and a live read is a seam, not a move",
  );
  assert.equal(day.day.priorSeam, true);
});

test("snapshots coalesce to one entry per UTC day, carrying the move its close states", async () => {
  const { db, deps } = await createFeedDb();
  await insertSnapshotRow(db, { id: "snap_d1", price: 100, retrievedAt: "2026-12-11T12:00:00.000Z" });
  await insertSnapshotRow(db, { id: "snap_d2_a", price: 104, retrievedAt: "2026-12-12T09:00:00.000Z" });
  await insertSnapshotRow(db, { id: "snap_d2_b", price: 108, retrievedAt: "2026-12-12T12:00:00.000Z" });
  await insertSnapshotRow(db, { id: "snap_d2_c", price: 110, retrievedAt: "2026-12-12T15:00:00.000Z" });

  const feed = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", {}, deps);
  assert.ok(feed);

  const market = marketEntries(feed.timeline);
  assert.deepEqual(
    market.map((entry) => entry.id),
    ["market-day:2026-12-12", "market-day:2026-12-11"],
    "one entry per UTC day, not one per snapshot",
  );

  const day = market[0];
  assert.equal(day.at, "2026-12-12T15:00:00.000Z", "the entry sits at the day's last observation");
  assert.equal(day.day.observations, 3);
  assert.equal(day.day.windowStart, "2026-12-12T00:00:00.000Z");
  assert.equal(day.day.windowEnd, "2026-12-13T00:00:00.000Z");
  assert.equal(day.day.first.snapshotId, "snap_d2_a");
  assert.equal(day.day.first.priceUsd, 104);
  assert.equal(day.day.last.snapshotId, "snap_d2_c");
  assert.equal(day.day.last.priceUsd, 110);
  assert.equal(day.update.snapshotId, "snap_d2_c", "`update` is the day's close");
  assert.equal(day.day.prior?.snapshotId, "snap_d1", "the move's basis is the prior day's close");
  assert.equal(
    day.day.intervalSeconds,
    27 * 3600,
    "the stated interval is between the two observations the move spans",
  );
  assert.equal(day.day.changePct, 10, "100 → 110 across the stated interval");

  // The token's earliest day has nothing behind it, so it states no move at all.
  const earliest = market[1];
  assert.equal(earliest.day.prior, null);
  assert.equal(earliest.day.intervalSeconds, null);
  assert.equal(earliest.day.changePct, null);

  // The stored rows are untouched: four snapshots, presented as two days.
  assert.equal(feed.counts.marketUpdates, 4);
  assert.equal(feed.counts.marketDays, 2);
});

test("a captured series files one entry per observed day, not one per retrieval", async () => {
  // The shape the tokenized-stock seed writes: 90 daily closes and one live
  // quote, all pulled in a single capture, so every row shares one
  // `retrieved_at` while `observed_at` walks back three months. Bucketing on the
  // retrieval would file the whole series under one day and describe a
  // three-month-old close as today's; the day a row belongs to is the day it was
  // observed.
  const { db, deps } = await createFeedDb();
  const captureAt = "2026-12-15T03:35:56.000Z";
  const closes: Array<[string, string, number]> = [
    ["snap_c_11", "2026-12-11T00:00:00.000Z", 120],
    ["snap_c_12", "2026-12-12T00:00:00.000Z", 126],
    ["snap_c_13", "2026-12-13T00:00:00.000Z", 123],
    ["snap_c_14", "2026-12-14T00:00:00.000Z", 128.06],
    ["snap_c_15", "2026-12-15T03:34:40.000Z", 124.2],
  ];
  for (const [id, observedAt, price] of closes) {
    await insertSnapshotRow(db, { id, price, retrievedAt: captureAt, observedAt });
  }

  const feed = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", {}, deps);
  assert.ok(feed);
  const market = marketEntries(feed.timeline);

  assert.deepEqual(
    market.map((e) => e.id),
    [
      "market-day:2026-12-15",
      "market-day:2026-12-14",
      "market-day:2026-12-13",
      "market-day:2026-12-12",
      "market-day:2026-12-11",
    ],
    "five observed days are five entries, not one",
  );
  for (const entry of market) {
    assert.equal(entry.day.observations, 1, `${entry.id} holds the one observation made that day`);
    assert.equal(
      entry.day.windowStart.slice(0, 10),
      entry.day.day,
      "the stated window is the day the observation belongs to",
    );
  }
  assert.equal(
    market[0].at,
    "2026-12-15T03:34:40.000Z",
    "the entry sits at the observation, not at the retrieval four minutes later",
  );

  // The move spans the observations it names, not the retrieval times.
  const day = market[1];
  assert.equal(day.day.prior?.snapshotId, "snap_c_13");
  assert.equal(day.day.intervalSeconds, 24 * 3600);
  assert.ok(
    Math.abs((day.day.changePct ?? NaN) - ((128.06 / 123 - 1) * 100)) < 1e-3,
    `the move is 123 → 128.06, got ${day.day.changePct}`,
  );

  assert.equal(feed.counts.marketUpdates, 5);
  assert.equal(feed.counts.marketDays, 5, "observation days, not retrieval days");
});

test("a day with no snapshot gets no entry, and the day after a gap states no move rather than a zero", async () => {
  const { db, deps } = await createFeedDb();
  await insertSnapshotRow(db, { id: "snap_before_gap", price: 100, retrievedAt: "2026-12-09T12:00:00.000Z" });
  await insertSnapshotRow(db, { id: "snap_after_gap", price: 90, retrievedAt: "2026-12-11T12:00:00.000Z" });

  const feed = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", {}, deps);
  assert.ok(feed);

  const market = marketEntries(feed.timeline);
  assert.deepEqual(
    market.map((entry) => entry.id),
    ["market-day:2026-12-11", "market-day:2026-12-09"],
    "2026-12-10 had no snapshot, so it gets no entry",
  );
  assert.equal(market[0].day.prior, null, "no observation on the previous day");
  assert.equal(market[0].day.changePct, null, "a gap is never rendered as a zero move");
  assert.equal(market[0].day.intervalSeconds, null);
});

test("a lone Take stays on the page behind 30 newer market days (#70)", async () => {
  const { db, deps } = await createFeedDb();
  const nowMs = Date.parse("2026-12-12T12:00:00.000Z");
  for (let day = 0; day < 30; day += 1) {
    await insertSnapshotRow(db, {
      id: `snap_day_${String(day).padStart(2, "0")}`,
      price: 100 + day,
      retrievedAt: new Date(nowMs - day * 86_400_000).toISOString(),
    });
  }
  await insertTakeRow(db, {
    id: "take_only",
    title: "The only argument on this token",
    createdAt: "2026-10-30T12:00:00.000Z",
  });

  const feed = await buildTokenFeed(TOKEN_1.network, TOKEN_1.address, "latest", { limit: 25 }, deps);
  assert.ok(feed);

  const takes = feed.timeline.filter((item) => item.kind === "take");
  assert.deepEqual(takes.map((item) => item.id), ["take_only"], "the Take must be on page one");

  const market = marketEntries(feed.timeline);
  assert.equal(market.length, MARKET_ROWS_PER_PAGE_MAX, "market rows per page are bounded");
  assert.equal(
    feed.timeline[0].kind,
    "market_update",
    "the page stays chronological: the cull never reorders what it keeps",
  );
  assert.equal(feed.page.hasMore, true, "more market days remain behind the page");
  assert.ok(
    feed.page.marketRowsOmitted > 0,
    "the market days this page's range held above its bound are disclosed, not silently gone",
  );

  // …and the disclosure points somewhere real: asking for market rows alone
  // returns the unbroken daily series, uncapped.
  const marketOnly = await buildTokenFeed(
    TOKEN_1.network,
    TOKEN_1.address,
    "latest",
    { limit: 100, kinds: ["market_update"] },
    deps,
  );
  assert.ok(marketOnly);
  assert.equal(marketOnly.timeline.length, 30);
  assert.equal(marketOnly.page.marketRowsOmitted, 0);
});

test("every market entry states the window it summarises, and the page never exceeds the market bound", async () => {
  const { db, deps } = await createFeedDb();
  const nowMs = Date.parse("2026-12-12T12:00:00.000Z");
  for (let day = 0; day < 40; day += 1) {
    await insertSnapshotRow(db, {
      id: `snap_d${String(day).padStart(2, "0")}`,
      price: 50 + day,
      retrievedAt: new Date(nowMs - day * 86_400_000).toISOString(),
    });
  }

  const seen: string[] = [];
  let cursorStr: string | null = null;
  let pages = 0;

  while (true) {
    const decoded: DecodeCursorResult | null = cursorStr
      ? decodeFeedCursor(cursorStr, "latest")
      : null;
    if (decoded) assert.equal(decoded.ok, true);
    const feed = await buildTokenFeed(
      TOKEN_1.network,
      TOKEN_1.address,
      "latest",
      {
        limit: 25,
        cursor: decoded && decoded.ok ? decoded.cursor : null,
        rawCursor: cursorStr,
      },
      deps,
    );
    assert.ok(feed);
    pages += 1;

    const market = marketEntries(feed.timeline);
    assert.ok(
      market.length <= MARKET_ROWS_PER_PAGE_MAX,
      `page ${pages} carried ${market.length} market rows`,
    );
    assert.equal(typeof feed.page.marketRowsOmitted, "number", "the field is always present");
    for (const entry of market) {
      assert.equal(entry.day.day, entry.id.slice("market-day:".length));
      assert.equal(entry.day.observations, 1);
      assert.equal(entry.day.windowStart, `${entry.day.day}T00:00:00.000Z`);
      assert.equal(entry.day.windowEnd, `${shiftDay(entry.day.day)}T00:00:00.000Z`);
      assert.equal(
        entry.day.changePct,
        entry.day.prior
          ? Math.round(
              ((entry.day.last.priceUsd ?? 0) / (entry.day.prior.priceUsd ?? 1) - 1) * 100 * 10000,
            ) / 10000
          : null,
        "a day states the move between the two observations it names",
      );
      seen.push(entry.id);
    }

    if (!feed.page.hasMore) break;
    assert.ok(feed.page.nextCursor);
    cursorStr = feed.page.nextCursor;
    assert.ok(pages < 20, "pagination must terminate");
  }

  assert.equal(pages, 4);
  assert.equal(seen.length, 40, "every market day appears exactly once across pages");
  assert.equal(new Set(seen).size, 40);
});

function shiftDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
}

test("kind=market_update returns coalesced day entries one per day, uncapped by the mixed-page bound", async () => {
  const { db, deps } = await createFeedDb();
  const nowMs = Date.parse("2026-12-12T12:00:00.000Z");
  for (let day = 0; day < 15; day += 1) {
    await insertSnapshotRow(db, {
      id: `snap_k${String(day).padStart(2, "0")}`,
      price: 70 + day,
      retrievedAt: new Date(nowMs - day * 86_400_000).toISOString(),
    });
  }
  await insertTakeRow(db, { id: "take_mixed", createdAt: "2026-12-11T00:00:00.000Z" });

  const marketOnly = await buildTokenFeed(
    TOKEN_1.network,
    TOKEN_1.address,
    "latest",
    { limit: 25, kinds: ["market_update"] },
    deps,
  );
  assert.ok(marketOnly);
  assert.equal(marketOnly.timeline.length, 15, "a market-only request is not capped");
  assert.deepEqual(
    marketOnly.timeline.map((item) => item.kind),
    Array(15).fill("market_update"),
  );
  assert.equal(marketOnly.timeline[0].id, "market-day:2026-12-12");

  const mixed = await buildTokenFeed(
    TOKEN_1.network,
    TOKEN_1.address,
    "latest",
    { limit: 25, kinds: ["market_update", "take"] },
    deps,
  );
  assert.ok(mixed);
  const mixedMarket = marketEntries(mixed.timeline);
  assert.equal(mixedMarket.length, MARKET_ROWS_PER_PAGE_MAX, "a mixed page keeps the bound");
  assert.deepEqual(
    mixed.timeline.filter((item) => item.kind === "take").map((item) => item.id),
    ["take_mixed"],
  );
});
