import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { newDb } from "pg-mem";
import {
  VAULT_ACCOUNT_ID,
  deposit,
  formatAmount,
  openSettlement,
  parseAmount,
  planSettlement,
  poolLedgerStoreForClient,
  settle,
  type PoolDeposit,
  type PoolLedgerDeps,
  type PoolLedgerStore,
  type SettlementPlan,
} from "./pool-ledger";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { vaultPageView } from "./vault-page";
import { NOTIONAL_LABEL } from "./pool-view";
import { renderedEmDashes } from "./copy-guard";
import { testDatabase } from "./test-database";
import { VaultPageBody } from "../components/ceramic/vault-page-view";
import type { EvaluationResult } from "./types";

/**
 * `/vault`, proved against the rows the page reads (#the vault page).
 *
 * Every assertion here is about a read, not about a rendered string:
 *
 *   - the balance is the sum of the postings made to `vault:commons`, and the
 *     same figure read from the rake postings alone;
 *   - the book total across every posting is zero, because a settlement moves
 *     money between accounts and creates none;
 *   - one settlement's entry adds up on the page the way it added up in the
 *     ledger: the pot is debited, the winning deposits and the rake are credited,
 *     and the four lines sum to zero;
 *   - a refunded settlement contributes nothing, and the page names it as a
 *     refund rather than printing a zero as if it were a contribution;
 *   - a settlement with no rake posts no vault line at all;
 *   - the reserve is measured against the pots of settlements still to pay, and a gap
 *     between the two is printed rather than hidden;
 *   - a shortfall a settlement had to draw from the reserve is a posting the page lists,
 *     and the balance is still the rake less the drawings.
 *
 * The suite runs the real queries on `pg-mem` by default; a configured database runs
 * the same assertions against PostgreSQL, in a schema of its own per harness
 * (`lib/test-database.ts`), so the balance and the drawn total below are that harness's
 * rows and no other's.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const DB = testDatabase("lib/vault-page.test.ts");
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const CREATED_AT = "2026-12-01T00:00:00.000Z";
const HORIZON_AT = "2026-12-08T00:00:00.000Z";
const SETTLES_AT = "2026-12-11T00:00:00.000Z";

/** 18 notional USDC, in base units: 20% of a 90 unit losing side. */
const RAKE_18 = 18_000_000;
/** 10 on yes, 90 on no, verdict `met`: 72 swept to the winner, 18 raked. */
const SWEPT_72 = 72_000_000;
/** What the winner is credited: their own 10 back, plus the 72 swept to them. */
const PAYOUT_82 = 82_000_000;
const POT_100 = 100_000_000;

interface Harness {
  store: PoolLedgerStore;
  deps: PoolLedgerDeps;
  clock: { value: number };
  tokenId: string;
  take: (verdict?: EvaluationResult) => Promise<string>;
  account: (label: string) => Promise<string>;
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

  const take = async (verdict?: EvaluationResult) => {
    const id = `take_${suffix()}`;
    await rows(
      `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance,
                          horizon_type, horizon_value, horizon_at, invalidation_conditions_json, created_at)
       VALUES ($1, $2, 'human', 'acc_author', 'JUP above 100', 'body', 'bullish',
               'timestamp', $3::text, $3::timestamptz, '[]'::jsonb, $4)`,
      [id, tokenId, HORIZON_AT, CREATED_AT],
    );
    if (verdict) {
      await rows(
        `INSERT INTO take_evaluations
           (id, take_id, evaluation_policy_version, result, methodology_json, evaluated_at)
         VALUES ($1, $2, 'tc-eval-2', $3, '{"policy":"tc-eval-2"}'::jsonb, now())
         ON CONFLICT (take_id, evaluation_policy_version) DO UPDATE SET result = EXCLUDED.result`,
        [`eval_${suffix()}`, id, verdict],
      );
    }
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

  return { store, deps, clock, tokenId, take, account, rows, close };
}

async function withVault(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await harness();
  try {
    await fn(h);
  } finally {
    // This suite asserts totals across the whole book, so it cleans up after
    // itself: on a shared PostgreSQL database a later run would otherwise read
    // the earlier run's postings. Deleting the Takes cascades to their
    // settlements and their ledger lines.
    await h
      .rows("DELETE FROM takes WHERE id LIKE $1", [`take_${RUN}%`])
      .catch(() => undefined);
    await h.rows("DELETE FROM accounts WHERE id LIKE $1", [`acc_%${RUN}%`]).catch(() => undefined);
    await h.rows("DELETE FROM tokens WHERE id LIKE $1", [`tok_${RUN}%`]).catch(() => undefined);
    await h.close();
  }
}

async function settledPool(h: Harness, verdict: EvaluationResult = "met") {
  h.clock.value = Date.parse(CREATED_AT) + 24 * 3_600_000;
  const takeId = await h.take(verdict);
  const winner = await h.account("winner");
  const loser = await h.account("loser");
  assert.equal((await deposit({ takeId, accountId: winner, side: "yes", amount: "10" }, h.deps)).ok, true);
  assert.equal((await deposit({ takeId, accountId: loser, side: "no", amount: "90" }, h.deps)).ok, true);
  h.clock.value = Date.parse(HORIZON_AT);
  assert.equal((await openSettlement(takeId, h.deps)).status, "pending");
  h.clock.value = Date.parse(SETTLES_AT);
  return { takeId, winner, loser, outcome: await settle(takeId, h.deps) };
}

/* ------------------------------------------------------------------- empty */

test("an empty vault reads zero from its own postings and names the absence", async () => {
  await withVault(async (h) => {
    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });

    assert.equal(view.balanceUnits, 0);
    assert.equal(view.contributionCount, 0);
    assert.deepEqual(view.contributions, []);
    assert.deepEqual(view.refunds, []);
    assert.equal(view.firstCreditedAt, null, "nothing has credited it, so there is no 'accruing since'");
    assert.equal(view.balanceMatchesRoles, true, "0 read twice is still 0");
    assert.equal(view.bookBalances, true);
    assert.equal(view.postingCount, 0);
    assert.equal(view.notional, "notional, no funds are held or transferred");
  });
});

/* ------------------------------------------------------------ one settlement */

test("a settled pool credits the vault, and its entry adds up the way the ledger wrote it", async () => {
  await withVault(async (h) => {
    const { takeId } = await settledPool(h);
    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });

    assert.equal(view.contributionCount, 1);
    const entry = view.contributions[0];
    assert.equal(entry.takeId, takeId);
    assert.equal(entry.title, "JUP above 100");
    assert.equal(entry.symbol, "JUP");
    assert.equal(entry.href, `/take/${takeId}`);
    assert.equal(entry.balances, true, "the four lines sum to zero");
    assert.equal(entry.entryTotalUnits, 0);

    // The pot is debited, the winning deposit and the rake are credited, and the
    // pot line equals those two credits. This is the page's arithmetic, checked
    // against the stored rows rather than against a constant.
    const roles = entry.entries.map((e) => e.role);
    assert.deepEqual(roles, ["pot", "payout", "rake"]);
    const pot = entry.entries.find((e) => e.role === "pot")!;
    const payout = entry.entries.find((e) => e.role === "payout")!;
    const rake = entry.entries.find((e) => e.role === "rake")!;
    assert.equal(pot.signedUnits, -POT_100, "the pot line is a debit");
    assert.equal(pot.debit, true);
    assert.equal(payout.signedUnits, PAYOUT_82);
    assert.equal(payout.signedUnits, 10_000_000 + SWEPT_72, "own deposit plus the swept share");
    assert.equal(rake.signedUnits, RAKE_18);
    assert.equal(rake.accountId, VAULT_ACCOUNT_ID);
    assert.equal(Math.abs(pot.signedUnits), payout.signedUnits + rake.signedUnits);

    assert.equal(pot.figure.value, "100.00");
    assert.equal(rake.figure.value, "18.00");
    assert.equal(rake.figure.notional, "notional, no funds are held or transferred");

    // The pool the rake came from is named by the account the pot line is posted to.
    assert.equal(pot.accountId, `pool:${takeId}`);
    assert.equal(entry.status, "settled");
    assert.equal(entry.payoutCount, 1);
    assert.equal(entry.payoutTotal.value, "82.00");
  });
});

test("the balance equals the rake credited, read two different ways", async () => {
  await withVault(async (h) => {
    await settledPool(h);
    await settledPool(h);
    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });

    assert.equal(view.contributionCount, 2);
    assert.equal(view.balanceUnits, RAKE_18 * 2);
    assert.equal(view.rakeCreditedUnits, RAKE_18 * 2);
    assert.equal(view.balanceMatchesRoles, true);

    // The same money as `pool_settlements` stores it: a second, independent read.
    const stored = await h.rows(
      "SELECT COALESCE(SUM(rake_amount), 0)::text AS total FROM pool_settlements WHERE status = 'settled'",
    );
    assert.equal(Number(stored[0].total) * 1_000_000, view.balanceUnits);
  });
});

test("the book total is zero across every posting, and the postings are counted", async () => {
  await withVault(async (h) => {
    await settledPool(h);
    await settledPool(h, "not_met");
    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });

    const total = await h.rows("SELECT COALESCE(SUM(units), 0)::text AS total, COUNT(*) AS n FROM ledger_postings");
    assert.equal(Number(total[0].total), 0, "a settlement moves money between accounts and creates none");
    assert.equal(view.ledgerTotalUnits, 0);
    assert.equal(view.bookBalances, true);
    assert.equal(view.postingCount, Number(total[0].n));
    assert.equal(view.postingCount, 6, "two settlements, three lines each: one payout, the rake, the pot");
    assert.equal(view.settlementsSettled, 2);
  });
});

/* ----------------------------------------------------------------- refunds */

test("a refunded settlement credits nothing and is named as a refund, not a zero", async () => {
  await withVault(async (h) => {
    const { takeId, outcome } = await settledPool(h, "inconclusive");
    assert.equal(outcome.status, "refunded");

    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });

    assert.equal(view.balanceUnits, 0, "no rake was taken, so the vault gained nothing");
    assert.equal(view.contributionCount, 0);
    assert.deepEqual(view.contributions, [], "a refund is never listed as a contribution");

    // No vault line exists at all: the credit is absent, not zero.
    const vaultLines = await h.rows("SELECT units FROM ledger_postings WHERE account_id = $1", [VAULT_ACCOUNT_ID]);
    assert.deepEqual(vaultLines, []);

    assert.equal(view.refundCount, 1);
    assert.equal(view.settlementsRefunded, 1);
    assert.equal(view.refunds.length, 1);
    assert.equal(view.refunds[0].takeId, takeId);
    assert.match(view.refunds[0].reason, /refunded in full/);
    assert.equal(view.refunds[0].reasonCode, "unresolvable:inconclusive");
  });
});

test("a refund still posts a balanced entry, so the book stays at zero", async () => {
  await withVault(async (h) => {
    await settledPool(h, "inconclusive");
    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });
    assert.equal(view.bookBalances, true);
    assert.equal(view.balanceMatchesRoles, true);
    assert.equal(view.postingCount, 3, "two refund lines and the pot line, and no rake line");
  });
});

/* --------------------------------------------------------------- the display */

test("the page prints a bounded slice and says how many it left out", async () => {
  await withVault(async (h) => {
    for (let i = 0; i < 3; i += 1) await settledPool(h);
    const view = await vaultPageView({
      store: h.store,
      nowMs: Date.parse(SETTLES_AT),
      contributionLimit: 2,
    });
    assert.equal(view.contributionCount, 3, "the count is the query's, not the slice's");
    assert.equal(view.contributions.length, 2);
    assert.equal(view.contributionsTruncated, true);
    // The balance is still the sum of every posting, never of the two shown.
    assert.equal(view.balanceUnits, RAKE_18 * 3);
  });
});

test("an entry that does not balance is reported as not balancing", async () => {
  await withVault(async (h) => {
    const { takeId } = await settledPool(h);
    // A line no settlement would write: a second payout to another account, which
    // makes the entry sum to more than zero. The page must show that, so the check
    // is a read of the rows rather than a constant `true`.
    await h.rows(
      `INSERT INTO ledger_postings (id, settlement_take_id, account_id, role, units, created_at)
       VALUES ($1, $2, 'acc_extra', 'payout', 120000000, now())`,
      [`post_extra_${RUN}`, takeId],
    );
    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });
    assert.equal(view.contributions[0].entryTotalUnits, 120_000_000);
    assert.equal(view.contributions[0].balances, false);
    assert.equal(view.bookBalances, false, "the book stops balancing too, which is the honest read");
    assert.equal(view.balanceMatchesRoles, true, "the vault's own balance is unaffected by a payout line");
  });
});

/* ---------------------------------------------------------------- the markup */

test("every amount on the rendered page carries the notional sentence", async () => {
  await withVault(async (h) => {
    await settledPool(h);
    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });
    const markup = renderToStaticMarkup(createElement(VaultPageBody, { view }));

    // Balance in the headline, three checks, three entry lines, the entry total,
    // and the provenance line that carries it for the page as a whole.
    const labels = markup.split(NOTIONAL_LABEL).length - 1;
    assert.ok(labels >= 8, `expected the sentence beside every amount, found ${labels}`);
    assert.equal(renderedEmDashes(markup), 0, "no em dash in the rendered page");
    assert.ok(markup.includes("notional USDC"), "amounts name their unit");
    assert.ok(markup.includes(`pool:${view.contributions[0].takeId}`), "the pool is named");
    assert.ok(markup.includes("the rake less the drawings is the balance"), "the balance check is printed");
    assert.ok(markup.includes("zero, because a settlement is a transfer between accounts"));
  });
});

test("the rendered page says what the vault does, and what it will never do", async () => {
  await withVault(async (h) => {
    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });
    const markup = renderToStaticMarkup(createElement(VaultPageBody, { view }));
    for (const sentence of [
      // The role the owner corrected: it stands behind settlement and covers a shortfall.
      "It covers a shortfall",
      "the reserve behind settlement",
      "the reserve covers them",
      // The refusals that did not change.
      "It pays nobody",
      "It promises no return",
      "It holds no custody",
      "no funds are held or transferred",
    ]) {
      assert.ok(markup.includes(sentence), `missing: ${sentence}`);
    }
    // The old promise is gone, not merely contradicted elsewhere on the page.
    for (const retired of ["backs no stake", "covers no loss", "It is not a reserve"]) {
      assert.equal(markup.includes(retired), false, `the page still says: ${retired}`);
    }
    assert.ok(markup.includes("No settlement has taken a rake"), "the empty state is named");
    assert.equal(renderedEmDashes(markup), 0);
  });
});

/* --------------------------------------------------- the reserve and its cover */

/** A pool whose settlement has opened and will not pay for 72h: what the reserve stands behind. */
async function pendingPool(h: Harness, verdict: EvaluationResult = "met", yes = "10", no = "90") {
  h.clock.value = Date.parse(CREATED_AT) + 24 * 3_600_000;
  const takeId = await h.take(verdict);
  const winner = await h.account("pending-winner");
  const loser = await h.account("pending-loser");
  assert.equal((await deposit({ takeId, accountId: winner, side: "yes", amount: yes }, h.deps)).ok, true);
  assert.equal((await deposit({ takeId, accountId: loser, side: "no", amount: no }, h.deps)).ok, true);
  h.clock.value = Date.parse(HORIZON_AT);
  assert.equal((await openSettlement(takeId, h.deps)).status, "pending");
  return takeId;
}

/** A planner that owes `extraUnits` more than the pool collected: the only way to force a shortfall. */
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

test("the reserve is measured against the pots waiting to pay, and a gap is named in words", async () => {
  await withVault(async (h) => {
    // One pool owes 100 and no settlement has credited the reserve yet.
    await pendingPool(h);
    const uncovered = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });

    assert.equal(uncovered.obligationCount, 1);
    assert.equal(uncovered.obligationUnits, POT_100, "the obligation is the whole pot of a pending settlement");
    assert.equal(uncovered.balanceUnits, 0);
    assert.equal(uncovered.coversObligations, false, "a zero reserve does not cover 100");
    assert.equal(uncovered.uncoveredUnits, POT_100, "the gap is the whole obligation");
    assert.equal(uncovered.obligations[0].pot.value, "100.00");

    const markup = renderToStaticMarkup(createElement(VaultPageBody, { view: uncovered }));
    assert.ok(markup.includes("the reserve does not cover them"), "the shortfall of cover is said plainly");
    assert.ok(markup.includes("The pool whose settlement is open and unpaid"), "the obligation is named");
    assert.equal(renderedEmDashes(markup), 0);
  });
});

test("the reserve covers its open obligations once the rake is larger than them", async () => {
  await withVault(async (h) => {
    // A settled pool raking 18 against a pending pool of 4: covered, and the page says so.
    await settledPool(h);
    await pendingPool(h, "not_met", "2", "2");

    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });
    assert.equal(view.balanceUnits, RAKE_18);
    assert.equal(view.obligationUnits, 4_000_000, "the pending pool is the only obligation");
    assert.equal(view.coversObligations, true);
    assert.equal(view.uncoveredUnits, 0);
    assert.equal(view.drawnUnits, 0, "nothing has been drawn");

    const markup = renderToStaticMarkup(createElement(VaultPageBody, { view }));
    assert.ok(markup.includes("the reserve covers them"));
    assert.ok(markup.includes("No settlement has ever owed more than its pot held"), "the drawings are named as zero");
  });
});

test("a shortfall drawn from the reserve is a posting the page lists, and the balance is the rake less it", async () => {
  await withVault(async (h) => {
    // 18 of rake in the reserve, then a settlement that owes 5 more than its pot holds.
    await settledPool(h);

    h.clock.value = Date.parse(CREATED_AT) + 24 * 3_600_000;
    const takeId = await h.take("met");
    const yes = await h.account("shortfall-yes");
    const no = await h.account("shortfall-no");
    assert.equal((await deposit({ takeId, accountId: yes, side: "yes", amount: "10" }, h.deps)).ok, true);
    assert.equal((await deposit({ takeId, accountId: no, side: "no", amount: "10" }, h.deps)).ok, true);
    h.clock.value = Date.parse(HORIZON_AT);
    assert.equal((await openSettlement(takeId, h.deps)).status, "pending");
    h.clock.value = Date.parse(SETTLES_AT);
    const outcome = await settle(takeId, { ...h.deps, planSettlement: overpayingPlan(5_000_000) });
    assert.equal(outcome.status, "settled");

    const view = await vaultPageView({ store: h.store, nowMs: Date.parse(SETTLES_AT) });

    // The drawing is one posting: five units out of the reserve, in that settlement's entry.
    const draw = await h.rows(
      "SELECT units FROM ledger_postings WHERE settlement_take_id = $1 AND role = 'draw'",
      [takeId],
    );
    assert.deepEqual(draw.map((row) => Number(row.units)), [-5_000_000]);

    assert.equal(view.drawnUnits, 5_000_000, "the page reads the drawing from the draw postings");
    assert.equal(view.balanceUnits, RAKE_18 + 2_000_000 - 5_000_000, "rake 18, this pool's rake 2, less 5 drawn");
    assert.equal(view.balanceMatchesRoles, true);
    assert.equal(view.bookBalances, true, "the book still totals zero after a drawing");

    const entry = view.contributions.find((c) => c.takeId === takeId)!;
    const drawEntry = entry.entries.find((e) => e.role === "draw")!;
    assert.equal(drawEntry.signedUnits, -5_000_000);
    assert.equal(drawEntry.debit, true);
    assert.equal(drawEntry.accountId, VAULT_ACCOUNT_ID);
    assert.equal(entry.entryTotalUnits, 0, "the entry with a drawing still balances");
    assert.equal(entry.drawUnits, 5_000_000);

    const markup = renderToStaticMarkup(createElement(VaultPageBody, { view }));
    assert.ok(markup.includes("a shortfall, drawn from the vault"), "the drawing is labelled as what it is");
    assert.ok(markup.includes("Shortfalls have been covered from this balance"), "the drawings are named in words");
    assert.ok(markup.includes("the rake less the drawings is the balance"));
    assert.equal(renderedEmDashes(markup), 0);
  });
});
