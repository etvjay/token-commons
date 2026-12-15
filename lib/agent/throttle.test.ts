import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { newDb } from "pg-mem";
import {
  AGENT_PACE,
  claimChange,
  floorDecision,
  invalidationKinds,
  loadPaceFacts,
  paceGate,
  readForecast,
  utcDayStart,
  type ClaimRecord,
  type PaceFacts,
  type PaceQueryable,
} from "./throttle";

/**
 * The two questions a run has to answer before it writes.
 *
 * The record got the shape it did because one agent published twelve Takes about
 * the same tokens in one hour, and then because a price-move gate let three
 * near-identical Takes about JUP through in an afternoon: same direction, targets
 * $0.17703, $0.17586 and $0.17557. The first question is the daily floor, which
 * is about how often a voice speaks. The second is whether the claim itself is
 * new, and these tests hold it to the record: direction, forecast target beyond a
 * tolerance relative to the instrument, and the conditions that would prove it
 * wrong.
 *
 * The rule is not "write less". A claim that differs is still written on the same
 * terms as before; the gate only decides whether the run would be repeating
 * itself, and an abstention is written down rather than swallowed.
 */

const SCHEMA = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const NOW = Date.parse("2026-12-15T12:00:00Z");
const HOUR = 3_600_000;

/** The claim the JUP Takes of 15 December 2026 asserted, as the record stores it. */
const JUP_EARLY: ClaimRecord = {
  stance: "bearish",
  forecast: { metric: "price_usd", operator: "<=", level: 0.17703 },
  invalidations: [
    "Price trades back above the 24h high of $0.19795 within the horizon.",
    "A refreshed snapshot shows the 24h percentage change printing positive.",
    "A publisher headline on JUP enters the evidence set, forcing a re-read.",
  ],
};

/** The third Take, five days and two hours later, one level lower. */
const JUP_LATE: ClaimRecord = {
  stance: "bearish",
  forecast: { metric: "price_usd", operator: "<=", level: 0.17557 },
  invalidations: [
    "A follow-up snapshot shows the 24h change positive with price back above 24h high $0.195816.",
    "Price holds above 24h low $0.179453 and the position in the 24h range climbs above 50% on a later snapshot.",
    "A routed headline reports a material positive development for Jupiter; none is routed today.",
  ],
};

function claim(over: Partial<ClaimRecord> = {}): ClaimRecord {
  return {
    stance: "bearish",
    forecast: { metric: "price_usd", operator: "<=", level: 116.9 },
    invalidations: [
      "A follow-up snapshot shows the 24h change positive.",
      "Price trades back above the 24h high of $130.40.",
      "A publisher headline reports a material event for the underlying.",
    ],
    ...over,
  };
}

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
      forecast: { metric: "price_usd", operator: "<=", level: 116.9 },
      invalidations: ["A follow-up snapshot shows the 24h change positive."],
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

test("the thresholds are the ones the report and the page state", () => {
  assert.equal(AGENT_PACE.targetTolerancePct, 2);
  assert.equal(AGENT_PACE.perTokenPerDay, 1);
  assert.equal(AGENT_PACE.perTokenPerDayWithNews, 2);
});

/* -------------------------------------------------------------- the floor */

test("one Take a day per token, whatever the price did", () => {
  const held = floorDecision(facts({ publishedToday: 1, priceUsd: 200 }));
  assert.equal(held.hold, true);
  assert.equal(held.gate, "daily_floor");
  assert.match(held.hold ? held.reason : "", /already published 1 Take about NVDAx today/);
  assert.match(held.hold ? held.reason : "", /floor is 1 a day/);
});

test("matched news lifts the floor by exactly one, never more", () => {
  const second = floorDecision(facts({ publishedToday: 1, newsSinceLastTake: 1 }));
  assert.equal(second.hold, false);
  assert.equal(second.gate, "floor_open");

  const third = floorDecision(facts({ publishedToday: 2, newsSinceLastTake: 3 }));
  assert.equal(third.hold, true);
  assert.equal(third.gate, "daily_floor");
  assert.match(third.hold ? third.reason : "", /ceiling of 2/);
});

test("a token the agent has never written about is not held on cadence grounds", () => {
  const verdict = floorDecision(facts({ lastTake: null, publishedToday: 0 }));
  assert.equal(verdict.hold, false);
  assert.equal(verdict.gate, "floor_open");
});

/* ------------------------------------------------------ material change */

test("same direction and a target inside the tolerance is the same claim", () => {
  const verdict = claimChange({
    symbol: "NVDAx",
    last: claim({ forecast: { metric: "price_usd", operator: "<=", level: 116.9 } }),
    next: claim({ forecast: { metric: "price_usd", operator: "<=", level: 116.55 } }),
  });
  assert.equal(verdict.hold, true);
  assert.equal(verdict.gate, "material_change");
  const reason = verdict.hold ? verdict.reason : "";
  assert.match(reason, /the target moved 0\.30% from the last Take about NVDAx/);
  assert.match(reason, /under the 2% floor/);
  assert.match(reason, /the direction is still bearish/);
  assert.match(reason, /3 invalidation conditions are the same kinds of evidence/);
});

test("a target outside the tolerance is a new claim", () => {
  const verdict = claimChange({
    symbol: "NVDAx",
    last: claim({ forecast: { metric: "price_usd", operator: "<=", level: 116.9 } }),
    next: claim({ forecast: { metric: "price_usd", operator: "<=", level: 112.4 } }),
  });
  assert.equal(verdict.hold, false);
  assert.equal(verdict.gate, "claim_changed");
  const because = verdict.hold ? "" : verdict.because;
  assert.match(because, /the target moved 3\.85% from the last Take about NVDAx/);
  assert.match(because, /above the 2% floor/);
});

test("a changed invalidation condition is a new claim", () => {
  const verdict = claimChange({
    symbol: "JUP",
    last: JUP_EARLY,
    next: {
      ...JUP_EARLY,
      forecast: { metric: "price_usd", operator: "<=", level: 0.177 },
      invalidations: [
        ...JUP_EARLY.invalidations,
        "The deepest JUP pool holds under $500,000 of routed depth.",
      ],
    },
  });
  assert.equal(verdict.hold, false);
  assert.equal(verdict.gate, "claim_changed");
  const because = verdict.hold ? "" : verdict.because;
  assert.match(because, /a pool or liquidity read/);
  assert.match(because, /which its last Take about JUP did not say/);
});

test("an unchanged everything is the same claim", () => {
  const verdict = claimChange({ symbol: "JUP", last: JUP_EARLY, next: JUP_EARLY });
  assert.equal(verdict.hold, true);
  assert.equal(verdict.gate, "material_change");
  assert.match(verdict.hold ? verdict.reason : "", /the target moved 0\.00%/);
});

test("the three JUP Takes of 15 December, compared in order, are one claim", () => {
  // The record: three root Takes, all bearish, 15:34, 16:12 and 17:14 UTC, with
  // targets $0.17703, $0.17586 and $0.17557. Each was published because the price
  // had moved 3% since the last one. Measured against the claim, none of them was
  // new, and the gate now says so in its own words.
  const middle: ClaimRecord = {
    stance: "bearish",
    forecast: { metric: "price_usd", operator: "<=", level: 0.17586 },
    invalidations: [
      "A follow-up snapshot shows the 24h change positive, breaking the measured downtrend.",
      "Price trades back above 24h high $0.19637, reclaiming the top of the measured range.",
      "A publisher headline for JUP is routed reporting a material event.",
    ],
  };

  const second = claimChange({ symbol: "JUP", last: JUP_EARLY, next: middle });
  assert.equal(second.hold, true);
  assert.match(second.hold ? second.reason : "", /the target moved 0\.66%/);

  const third = claimChange({ symbol: "JUP", last: middle, next: JUP_LATE });
  assert.equal(third.hold, true);
  assert.match(third.hold ? third.reason : "", /the target moved 0\.16%/);

  const againstFirst = claimChange({ symbol: "JUP", last: JUP_EARLY, next: JUP_LATE });
  assert.equal(againstFirst.hold, true);
  assert.match(againstFirst.hold ? againstFirst.reason : "", /the target moved 0\.82%/);
});

test("the conditions are compared as kinds of evidence, not as sentences", () => {
  // A model restates one condition in fresh words every hour. If the gate read
  // the sentences it would call each restatement new.
  assert.deepEqual(invalidationKinds(JUP_EARLY.invalidations), [
    "headline",
    "level",
    "momentum",
  ]);
  assert.deepEqual(invalidationKinds(JUP_LATE.invalidations), ["headline", "level"]);
  assert.equal(claimChange({ symbol: "JUP", last: JUP_EARLY, next: JUP_LATE }).hold, true);
});

test("a kind of condition the record does not recognise is treated as new", () => {
  // Fails toward publishing: a gate that cannot tell two conditions apart should
  // let the claim through and be seen, not hold a claim that may be different.
  const verdict = claimChange({
    symbol: "JUP",
    last: claim({ invalidations: ["A publisher headline reports a material event."] }),
    next: claim({ invalidations: ["Validators vote the fee switch on within the horizon."] }),
  });
  assert.equal(verdict.hold, false);
  assert.equal(verdict.gate, "claim_changed");
});

test("a direction change is a new claim", () => {
  const verdict = claimChange({ symbol: "NVDAx", last: claim(), next: claim({ stance: "bullish" }) });
  assert.equal(verdict.hold, false);
  assert.match(verdict.hold ? "" : verdict.because, /the direction changed from bearish to bullish/);
});

test("a forecast on a different metric is a new claim", () => {
  const verdict = claimChange({
    symbol: "NVDAx",
    last: claim(),
    next: claim({ forecast: { metric: "market_cap_usd", operator: "<=", level: 116.9 } }),
  });
  assert.equal(verdict.hold, false);
  assert.match(verdict.hold ? "" : verdict.because, /moved from price_usd to market_cap_usd/);
});

test("a forecast on the other side of the level is a new claim", () => {
  const verdict = claimChange({
    symbol: "NVDAx",
    last: claim(),
    next: claim({ forecast: { metric: "price_usd", operator: ">=", level: 116.9 } }),
  });
  assert.equal(verdict.hold, false);
  assert.match(verdict.hold ? "" : verdict.because, /flipped from <= to >=/);
});

test("a Take that stops declaring a forecast is a new claim", () => {
  const dropped = claimChange({ symbol: "NVDAx", last: claim(), next: claim({ forecast: null }) });
  assert.equal(dropped.hold, false);
  assert.match(dropped.hold ? "" : dropped.because, /no longer falsifiable/);

  const declared = claimChange({ symbol: "NVDAx", last: claim({ forecast: null }), next: claim() });
  assert.equal(declared.hold, false);
  assert.match(declared.hold ? "" : declared.because, /declared no forecast target and this one does/);
});

test("the tolerance is relative to the instrument, not a fixed number of cents", () => {
  // 0.34 cents on a 17 cent token and $1.10 on a $366 one are the same 2% move,
  // and neither is a level an author chose. A fixed cent threshold would call the
  // $366 case new and the 17 cent case old for the same reason.
  const jup = claimChange({
    symbol: "JUP",
    last: claim({ forecast: { metric: "price_usd", operator: "<=", level: 0.17703 } }),
    next: claim({ forecast: { metric: "price_usd", operator: "<=", level: 0.1765 } }),
  });
  assert.equal(jup.hold, true);

  const tsla = claimChange({
    symbol: "TSLAx",
    last: claim({ forecast: { metric: "price_usd", operator: "<=", level: 366.11 } }),
    next: claim({ forecast: { metric: "price_usd", operator: "<=", level: 365.0 } }),
  });
  assert.equal(tsla.hold, true);

  const moved = claimChange({
    symbol: "TSLAx",
    last: claim({ forecast: { metric: "price_usd", operator: "<=", level: 366.11 } }),
    next: claim({ forecast: { metric: "price_usd", operator: "<=", level: 346.0 } }),
  });
  assert.equal(moved.hold, false);
});

test("a first Take has nothing of its own to repeat", () => {
  const verdict = claimChange({ symbol: "JUP", last: null, next: JUP_EARLY });
  assert.equal(verdict.hold, false);
  assert.equal(verdict.gate, "first_claim");
  assert.match(verdict.hold ? "" : verdict.because, /first Take about JUP/);
});

test("a claim that has since been scored is not, by itself, a new claim", () => {
  // The verdict is new information about the old claim, not a reason to restate
  // it unchanged. If the author has something to add, the claim differs and the
  // comparison above lets it through.
  const verdict = claimChange({ symbol: "NVDAx", last: claim(), next: claim() });
  assert.equal(verdict.hold, true);
});

test("a stored forecast is read down to metric, side and level", () => {
  assert.deepEqual(readForecast({ metric: "price_usd", operator: "<=", target: 116.9, quote_unit: "USD" }), {
    metric: "price_usd",
    operator: "<=",
    level: 116.9,
  });
  assert.deepEqual(
    readForecast({ metric: "price_usd", operator: "between", target_low: 100, target_high: 110 }),
    { metric: "price_usd", operator: "between", level: 105 },
  );
  assert.equal(readForecast(null), null);
  assert.equal(readForecast({}), null);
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
  /** Stored forecast and conditions, so the read is exercised on real columns. */
  forecast?: unknown;
  invalidations?: string[];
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

  const writeTake = async (id: string, at: string, price: number | null): Promise<void> => {
    let baseline: string | null = null;
    if (price !== null) {
      baseline = `snap_${id}`;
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
               $4, $5::jsonb, $6::jsonb, $7, 'open', $8)`,
      [
        id,
        tokenId,
        agentId,
        new Date(Date.parse(at) + 14 * 86_400_000).toISOString(),
        JSON.stringify(opts.invalidations ?? ["A follow-up snapshot shows the 24h change positive."]),
        JSON.stringify(
          opts.forecast ?? { metric: "price_usd", operator: "<=", target: 100, quote_unit: "USD" },
        ),
        baseline,
        at,
      ],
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

test("the last Take's claim is read from the Take's own columns", async () => {
  const { q, close } = await db();
  try {
    await seed(q, {
      takeAt: new Date(NOW - 26 * HOUR).toISOString(),
      baselinePrice: 123,
      forecast: { metric: "price_usd", operator: "<=", target: 116.9, quote_unit: "USD" },
      invalidations: ["Price trades back above the 24h high of $130.40."],
    });
    const loaded = await loadPaceFacts(q, {
      agentId: "agt_commons",
      tokenId: "tok_nvda",
      symbol: "NVDAx",
      nowMs: NOW,
      priceUsd: 124,
    });
    assert.equal(loaded.lastTake?.takeId, "take_last");
    assert.equal(loaded.lastTake?.priceUsd, 123);
    assert.deepEqual(loaded.lastTake?.forecast, {
      metric: "price_usd",
      operator: "<=",
      level: 116.9,
    });
    assert.deepEqual(loaded.lastTake?.invalidations, [
      "Price trades back above the 24h high of $130.40.",
    ]);
    // The last Take was yesterday, so nothing has been published today and the
    // floor is not what would hold this run.
    assert.equal(loaded.publishedToday, 0);
    assert.equal(floorDecision(loaded).hold, false);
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
    assert.equal(claimChange({ symbol: "NVDAx", last: loaded.lastTake, next: claim() }).hold, false);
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

test("running twice in a row: the second run is held by the floor and says so", async () => {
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
