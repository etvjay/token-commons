import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { newDb } from "pg-mem";
import {
  AGENT_PACE,
  loadPaceFacts,
  paceDecision,
  paceGate,
  utcDayStart,
  type PaceFacts,
  type PaceQueryable,
} from "./throttle";

/**
 * The pace gate.
 *
 * The record got the shape it did because one agent published twelve Takes about
 * the same tokens in one hour. These tests are about the two questions a run has
 * to answer before it writes: has anything material changed since this agent's
 * own last Take on this token, and has it already spoken about this token today.
 *
 * The rule is not "write less". A claim the evidence supports is still written
 * on the same terms as before; the gate only decides whether the run is worth
 * making at all, and an abstention is written down rather than swallowed.
 */

const SCHEMA = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const NOW = Date.parse("2026-12-15T12:00:00Z");
const HOUR = 3_600_000;

function facts(over: Partial<PaceFacts> = {}): PaceFacts {
  return {
    symbol: "NVDAx",
    nowMs: NOW,
    priceUsd: 124,
    lastTake: {
      takeId: "take_last",
      createdAtMs: NOW - 26 * HOUR,
      stance: "bearish",
      priceUsd: 123,
      decidedSince: false,
    },
    publishedToday: 0,
    newsSinceLastTake: 0,
    ...over,
  };
}

/* ------------------------------------------------------------- the policy */

test("the day is counted in UTC, like every other date on the record", () => {
  assert.equal(utcDayStart(Date.parse("2026-12-15T23:59:59Z")), Date.parse("2026-12-15T00:00:00Z"));
  assert.equal(utcDayStart(Date.parse("2026-12-16T00:00:01Z")), Date.parse("2026-12-16T00:00:00Z"));
});

test("a token the agent has never written about is not held on cadence grounds", () => {
  const verdict = paceDecision(facts({ lastTake: null, publishedToday: 0 }));
  assert.equal(verdict.hold, false);
  assert.equal(verdict.gate, "first_take");
});

test("one Take a day per token, whatever the price did", () => {
  const held = paceDecision(facts({ publishedToday: 1, priceUsd: 200 }));
  assert.equal(held.hold, true);
  assert.equal(held.gate, "daily_floor");
  assert.match(held.hold ? held.reason : "", /already published 1 Take about NVDAx today/);
  assert.match(held.hold ? held.reason : "", /floor is 1 a day/);
});

test("matched news lifts the floor by exactly one, never more", () => {
  const second = paceDecision(facts({ publishedToday: 1, newsSinceLastTake: 1 }));
  assert.equal(second.hold, false);
  assert.equal(second.gate, "matched_news");

  const third = paceDecision(facts({ publishedToday: 2, newsSinceLastTake: 3 }));
  assert.equal(third.hold, true);
  assert.equal(third.gate, "daily_floor");
  assert.match(third.hold ? third.reason : "", /ceiling of 2/);
});

test("a move smaller than the threshold is not a reason to say the same thing again", () => {
  // 1.2% on a token whose last claim was 123: inside the noise of a day.
  const held = paceDecision(facts({ priceUsd: 124.5, lastTake: { ...facts().lastTake!, priceUsd: 123 } }));
  assert.equal(held.hold, true);
  assert.equal(held.gate, "material_change");
  assert.match(held.hold ? held.reason : "", /moved 1\.22%/);
  assert.match(held.hold ? held.reason : "", /under the 3% that counts as material/);
});

test("a move at or past the threshold is material in either direction", () => {
  const up = paceDecision(facts({ priceUsd: 127, lastTake: { ...facts().lastTake!, priceUsd: 123 } }));
  assert.equal(up.hold, false);
  assert.equal(up.gate, "price_move");
  assert.match(up.hold ? "" : up.because, /moved 3\.25%/);

  const down = paceDecision(facts({ priceUsd: 119, lastTake: { ...facts().lastTake!, priceUsd: 123 } }));
  assert.equal(down.hold, false);
  assert.equal(down.gate, "price_move");
});

test("a claim that has since been scored is a reason to write again", () => {
  const verdict = paceDecision(facts({ lastTake: { ...facts().lastTake!, decidedSince: true } }));
  assert.equal(verdict.hold, false);
  assert.equal(verdict.gate, "claim_decided");
});

test("a price the run cannot compare is not evidence that anything changed", () => {
  const noBaseline = paceDecision(facts({ lastTake: { ...facts().lastTake!, priceUsd: null } }));
  assert.equal(noBaseline.hold, true);
  assert.match(noBaseline.hold ? noBaseline.reason : "", /carries no stored price/);

  const noRead = paceDecision(facts({ priceUsd: null }));
  assert.equal(noRead.hold, true);
  assert.match(noRead.hold ? noRead.reason : "", /no price for NVDAx/);
});

test("the thresholds are the ones the report and the page state", () => {
  assert.equal(AGENT_PACE.materialMovePct, 3);
  assert.equal(AGENT_PACE.perTokenPerDay, 1);
  assert.equal(AGENT_PACE.perTokenPerDayWithNews, 2);
});

/* --------------------------------------------------------------- the read */

async function db(): Promise<{ q: PaceQueryable; close: () => Promise<void> }> {
  const mem = newDb();
  mem.public.none(SCHEMA);
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const client = await pool.connect();
  const q: PaceQueryable = async (sql, params = []) =>
    (await client.query(sql, params as unknown[])).rows as Record<string, unknown>[];
  return {
    q,
    close: async () => {
      client.release();
      await pool.end();
    },
  };
}

async function seed(q: PaceQueryable, opts: {
  agentId?: string;
  tokenId?: string;
  takeAt: string | null;
  baselinePrice?: number | null;
  publishedToday?: number;
  /** News items to write, dated this many minutes before `nowMs`. */
  newsAgesMinutes?: number[];
}): Promise<void> {
  const agentId = opts.agentId ?? "agt_commons";
  const tokenId = opts.tokenId ?? "tok_nvda";
  await q(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source)
     VALUES ($1, 'solana-mainnet-beta', 'addr', 'NVDAx', 'NVIDIA xStock', 'nvidia-xstock', 8, 'coingecko')
     ON CONFLICT (id) DO NOTHING`,
    [tokenId],
  );
  await q(
    `INSERT INTO agents (id, name, description, model_label, is_demo)
     VALUES ($1, 'Commons Analyst', 'writes about the record', 'deterministic-stub', true)
     ON CONFLICT (id) DO NOTHING`,
    [agentId],
  );

  const snapshots: { id: string; price: number }[] = [];
  const writeTake = async (id: string, at: string, price: number | null): Promise<void> => {
    let baseline: string | null = null;
    if (price !== null) {
      baseline = `snap_${id}`;
      snapshots.push({ id: baseline, price });
      await q(
        `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint)
         VALUES ($1, $2, 'CoinGecko', $3::jsonb, $4, $4, '/coins/markets')`,
        [baseline, tokenId, JSON.stringify({ current_price: price }), at],
      );
    }
    await q(
      `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance, horizon_type,
                          horizon_value, horizon_at, invalidation_conditions_json, forecast_spec_json,
                          baseline_snapshot_id, status, created_at)
       VALUES ($1, $2, 'agent', $3, 'A claim', 'The argument behind it.', 'bearish', 'duration', '14',
               $4, '[]'::jsonb, '{"metric":"price_usd","operator":"<=","target":100,"quote_unit":"USD"}'::jsonb,
               $5, 'open', $6)`,
      [id, tokenId, agentId, new Date(Date.parse(at) + 14 * 86_400_000).toISOString(), baseline, at],
    );
  };

  if (opts.takeAt) {
    await writeTake("take_last", opts.takeAt, opts.baselinePrice ?? 123);
  }
  for (let i = 1; i < (opts.publishedToday ?? 0); i += 1) {
    await writeTake(`take_more_${i}`, new Date(NOW - i * HOUR).toISOString(), 123);
  }
  const ages = opts.newsAgesMinutes ?? [];
  for (let i = 0; i < ages.length; i += 1) {
    const at = new Date(NOW - ages[i] * 60_000).toISOString();
    await q(
      `INSERT INTO token_events (id, token_id, event_type, title, source_provider, source_url,
                                 occurred_at, published_at, retrieved_at, matched_by)
       VALUES ($1, $2, 'news', 'NVIDIA reports earnings', 'The Defiant', 'https://example.invalid/a',
               $3, $3, $3, 'entity_match')`,
      [`evt_${i}`, tokenId, at],
    );
  }
}

test("the last Take's baseline is what the move is measured from", async () => {
  const { q, close } = await db();
  try {
    await seed(q, { takeAt: new Date(NOW - 26 * HOUR).toISOString(), baselinePrice: 123 });
    const loaded = await loadPaceFacts(q, {
      agentId: "agt_commons",
      tokenId: "tok_nvda",
      symbol: "NVDAx",
      nowMs: NOW,
      priceUsd: 124,
    });
    assert.equal(loaded.lastTake?.priceUsd, 123);
    assert.equal(loaded.lastTake?.takeId, "take_last");
    // The last Take was yesterday, so nothing has been published today and the
    // price is what has to justify the next one.
    assert.equal(loaded.publishedToday, 0);
    assert.equal(loaded.newsSinceLastTake, 0);
    assert.equal(paceDecision(loaded).gate, "material_change");
    assert.equal(paceDecision(loaded).hold, true);
  } finally {
    await close();
  }
});

test("a Take by another agent on the same token is not this agent's own last word", async () => {
  const { q, close } = await db();
  try {
    await seed(q, { takeAt: null });
    const loaded = await loadPaceFacts(q, {
      agentId: "agt_commons",
      tokenId: "tok_nvda",
      symbol: "NVDAx",
      nowMs: NOW,
      priceUsd: 124,
    });
    assert.equal(loaded.lastTake, null);
    assert.equal(loaded.publishedToday, 0);
    assert.equal(paceDecision(loaded).hold, false);
  } finally {
    await close();
  }
});

test("news published after the last Take is counted, and news before it is not", async () => {
  const { q, close } = await db();
  try {
    await seed(q, {
      takeAt: new Date(NOW - 2 * HOUR).toISOString(),
      newsAgesMinutes: [90, 60, 30],
    });
    const fresh = await loadPaceFacts(q, {
      agentId: "agt_commons",
      tokenId: "tok_nvda",
      symbol: "NVDAx",
      nowMs: NOW,
      priceUsd: 124,
    });
    assert.equal(fresh.newsSinceLastTake, 3);
  } finally {
    await close();
  }

  const second = await db();
  try {
    // The event is older than the Take, so nothing has arrived since it.
    await seed(second.q, {
      takeAt: new Date(NOW - 30 * 60_000).toISOString(),
      newsAgesMinutes: [180],
    });
    const stale = await loadPaceFacts(second.q, {
      agentId: "agt_commons",
      tokenId: "tok_nvda",
      symbol: "NVDAx",
      nowMs: NOW,
      priceUsd: 124,
    });
    assert.equal(stale.newsSinceLastTake, 0);
  } finally {
    await second.close();
  }
});

test("a claim scored after it was published lifts the gate, and only then", async () => {
  const { q, close } = await db();
  try {
    await seed(q, { takeAt: new Date(NOW - 26 * HOUR).toISOString() });
    const before = await loadPaceFacts(q, {
      agentId: "agt_commons",
      tokenId: "tok_nvda",
      symbol: "NVDAx",
      nowMs: NOW,
      priceUsd: 124,
    });
    assert.equal(before.lastTake?.decidedSince, false);

    await q(
      `INSERT INTO take_evaluations (id, take_id, evaluation_policy_version, result, methodology_json, evaluated_at)
       VALUES ('eval_1', 'take_last', 'tc-eval-2', 'met', '{}'::jsonb, $1)`,
      [new Date(NOW - 20 * HOUR).toISOString()],
    );
    const after = await paceGate(q, {
      agentId: "agt_commons",
      tokenId: "tok_nvda",
      symbol: "NVDAx",
      nowMs: NOW,
      priceUsd: 124,
    });
    assert.equal(after.verdict.hold, false);
    assert.equal(after.verdict.gate, "claim_decided");
  } finally {
    await close();
  }
});

test("running twice in a row: the second run publishes nothing and says why", async () => {
  const { q, close } = await db();
  try {
    // The state right after a run: one Take, published today, no news since.
    await seed(q, { takeAt: new Date(NOW - HOUR).toISOString(), baselinePrice: 123 });
    const { verdict, facts: read } = await paceGate(q, {
      agentId: "agt_commons",
      tokenId: "tok_nvda",
      symbol: "NVDAx",
      nowMs: NOW,
      priceUsd: 124,
    });
    assert.equal(read.publishedToday, 1);
    assert.equal(verdict.hold, true);
    assert.equal(verdict.gate, "daily_floor");
    assert.match(verdict.hold ? verdict.reason : "", /NVDAx/);
    assert.match(verdict.hold ? verdict.reason : "", /today/);
  } finally {
    await close();
  }
});
