import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Pool } from "pg";
import { newDb } from "pg-mem";
import {
  VAULT_ACCOUNT_ID,
  VAULT_LABEL,
  deposit,
  openSettlement,
  parseAmount,
  poolLedgerStoreForClient,
  settle,
  type PoolLedgerDeps,
  type PoolLedgerStore,
} from "./pool-ledger";
import { sweepSettlements } from "./ledger-sweep";
import { testDatabase } from "./test-database";
import { vaultLedger } from "./vault";
import type { EvaluationResult } from "./types";

/**
 * The rake's destination (#76).
 *
 * `pool_settlements.rake_amount` says how much was raked; these tests are about where it
 * went. Every one of them reads the stored postings rather than a return value, because
 * the postings are what a balance is summed from:
 *
 *   - a settled pool credits `vault:commons` once, and the entry it wrote sums to zero;
 *   - a second settle attempt, or a second sweep, credits nothing again — and the posting
 *     index refuses a duplicate line even if a caller tried to write one;
 *   - a refunded settlement writes no vault line at all, so it credits nothing by
 *     construction rather than by a zero;
 *   - the balance on the page is the sum of the rake credited across settlements, which is
 *     also what `pool_settlements` stores, read two different ways.
 *
 * The suite runs on pg-mem by default; a configured database runs the same
 * assertions against PostgreSQL, in a schema of its own per harness
 * (`lib/test-database.ts`), so the whole-table reads below see no other suite's rows
 * and none from an earlier test in this file.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const DB = testDatabase("lib/vault.test.ts");
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const CREATED_AT = "2026-12-01T00:00:00.000Z";
const HORIZON_AT = "2026-12-08T00:00:00.000Z";
const SETTLES_AT = "2026-12-11T00:00:00.000Z";

/** 18 notional USDC, in base units. */
const RAKE_18 = 18_000_000;

interface Harness {
  store: PoolLedgerStore;
  deps: PoolLedgerDeps;
  clock: { value: number };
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

  return {
    store,
    deps,
    clock,
    take,
    account,
    rows,
    close,
  };
}

async function withVault(fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await harness();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

/** 10 on yes, 90 on no, verdict `met`: 72 swept, 18 raked. */
async function settledPool(h: Harness, loserAmount = "90") {
  // Each pool is deposited inside its own window, so a second call starts the clock before
  // the cutoff again rather than inheriting the first call's settlement time.
  h.clock.value = Date.parse(CREATED_AT) + 24 * 3_600_000;
  const takeId = await h.take("met");
  const winner = await h.account("winner");
  const loser = await h.account("loser");
  assert.equal((await deposit({ takeId, accountId: winner, side: "yes", amount: "10" }, h.deps)).ok, true);
  assert.equal((await deposit({ takeId, accountId: loser, side: "no", amount: loserAmount }, h.deps)).ok, true);
  h.clock.value = Date.parse(HORIZON_AT);
  assert.equal((await openSettlement(takeId, h.deps)).status, "pending");
  h.clock.value = Date.parse(SETTLES_AT);
  const out = await settle(takeId, h.deps);
  assert.equal(out.status, "settled");
  return { takeId, winner, loser };
}

/* ------------------------------------------------------------------ the credit */

test("a settled pool credits the vault once, and the entry it writes sums to zero", async () => {
  await withVault(async (h) => {
    const before = await vaultLedger(h.store);
    const { takeId } = await settledPool(h);
    const after = await vaultLedger(h.store);

    assert.equal(after.account.id, VAULT_ACCOUNT_ID);
    assert.equal(after.account.label, VAULT_LABEL, "the account's name comes from its stored row");
    assert.equal(after.balanceUnits - before.balanceUnits, RAKE_18, "20% of the 90 losing side");

    const mine = after.contributions.filter((c) => c.takeId === takeId);
    assert.equal(mine.length, 1, "one contribution, from this settlement");
    assert.equal(mine[0].units, RAKE_18);
    assert.equal(after.ledgerTotalUnits, 0, "a settlement entry must balance to zero");

    const postings = await h.rows(
      "SELECT account_id, role, units FROM ledger_postings WHERE settlement_take_id = $1 ORDER BY role, account_id",
      [takeId],
    );
    const byRole = new Map(postings.map((p) => [String(p.role), p]));
    assert.equal(Number(byRole.get("rake")?.units), RAKE_18);
    assert.equal(String(byRole.get("rake")?.account_id), VAULT_ACCOUNT_ID);
    assert.equal(Number(byRole.get("pot")?.units), -100_000_000, "the pot line debits the whole pot");
    assert.equal(Number(byRole.get("payout")?.units), 82_000_000, "the winner is credited stake + swept share");
    assert.equal(
      postings.reduce((sum, p) => sum + Number(p.units), 0),
      0,
      "credits and the pot debit are the same amount",
    );

    // The rake is the settlement's own figure, read a second way rather than recomputed.
    const stored = await h.rows("SELECT rake_amount FROM pool_settlements WHERE take_id = $1", [takeId]);
    assert.equal(parseAmount(String(stored[0].rake_amount)), mine[0].units);
  });
});

test("a second settle attempt credits the vault nothing, and the index refuses a duplicate line", async () => {
  await withVault(async (h) => {
    const { takeId } = await settledPool(h);
    const first = await vaultLedger(h.store);
    assert.equal(first.contributions.filter((c) => c.takeId === takeId).length, 1);

    const again = await settle(takeId, h.deps);
    assert.equal(again.status, "settled");
    assert.equal(again.changed, false, "a settlement that already moved cannot move again");

    const after = await vaultLedger(h.store);
    assert.equal(after.balanceUnits, first.balanceUnits, "a second attempt must not credit the rake again");
    assert.equal(after.contributions.length, first.contributions.length);
    assert.equal(after.ledgerTotalUnits, 0);

    const count = await h.rows(
      "SELECT COUNT(*) AS n FROM ledger_postings WHERE settlement_take_id = $1",
      [takeId],
    );
    assert.equal(Number(count[0].n), 3, "one entry: payout, rake, pot");

    // Belt and braces: even a writer that bypassed the status guard cannot post the same
    // settlement's rake twice, because the line is unique.
    await assert.rejects(
      () =>
        h.rows(
          `INSERT INTO ledger_postings (id, settlement_take_id, account_id, role, units, created_at)
           VALUES ($1, $2, $3, 'rake', 1, now())`,
          [`post_dup_${RUN}`, takeId, VAULT_ACCOUNT_ID],
        ),
      /unique|duplicate/i,
      "the posting index must refuse a second rake line for one settlement",
    );
    assert.equal((await vaultLedger(h.store)).balanceUnits, first.balanceUnits);
  });
});

test("a re-run of the sweep credits the vault nothing twice", async () => {
  await withVault(async (h) => {
    const { takeId } = await settledPool(h);
    const deps = { store: h.store, ledger: h.deps };

    for (const pass of ["first", "second"]) {
      const report = await sweepSettlements(deps);
      const touched = [...report.opened.map((o) => o.takeId), ...report.closed.map((c) => c.takeId)];
      assert.equal(touched.includes(takeId), false, `${pass} sweep touched a settlement that already moved`);
      assert.ok(
        report.skipped.some((s) => s.takeId === takeId && s.reason === "already_settled"),
        `${pass} sweep reports the Take as already settled`,
      );
    }

    const vault = await vaultLedger(h.store);
    const mine = vault.contributions.filter((c) => c.takeId === takeId);
    assert.equal(mine.length, 1, "two sweeps over one settlement credit it once");
    assert.equal(mine[0].units, RAKE_18);
    const postings = await h.rows(
      "SELECT COUNT(*) AS n FROM ledger_postings WHERE settlement_take_id = $1 AND role = 'rake'",
      [takeId],
    );
    assert.equal(Number(postings[0].n), 1);
    assert.equal(vault.ledgerTotalUnits, 0);
  });
});

/* ------------------------------------------------------------------- the refund */

test("a refunded settlement credits the vault nothing", async () => {
  await withVault(async (h) => {
    const before = await vaultLedger(h.store);
    const takeId = await h.take("inconclusive");
    const a = await h.account("a");
    const b = await h.account("b");
    assert.equal((await deposit({ takeId, accountId: a, side: "yes", amount: "12" }, h.deps)).ok, true);
    assert.equal((await deposit({ takeId, accountId: b, side: "no", amount: "18" }, h.deps)).ok, true);

    h.clock.value = Date.parse(HORIZON_AT);
    assert.equal((await openSettlement(takeId, h.deps)).status, "pending");
    h.clock.value = Date.parse(SETTLES_AT);
    const out = await settle(takeId, h.deps);
    assert.equal(out.status, "refunded");

    const vault = await vaultLedger(h.store);
    assert.equal(vault.balanceUnits, before.balanceUnits, "an unresolvable claim takes no rake, so nothing accrues");
    assert.equal(
      vault.contributions.filter((c) => c.takeId === takeId).length,
      0,
      "the refunded settlement contributed nothing",
    );

    const postings = await h.rows(
      "SELECT account_id, role, units FROM ledger_postings WHERE settlement_take_id = $1",
      [takeId],
    );
    assert.equal(
      postings.some((p) => String(p.account_id) === VAULT_ACCOUNT_ID),
      false,
      "a refund writes no vault line at all, not a zero one",
    );
    assert.equal(postings.length, 3, "two refunds and the pot debit");
    assert.equal(
      postings.reduce((sum, p) => sum + Number(p.units), 0),
      0,
      "the refund entry balances too",
    );
    assert.equal(vault.ledgerTotalUnits, 0);
  });
});

/* ----------------------------------------------------------------- the balance */

test("the vault balance is the sum of the rake credited across settlements", async () => {
  await withVault(async (h) => {
    const before = await vaultLedger(h.store);
    const one = await settledPool(h, "90"); // rake 18
    const two = await settledPool(h, "20"); // losing side 20 -> rake 4
    const three = await settledPool(h, "50"); // rake 10

    const after = await vaultLedger(h.store);
    assert.equal(after.balanceUnits - before.balanceUnits, RAKE_18 + 4_000_000 + 10_000_000);

    const mine = after.contributions.filter((c) => [one.takeId, two.takeId, three.takeId].includes(c.takeId));
    assert.deepEqual(
      mine.map((c) => [c.takeId, c.units]).sort(),
      [[one.takeId, RAKE_18], [two.takeId, 4_000_000], [three.takeId, 10_000_000]].sort(),
    );
    assert.ok(after.firstCreditedAt !== null && after.lastCreditedAt !== null);
    assert.equal(after.ledgerTotalUnits, 0);

    // The same money, read from the settlements rather than from the postings: on a
    // database this suite shares, both sums cover every settlement it has ever written.
    const stored = await h.rows(
      "SELECT COALESCE(SUM(rake_amount), 0) AS total FROM pool_settlements WHERE status = 'settled'",
    );
    assert.equal(
      parseAmount(String(stored[0].total)),
      after.balanceUnits,
      "the balance read from postings equals the rake read from the settlements",
    );

    // No posting anywhere in the book is unaccounted for: every settlement's lines net
    // to zero, so the whole table sums to zero whichever order it settled in.
    const totals = await h.rows(
      "SELECT settlement_take_id, SUM(units) AS net FROM ledger_postings GROUP BY settlement_take_id",
    );
    for (const row of totals) {
      assert.equal(Number(row.net), 0, `${row.settlement_take_id} wrote an unbalanced entry`);
    }
  });
});

test("the vault is a ledger account, not a number: it has one stored row and is never debited", async () => {
  await withVault(async (h) => {
    await settledPool(h);
    await settledPool(h);

    const accounts = await h.rows("SELECT id, kind FROM ledger_accounts WHERE id = $1", [VAULT_ACCOUNT_ID]);
    assert.equal(accounts.length, 1, "the vault is registered once");
    assert.equal(String(accounts[0].kind), "vault");

    const debits = await h.rows(
      "SELECT units FROM ledger_postings WHERE account_id = $1 AND units < 0",
      [VAULT_ACCOUNT_ID],
    );
    assert.equal(debits.length, 0, "nothing pays out of the vault, so no line debits it");
  });
});
