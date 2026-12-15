/**
 * Notional pool ledger — dry run (economics-v2 §7.6, #62).
 *
 * The prerequisite §7.6 names is a notional dry run: the whole mechanism as a database
 * ledger with no real funds, showing that
 *
 *   (a) a pool settles correctly,
 *   (b) a late deposit is refused,
 *   (c) an unresolvable Take refunds,
 *   (d) the rake lands where it says it does — credited to `vault:commons` by a posting,
 *       in an entry that debits the pool it came from, so the book sums to zero (#76).
 *
 * This runs those four through the real code path — `createTake`, `upsertEvaluation`, then
 * `deposit` / `openSettlement` / `settle` in `lib/pool-ledger.ts` — against a real
 * PostgreSQL database, and prints the arithmetic so it can be checked by hand. Every
 * invariant is asserted: the script exits non-zero if any payout list does not add up.
 *
 * Run: npm run ledger:dry-run
 *
 * Nothing here touches a chain, a wallet or a transaction. A deposit is a row.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool, execute, query } from "../lib/db";
import {
  defaultPoolLedgerDeps,
  deposit,
  ledgerForTake,
  openSettlement,
  parseAmount,
  settle,
  settlementFor,
  settleDueAt,
  depositWindow,
  type PoolLedgerDeps,
  type SettlementRow,
} from "../lib/pool-ledger";
import { createTake, upsertEvaluation } from "../lib/repo";
import { vaultLedger } from "../lib/vault";

const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The Take's own horizon: created 1 December, resolves 8 December. */
const CREATED_AT = "2026-12-01T00:00:00.000Z";
const HORIZON_AT = "2026-12-08T00:00:00.000Z";

const clock = { value: Date.parse("2026-12-02T09:00:00.000Z") };
const takes: string[] = [];
const deps: PoolLedgerDeps = { ...defaultPoolLedgerDeps, now: () => clock.value };

const failures: string[] = [];

function check(label: string, condition: boolean, detail = ""): void {
  if (condition) {
    console.log(`  ✔ ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failures.push(label);
    console.log(`  ✘ ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function table(headers: string[], rows: string[][]): void {
  console.log(`| ${headers.join(" | ")} |`);
  console.log(`| ${headers.map(() => "---").join(" | ")} |`);
  for (const row of rows) console.log(`| ${row.join(" | ")} |`);
  console.log("");
}

const usd = (units: number) => `$${(units / 1_000_000).toFixed(2)}`;

async function fixture(label: string) {
  const tokenId = `tok_${label}_${RUN}`;
  await execute(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, metadata_source)
     VALUES ($1, 'solana-mainnet-beta', $2, 'JUP', 'Jupiter', 'jupiter-exchange-solana', 'dry-run')`,
    [tokenId, `addr_${tokenId}`],
  );
  const accounts: Record<string, string> = {};
  for (const name of ["author", "endorser", "challenger", "quiet", "late"]) {
    const id = `acc_${name}_${label}_${RUN}`;
    await execute("INSERT INTO accounts (id, display_name) VALUES ($1, $2)", [id, `${name} (${label})`]);
    accounts[name] = id;
  }
  const takeId = await createTake({
    tokenId,
    authorType: "human",
    authorId: accounts.author,
    title: `Dry run ${label}: JUP market cap above $100`,
    body: "A notional ledger fixture. No real funds exist anywhere in this scenario.",
    stance: "bullish",
    horizonAt: HORIZON_AT,
    invalidationConditions: ["JUP market cap never printed above $100"],
    forecast: { metric: "market_cap_usd", operator: ">=", target: 100, quote_unit: "USD" },
    baselineSnapshotId: null,
    evidence: [],
    createdAt: CREATED_AT,
  });
  takes.push(takeId);
  return { takeId, accounts };
}

async function setVerdict(takeId: string, result: "met" | "not_met" | "inconclusive" | "not_evaluable") {
  await upsertEvaluation({
    take_id: takeId,
    evaluation_policy_version: "tc-eval-2",
    baseline_snapshot_id: null,
    evaluation_snapshot_id: null,
    metric: "market_cap_usd",
    operator: ">=",
    target: "100",
    baseline_value: null,
    observed_value: null,
    result,
    methodology_json: JSON.stringify({ policy: "tc-eval-2", note: "dry-run verdict, written through the real upsert" }),
  });
}

function printSettlement(settlement: SettlementRow): void {
  const d = settlement.distribution;
  if (!d) {
    console.log("  (pending: no distribution exists yet)\n");
    return;
  }
  if (d.kind === "refund") {
    table(
      ["account", "deposited", "refund"],
      d.refunds.map((r) => [r.account_id.replace(`_${RUN}`, ""), `$${r.refund}`, `$${r.refund}`]),
    );
    return;
  }
  table(
    ["account", "side", "deposited", "swept share", "payout"],
    d.lines.map((l) => [
      l.account_id.replace(`_${RUN}`, ""),
      l.side,
      `$${l.deposited}`,
      `$${l.swept_share}`,
      `$${l.payout}`,
    ]),
  );
}

async function settlementOf(takeId: string): Promise<SettlementRow> {
  const row = await settlementFor(takeId);
  if (!row) throw new Error(`no settlement row for ${takeId}`);
  return row;
}

function checkLedger(settlement: SettlementRow, potUnits: number): void {
  const d = settlement.distribution!;
  if (d.kind === "refund") {
    const returned = d.refunds.reduce((s, r) => s + parseAmount(r.refund)!, 0);
    check("refund returns the pot exactly", returned === potUnits, `${usd(returned)} returned of ${usd(potUnits)}`);
    check("no rake on a refund", Number(settlement.rake_amount) === 0 && Number(settlement.swept_amount) === 0);
    return;
  }
  const paid = d.payouts.reduce((s, p) => s + parseAmount(p.payout)!, 0);
  const swept = parseAmount(settlement.swept_amount!)!;
  const rake = parseAmount(settlement.rake_amount!)!;
  const sweptShares = d.lines.reduce((s, l) => s + parseAmount(l.swept_share)!, 0);
  const losing = parseAmount(settlement.winning_side === "yes" ? d.totals.no : d.totals.yes)!;
  check("payouts + rake == pot", paid + rake === potUnits, `${usd(paid)} + ${usd(rake)} == ${usd(potUnits)}`);
  check("swept shares == swept", sweptShares === swept, `${usd(sweptShares)}`);
  check(
    "rake == 20% of the losing side",
    rake === Math.floor((losing * 2_000) / 10_000),
    `${usd(rake)} of ${usd(losing)}`,
  );
  check("swept + rake == losing side", swept + rake === losing, `${usd(swept)} + ${usd(rake)} == ${usd(losing)}`);
}

async function main(): Promise<void> {
  console.log("# Notional pool ledger — dry run");
  console.log("");
  console.log(`Policy \`tc-pool-1\` · take created ${CREATED_AT} · horizon ${HORIZON_AT} · cutoff ${depositWindow({ horizon_at: HORIZON_AT, created_at: CREATED_AT }).cutoffAt} · settles ${settleDueAt(HORIZON_AT)}`);
  console.log("");
  console.log("Every amount is notional USDC in a row. No wallet, no transaction, no custody.");
  console.log("");

  /* ------------------------------------------------ Pool 1: the Take is right */
  console.log("## Pool 1 — 10 against 90, verdict `met` (asymmetric case)");
  console.log("");
  {
    const { takeId, accounts } = await fixture("asym");
    await setVerdict(takeId, "met");
    clock.value = Date.parse("2026-12-03T10:00:00.000Z");
    await deposit({ takeId, accountId: accounts.endorser, side: "yes", amount: "10" }, deps);
    clock.value = Date.parse("2026-12-04T10:00:00.000Z");
    await deposit({ takeId, accountId: accounts.challenger, side: "no", amount: "90" }, deps);

    clock.value = Date.parse(HORIZON_AT);
    const opened = await openSettlement(takeId, deps);
    const pending = await settlementOf(takeId);
    check("settlement opens pending at the horizon", opened.status === "pending", pending.settles_at);
    check("pending pays nothing", pending.distribution === null);
    printSettlement(pending);

    clock.value = Date.parse(settleDueAt(HORIZON_AT)) - 1;
    const early = await settle(takeId, deps);
    check("nothing settles before the dispute window closes", early.status === "dispute_window_open");

    clock.value = Date.parse(settleDueAt(HORIZON_AT));
    await settle(takeId, deps);
    const settlement = await settlementOf(takeId);
    check("settles at horizon + 72h", settlement.status === "settled");
    console.log("");
    table(
      ["verdict", "winning side", "deposits yes", "deposits no", "pot", "swept", "rake"],
      [[
        settlement.outcome,
        settlement.winning_side ?? "—",
        `$${settlement.distribution!.totals.yes}`,
        `$${settlement.distribution!.totals.no}`,
        `$${settlement.distribution!.totals.pot}`,
        `$${settlement.swept_amount}`,
        `$${settlement.rake_amount}`,
      ]],
    );
    printSettlement(settlement);
    checkLedger(settlement, parseAmount(settlement.distribution!.totals.pot)!);
    check("72 distributed, 18 raked", settlement.swept_amount === "72.000000" && settlement.rake_amount === "18.000000");
  }

  /* -------------------------------------- Pool 2: pro-rata with a remainder */
  console.log("## Pool 2 — three equal winners of $1 against a $10 loser (rounding)");
  console.log("");
  {
    const { takeId, accounts } = await fixture("round");
    await setVerdict(takeId, "met");
    clock.value = Date.parse("2026-12-03T10:00:00.000Z");
    for (const who of ["author", "endorser", "quiet"] as const) {
      await deposit({ takeId, accountId: accounts[who], side: "yes", amount: "1" }, deps);
    }
    clock.value = Date.parse("2026-12-04T10:00:00.000Z");
    await deposit({ takeId, accountId: accounts.challenger, side: "no", amount: "10" }, deps);

    clock.value = Date.parse(settleDueAt(HORIZON_AT));
    await openSettlement(takeId, deps);
    await settle(takeId, deps);
    const settlement = await settlementOf(takeId);
    table(
      ["verdict", "winning side", "pot", "swept", "rake"],
      [[settlement.outcome, settlement.winning_side ?? "—", `$${settlement.distribution!.totals.pot}`, `$${settlement.swept_amount}`, `$${settlement.rake_amount}`]],
    );
    printSettlement(settlement);
    checkLedger(settlement, parseAmount(settlement.distribution!.totals.pot)!);
    const shares = settlement.distribution!.lines.map((l) => l.swept_share).sort();
    check(
      "equal claims split 8 units of swept pro-rata with a deterministic remainder",
      JSON.stringify(shares) === JSON.stringify(["2.666666", "2.666667", "2.666667"]),
      shares.join(", "),
    );
  }

  /* ------------------------------------------------ Pool 3: unresolvable */
  console.log("## Pool 3 — unresolvable verdict, every deposit refunded");
  console.log("");
  {
    const { takeId, accounts } = await fixture("refund");
    await setVerdict(takeId, "inconclusive");
    clock.value = Date.parse("2026-12-03T10:00:00.000Z");
    await deposit({ takeId, accountId: accounts.endorser, side: "yes", amount: "12.50" }, deps);
    clock.value = Date.parse("2026-12-04T10:00:00.000Z");
    await deposit({ takeId, accountId: accounts.challenger, side: "no", amount: "4.25" }, deps);

    clock.value = Date.parse(settleDueAt(HORIZON_AT));
    await openSettlement(takeId, deps);
    await settle(takeId, deps);
    const settlement = await settlementOf(takeId);
    check("records refunded, not settled", settlement.status === "refunded", settlement.reason ?? "");
    check("no rake and nothing swept", settlement.rake_amount === "0.000000" && settlement.swept_amount === "0.000000");
    printSettlement(settlement);
    checkLedger(settlement, parseAmount(settlement.distribution!.totals.pot)!);
  }

  /* ------------------------------------------------ Pool 4: late deposit */
  console.log("## Pool 4 — a late deposit after the cutoff is refused");
  console.log("");
  {
    const { takeId, accounts } = await fixture("late");
    await setVerdict(takeId, "met");
    const window = depositWindow({ horizon_at: HORIZON_AT, created_at: CREATED_AT });

    clock.value = Date.parse(window.cutoffAt) - 1;
    const open = await deposit({ takeId, accountId: accounts.author, side: "yes", amount: "5" }, deps);
    check("a deposit one millisecond before the cutoff is accepted", open.ok);

    clock.value = Date.parse(window.cutoffAt) + 1;
    const refused = await deposit({ takeId, accountId: accounts.late, side: "yes", amount: "1000" }, deps);
    check(
      "a deposit after the cutoff is refused with `deposits_closed` and the instant",
      !refused.ok && refused.code === "deposits_closed",
      !refused.ok && refused.code === "deposits_closed" ? `closed ${refused.closedAt}` : "",
    );
    clock.value = Date.parse(HORIZON_AT) - 1;
    const lastMinute = await deposit({ takeId, accountId: accounts.late, side: "yes", amount: "1000" }, deps);
    check(
      "still refused an hour before the horizon, when the outcome is already visible",
      !lastMinute.ok && lastMinute.code === "deposits_closed",
      !lastMinute.ok && lastMinute.code === "deposits_closed" ? `closed ${lastMinute.closedAt}` : "",
    );

    const ledger = await ledgerForTake(takeId, deps);
    table(
      ["cutoff window", "horizon", "deposits accepted", "yes total", "no total"],
      [[`${window.cutoffWindowMs / HOUR}h`, window.horizonAt, String(ledger.deposits.length), `$${ledger.pool.yes.total}`, `$${ledger.pool.no.total}`]],
    );
  }

  /* ---------------------------------------- Pool 5: a typical, several-depositor pool */
  console.log("## Pool 5 — a typical pool: several depositors on each side, verdict `not_met`");
  console.log("");
  {
    const { takeId, accounts } = await fixture("typical");
    await setVerdict(takeId, "not_met");
    clock.value = Date.parse("2026-12-02T12:00:00.000Z");
    await deposit({ takeId, accountId: accounts.author, side: "yes", amount: "25.00" }, deps);
    clock.value = Date.parse("2026-12-03T12:00:00.000Z");
    await deposit({ takeId, accountId: accounts.endorser, side: "yes", amount: "15.00" }, deps);
    clock.value = Date.parse("2026-12-04T12:00:00.000Z");
    await deposit({ takeId, accountId: accounts.challenger, side: "no", amount: "30.00" }, deps);
    clock.value = Date.parse("2026-12-05T12:00:00.000Z");
    await deposit({ takeId, accountId: accounts.quiet, side: "no", amount: "20.00" }, deps);

    clock.value = Date.parse(settleDueAt(HORIZON_AT));
    await openSettlement(takeId, deps);
    await settle(takeId, deps);
    const settlement = await settlementOf(takeId);
    table(
      ["verdict", "winning side", "pot", "swept", "rake"],
      [[settlement.outcome, settlement.winning_side ?? "—", `$${settlement.distribution!.totals.pot}`, `$${settlement.swept_amount}`, `$${settlement.rake_amount}`]],
    );
    printSettlement(settlement);
    const losingSide = settlement.winning_side === "yes" ? "no" : "yes";
    table(
      ["account", "side", "deposited", "forfeited"],
      settlement.distribution!.forfeited.map((f) => [f.account_id.replace(`_${RUN}`, ""), losingSide, `$${f.deposited}`, `$${f.deposited}`]),
    );
    checkLedger(settlement, parseAmount(settlement.distribution!.totals.pot)!);
  }

  /* ------------------------------------------------- proof from the database */
  console.log("## Rows read back from PostgreSQL");
  console.log("");
  const inTakes = `(${takes.map((_, i) => `$${i + 1}`).join(", ")})`;
  const rows = await query<{
    take_id: string;
    status: string;
    outcome: string;
    winning_side: string | null;
    swept_amount: string | null;
    rake_amount: string | null;
    settles_at: string;
    settled_at: string | null;
  }>(
    `SELECT take_id, status, outcome, winning_side, swept_amount, rake_amount, settles_at, settled_at
       FROM pool_settlements
      WHERE take_id IN ${inTakes}
      ORDER BY created_at ASC`,
    takes,
  );
  table(
    ["take", "status", "outcome", "winning", "swept", "rake", "settles_at", "settled_at"],
    rows.map((r) => [
      r.take_id.replace(`_${RUN}`, ""),
      r.status,
      r.outcome,
      r.winning_side ?? "—",
      r.swept_amount === null ? "—" : String(r.swept_amount),
      r.rake_amount === null ? "—" : String(r.rake_amount),
      new Date(r.settles_at).toISOString(),
      r.settled_at ? new Date(r.settled_at).toISOString() : "—",
    ]),
  );

  const aggregates = await query<{ take_id: string; side: string; deposit_count: number; total_amount: string }>(
    `SELECT take_id, side, deposit_count, total_amount FROM take_pools WHERE take_id IN ${inTakes} ORDER BY take_id, side`,
    takes,
  );
  table(
    ["take", "side", "deposits", "total"],
    aggregates.map((a) => [a.take_id.replace(`_${RUN}`, ""), a.side, String(a.deposit_count), String(a.total_amount)]),
  );

  const deposits = await query<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM pool_deposits WHERE take_id IN ${inTakes}`,
    takes,
  );
  console.log(`${deposits[0].n} deposit rows written; all of them notional.\n`);

  /* ------------------------------------------- where the rake actually landed */
  console.log("## The rake's destination (#76)");
  console.log("");
  const postings = await query<{
    settlement_take_id: string;
    account_id: string;
    role: string;
    units: string;
    created_at: string;
  }>(
    `SELECT settlement_take_id, account_id, role, units, created_at
       FROM ledger_postings
      WHERE settlement_take_id IN ${inTakes}
      ORDER BY settlement_take_id, role, account_id`,
    takes,
  );
  table(
    ["settlement", "account", "role", "units"],
    postings.map((p) => [
      p.settlement_take_id.replace(`_${RUN}`, ""),
      p.account_id.replace(`_${RUN}`, ""),
      p.role,
      `${usd(Number(p.units))}`,
    ]),
  );

  const nets = new Map<string, number>();
  for (const posting of postings) {
    nets.set(posting.settlement_take_id, (nets.get(posting.settlement_take_id) ?? 0) + Number(posting.units));
  }
  const unbalanced = [...nets.entries()].filter(([, net]) => net !== 0);
  check(
    "every settlement's entry sums to zero",
    postings.length > 0 && unbalanced.length === 0,
    unbalanced.map(([take, net]) => `${take}: ${net}`).join(", "),
  );

  const vault = await vaultLedger();
  const rakeFromSettlements = rows
    .filter((r) => r.status === "settled")
    .reduce((sum, r) => sum + (parseAmount(r.rake_amount ?? "0") ?? 0), 0);
  table(
    ["account", "label", "balance", "contributing settlements"],
    [[vault.account.id, vault.account.label, usd(vault.balanceUnits), String(vault.contributions.length)]],
  );
  check(
    "the vault balance is the sum of the rake those settlements recorded",
    vault.balanceUnits === rakeFromSettlements,
    `${usd(vault.balanceUnits)} == ${usd(rakeFromSettlements)}`,
  );
  check(
    "the whole postings book sums to zero",
    vault.ledgerTotalUnits === 0,
    usd(vault.ledgerTotalUnits),
  );
  check(
    "a refunded settlement credits the vault nothing",
    rows.every(
      (r) =>
        r.status !== "refunded" ||
        postings.every((p) => p.settlement_take_id !== r.take_id || p.role !== "rake"),
    ),
  );
  check(
    "the vault is never debited",
    postings.every((p) => p.account_id !== vault.account.id || Number(p.units) > 0),
  );

  if (failures.length > 0) {
    console.error(`FAILED: ${failures.length} check(s) did not hold:\n  - ${failures.join("\n  - ")}`);
    process.exitCode = 1;
  } else {
    console.log("All checks held.");
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closePool();
  });
