import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { newDb } from "pg-mem";
import { sweepEnvGate, sweepSettlements, type SweepDeps } from "./ledger-sweep";
import {
  deposit,
  formatAmount,
  parseAmount,
  planSettlement,
  poolLedgerStoreForClient,
  settlementFor,
  settleDueAt,
  type PoolDeposit,
  type PoolLedgerDeps,
  type PoolLedgerStore,
  type SettlementPlan,
  type SettlementRow,
} from "./pool-ledger";
import { testDatabase } from "./test-database";
import type { EvaluationResult } from "./types";

/**
 * The settlement sweep (#68).
 *
 * The ledger in `lib/pool-ledger.ts` was correct and tested, but nothing ever called it
 * on a clock, so a pool stayed `pending` forever in a running app. These assertions are
 * about the sweep alone:
 *
 *   - a Take whose horizon has passed, with deposits and a stored verdict, is opened
 *     `pending` and pays nothing;
 *   - a second identical run in the same minute writes nothing and reports zero changes;
 *   - it settles only once `settles_at` has passed, and a third run is a no-op again;
 *   - a verdict corrected inside the dispute window settles on the final reading while
 *     `opened_on_outcome` keeps the original;
 *   - a Take with no verdict and a Take still before its horizon are skipped, not guessed;
 *   - a Take with no deposits is not swept at all.
 *
 * The arithmetic asserted here is the ledger's, not the sweep's: the sweep decides *when*
 * to call `openSettlement`/`settle` and nothing else.
 *
 * Runs on pg-mem by default; a configured database runs the same assertions against
 * PostgreSQL, in a schema of its own per harness (`lib/test-database.ts`), because the
 * sweep walks every Take that holds a deposit and the counts below are whole-table.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const DB = testDatabase("lib/ledger-sweep.test.ts");
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const CREATED_AT = "2026-12-01T00:00:00.000Z";
const HORIZON_AT = "2026-12-08T00:00:00.000Z";
const SETTLES_AT = settleDueAt(HORIZON_AT);
const DEPOSIT_AT = "2026-12-03T12:00:00.000Z";

interface Harness {
  sweep: SweepDeps;
  clock: { value: number };
  take: (opts?: { horizonAt?: string; verdict?: EvaluationResult | null }) => Promise<string>;
  account: (label: string) => Promise<string>;
  pay: (takeId: string, accountId: string, side: "yes" | "no", amount: string) => Promise<void>;
  verdict: (takeId: string, result: EvaluationResult) => Promise<void>;
  settlement: (takeId: string) => Promise<SettlementRow | null>;
  rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  close: () => Promise<void>;
}

let counter = 0;

async function harness(): Promise<Harness> {
  let store: PoolLedgerStore;
  let rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  let close: () => Promise<void>;

  if (DB.configured) {
    // The sweep is deliberately global — it walks every Take that holds a deposit — so on
    // a real database it is isolated by schema rather than by id. Everything this suite
    // writes lives in its own schema and is dropped with it.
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

  const clock = { value: Date.parse(DEPOSIT_AT) };
  const suffix = () => `${RUN}${(counter += 1)}`;

  const tokenId = `tok_${suffix()}`;
  await rows(
    `INSERT INTO tokens (id, network, address, symbol, name, metadata_source)
     VALUES ($1, 'solana-mainnet-beta', $2, 'JUP', 'Jupiter', 'test')`,
    [tokenId, `addr_${tokenId}`],
  );

  const ledger: PoolLedgerDeps = {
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

  const verdict = async (takeId: string, result: EvaluationResult) => {
    await rows(
      `INSERT INTO take_evaluations
         (id, take_id, evaluation_policy_version, result, methodology_json, evaluated_at)
       VALUES ($1, $2, 'tc-eval-2', $3, '{"policy":"tc-eval-2"}'::jsonb, now())
       ON CONFLICT (take_id, evaluation_policy_version) DO UPDATE SET result = EXCLUDED.result`,
      [`eval_${suffix()}`, takeId, result],
    );
  };

  const take = async (opts: { horizonAt?: string; verdict?: EvaluationResult | null } = {}) => {
    const id = `take_${suffix()}`;
    const horizonAt = opts.horizonAt ?? HORIZON_AT;
    await rows(
      `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance,
                          horizon_type, horizon_value, horizon_at, invalidation_conditions_json, created_at)
       VALUES ($1, $2, 'human', 'acc_author', 'JUP above 100', 'body', 'bullish',
               'timestamp', $3::text, $3::timestamptz, '[]'::jsonb, $4)`,
      [id, tokenId, horizonAt, CREATED_AT],
    );
    if (opts.verdict) await verdict(id, opts.verdict);
    return id;
  };

  const account = async (label: string) => {
    const id = `acc_${label}_${suffix()}`;
    await rows("INSERT INTO accounts (id, display_name) VALUES ($1, $2)", [id, label]);
    return id;
  };

  const pay = async (takeId: string, accountId: string, side: "yes" | "no", amount: string) => {
    const outcome = await deposit({ takeId, accountId, side, amount }, ledger);
    assert.equal(outcome.ok, true, `deposit ${side} ${amount} was refused`);
  };

  return { sweep: { store, ledger }, clock, take, account, pay, verdict, settlement: (id) => settlementFor(id, store), rows, close };
}

async function withSweep(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await harness();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

const at = (iso: string) => Date.parse(iso);

/* ---------------------------------------------------------- opening a pool */

test("a past-horizon Take with deposits is opened pending, and pays nothing", async () => {
  await withSweep(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const alice = await h.account("alice");
    const bob = await h.account("bob");
    await h.pay(takeId, alice, "yes", "10");
    await h.pay(takeId, bob, "no", "90");

    // One hour after the horizon: due to open, nowhere near the 72h dispute window.
    h.clock.value = at(HORIZON_AT) + 3_600_000;
    const report = await sweepSettlements(h.sweep);

    assert.equal(report.scanned, 1);
    assert.equal(report.opened.length, 1);
    assert.equal(report.opened[0].takeId, takeId);
    assert.equal(report.opened[0].outcome, "met");
    assert.equal(report.opened[0].winningSide, "yes");
    assert.equal(report.opened[0].settlesAt, SETTLES_AT);
    assert.equal(report.closed.length, 0);
    assert.equal(report.changes, 1);

    const settlement = await h.settlement(takeId);
    assert.equal(settlement?.status, "pending");
    assert.equal(settlement?.distribution, null, "a pending settlement has no payout to show");
    assert.equal(settlement?.swept_amount, null);
    assert.equal(settlement?.settles_at, SETTLES_AT);
    assert.equal(settlement?.opened_on_outcome, "met");
  });
});

test("a second run in the same minute writes nothing and reports zero changes", async () => {
  await withSweep(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const alice = await h.account("alice");
    const bob = await h.account("bob");
    await h.pay(takeId, alice, "yes", "10");
    await h.pay(takeId, bob, "no", "90");

    h.clock.value = at(HORIZON_AT) + 3_600_000;
    await sweepSettlements(h.sweep);
    const first = await h.settlement(takeId);

    const again = await sweepSettlements(h.sweep);
    assert.equal(again.opened.length, 0);
    assert.equal(again.closed.length, 0);
    assert.equal(again.waiting.length, 1, "it is still inside its dispute window");
    assert.equal(again.changes, 0);

    const second = await h.settlement(takeId);
    assert.deepEqual(second, first, "no column of the settlement changed on the repeat run");
    assert.equal((await h.rows("SELECT take_id FROM pool_settlements")).length, 1, "no second settlement row");
  });
});

/* ----------------------------------------------------------- closing a pool */

test("nothing settles inside the dispute window, and it settles exactly when the window closes", async () => {
  await withSweep(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const alice = await h.account("alice");
    const bob = await h.account("bob");
    await h.pay(takeId, alice, "yes", "10");
    await h.pay(takeId, bob, "no", "90");

    h.clock.value = at(SETTLES_AT) - 1;
    const early = await sweepSettlements(h.sweep);
    assert.equal(early.opened.length, 1, "the settlement opens at the horizon, which has passed");
    assert.equal(early.closed.length, 0, "one millisecond before the window closes is still too early");
    assert.equal(early.waiting.length, 1);
    assert.equal((await h.settlement(takeId))?.status, "pending");

    h.clock.value = at(SETTLES_AT);
    const due = await sweepSettlements(h.sweep);
    assert.equal(due.closed.length, 1);
    assert.equal(due.changes, 1);

    const settlement = await h.settlement(takeId);
    assert.equal(settlement?.status, "settled");
    assert.equal(settlement?.winning_side, "yes");
    assert.equal(settlement?.swept_amount, "72.000000", "80% of the losing 90, swept pro-rata to the winners");
    assert.equal(settlement?.rake_amount, "18.000000");
    assert.equal(settlement?.settled_at, new Date(at(SETTLES_AT)).toISOString());
    assert.equal(settlement?.outcome, settlement?.opened_on_outcome);

    const payouts = settlement!.distribution!.payouts;
    assert.equal(payouts.length, 1);
    assert.equal(payouts[0].payout, "82.000000", "the 10 stake back plus the 72 swept");

    const done = await sweepSettlements(h.sweep);
    assert.equal(done.changes, 0, "settling a settled settlement writes nothing");
    assert.equal(done.closed.length, 0);
    assert.deepEqual(done.skipped.map((s) => s.reason), ["already_settled"]);
    assert.deepEqual(await h.settlement(takeId), settlement, "the settled row is untouched by a later run");
  });
});

test("a verdict corrected inside the window settles on the final reading and keeps the original", async () => {
  await withSweep(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const alice = await h.account("alice");
    const bob = await h.account("bob");
    await h.pay(takeId, alice, "yes", "10");
    await h.pay(takeId, bob, "no", "90");

    h.clock.value = at(HORIZON_AT) + 3_600_000;
    await sweepSettlements(h.sweep);
    assert.equal((await h.settlement(takeId))?.outcome, "met");

    // The verdict is corrected inside the dispute window: the pool must not pay on it.
    await h.verdict(takeId, "not_met");

    h.clock.value = at(SETTLES_AT);
    const report = await sweepSettlements(h.sweep);
    assert.equal(report.closed.length, 1);

    const settlement = await h.settlement(takeId);
    assert.equal(settlement?.status, "settled");
    assert.equal(settlement?.outcome, "not_met", "settled on the reading that stands at the end of the window");
    assert.equal(settlement?.opened_on_outcome, "met", "the original reading is still on the row");
    assert.equal(settlement?.winning_side, "no");
    assert.equal(settlement?.swept_amount, "8.000000", "the losing yes side is 10: 8 swept, 2 raked");
    assert.equal(settlement?.rake_amount, "2.000000");
    assert.equal(settlement?.distribution?.payouts[0].payout, "98.000000", "90 stake back plus 8 swept");
  });
});

test("an unresolvable verdict refunds in full through the sweep, with no rake", async () => {
  await withSweep(async (h) => {
    const takeId = await h.take({ verdict: "inconclusive" });
    const alice = await h.account("alice");
    await h.pay(takeId, alice, "yes", "12.500000");

    h.clock.value = at(SETTLES_AT);
    const report = await sweepSettlements(h.sweep);
    assert.equal(report.closed.length, 1);
    assert.equal(report.closed[0].status, "refunded");
    assert.equal(report.closed[0].swept, "0.000000");
    assert.equal(report.closed[0].rake, "0.000000");
    assert.equal(report.closed[0].reason, "unresolvable:inconclusive");

    const settlement = await h.settlement(takeId);
    assert.equal(settlement?.status, "refunded");
    assert.deepEqual(settlement?.distribution?.refunds.map((r) => r.refund), ["12.500000"]);
  });
});

/* ---------------------------------------------------------------- skipping */

test("a Take with no stored verdict is skipped, never settled on a guess", async () => {
  await withSweep(async (h) => {
    const takeId = await h.take({ verdict: null });
    const alice = await h.account("alice");
    await h.pay(takeId, alice, "yes", "5");

    h.clock.value = at(SETTLES_AT);
    const report = await sweepSettlements(h.sweep);

    assert.equal(report.opened.length, 0);
    assert.equal(report.closed.length, 0);
    assert.equal(report.changes, 0);
    assert.deepEqual(report.skipped.map((s) => s.reason), ["awaiting_verdict"]);
    assert.equal(await h.settlement(takeId), null, "no settlement row exists to settle on");
  });
});

test("a Take whose horizon has not passed is skipped and its pool stays open", async () => {
  await withSweep(async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const alice = await h.account("alice");
    await h.pay(takeId, alice, "yes", "5");

    h.clock.value = at(HORIZON_AT) - 1;
    const report = await sweepSettlements(h.sweep);

    assert.equal(report.changes, 0);
    assert.deepEqual(report.skipped.map((s) => s.reason), ["horizon_not_reached"]);
    assert.equal(await h.settlement(takeId), null);
  });
});

test("a Take with no deposits is not swept at all", async () => {
  await withSweep(async (h) => {
    const funded = await h.take({ verdict: "met" });
    await h.take({ verdict: "met" });
    const alice = await h.account("alice");
    await h.pay(funded, alice, "yes", "5");

    h.clock.value = at(HORIZON_AT) + 3_600_000;
    const report = await sweepSettlements(h.sweep);

    assert.equal(report.scanned, 1, "only the Take that holds a deposit is a pool");
    assert.equal(report.opened.length, 1);
    assert.equal(report.opened[0].takeId, funded);
  });
});

test("one sweep opens and closes as many pools as are due in a single pass", async () => {
  await withSweep(async (h) => {
    const alice = await h.account("alice");
    const bob = await h.account("bob");

    const toOpen = await h.take({ verdict: "met" });
    await h.pay(toOpen, alice, "yes", "1");
    await h.pay(toOpen, bob, "no", "4");

    const toClose = await h.take({ verdict: "not_met" });
    await h.pay(toClose, alice, "yes", "3");
    await h.pay(toClose, bob, "no", "3");

    h.clock.value = at(SETTLES_AT);
    const report = await sweepSettlements(h.sweep);

    assert.equal(report.scanned, 2);
    assert.equal(report.opened.length, 2, "both are opened, including the one opened late");
    assert.equal(report.closed.length, 2, "and both settle in the same pass, without waiting for the next run");
    assert.equal(report.changes, 4);
    assert.equal((await h.settlement(toOpen))?.status, "settled");
    assert.equal((await h.settlement(toClose))?.status, "settled");
  });
});

/* ---------------------------------------------------------------- env gate */

test("the sweep skips when there is no database, and needs nothing else", () => {
  const empty = sweepEnvGate({});
  assert.equal(empty.ready, false);
  assert.deepEqual(empty.missing.map((m) => m.name), ["DATABASE_URL"]);

  const ready = sweepEnvGate({ DATABASE_URL: "postgresql://x" });
  assert.equal(ready.ready, true);

  const noProviderKey = sweepEnvGate({ DATABASE_URL: "postgresql://x", COINGECKO_API_KEY: "" });
  assert.equal(noProviderKey.ready, true, "the sweep reads a stored verdict; it never calls the provider");
});


/* --------------------------------------------------- a shortfall it will not pay */

/** A planner that owes `extraUnits` more than the pool collected, for one Take only. */
function overpayingPlan(takeId: string, extraUnits: number) {
  return (input: { outcome: EvaluationResult; deposits: PoolDeposit[] }): SettlementPlan => {
    const plan = planSettlement(input);
    if (!input.deposits.every((d) => d.take_id === takeId)) return plan;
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

test("a shortfall the reserve cannot cover is refused and reported, and the other pools still settle", async () => {
  await withSweep(async (h) => {
    // The reserve already holds 100 from a settlement written before this run. Its entry is
    // the normal pair of postings, so the book still totals zero, and its Take holds no
    // deposits, so this run does not touch it.
    const earlier = await h.take({ verdict: "met" });
    await h.rows(
      `INSERT INTO ledger_postings (id, settlement_take_id, account_id, role, units, created_at)
       VALUES ($1, $2, 'vault:commons', 'rake', 100000000, now()),
              ($3, $2, $4, 'pot', -100000000, now())`,
      [`post_${RUN}_r`, earlier, `post_${RUN}_p`, `pool:${earlier}`],
    );

    // Two pools settle in this run: one that pays normally, one whose plan owes 150 more than
    // its pot holds, which the reserve of 100 cannot cover.
    const fine = await h.take({ verdict: "met" });
    await h.pay(fine, await h.account("fine-yes"), "yes", "10");
    await h.pay(fine, await h.account("fine-no"), "no", "10");

    const short = await h.take({ verdict: "met" });
    await h.pay(short, await h.account("short-yes"), "yes", "10");
    await h.pay(short, await h.account("short-no"), "no", "10");

    h.clock.value = Date.parse(SETTLES_AT);
    const report = await sweepSettlements({
      store: h.sweep.store,
      ledger: { ...h.sweep.ledger, planSettlement: overpayingPlan(short, 150_000_000) },
    });

    const refused = report.refused.filter((r) => r.takeId === short);
    assert.equal(refused.length, 1, "the sweep names the settlement it refused");
    assert.equal(refused[0].shortfallUnits, 150_000_000);
    assert.ok(refused[0].reserveUnits >= 100_000_000, "the report carries the reserve it measured against");
    assert.match(refused[0].detail, /refusing to settle/);

    // It did not pay, and it did not stop the pool that could pay. `COUNT(*)` comes back as
    // a bigint string, so the comparison is on the number it holds, not the string.
    assert.equal((await h.settlement(short))!.status, "pending");
    const posted = await h.rows("SELECT COUNT(*) AS n FROM ledger_postings WHERE settlement_take_id = $1", [short]);
    assert.equal(Number(posted[0].n), 0, "a refused settlement writes no posting");
    assert.equal((await h.settlement(fine))!.status, "settled");

    // The reserve was debited nothing for the refusal: only the rake the fine pool credited.
    const reserve = await h.rows(
      "SELECT COALESCE(SUM(units), 0) AS total FROM ledger_postings WHERE account_id = 'vault:commons'",
    );
    assert.equal(Number(reserve[0].total), 100_000_000 + 2_000_000);
  });
});
