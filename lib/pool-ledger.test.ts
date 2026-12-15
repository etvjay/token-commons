import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { newDb } from "pg-mem";
import {
  DISPUTE_WINDOW_MS,
  VaultReserveShortfallError,
  MAX_CUTOFF_MS,
  RAKE_BPS,
  allocateProRata,
  deposit,
  depositWindow,
  formatAmount,
  ledgerForTake,
  listDeposits,
  openSettlement,
  parseAmount,
  planSettlement,
  poolLedgerStoreForClient,
  poolState,
  recomputePoolAggregates,
  settle,
  settlementFor,
  settleDueAt,
  settlementFunding,
  settlementPostings,
  type PoolDeposit,
  type PoolLedgerDeps,
  type PoolLedgerStore,
  type SettlementPlan,
} from "./pool-ledger";
import { testDatabase } from "./test-database";
import type { EvaluationResult } from "./types";

/**
 * The notional pool ledger (#62, economics-v2 §3/§5/§7.6).
 *
 * Each test below is one of the rules the mechanism rests on, and each asserts the stored
 * row rather than the return value alone, because the row is what a payout would be
 * reconciled against:
 *
 *   - a deposit is recorded, and refused after the cutoff with the closing instant;
 *   - the cutoff is `min(25% of the horizon, 24h)` from the Take's own horizon;
 *   - a settlement is opened `pending` at the horizon and pays nothing;
 *   - the `pending -> settled` transition distributes 80% of the losing side pro-rata and
 *     rakes 20%, in both directions;
 *   - an unresolvable verdict refunds every deposit in full and records `refunded`;
 *   - a verdict corrected inside the dispute window settles on the corrected reading;
 *   - the payouts plus the rake equal the pot, to the base unit, in every case;
 *   - a settlement that owes more than its pot draws the difference from the reserve, in the
 *     same entry, and the book still totals zero;
 *   - a shortfall larger than the reserve refuses to settle and writes nothing.
 *
 * The suite runs on pg-mem by default; a configured database runs the exact same
 * assertions against PostgreSQL, in a schema of its own per harness (`lib/test-database.ts`),
 * so the whole-ledger sums below are that harness's postings and no other's.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const DB = testDatabase("lib/pool-ledger.test.ts");
// A per-run suffix so repeated runs against one real database never collide.
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const CREATED_AT = "2026-12-01T00:00:00.000Z";
const HORIZON_AT = "2026-12-08T00:00:00.000Z"; // 7 days after creation
const CUTOFF_AT = "2026-12-07T00:00:00.000Z"; // 25% of 7d is 42h, so the 24h cap applies
const SETTLES_AT = "2026-12-11T00:00:00.000Z"; // horizon + 72h

interface Harness {
  store: PoolLedgerStore;
  deps: PoolLedgerDeps;
  clock: { value: number };
  /** Insert a Take and return its id. */
  take: (opts?: { horizonAt?: string; createdAt?: string; verdict?: EvaluationResult | null }) => Promise<string>;
  /** Insert an account and return its id. */
  account: (label: string) => Promise<string>;
  verdict: (takeId: string, result: EvaluationResult) => Promise<void>;
  rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  close: () => Promise<void>;
}

let counter = 0;

async function harness(): Promise<Harness> {
  let store: PoolLedgerStore;
  let rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  let close: () => Promise<void>;

  if (DB.configured) {
    const own = await DB.schema();
    const pool = new Pool({ connectionString: own.url, max: 4 });
    const client = await pool.connect();
    await client.query(schema);
    store = poolLedgerStoreForClient(client);
    rows = async (sql, params = []) => (await client.query(sql, params as unknown[])).rows;
    close = async () => {
      client.release();
      await pool.end();
      await own.drop();
    };
  } else {
    const mem = newDb();
    mem.public.none(schema);
    const { Pool: MemPool } = mem.adapters.createPg();
    const pool = new MemPool();
    const client = await pool.connect();
    store = poolLedgerStoreForClient(client);
    rows = async (sql, params = []) => (await client.query(sql, params as unknown[])).rows;
    close = async () => {
      client.release();
      await pool.end();
    };
  }

  const clock = { value: Date.parse("2026-12-05T00:00:00.000Z") };
  const suffix = () => `${RUN}${(counter += 1)}`;

  const account = async (label: string) => {
    const id = `acc_${label}_${suffix()}`;
    await rows("INSERT INTO accounts (id, display_name) VALUES ($1, $2)", [id, label]);
    return id;
  };

  const tokenId = `tok_${suffix()}`;
  await rows(
    `INSERT INTO tokens (id, network, address, symbol, name, metadata_source)
     VALUES ($1, 'solana-mainnet-beta', $2, 'JUP', 'Jupiter', 'seed')`,
    [tokenId, `addr_${tokenId}`],
  );

  const take = async (opts: { horizonAt?: string; createdAt?: string; verdict?: EvaluationResult | null } = {}) => {
    const id = `take_${suffix()}`;
    const horizonAt = opts.horizonAt ?? HORIZON_AT;
    await rows(
      `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance,
                          horizon_type, horizon_value, horizon_at, invalidation_conditions_json, created_at)
       VALUES ($1, $2, 'human', 'acc_author', 'JUP above 100', 'body', 'bullish',
               'timestamp', $3::text, $3::timestamptz, '[]'::jsonb, $4)`,
      [id, tokenId, horizonAt, opts.createdAt ?? CREATED_AT],
    );
    const verdict = opts.verdict === undefined ? null : opts.verdict;
    if (verdict) await setVerdict(id, verdict);
    return id;
  };

  const setVerdict = async (takeId: string, result: EvaluationResult) => {
    await rows(
      `INSERT INTO take_evaluations
         (id, take_id, evaluation_policy_version, result, methodology_json, evaluated_at)
       VALUES ($1, $2, 'tc-eval-2', $3, '{"policy":"tc-eval-2"}'::jsonb, now())
       ON CONFLICT (take_id, evaluation_policy_version) DO UPDATE SET result = EXCLUDED.result`,
      [`eval_${suffix()}`, takeId, result],
    );
  };

  const deps: PoolLedgerDeps = {
    store,
    getTake: async (takeId) => {
      const found = await rows("SELECT id, horizon_at, created_at FROM takes WHERE id = $1", [takeId]);
      if (found.length === 0) return undefined;
      return {
        id: String(found[0].id),
        horizon_at: new Date(found[0].horizon_at as string).toISOString(),
        created_at: new Date(found[0].created_at as string).toISOString(),
      };
    },
    getEvaluation: async (takeId) => {
      const found = await rows(
        "SELECT result FROM take_evaluations WHERE take_id = $1 ORDER BY evaluated_at DESC LIMIT 1",
        [takeId],
      );
      return found.length === 0 ? undefined : { result: found[0].result as EvaluationResult };
    },
    now: () => clock.value,
  };

  return { store, deps, clock, take, account, verdict: setVerdict, rows, close };
}

async function withLedger(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await harness();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

const at = (iso: string) => Date.parse(iso);

/* ------------------------------------------------------------------- cutoff */

test("the cutoff window is min(25% of the Take's horizon, 24h)", () => {
  const week = depositWindow({ horizon_at: HORIZON_AT, created_at: CREATED_AT });
  assert.equal(week.horizonDurationMs, 7 * 24 * 3_600_000);
  assert.equal(week.cutoffWindowMs, MAX_CUTOFF_MS, "25% of 7d is 42h, so the 24h cap applies");
  assert.equal(week.cutoffAt, CUTOFF_AT);

  const day = depositWindow({
    horizon_at: "2026-12-02T00:00:00.000Z",
    created_at: "2026-12-01T00:00:00.000Z",
  });
  assert.equal(day.cutoffWindowMs, 6 * 3_600_000, "25% of a 1-day horizon is 6h");
  assert.equal(day.cutoffAt, "2026-12-01T18:00:00.000Z");

  const twoHours = depositWindow({
    horizon_at: "2026-12-01T02:00:00.000Z",
    created_at: "2026-12-01T00:00:00.000Z",
  });
  assert.equal(twoHours.cutoffWindowMs, 30 * 60_000);

  const year = depositWindow({
    horizon_at: "2027-12-01T00:00:00.000Z",
    created_at: "2026-12-01T00:00:00.000Z",
  });
  assert.equal(year.cutoffWindowMs, MAX_CUTOFF_MS, "never more than 24h, however long the horizon");

  assert.equal(settleDueAt(HORIZON_AT), SETTLES_AT);
  assert.equal(DISPUTE_WINDOW_MS, 72 * 3_600_000);
  assert.equal(RAKE_BPS, 2_000);
});

/* ----------------------------------------------------------------- deposits */

test("a deposit is recorded as a row and counted on both sides", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take();
    const alice = await h.account("alice");
    const bob = await h.account("bob");

    const first = await deposit({ takeId, accountId: alice, side: "yes", amount: "25.500000" }, h.deps);
    assert.equal(first.ok, true);
    assert.equal(first.ok && first.cutoffAt, CUTOFF_AT);

    const second = await deposit({ takeId, accountId: alice, side: "yes", amount: "4.5" }, h.deps);
    assert.equal(second.ok, true, "an account may add to a side more than once");

    const hedge = await deposit({ takeId, accountId: alice, side: "no", amount: "10" }, h.deps);
    assert.equal(hedge.ok, true, "an account may hold both sides: a self-hedge costs the rake");

    await deposit({ takeId, accountId: bob, side: "no", amount: "0.000001" }, h.deps);

    const state = await poolState(takeId, h.deps);
    assert.equal(state.yes.total, "30.000000");
    assert.equal(state.yes.depositCount, 2);
    assert.equal(state.no.total, "10.000001");
    assert.equal(state.no.depositCount, 2);
    assert.equal(state.pot, "40.000001");
    assert.equal(state.yes.lockedAt, CUTOFF_AT);

    const stored = await listDeposits(takeId, h.store);
    assert.equal(stored.length, 4);
    // Ordered by time, then id; every deposit here shares one clock instant.
    assert.deepEqual(
      stored.map((d) => d.amount).sort(),
      ["0.000001", "10.000000", "25.500000", "4.500000"],
    );

    // The aggregate table agrees with the rows it summarises.
    const aggregates = await h.rows("SELECT side, deposit_count, total_amount FROM take_pools WHERE take_id = $1 ORDER BY side", [takeId]);
    assert.equal(aggregates.length, 2);
    assert.equal(Number(aggregates[1].deposit_count), 2);
    assert.equal(formatAmount(parseAmount(String(aggregates[1].total_amount))!), state.yes.total);

    // And it can be rebuilt from the rows without drift.
    const rebuilt = await recomputePoolAggregates(takeId, h.deps);
    assert.equal(rebuilt.pot, state.pot);
    assert.equal(rebuilt.yes.total, state.yes.total);
    assert.equal(rebuilt.no.total, state.no.total);
  });
});

test("a deposit after the cutoff is refused with the closing instant and writes nothing", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take();
    const alice = await h.account("alice");

    h.clock.value = at(CUTOFF_AT);
    const atCutoff = await deposit({ takeId, accountId: alice, side: "yes", amount: "5" }, h.deps);
    assert.equal(atCutoff.ok, true, "the cutoff instant itself is still open");

    h.clock.value = at(CUTOFF_AT) + 1;
    const refused = await deposit({ takeId, accountId: alice, side: "yes", amount: "5" }, h.deps);
    assert.equal(refused.ok, false);
    assert.equal(refused.ok === false && refused.code, "deposits_closed");
    assert.equal(refused.ok === false && refused.code === "deposits_closed" ? refused.closedAt : null, CUTOFF_AT);
    assert.equal(refused.ok === false && refused.code === "deposits_closed" ? refused.horizonAt : null, HORIZON_AT);

    h.clock.value = at(HORIZON_AT) + 3_600_000;
    const late = await deposit({ takeId, accountId: alice, side: "no", amount: "100" }, h.deps);
    assert.equal(late.ok === false && late.code, "deposits_closed");

    const stored = await listDeposits(takeId, h.store);
    assert.equal(stored.length, 1, "only the accepted deposit exists");
    assert.equal(stored[0].amount, "5.000000");
  });
});

test("an amount that is not a positive six-decimal number is refused", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take();
    const alice = await h.account("alice");
    for (const amount of ["0", "-5", "0.0000001", "abc", "", "1e6", "1,5"]) {
      const outcome = await deposit({ takeId, accountId: alice, side: "yes", amount }, h.deps);
      assert.equal(outcome.ok, false, `"${amount}" must not be deposited`);
      assert.equal(outcome.ok === false && outcome.code, "invalid_amount");
    }
    const badSide = await deposit({ takeId, accountId: alice, side: "maybe", amount: "5" }, h.deps);
    assert.equal(badSide.ok === false && badSide.code, "invalid_side");
    assert.equal((await listDeposits(takeId, h.store)).length, 0);
    assert.equal(parseAmount("1.5"), 1_500_000);
    assert.equal(formatAmount(1_500_000), "1.500000");
  });
});

/* --------------------------------------------------------------- settlement */

test("the settlement opens pending at the horizon and pays nothing", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const alice = await h.account("alice");
    await deposit({ takeId, accountId: alice, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: alice, side: "no", amount: "10" }, h.deps);

    h.clock.value = at(HORIZON_AT) - 1;
    const early = await openSettlement(takeId, h.deps);
    assert.equal(early.status, "not_due");

    h.clock.value = at(HORIZON_AT);
    const opened = await openSettlement(takeId, h.deps);
    assert.equal(opened.status, "pending");
    assert.equal(opened.status === "pending" ? opened.created : null, true);
    const pending = (await settlementFor(takeId, h.store))!;
    assert.equal(pending.status, "pending");
    assert.equal(pending.settles_at, SETTLES_AT);
    assert.equal(pending.settled_at, null);
    assert.equal(pending.winning_side, "yes");
    assert.equal(pending.distribution, null);
    assert.equal(pending.swept_amount, null);
    assert.equal(pending.rake_amount, null);

    // Opening twice is idempotent and still writes nothing.
    const again = await openSettlement(takeId, h.deps);
    assert.equal(again.status, "pending");
    assert.equal(again.status === "pending" ? again.created : null, false);

    const stillPending = (await settlementFor(takeId, h.store))!;
    assert.equal(stillPending.distribution, null, "nothing has been paid while pending");
  });
});

test("no evaluation means no settlement: the verdict is consumed, never guessed", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take();
    const alice = await h.account("alice");
    await deposit({ takeId, accountId: alice, side: "yes", amount: "10" }, h.deps);

    h.clock.value = at(HORIZON_AT) + 60_000;
    const outcome = await openSettlement(takeId, h.deps);
    assert.equal(outcome.status, "awaiting_verdict");
    assert.equal(await settlementFor(takeId, h.store), null, "no row is written without a verdict");
  });
});

test("nothing is paid until the dispute window closes", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const winner = await h.account("winner");
    const loser = await h.account("loser");
    await deposit({ takeId, accountId: winner, side: "yes", amount: "50" }, h.deps);
    await deposit({ takeId, accountId: loser, side: "no", amount: "50" }, h.deps);

    h.clock.value = at(HORIZON_AT);
    await openSettlement(takeId, h.deps);

    h.clock.value = at(SETTLES_AT) - 1;
    const early = await settle(takeId, h.deps);
    assert.equal(early.status, "dispute_window_open");
    assert.equal((await settlementFor(takeId, h.store))!.status, "pending");

    h.clock.value = at(SETTLES_AT);
    const done = await settle(takeId, h.deps);
    assert.equal(done.status, "settled");
    assert.equal(done.status === "settled" ? done.changed : null, true);

    const row = await h.rows("SELECT status, settled_at FROM pool_settlements WHERE take_id = $1", [takeId]);
    assert.equal(row[0].status, "settled");
    assert.equal(new Date(row[0].settled_at as string).toISOString(), new Date(at(SETTLES_AT)).toISOString());

    // Settling twice does not pay twice.
    h.clock.value = at(SETTLES_AT) + 86_400_000;
    const repeat = await settle(takeId, h.deps);
    assert.equal(repeat.status, "settled");
    assert.equal(repeat.status === "settled" ? repeat.changed : null, false);
  });
});

/* ------------------------------------------------- 80/20 distribution, both ways */

test("the Take is right: 80% of the losing side is distributed pro-rata, 20% is raked", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const author = await h.account("author");
    const endorser = await h.account("endorser");
    const challenger = await h.account("challenger");

    await deposit({ takeId, accountId: author, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: endorser, side: "yes", amount: "30" }, h.deps);
    await deposit({ takeId, accountId: challenger, side: "no", amount: "50" }, h.deps);

    h.clock.value = at(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    h.clock.value = at(SETTLES_AT);
    const outcome = await settle(takeId, h.deps);
    assert.equal(outcome.status, "settled");

    const settlement = (await settlementFor(takeId, h.store))!;
    assert.equal(settlement.status, "settled");
    assert.equal(settlement.outcome, "met");
    assert.equal(settlement.winning_side, "yes");
    assert.equal(settlement.swept_amount, "40.000000", "80% of the losing 50");
    assert.equal(settlement.rake_amount, "10.000000", "20% of the losing 50");

    const payouts = settlement.distribution!.payouts;
    assert.deepEqual(payouts, [
      { account_id: author, deposited: "10.000000", swept_share: "10.000000", payout: "20.000000" },
      { account_id: endorser, deposited: "30.000000", swept_share: "30.000000", payout: "60.000000" },
    ]);
    assert.deepEqual(settlement.distribution!.forfeited, [{ account_id: challenger, deposited: "50.000000" }]);

    const paid = payouts.reduce((sum, p) => sum + parseAmount(p.payout)!, 0);
    assert.equal(paid + parseAmount(settlement.rake_amount!)!, parseAmount(settlement.distribution!.totals.pot)!);
  });
});

test("the Take is wrong: the same 80/20 applies to the bullish side", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "not_met" });
    const author = await h.account("author");
    const challenger = await h.account("challenger");

    await deposit({ takeId, accountId: author, side: "yes", amount: "50" }, h.deps);
    await deposit({ takeId, accountId: challenger, side: "no", amount: "10" }, h.deps);

    h.clock.value = at(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    h.clock.value = at(SETTLES_AT);
    await settle(takeId, h.deps);

    const settlement = (await settlementFor(takeId, h.store))!;
    assert.equal(settlement.winning_side, "no");
    assert.equal(settlement.swept_amount, "40.000000");
    assert.equal(settlement.rake_amount, "10.000000");
    assert.deepEqual(settlement.distribution!.payouts, [
      { account_id: challenger, deposited: "10.000000", swept_share: "40.000000", payout: "50.000000" },
    ]);
    const paid = parseAmount(settlement.distribution!.payouts[0].payout)!;
    assert.equal(paid + parseAmount(settlement.rake_amount!)!, 60_000_000);
  });
});

test("asymmetric 10 against 90: 72 distributed, 18 raked, nothing created or destroyed", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const small = await h.account("small");
    const big = await h.account("big");
    await deposit({ takeId, accountId: small, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: big, side: "no", amount: "90" }, h.deps);

    h.clock.value = at(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    h.clock.value = at(SETTLES_AT);
    await settle(takeId, h.deps);

    const settlement = (await settlementFor(takeId, h.store))!;
    assert.equal(settlement.swept_amount, "72.000000");
    assert.equal(settlement.rake_amount, "18.000000");
    assert.equal(settlement.distribution!.totals.pot, "100.000000");
    assert.deepEqual(settlement.distribution!.payouts, [
      { account_id: small, deposited: "10.000000", swept_share: "72.000000", payout: "82.000000" },
    ]);
    assert.equal(parseAmount("82.000000")! + parseAmount("18.000000")!, parseAmount("100.000000")!);
  });
});

/* ------------------------------------------------------------------- refunds */

for (const verdict of ["inconclusive", "not_evaluable"] as const) {
  test(`an unresolvable verdict (${verdict}) refunds every deposit in full and rakes nothing`, async () => {
    await withLedger(async (h) => {
      const takeId = await h.take({ verdict });
      const author = await h.account("author");
      const challenger = await h.account("challenger");
      const third = await h.account("third");

      await deposit({ takeId, accountId: author, side: "yes", amount: "10" }, h.deps);
      await deposit({ takeId, accountId: author, side: "yes", amount: "2.5" }, h.deps);
      await deposit({ takeId, accountId: challenger, side: "no", amount: "33.333333" }, h.deps);
      await deposit({ takeId, accountId: third, side: "no", amount: "0.000001" }, h.deps);

      h.clock.value = at(HORIZON_AT);
      const opened = await openSettlement(takeId, h.deps);
      assert.equal(opened.status, "pending");
      h.clock.value = at(SETTLES_AT);
      const outcome = await settle(takeId, h.deps);
      assert.equal(outcome.status, "refunded");

      const settlement = (await settlementFor(takeId, h.store))!;
      assert.equal(settlement.status, "refunded");
      assert.equal(settlement.outcome, verdict);
      assert.equal(settlement.winning_side, null, "nobody wins an unresolvable Take");
      assert.equal(settlement.swept_amount, "0.000000");
      assert.equal(settlement.rake_amount, "0.000000");
      assert.equal(settlement.reason, `unresolvable:${verdict}`);

      const refunds = settlement.distribution!.refunds;
      assert.deepEqual(refunds, [
        { account_id: author, deposited: "12.500000", refund: "12.500000" },
        { account_id: challenger, deposited: "33.333333", refund: "33.333333" },
        { account_id: third, deposited: "0.000001", refund: "0.000001" },
      ]);
      const returned = refunds.reduce((sum, r) => sum + parseAmount(r.refund)!, 0);
      assert.equal(returned, parseAmount("45.833334")!, "every unit comes back");
      assert.equal(settlement.distribution!.payouts.length, 0, "a refund pays no one a share");
      assert.equal(settlement.distribution!.forfeited.length, 0);
    });
  });
}

test("a winning side with no deposits refunds rather than keeping the losing side", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const pessimist = await h.account("pessimist");
    await deposit({ takeId, accountId: pessimist, side: "no", amount: "20" }, h.deps);

    h.clock.value = at(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    h.clock.value = at(SETTLES_AT);
    await settle(takeId, h.deps);

    const settlement = (await settlementFor(takeId, h.store))!;
    assert.equal(settlement.status, "refunded");
    assert.equal(settlement.reason, "no_winning_deposits");
    assert.equal(settlement.rake_amount, "0.000000");
    assert.deepEqual(settlement.distribution!.refunds, [
      { account_id: pessimist, deposited: "20.000000", refund: "20.000000" },
    ]);
  });
});

/* ------------------------------------------------------- corrections in window */

test("a verdict corrected inside the window settles on the corrected reading", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const bull = await h.account("bull");
    const bear = await h.account("bear");
    await deposit({ takeId, accountId: bull, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: bear, side: "no", amount: "30" }, h.deps);

    h.clock.value = at(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    const opened = (await settlementFor(takeId, h.store))!;
    assert.equal(opened.outcome, "met");
    assert.equal(opened.winning_side, "yes");

    // The evaluation is corrected before the window closes.
    h.clock.value = at(HORIZON_AT) + 12 * 3_600_000;
    await h.verdict(takeId, "not_met");
    assert.equal((await settlementFor(takeId, h.store))!.status, "pending", "the correction alone pays nothing");

    h.clock.value = at(SETTLES_AT);
    const outcome = await settle(takeId, h.deps);
    assert.equal(outcome.status, "settled");

    const settlement = (await settlementFor(takeId, h.store))!;
    assert.equal(settlement.outcome, "not_met", "settled on the final reading");
    assert.equal(settlement.opened_on_outcome, "met", "the reading it was opened on is kept");
    assert.equal(settlement.winning_side, "no");
    assert.deepEqual(settlement.distribution!.payouts, [
      { account_id: bear, deposited: "30.000000", swept_share: "8.000000", payout: "38.000000" },
    ]);
    assert.equal(settlement.swept_amount, "8.000000");
    assert.equal(settlement.rake_amount, "2.000000");
  });
});

test("a verdict that only appears inside the window still settles on it", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "inconclusive" });
    const bull = await h.account("bull");
    await deposit({ takeId, accountId: bull, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: bull, side: "no", amount: "10" }, h.deps);

    h.clock.value = at(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    assert.equal((await settlementFor(takeId, h.store))!.winning_side, null, "unresolvable at the horizon");

    h.clock.value = at(HORIZON_AT) + 3_600_000;
    await h.verdict(takeId, "met");
    h.clock.value = at(SETTLES_AT);
    await settle(takeId, h.deps);

    const settlement = (await settlementFor(takeId, h.store))!;
    assert.equal(settlement.status, "settled");
    assert.equal(settlement.opened_on_outcome, "inconclusive");
    assert.equal(settlement.outcome, "met");
    assert.equal(settlement.winning_side, "yes");
    assert.equal(settlement.swept_amount, "8.000000");
  });
});

/* ------------------------------------------------------------ rounding rules */

test("pro-rata allocation is deterministic and conserves every unit", () => {
  // 10 units across three equal claims: 3/3/3 would be 9, so one unit is left over and
  // goes to the first claim in key order ("a", not "b"). None is created, none is lost.
  const even = allocateProRata(10, [
    { key: "b", units: 1 },
    { key: "a", units: 1 },
    { key: "c", units: 1 },
  ]);
  assert.deepEqual(even.shares, [
    { key: "b", units: 3 },
    { key: "a", units: 4 },
    { key: "c", units: 3 },
  ]);
  assert.equal(even.shares.reduce((s, x) => s + x.units, 0), 10);

  // Unequal weights: 7 units over 1, 2 and 4 gives exact shares of 1, 2, 4 and no remainder.
  const exact = allocateProRata(7, [
    { key: "x", units: 1 },
    { key: "y", units: 2 },
    { key: "z", units: 4 },
  ]);
  assert.deepEqual(exact.shares.map((s) => s.units), [1, 2, 4]);

  // Large prime-ish amounts keep the invariant rather than drifting.
  const many = allocateProRata(1_000_003, [
    { key: "a", units: 333_333 },
    { key: "b", units: 333_333 },
    { key: "c", units: 333_334 },
  ]);
  assert.equal(many.shares.reduce((s, x) => s + x.units, 0), 1_000_003);

  // Repeated calls are identical.
  const again = allocateProRata(10, [
    { key: "b", units: 1 },
    { key: "a", units: 1 },
    { key: "c", units: 1 },
  ]);
  assert.deepEqual(again.shares, even.shares);
});

test("a plan never creates or destroys a unit, even at awkward amounts", () => {
  const deposits: PoolDeposit[] = [
    { id: "d1", take_id: "t", account_id: "a1", side: "yes", amount: "0.000001", created_at: "2026-12-01T00:00:00.000Z" },
    { id: "d2", take_id: "t", account_id: "a2", side: "yes", amount: "0.000002", created_at: "2026-12-01T00:00:01.000Z" },
    { id: "d3", take_id: "t", account_id: "a3", side: "yes", amount: "3.333333", created_at: "2026-12-01T00:00:02.000Z" },
    { id: "d4", take_id: "t", account_id: "a4", side: "no", amount: "0.000003", created_at: "2026-12-01T00:00:03.000Z" },
    { id: "d5", take_id: "t", account_id: "a5", side: "no", amount: "7.777777", created_at: "2026-12-01T00:00:04.000Z" },
  ];
  const plan = planSettlement({ outcome: "met", deposits });
  const pot = parseAmount("0.000001")! + parseAmount("0.000002")! + parseAmount("3.333333")! + parseAmount("0.000003")! + parseAmount("7.777777")!;
  const paid = plan.distribution.payouts.reduce((sum, p) => sum + parseAmount(p.payout)!, 0);
  assert.equal(paid + plan.rakeUnits, pot);
  assert.equal(plan.sweptUnits + plan.rakeUnits, parseAmount("7.777780")!);

  // A losing side so small the rake rounds to nothing: everything is swept, nothing raked.
  const tiny = planSettlement({
    outcome: "met",
    deposits: [
      { id: "e1", take_id: "t", account_id: "a1", side: "yes", amount: "1.000000", created_at: "2026-12-01T00:00:00.000Z" },
      { id: "e2", take_id: "t", account_id: "a2", side: "no", amount: "0.000004", created_at: "2026-12-01T00:00:01.000Z" },
    ],
  });
  assert.equal(tiny.rakeUnits, 0, "20% of four units is less than one unit");
  assert.equal(tiny.sweptUnits, 4);
  assert.equal(tiny.distribution.rake, "0.000000");
});

/* -------------------------------------------------------------- the whole row */

test("the ledger for a Take reads back the deposits, the pool and the settlement", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const alice = await h.account("alice");
    const bob = await h.account("bob");
    await deposit({ takeId, accountId: alice, side: "yes", amount: "12.345678" }, h.deps);
    await deposit({ takeId, accountId: bob, side: "no", amount: "7.654322" }, h.deps);
    h.clock.value = at(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    h.clock.value = at(SETTLES_AT);
    await settle(takeId, h.deps);

    const ledger = await ledgerForTake(takeId, h.deps);
    assert.equal(ledger.deposits.length, 2);
    assert.equal(ledger.pool.pot, "20.000000");
    assert.equal(ledger.settlement!.status, "settled");
    assert.equal(ledger.settlement!.distribution!.policy, "tc-pool-1");
    assert.equal(ledger.settlement!.distribution!.kind, "sweep");

    const paid = ledger.settlement!.distribution!.payouts.reduce((s, p) => s + parseAmount(p.payout)!, 0);
    assert.equal(paid + parseAmount(ledger.settlement!.rake_amount!)!, ledger.pool.potUnits);
  });
});

/* ------------------------------------------------------- the reserve behind it */

/**
 * A planner that owes `extraUnits` more than the pool collected.
 *
 * The shipped planner derives its obligations from the same deposit rows the pot sums, so a
 * settlement that owes more than its pot is unreachable through it. That is why it is a
 * guard: this is the only way to force the shortfall it exists for.
 */
function overpayingPlan(extraUnits: number) {
  return (input: { outcome: EvaluationResult; deposits: PoolDeposit[] }): SettlementPlan => {
    const plan = planSettlement(input);
    const [first, ...rest] = plan.distribution.payouts;
    return {
      ...plan,
      distribution: {
        ...plan.distribution,
        payouts: [{ ...first, payout: formatAmount(parseAmount(first.payout)! + extraUnits) }, ...rest],
      },
    };
  };
}

test("the shortfall is what a settlement owes beyond its pot, defined once and floored at zero", () => {
  const deposits: PoolDeposit[] = [
    { id: "d1", take_id: "take_x", account_id: "acc_a", side: "yes", amount: "10.000000", created_at: CREATED_AT },
    { id: "d2", take_id: "take_x", account_id: "acc_b", side: "no", amount: "10.000000", created_at: CREATED_AT },
  ];
  const plan = planSettlement({ outcome: "met", deposits });
  const pot = parseAmount(plan.distribution.totals.pot)!;

  assert.deepEqual(settlementFunding(plan), {
    requiredUnits: pot,
    potUnits: pot,
    shortfallUnits: 0,
    surplusUnits: 0,
  });
  assert.equal(settlementFunding(plan, pot - 5).shortfallUnits, 5, "five units short of the pot");
  assert.equal(settlementFunding(plan, pot + 5).surplusUnits, 5, "five units more than the pot");

  // A settlement that would debit more than it credits is refused, not silently widened.
  assert.throws(() => settlementPostings(plan, "take_x", pot + 5), /surplus of 5/);
});

test("a settlement that owes more than its pot draws the difference from the reserve, and the book still totals zero", async () => {
  await withLedger(async (h) => {
    // A first pool fills the reserve: 10 on yes against 500 on no, verdict met, rake 100.
    const funder = await h.take({ verdict: "met" });
    const bull = await h.account("funder-bull");
    const bear = await h.account("funder-bear");
    await deposit({ takeId: funder, accountId: bull, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId: funder, accountId: bear, side: "no", amount: "500" }, h.deps);

    // A second pool, whose plan will owe five units more than its pot.
    const short = await h.take({ verdict: "met" });
    const winner = await h.account("short-winner");
    const loser = await h.account("short-loser");
    await deposit({ takeId: short, accountId: winner, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId: short, accountId: loser, side: "no", amount: "10" }, h.deps);

    h.clock.value = at(HORIZON_AT);
    await openSettlement(funder, h.deps);
    await openSettlement(short, h.deps);
    h.clock.value = at(SETTLES_AT);

    await settle(funder, h.deps);
    const reserveBefore = await h.rows(
      "SELECT COALESCE(SUM(units), 0) AS total FROM ledger_postings WHERE account_id = 'vault:commons'",
    );
    assert.equal(Number(reserveBefore[0].total), 100_000_000, "the reserve holds the whole rake");

    const outcome = await settle(short, { ...h.deps, planSettlement: overpayingPlan(5_000_000) });
    assert.equal(outcome.status, "settled", "the settlement still pays");

    // The drawing is one posting, from the reserve, in this settlement's own entry.
    const draw = await h.rows(
      "SELECT account_id, role, units FROM ledger_postings WHERE settlement_take_id = $1 AND role = 'draw'",
      [short],
    );
    assert.deepEqual(draw.map((row) => [row.account_id, row.role, Number(row.units)]), [
      ["vault:commons", "draw", -5_000_000],
    ]);

    // The entry still sums to zero, and so does the whole book.
    const entryTotal = await h.rows(
      "SELECT COALESCE(SUM(units), 0) AS total FROM ledger_postings WHERE settlement_take_id = $1",
      [short],
    );
    assert.equal(Number(entryTotal[0].total), 0);
    const book = await h.rows("SELECT COALESCE(SUM(units), 0) AS total FROM ledger_postings");
    assert.equal(Number(book[0].total), 0, "the reserve paying a shortfall creates nothing");

    // The reserve went down by exactly the shortfall, net of the rake this pool credited.
    const reserveAfter = await h.rows(
      "SELECT COALESCE(SUM(units), 0) AS total FROM ledger_postings WHERE account_id = 'vault:commons'",
    );
    assert.equal(Number(reserveAfter[0].total), 100_000_000 + 2_000_000 - 5_000_000);
  });
});

test("a shortfall larger than the reserve refuses to settle, and writes nothing at all", async () => {
  await withLedger(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const winner = await h.account("winner");
    const loser = await h.account("loser");
    await deposit({ takeId, accountId: winner, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: loser, side: "no", amount: "10" }, h.deps);

    h.clock.value = at(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    h.clock.value = at(SETTLES_AT);

    let raised: unknown;
    try {
      await settle(takeId, { ...h.deps, planSettlement: overpayingPlan(5_000_000) });
    } catch (error) {
      raised = error;
    }
    assert.ok(raised instanceof VaultReserveShortfallError, "the settlement fails loudly, it does not pay");
    assert.equal(raised.detail.shortfallUnits, 5_000_000);
    assert.equal(raised.detail.reserveUnits, 0);
    assert.match(raised.message, /refusing to settle/);

    const settlement = (await settlementFor(takeId, h.store))!;
    assert.equal(settlement.status, "pending", "the settlement is still pending, not settled short");
    assert.equal(settlement.distribution, null, "no distribution was written");
    const postings = await h.rows(
      "SELECT COUNT(*) AS n FROM ledger_postings WHERE settlement_take_id = $1",
      [takeId],
    );
    assert.equal(Number(postings[0].n), 0, "no posting landed, so nothing moved");
  });
});
