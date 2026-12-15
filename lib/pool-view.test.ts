import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { newDb } from "pg-mem";
import {
  deposit,
  ledgerForTake,
  poolLedgerStoreForClient,
  settle,
  openSettlement,
  type PoolLedgerDeps,
  type PoolLedgerStore,
} from "./pool-ledger";
import { requestDeposit } from "./pool-deposit";
import {
  NOTIONAL_LABEL,
  PROJECTION_DISCLAIMER,
  displayUnits,
  takePoolView,
  type PoolFigure,
  type TakePoolView,
} from "./pool-view";
import type { EvaluationResult } from "./types";

/**
 * The pool UI's data layer (#64).
 *
 * The panel's honesty rests on two properties, and both are asserted here rather than
 * described in a comment:
 *
 *   - **Every figure is notional, and says so.** Each amount is a `PoolFigure` carrying
 *     the words beside it; this suite walks every figure in every state and fails on one
 *     that lost them, so no amount can reach the page as a bare number.
 *   - **The refusal exists in the API, not only in the UI.** A Take past its cutoff
 *     answers 409 with the instant it closed, and no row is written.
 *
 * It also proves the D-015 boundary structurally: endorsing or challenging a Take cannot
 * create or change a deposit, because neither path reaches a module that can write one,
 * and the ledger's `deposit()` has exactly one caller.
 */

const ROOT = process.cwd();
const schema = fs.readFileSync(path.join(ROOT, "lib", "schema.sql"), "utf8");
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const CREATED_AT = "2026-12-01T00:00:00.000Z";
const HORIZON_AT = "2026-12-08T00:00:00.000Z";
const CUTOFF_AT = "2026-12-07T00:00:00.000Z";
const SETTLES_AT = "2026-12-11T00:00:00.000Z";
const BEFORE_CUTOFF = Date.parse("2026-12-05T00:00:00.000Z");
const AFTER_CUTOFF = Date.parse("2026-12-07T06:00:00.000Z");

let counter = 0;

interface Harness {
  deps: PoolLedgerDeps;
  clock: { value: number };
  take: (opts?: { horizonAt?: string; createdAt?: string; verdict?: EvaluationResult | null }) => Promise<string>;
  account: (label: string) => Promise<string>;
  verdict: (takeId: string, result: EvaluationResult) => Promise<void>;
  depositRows: (takeId: string) => Promise<number>;
  rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
  close: () => Promise<void>;
}

async function harness(clockAt = BEFORE_CUTOFF): Promise<Harness> {
  const mem = newDb();
  mem.public.none(schema);
  const { Pool: MemPool } = mem.adapters.createPg();
  const pool = new MemPool();
  const client = await pool.connect();
  const store: PoolLedgerStore = poolLedgerStoreForClient(client);
  const rows = async (sql: string, params: unknown[] = []) =>
    (await client.query(sql, params as unknown[])).rows as Record<string, unknown>[];

  const clock = { value: clockAt };
  const suffix = () => `${RUN}${(counter += 1)}`;

  const tokenId = `tok_${suffix()}`;
  await rows(
    `INSERT INTO tokens (id, network, address, symbol, name, metadata_source)
     VALUES ($1, 'solana-mainnet-beta', $2, 'JUP', 'Jupiter', 'seed')`,
    [tokenId, `addr_${tokenId}`],
  );

  const account = async (label: string) => {
    const id = `acc_${label}_${suffix()}`;
    await rows("INSERT INTO accounts (id, display_name) VALUES ($1, $2)", [id, label]);
    return id;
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
    if (opts.verdict) await verdict(id, opts.verdict);
    return id;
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

  const depositRows = async (takeId: string) => {
    const found = await rows("SELECT COUNT(*)::int AS n FROM pool_deposits WHERE take_id = $1", [takeId]);
    return Number(found[0].n);
  };

  return { deps, clock, take, account, verdict, depositRows, rows, close: async () => {
    client.release();
    await pool.end();
  } };
}

async function withHarness(clockAt: number, fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await harness(clockAt);
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

async function viewOf(
  h: Harness,
  takeId: string,
  viewerAccountId: string | null,
  nowMs = h.clock.value,
): Promise<TakePoolView> {
  const found = await h.rows("SELECT horizon_at, created_at FROM takes WHERE id = $1", [takeId]);
  const ledger = await ledgerForTake(takeId, h.deps);
  return takePoolView({
    ledger,
    take: {
      horizon_at: new Date(found[0].horizon_at as string).toISOString(),
      created_at: new Date(found[0].created_at as string).toISOString(),
    },
    viewerAccountId,
    nowMs,
  });
}

/** Every figure anywhere in the view, whatever its shape. */
function figuresIn(node: unknown, out: PoolFigure[] = []): PoolFigure[] {
  if (node === null || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const value of node) figuresIn(value, out);
    return out;
  }
  const record = node as Record<string, unknown>;
  if (
    typeof record.value === "string" &&
    typeof record.unit === "string" &&
    typeof record.notional === "string"
  ) {
    out.push(record as unknown as PoolFigure);
    return out;
  }
  for (const value of Object.values(record)) figuresIn(value, out);
  return out;
}

/* ---------------------------------------------------------------- the panel */

test("both sides render the totals and counts the deposit rows produced", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take();
    const a = await h.account("a");
    const b = await h.account("b");
    assert.equal((await deposit({ takeId, accountId: a, side: "yes", amount: "10" }, h.deps)).ok, true);
    assert.equal((await deposit({ takeId, accountId: a, side: "yes", amount: "5" }, h.deps)).ok, true);
    assert.equal((await deposit({ takeId, accountId: b, side: "no", amount: "20" }, h.deps)).ok, true);

    const view = await viewOf(h, takeId, a);
    assert.equal(view.yes.total.value, "15.00");
    assert.equal(view.yes.depositCount, 2);
    assert.equal(view.no.total.value, "20.00");
    assert.equal(view.no.depositCount, 1);
    assert.equal(view.pot.value, "35.00");
    assert.equal(view.yes.potSharePct, 42.86);
    assert.equal(view.no.potSharePct, 57.14);
    assert.equal(view.cutoff.state, "open");
    assert.equal(view.cutoff.at, CUTOFF_AT);
  });
});

test("every figure in every state carries the notional words", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take();
    const a = await h.account("a");
    const b = await h.account("b");
    await deposit({ takeId, accountId: a, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: b, side: "no", amount: "20" }, h.deps);

    const states: { name: string; view: TakePoolView }[] = [];
    states.push({ name: "open, with a position", view: await viewOf(h, takeId, a) });

    // closed: past the cutoff, before the horizon
    h.clock.value = AFTER_CUTOFF;
    states.push({ name: "closed", view: await viewOf(h, takeId, a) });

    // pending: at the horizon, settlement opened on a stored verdict
    h.clock.value = Date.parse(HORIZON_AT);
    await h.verdict(takeId, "met");
    assert.equal((await openSettlement(takeId, h.deps)).status, "pending");
    states.push({ name: "pending", view: await viewOf(h, takeId, a) });

    // settled: after the dispute window
    h.clock.value = Date.parse(SETTLES_AT);
    assert.equal((await settle(takeId, h.deps)).status, "settled");
    states.push({ name: "settled", view: await viewOf(h, takeId, a) });

    // refunded: an unresolvable verdict on a second Take
    const refundTake = await h.take({ verdict: "inconclusive" });
    await deposit({ takeId: refundTake, accountId: a, side: "yes", amount: "4" }, h.deps);
    await deposit({ takeId: refundTake, accountId: b, side: "no", amount: "6" }, h.deps);
    h.clock.value = Date.parse(HORIZON_AT);
    assert.equal((await openSettlement(refundTake, h.deps)).status, "pending");
    h.clock.value = Date.parse(SETTLES_AT);
    assert.equal((await settle(refundTake, h.deps)).status, "refunded");
    states.push({ name: "refunded", view: await viewOf(h, refundTake, a) });

    for (const state of states) {
      const figures = figuresIn(state.view);
      assert.ok(figures.length >= 5, `${state.name}: only ${figures.length} figures found, so the walk proves little`);
      for (const figure of figures) {
        assert.equal(
          figure.notional,
          NOTIONAL_LABEL,
          `${state.name}: a figure (${figure.value}) is printed without the notional words`,
        );
        assert.equal(figure.unit, "notional USDC");
      }
    }
  });
});

test("a viewer sees their own position and pro-rata share", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take();
    const a = await h.account("a");
    const b = await h.account("b");
    await deposit({ takeId, accountId: a, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: b, side: "yes", amount: "30" }, h.deps);
    await deposit({ takeId, accountId: b, side: "no", amount: "20" }, h.deps);

    const view = await viewOf(h, takeId, a);
    assert.equal(view.position.signedIn, true);
    assert.equal(view.position.sides.length, 1);
    assert.equal(view.position.sides[0].side, "yes");
    assert.equal(view.position.sides[0].deposited.value, "10.00");
    assert.equal(view.position.sides[0].sideSharePct, 25);
    assert.equal(view.position.sides[0].potSharePct, 16.67);
    assert.equal(view.position.total.value, "10.00");

    const anonymous = await viewOf(h, takeId, null);
    assert.equal(anonymous.position.signedIn, false);
    assert.equal(anonymous.position.sides.length, 0);
    assert.equal(anonymous.position.total.value, "0.00");
    assert.equal(anonymous.projections.length, 0, "a signed-out reader gets no payout preview");
  });
});

test("a payout projection is the ledger's own settlement arithmetic, labelled a projection", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take();
    const a = await h.account("a");
    const b = await h.account("b");
    await deposit({ takeId, accountId: a, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: b, side: "no", amount: "20" }, h.deps);

    const view = await viewOf(h, takeId, a);
    assert.equal(view.projections.length, 1);
    const projection = view.projections[0];
    assert.equal(projection.winningSide, "yes");
    assert.match(projection.headline, /Projection/);
    assert.equal(projection.disclaimer, PROJECTION_DISCLAIMER);
    assert.match(projection.disclaimer, /not a balance/);
    // 20 on the losing side: 4 raked, 16 swept, so the only yes depositor is credited 26.
    assert.equal(projection.rake.value, "4.00");
    assert.equal(projection.sweptShare.value, "16.00");
    assert.equal(projection.payout.value, "26.00");
    assert.equal(projection.forfeitedIfOtherSideLost, null);

    assert.equal(projection.rakeVault.account, "vault:commons", "a projection names where its rake goes");
    assert.equal(projection.rakeVault.label, "Commons vault");

    // Nothing on the panel is named a balance: the words are what keep it honest.
    for (const key of Object.keys(view)) {
      assert.equal(/balance/i.test(key), false, `the view exposes "${key}", which reads as a balance`);
    }
  });
});

/* --------------------------------------------------------------- the cutoff */

test("a Take past its cutoff reports closed, with the instant it closed", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take();
    const a = await h.account("a");
    await deposit({ takeId, accountId: a, side: "yes", amount: "10" }, h.deps);

    const open = await viewOf(h, takeId, a);
    assert.equal(open.cutoff.state, "open");

    h.clock.value = AFTER_CUTOFF;
    const closed = await viewOf(h, takeId, a);
    assert.equal(closed.cutoff.state, "closed");
    assert.equal(closed.cutoff.at, CUTOFF_AT);
    assert.equal(closed.cutoff.windowHours, 24);
    assert.equal(closed.cutoff.closesInMs, 0);
  });
});

test("the API refuses a deposit after the cutoff with the closing instant, and writes nothing", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take();
    const a = await h.account("a");

    const accepted = await requestDeposit({ takeId, accountId: a, body: { side: "yes", amount: "10" } }, h.deps);
    assert.equal(accepted.status, 201);
    assert.equal(accepted.body.ok, true);
    assert.equal(accepted.body.notional, NOTIONAL_LABEL);
    assert.equal(await h.depositRows(takeId), 1);

    h.clock.value = AFTER_CUTOFF;
    const refused = await requestDeposit({ takeId, accountId: a, body: { side: "no", amount: "5" } }, h.deps);
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "deposits_closed");
    assert.equal(refused.body.closedAt, CUTOFF_AT);
    assert.equal(refused.body.notional, NOTIONAL_LABEL);
    assert.match(String(refused.body.error), /deposits closed at/);
    assert.equal(await h.depositRows(takeId), 1, "a refused deposit must not write a row");
  });
});

test("the API refuses a zero, a sub-unit amount and an unknown side", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take();
    const a = await h.account("a");

    const zero = await requestDeposit({ takeId, accountId: a, body: { side: "yes", amount: "0" } }, h.deps);
    assert.equal(zero.status, 400);
    assert.equal(zero.body.code, "invalid_amount");

    const fine = await requestDeposit({ takeId, accountId: a, body: { side: "yes", amount: "1.0000001" } }, h.deps);
    assert.equal(fine.status, 400);
    assert.equal(fine.body.code, "invalid_amount");

    const side = await requestDeposit({ takeId, accountId: a, body: { side: "maybe", amount: "1" } }, h.deps);
    assert.equal(side.status, 400);
    assert.equal(side.body.code, "invalid_side");

    const shape = await requestDeposit({ takeId, accountId: a, body: { amount: "1" } }, h.deps);
    assert.equal(shape.status, 400);
    assert.equal(shape.body.code, "invalid_request");

    assert.equal(await h.depositRows(takeId), 0);
  });
});

/* --------------------------------------------------- the settlement sentence */

test("the settlement panel states the tense the horizon earned", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take({ verdict: "met" });

    // Ahead of the horizon: a moment a settlement will open, in the future tense.
    const before = await viewOf(h, takeId, null, Date.parse("2026-12-06T00:00:00.000Z"));
    assert.equal(before.settlement.state, "none");
    assert.match(before.settlement.absentSentence ?? "", /One opens at the horizon \(2026-12-08 00:00 UTC\)/);

    // Two days past the horizon and no settlement row: the hour has gone, so the
    // panel states the fact and names the condition instead of promising the date.
    const after = await viewOf(h, takeId, null, Date.parse("2026-12-10T12:00:00.000Z"));
    assert.equal(after.settlement.state, "none");
    const sentence = after.settlement.absentSentence ?? "";
    assert.match(sentence, /No settlement has opened/);
    assert.match(sentence, /The horizon was 2026-12-08 00:00 UTC and it has passed/);
    assert.doesNotMatch(sentence, /opens at the horizon/, "a date in the past is not a promise");
  });
});

test("no settlement sentence exists once a settlement is on the record", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const a = await h.account("a");
    await deposit({ takeId, accountId: a, side: "yes", amount: "10" }, h.deps);
    h.clock.value = Date.parse(HORIZON_AT);
    assert.equal((await openSettlement(takeId, h.deps)).status, "pending");

    const view = await viewOf(h, takeId, a);
    assert.equal(view.settlement.state, "pending");
    assert.equal(view.settlement.absentSentence, null);
  });
});

/* ------------------------------------------------------------ settlement states */

test("a pending settlement says when it settles and has credited nothing", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const a = await h.account("a");
    const b = await h.account("b");
    await deposit({ takeId, accountId: a, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: b, side: "no", amount: "20" }, h.deps);

    h.clock.value = Date.parse(HORIZON_AT);
    assert.equal((await openSettlement(takeId, h.deps)).status, "pending");

    const view = await viewOf(h, takeId, a);
    assert.equal(view.settlement.state, "pending");
    assert.equal(view.settlement.settlesAt, SETTLES_AT);
    assert.equal(view.settlement.outcome, "met");
    assert.equal(view.settlement.winningSide, "yes");
    assert.equal(view.settlement.swept, null);
    assert.equal(view.settlement.rake, null);
    assert.deepEqual(view.settlement.payouts, []);
    assert.equal(view.settlement.viewerPayout, null);
  });
});

test("a settled Take shows the distribution and the viewer's credit", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const a = await h.account("a");
    const b = await h.account("b");
    await deposit({ takeId, accountId: a, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: b, side: "no", amount: "20" }, h.deps);

    h.clock.value = Date.parse(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    h.clock.value = Date.parse(SETTLES_AT);
    assert.equal((await settle(takeId, h.deps)).status, "settled");

    const view = await viewOf(h, takeId, a);
    assert.equal(view.settlement.state, "settled");
    assert.equal(view.settlement.winningSide, "yes");
    assert.equal(view.settlement.pot?.value, "30.00");
    assert.equal(view.settlement.swept?.value, "16.00");
    assert.equal(view.settlement.rake?.value, "4.00");
    assert.equal(view.settlement.rakeVault?.account, "vault:commons", "the rake names its destination");
    assert.equal(view.settlement.rakeVault?.label, "Commons vault");
    assert.equal(view.settlement.payouts.length, 1);
    assert.equal(view.settlement.payouts[0].label, "you");
    assert.equal(view.settlement.payouts[0].payout.value, "26.00");
    assert.equal(view.settlement.payoutTotal?.value, "26.00");
    assert.equal(view.settlement.viewerPayout?.value, "26.00");

    // The loser's view of the same settlement: swept, no credit, no refund.
    const loser = await viewOf(h, takeId, b);
    assert.equal(loser.settlement.payouts[0].account, a);
    assert.notEqual(loser.settlement.payouts[0].label, "you", "another account's payout is not labelled as yours");
    assert.equal(loser.settlement.viewerPayout, null);
    assert.equal(loser.settlement.viewerForfeit?.value, "20.00");
    assert.equal(loser.projections.length, 0, "a settled pool shows the distribution, not a projection");
  });
});

test("a refunded Take shows the reason the claim could not be resolved", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take({ verdict: "inconclusive" });
    const a = await h.account("a");
    const b = await h.account("b");
    await deposit({ takeId, accountId: a, side: "yes", amount: "12" }, h.deps);
    await deposit({ takeId, accountId: b, side: "no", amount: "18" }, h.deps);

    h.clock.value = Date.parse(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    h.clock.value = Date.parse(SETTLES_AT);
    assert.equal((await settle(takeId, h.deps)).status, "refunded");

    const view = await viewOf(h, takeId, a);
    assert.equal(view.settlement.state, "refunded");
    assert.equal(view.settlement.reasonCode, "unresolvable:inconclusive");
    assert.match(String(view.settlement.reason), /inconclusive/);
    assert.match(String(view.settlement.reason), /refunded in full/);
    assert.equal(view.settlement.rake?.value, "0.00", "a refund takes no rake");
    assert.equal(view.settlement.rakeVault, null, "a refund credits no vault, so it names none");
    assert.equal(view.settlement.swept?.value, "0.00");
    assert.equal(view.settlement.refundTotal?.value, "30.00");
    assert.equal(view.settlement.refunds.length, 2);
    assert.equal(view.settlement.viewerRefund?.value, "12.00");
    assert.equal(view.settlement.viewerPayout, null);
  });
});

test("a verdict corrected inside the dispute window is reported as corrected", async () => {
  await withHarness(BEFORE_CUTOFF, async (h) => {
    const takeId = await h.take({ verdict: "met" });
    const a = await h.account("a");
    const b = await h.account("b");
    await deposit({ takeId, accountId: a, side: "yes", amount: "10" }, h.deps);
    await deposit({ takeId, accountId: b, side: "no", amount: "20" }, h.deps);

    h.clock.value = Date.parse(HORIZON_AT);
    await openSettlement(takeId, h.deps);
    await h.verdict(takeId, "not_met");
    h.clock.value = Date.parse(SETTLES_AT);
    await settle(takeId, h.deps);

    const view = await viewOf(h, takeId, a);
    assert.equal(view.settlement.state, "settled");
    assert.equal(view.settlement.winningSide, "no");
    assert.equal(view.settlement.correctedInWindow, true);
    assert.equal(view.settlement.viewerForfeit?.value, "10.00");
    assert.equal(view.settlement.viewerPayout, null);
  });
});

/* ----------------------------------------------------------------- D-015 */

/** Resolve a module specifier to a file on disk, or null when it is a package. */
function resolveModule(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = path.join(ROOT, specifier.slice(2));
  else if (specifier.startsWith(".")) base = path.resolve(path.dirname(fromFile), specifier);
  else return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function importClosure(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!fs.existsSync(file)) continue;
    const source = fs.readFileSync(file, "utf8");
    const specifiers = [...source.matchAll(/from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)]
      .map((m) => m[1] ?? m[2])
      .filter((s): s is string => typeof s === "string");
    for (const spec of specifiers) {
      const resolved = resolveModule(file, spec);
      if (resolved) queue.push(resolved);
    }
  }
  return seen;
}

test("endorsing or challenging a Take cannot create or change a deposit", () => {
  // A deposit can only be written by `lib/pool-deposit.ts`, and that module can only be
  // reached from the pool route. So an endorsement path that cannot reach either cannot
  // deposit — the boundary is a property of the import graph, not of a promise.
  const writers = new Set(["lib/pool-ledger.ts", "lib/pool-deposit.ts"]);
  const entries = [
    "app/api/takes/[takeId]/endorse/route.ts",
    "app/api/takes/[takeId]/challenges/route.ts",
    "components/take-actions.tsx",
  ];
  for (const rel of entries) {
    const entry = path.join(ROOT, rel);
    assert.ok(fs.existsSync(entry), `${rel} is missing`);
    const closure = importClosure(entry);
    assert.ok(closure.size > 1, `${rel} resolved no imports, so the walk proves nothing`);
    for (const module of closure) {
      const moduleRel = path.relative(ROOT, module).split(path.sep).join("/");
      assert.equal(
        writers.has(moduleRel),
        false,
        `${rel} reaches ${moduleRel}, which can write a notional deposit`,
      );
    }
  }

  // One writer, one caller: scan every non-test source for a call to the ledger's
  // `deposit(`, and require the pool route's module to be the only one.
  const dirs = ["app", "components", "lib", "scripts", "mcp"];
  const callers: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
        const rel = path.relative(ROOT, full).split(path.sep).join("/");
        const source = fs.readFileSync(full, "utf8");
        if (/\bdeposit\(\s*\{/.test(source) && rel !== "lib/pool-ledger.ts") callers.push(rel);
      }
    }
  };
  for (const dir of dirs) walk(path.join(ROOT, dir));

  // lib/pool-deposit.ts is the one request path that calls `deposit()`; the ledger defines
  // it, and the developer dry-run script is the one deliberate exception (it runs against
  // a scratch database and serves no request). Anything else would be a second writer.
  assert.deepEqual(callers.sort(), ["lib/pool-deposit.ts", "scripts/notional-pools-dry-run.ts"]);

  const routeSource = fs.readFileSync(
    path.join(ROOT, "app/api/takes/[takeId]/pool/route.ts"),
    "utf8",
  );
  assert.match(routeSource, /requestDeposit/, "the pool route must go through the one deposit writer");
  assert.equal(
    /\bendorse\(|hasEndorsed|endorsement_count/.test(routeSource),
    false,
    "the pool route must not call an endorsement: a stake and an endorsement are separate actions",
  );
});

test("the panel prints the notional words from the figure, never as a literal of its own", () => {
  const component = fs.readFileSync(path.join(ROOT, "components", "take-pool.tsx"), "utf8");
  // Every amount is rendered through NotionalAmount, which prints figure.notional.
  assert.match(component, /\{figure\.notional\}/);
  assert.match(component, /export function NotionalAmount/);
  assert.equal(
    /no funds are held or transferred/.test(component.replace(/\{figure\.notional\}/g, "")),
    true,
    "the panel also states the rule in prose where the reader decides",
  );
});

test("display keeps ledger precision: trailing zeros trimmed, real digits never rounded", () => {
  assert.equal(displayUnits(10_000_000), "10.00");
  assert.equal(displayUnits(2_666_667), "2.666667");
  assert.equal(displayUnits(1), "0.000001");
  assert.equal(displayUnits(0), "0.00");
});
