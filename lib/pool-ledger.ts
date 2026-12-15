import type { PoolClient, QueryResultRow } from "pg";
import { execute as dbExecute, newId, nowIso, query as dbQuery, transaction } from "./db";
import { getEvaluation, getTake } from "./repo";
import type { EvaluationResult } from "./types";

/**
 * The notional pool ledger (#62, economics-v2 §3, §5, §7.6).
 *
 * This is a ledger, not a wallet. A deposit is a row; a payout is a number in a
 * `jsonb` column. Nothing in this module can build a transaction, hold a key or move a
 * real unit, and no table it writes has a column that could hold an address: the stake is
 * notional, so there is nothing on any chain to reconcile against.
 *
 * The mechanism, in the order the rules are enforced:
 *
 *   - **Deposit** of a notional amount to `yes` or `no`, refused once the window closes.
 *   - **Cutoff** at `horizon_at - min(25% of the horizon, 24h)`, derived from the Take's
 *     own horizon rather than a constant. This is the fix for the only structural
 *     exploit in the model (§5): with no cutoff, anyone watching a public metric
 *     deposits on a winner that is already visible.
 *   - **Settlement from the stored verdict only.** `take_evaluations.result` is read;
 *     `met` makes `yes` win, `not_met` makes `no` win, and nothing here re-derives a
 *     verdict or calls a model.
 *   - **A 72h dispute window.** At the horizon the settlement is written `pending` and no
 *     balance moves. Funds move only on `pending -> settled` (or `pending -> refunded`),
 *     and the transition re-reads the verdict, so a verdict corrected inside the window
 *     settles on the reading that stands at the end of it.
 *   - **Rake 20% of the losing side, symmetric.** Losing side 50 -> 40 swept to the
 *     winners pro-rata by deposit, 10 raked. Identical when the Take turns out wrong.
 *   - **Unresolvable refunds in full, no rake.** `inconclusive` or `not_evaluable`
 *     returns every deposit and records `refunded`.
 *   - **The rake has a destination.** A settlement is written as postings that sum to
 *     zero — the pot debited, the payouts and refunds credited, and the 20% rake credited
 *     to `vault:commons`. A refund writes no vault line, because it takes no rake.
 *   - **The vault stands behind settlement.** A settlement owes what its plan credits:
 *     the payouts, the refunds and the rake. When that is more than the pot holds, the
 *     difference is a shortfall, and the settlement draws it from `vault:commons` as one
 *     more posting in the same entry, so the book still totals zero. If the reserve is
 *     smaller than the shortfall the settlement refuses to run rather than pay what the
 *     vault does not have. The shortfall is defined once, in `settlementFunding`.
 *
 * Arithmetic is integer-only, in whole USDC base units (6dp, the asset's own precision).
 * Pro-rata allocation uses the largest-remainder method with a deterministic tie-break,
 * so a payout list is reproducible, and every plan is checked before it is written:
 * the payouts plus the rake equal the pot, to the unit. Rounding never creates or
 * destroys a unit, and that is asserted rather than assumed.
 */

export const LEDGER_POLICY = "tc-pool-1";

/** 20% of the losing side (#62 rule 4, economics-v2 §8). */
export const RAKE_BPS = 2_000;

/** Funds move no earlier than 72h after the horizon (§6.1, #62 rule 6). */
export const DISPUTE_WINDOW_MS = 72 * 60 * 60 * 1000;

/** No deposits in the last 24h of a horizon, or the last 25% if that is shorter. */
export const MAX_CUTOFF_MS = 24 * 60 * 60 * 1000;

/** Six decimals: one ledger unit is one base unit of notional USDC. */
export const UNITS_PER_AMOUNT = 1_000_000;

/**
 * The account the 20% rake accrues to (#76), and the reserve behind settlement.
 *
 * The rake is credited here as a posting. A settlement that owes more than its pot holds
 * draws the difference from here as a `draw` posting in the same entry, so the reserve
 * pays a shortfall and the book still totals zero. It pays no person: there is no route
 * from this account to a depositor, and the only way out of it is a shortfall inside a
 * settlement that is already paying someone else.
 */
export const VAULT_ACCOUNT_ID = "vault:commons";

/** What the UI calls that account. The stored label lives in `ledger_accounts`. */
export const VAULT_LABEL = "Commons vault";

const DECIMAL_RE = /^\d{1,15}(\.\d{1,6})?$/;

export type PoolSide = "yes" | "no";
export type SettlementStatus = "pending" | "settled" | "refunded";

/* ------------------------------------------------------------------- amounts */

function decimalToUnits(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "") : String(value).trim();
  if (!DECIMAL_RE.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const units = Number(whole) * UNITS_PER_AMOUNT + Number(fraction.padEnd(6, "0"));
  return Number.isSafeInteger(units) ? units : null;
}

/**
 * Parse an amount into whole base units, or null when it is not a positive amount with
 * at most six decimals. Rejecting `0`, negatives and sub-unit precision is what stops an
 * unpayable deposit from existing at all.
 */
export function parseAmount(value: unknown): number | null {
  const units = decimalToUnits(value);
  return units !== null && units > 0 ? units : null;
}

/** Render base units as the six-decimal string the ledger stores and reports. */
export function formatAmount(units: number): string {
  if (!Number.isFinite(units)) throw new Error(`not a finite amount: ${units}`);
  if (!Number.isSafeInteger(units)) throw new Error(`amount out of safe integer range: ${units}`);
  const negative = units < 0;
  const abs = Math.abs(units);
  const whole = Math.floor(abs / UNITS_PER_AMOUNT);
  const fraction = abs - whole * UNITS_PER_AMOUNT;
  return `${negative ? "-" : ""}${whole}.${String(fraction).padStart(6, "0")}`;
}

/**
 * Signed base units read back from a `units` column or its SUM. Those are whole units, so
 * nothing is scaled here; a driver may hand back a zero fractional part (`18000000.000000`),
 * which is the same number.
 */
export function storedUnits(value: unknown): number {
  const text = String(value ?? "0").trim();
  const match = /^(-?)(\d{1,15})(?:\.0{1,6})?$/.exec(text);
  if (!match) return 0;
  const units = Number(match[2]);
  if (!Number.isSafeInteger(units)) return 0;
  return match[1] === "-" ? -units : units;
}

/**
 * Base units read back from a six-decimal `amount` column or its SUM, scaled by the asset's
 * own precision so `400.000000` is 400 notional USDC and four hundred million units.
 *
 * Kept apart from `storedUnits` on purpose: a SUM over `ledger_postings.units` and a SUM
 * over `pool_deposits.amount` return the same shape of text and mean different magnitudes,
 * and a single helper that guessed would be off by six orders of magnitude half the time.
 */
export function storedAmountUnits(value: unknown): number {
  return decimalToUnits(value) ?? 0;
}

/* -------------------------------------------------------------------- cutoff */

export interface DepositWindow {
  horizonAt: string;
  /** The instant deposits close. */
  cutoffAt: string;
  /** `min(25% of the horizon duration, 24h)`, in milliseconds. */
  cutoffWindowMs: number;
  horizonDurationMs: number;
}

/**
 * The deposit window for a Take, from the Take's own horizon.
 *
 * The duration is `horizon_at - created_at`, so a 1-day Take closes 6h before its
 * horizon and a 7-day Take closes 24h before it. There is no constant to get wrong.
 */
export function depositWindow(take: { horizon_at: string | Date; created_at: string | Date }): DepositWindow {
  const horizonMs = toMs(take.horizon_at);
  const createdMs = toMs(take.created_at);
  if (horizonMs === null) throw new Error("take has no parseable horizon_at");
  const durationMs = createdMs === null ? 0 : Math.max(0, horizonMs - createdMs);
  const cutoffWindowMs = Math.min(Math.floor(durationMs / 4), MAX_CUTOFF_MS);
  return {
    horizonAt: new Date(horizonMs).toISOString(),
    cutoffAt: new Date(horizonMs - cutoffWindowMs).toISOString(),
    cutoffWindowMs,
    horizonDurationMs: durationMs,
  };
}

/** The 72h dispute window's end, from the Take's horizon. */
export function settleDueAt(horizonAt: string | Date): string {
  const horizonMs = toMs(horizonAt);
  if (horizonMs === null) throw new Error("take has no parseable horizon_at");
  return new Date(horizonMs + DISPUTE_WINDOW_MS).toISOString();
}

function toMs(value: string | Date | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/* ---------------------------------------------------------------------- store */

export interface PoolLedgerStore {
  query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<number>;
  /** Run the callback's statements atomically. */
  transaction<T>(fn: (store: PoolLedgerStore) => Promise<T>): Promise<T>;
}

export function poolLedgerStoreForClient(client: Pick<PoolClient, "query">): PoolLedgerStore {
  const query = async <T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) =>
    (await client.query(sql, params as unknown[])).rows as T[];
  const execute = async (sql: string, params: unknown[] = []) =>
    (await client.query(sql, params as unknown[])).rowCount ?? 0;
  const store: PoolLedgerStore = {
    query,
    execute,
    // A client is already one session; work inside it is sequential by construction.
    transaction: async (fn) => fn(store),
  };
  return store;
}

const defaultStore: PoolLedgerStore = {
  query: dbQuery,
  execute: dbExecute,
  transaction: (fn) => transaction((client) => fn(poolLedgerStoreForClient(client))),
};

export interface PoolLedgerDeps {
  store: PoolLedgerStore;
  getTake: (takeId: string) => Promise<{ id: string; horizon_at: string; created_at: string } | undefined>;
  /** The stored verdict. This module never produces one. */
  getEvaluation: (takeId: string) => Promise<{ result: EvaluationResult } | undefined>;
  now: () => number;
  /**
   * How a settlement's numbers are derived. Optional, and `planSettlement` by default.
   *
   * It is injectable because the shortfall is otherwise unreachable: the plan and the pot
   * come from the same deposit rows, so a settlement that owes more than its pot cannot be
   * produced by the planner. Injecting one is how the reserve's guard is proved against
   * the real writer instead of asserted about a hypothetical.
   */
  planSettlement?: (input: { outcome: EvaluationResult; deposits: PoolDeposit[] }) => SettlementPlan;
}

export const defaultPoolLedgerDeps: PoolLedgerDeps = {
  store: defaultStore,
  getTake: async (takeId) => {
    const take = await getTake(takeId);
    if (!take) return undefined;
    return {
      id: take.id,
      horizon_at: new Date(take.horizon_at).toISOString(),
      created_at: new Date(take.created_at).toISOString(),
    };
  },
  getEvaluation: async (takeId) => {
    const evaluation = await getEvaluation(takeId);
    return evaluation ? { result: evaluation.result } : undefined;
  },
  now: () => Date.now(),
};

/* ------------------------------------------------------------------ deposits */

export interface PoolDeposit {
  id: string;
  take_id: string;
  account_id: string;
  side: PoolSide;
  amount: string;
  created_at: string;
}

export interface SideTotals {
  side: PoolSide;
  depositCount: number;
  total: string;
  units: number;
  lockedAt: string | null;
}

export interface PoolState {
  takeId: string;
  yes: SideTotals;
  no: SideTotals;
  pot: string;
  potUnits: number;
  cutoffAt: string | null;
}

export type DepositOutcome =
  | {
      ok: true;
      deposit: PoolDeposit;
      pool: PoolState;
      /** The instant this deposit was accepted, and the one after which none would be. */
      acceptedAt: string;
      cutoffAt: string;
    }
  | { ok: false; code: "take_not_found" }
  | { ok: false; code: "invalid_amount"; detail: string }
  | { ok: false; code: "invalid_side"; detail: string }
  /** The cutoff (§5 fix A). Carries the instant deposits closed. */
  | { ok: false; code: "deposits_closed"; closedAt: string; horizonAt: string; detail: string };

/**
 * Deposit a notional amount on one side of a Take.
 *
 * Refused after the cutoff with `deposits_closed` and the instant they closed. An
 * account may deposit on both sides and more than once on either: blocking a self-hedge
 * would be a rule nobody asked for, and the rake is what makes it cost something.
 */
export async function deposit(
  input: { takeId: string; accountId: string; side: string; amount: string | number },
  deps: PoolLedgerDeps = defaultPoolLedgerDeps,
): Promise<DepositOutcome> {
  if (input.side !== "yes" && input.side !== "no") {
    return { ok: false, code: "invalid_side", detail: `side must be "yes" or "no", got "${input.side}"` };
  }
  const units = parseAmount(input.amount);
  if (units === null) {
    return {
      ok: false,
      code: "invalid_amount",
      detail: "amount must be a positive decimal with at most six places",
    };
  }
  const take = await deps.getTake(input.takeId);
  if (!take) return { ok: false, code: "take_not_found" };

  const window = depositWindow(take);
  const nowMs = deps.now();
  if (nowMs > toMs(window.cutoffAt)!) {
    return {
      ok: false,
      code: "deposits_closed",
      closedAt: window.cutoffAt,
      horizonAt: window.horizonAt,
      detail: `deposits closed at ${window.cutoffAt}, ${window.cutoffWindowMs / 3_600_000}h before the horizon`,
    };
  }

  const id = newId("pdep");
  const acceptedAt = new Date(nowMs).toISOString();
  const amount = formatAmount(units);

  await deps.store.transaction(async (db) => {
    await db.execute(
      `INSERT INTO pool_deposits (id, take_id, account_id, side, amount, created_at)
       VALUES ($1, $2, $3, $4, $5::numeric, $6)`,
      [id, input.takeId, input.accountId, input.side, amount, acceptedAt],
    );
    // The aggregate is a summary kept in step with the rows; it is never what a
    // settlement computes from, and `recomputePoolAggregates` can rebuild it.
    await db.execute(
      `INSERT INTO take_pools (take_id, side, deposit_count, total_amount, locked_at)
       VALUES ($1, $2, 1, $3::numeric, $4)
       ON CONFLICT (take_id, side) DO UPDATE SET
         deposit_count = take_pools.deposit_count + 1,
         total_amount = take_pools.total_amount + EXCLUDED.total_amount,
         locked_at = COALESCE(take_pools.locked_at, EXCLUDED.locked_at)`,
      [input.takeId, input.side, amount, window.cutoffAt],
    );
  });

  return {
    ok: true,
    deposit: {
      id,
      take_id: input.takeId,
      account_id: input.accountId,
      side: input.side,
      amount,
      created_at: acceptedAt,
    },
    pool: await poolState(input.takeId, deps),
    acceptedAt,
    cutoffAt: window.cutoffAt,
  };
}

export async function listDeposits(takeId: string, store: PoolLedgerStore = defaultStore): Promise<PoolDeposit[]> {
  const rows = await store.query<{
    id: string;
    take_id: string;
    account_id: string;
    side: PoolSide;
    amount: unknown;
    created_at: string | Date;
  }>(
    `SELECT id, take_id, account_id, side, amount, created_at
       FROM pool_deposits
      WHERE take_id = $1
      ORDER BY created_at ASC, id ASC`,
    [takeId],
  );
  return rows.map((row) => ({
    id: String(row.id),
    take_id: String(row.take_id),
    account_id: String(row.account_id),
    side: row.side,
    amount: formatAmount(decimalToUnits(row.amount) ?? 0),
    created_at: new Date(row.created_at).toISOString(),
  }));
}

/** Totals per side, summed from the deposit rows — the source of truth, not the summary. */
export function totalsOf(deposits: PoolDeposit[]): { yes: number; no: number; yesCount: number; noCount: number } {
  let yes = 0;
  let no = 0;
  let yesCount = 0;
  let noCount = 0;
  for (const d of deposits) {
    const units = parseAmount(d.amount);
    if (units === null) throw new Error(`stored deposit ${d.id} has an unreadable amount "${d.amount}"`);
    if (d.side === "yes") {
      yes += units;
      yesCount += 1;
    } else {
      no += units;
      noCount += 1;
    }
    if (!Number.isSafeInteger(yes) || !Number.isSafeInteger(no)) {
      throw new Error("pool total exceeds the safe integer range");
    }
  }
  return { yes, no, yesCount, noCount };
}

export async function poolState(
  takeId: string,
  deps: PoolLedgerDeps = defaultPoolLedgerDeps,
): Promise<PoolState> {
  const deposits = await listDeposits(takeId, deps.store);
  const totals = totalsOf(deposits);
  const rows = await deps.store.query<{ side: PoolSide; locked_at: string | Date | null }>(
    "SELECT side, locked_at FROM take_pools WHERE take_id = $1",
    [takeId],
  );
  const locked = new Map(rows.map((r) => [r.side, r.locked_at ? new Date(r.locked_at).toISOString() : null]));
  const take = await deps.getTake(takeId);
  return {
    takeId,
    yes: { side: "yes", depositCount: totals.yesCount, total: formatAmount(totals.yes), units: totals.yes, lockedAt: locked.get("yes") ?? null },
    no: { side: "no", depositCount: totals.noCount, total: formatAmount(totals.no), units: totals.no, lockedAt: locked.get("no") ?? null },
    pot: formatAmount(totals.yes + totals.no),
    potUnits: totals.yes + totals.no,
    cutoffAt: take ? depositWindow(take).cutoffAt : null,
  };
}

/**
 * Rebuild `take_pools` from `pool_deposits`.
 *
 * The aggregates are a summary; the deposit rows are what a settlement computes from.
 * This makes that explicit and repairable, and the ledger test asserts the two never
 * disagree after a run.
 */
export async function recomputePoolAggregates(
  takeId: string,
  deps: PoolLedgerDeps = defaultPoolLedgerDeps,
): Promise<PoolState> {
  const deposits = await listDeposits(takeId, deps.store);
  const totals = totalsOf(deposits);
  const take = await deps.getTake(takeId);
  const lockedAt = take ? depositWindow(take).cutoffAt : null;
  for (const side of ["yes", "no"] as const) {
    const count = side === "yes" ? totals.yesCount : totals.noCount;
    const units = side === "yes" ? totals.yes : totals.no;
    if (count === 0) {
      await deps.store.execute("DELETE FROM take_pools WHERE take_id = $1 AND side = $2", [takeId, side]);
      continue;
    }
    await deps.store.execute(
      `INSERT INTO take_pools (take_id, side, deposit_count, total_amount, locked_at)
       VALUES ($1, $2, $3, $4::numeric, $5)
       ON CONFLICT (take_id, side) DO UPDATE SET
         deposit_count = EXCLUDED.deposit_count,
         total_amount = EXCLUDED.total_amount,
         locked_at = COALESCE(take_pools.locked_at, EXCLUDED.locked_at)`,
      [takeId, side, count, formatAmount(units), lockedAt],
    );
  }
  return poolState(takeId, deps);
}

/* ----------------------------------------------------------- allocation maths */

interface Weighted {
  key: string;
  units: number;
}

/**
 * Split `amount` across `weights` pro-rata, in whole units, by largest remainder.
 *
 * The integer floor of each share can leave up to `weights.length - 1` units over; those
 * go one each to the largest remainders, ties broken by key, so the result is identical
 * on every run and the shares always sum to `amount` exactly.
 */
export function allocateProRata(
  amount: number,
  weights: Weighted[],
): { total: number; shares: { key: string; units: number }[] } {
  checkUnits(amount, "amount");
  const totalWeight = weights.reduce((sum, w) => {
    checkUnits(w.units, `weight ${w.key}`);
    return sum + w.units;
  }, 0);
  if (amount < 0) throw new Error("cannot allocate a negative amount");
  if (totalWeight === 0) {
    if (amount !== 0) throw new Error("cannot allocate a positive amount across zero weight");
    return { total: 0, shares: weights.map((w) => ({ key: w.key, units: 0 })) };
  }

  const bigAmount = BigInt(amount);
  const bigWeight = BigInt(totalWeight);
  const rows = weights.map((w) => {
    const exact = BigInt(w.units) * bigAmount;
    return {
      key: w.key,
      units: Number(exact / bigWeight),
      remainder: exact % bigWeight,
    };
  });

  let assigned = rows.reduce((sum, r) => sum + r.units, 0);
  let leftover = amount - assigned;
  if (leftover < 0 || leftover > rows.length) {
    throw new Error(`allocation over/under-assigned: ${leftover} units across ${rows.length} shares`);
  }
  const order = [...rows].sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });
  for (let i = 0; i < leftover; i += 1) {
    order[i].units += 1;
  }
  assigned = rows.reduce((sum, r) => sum + r.units, 0);
  if (assigned !== amount) {
    throw new Error(`allocation produced ${assigned} units for ${amount}`);
  }
  return {
    total: assigned,
    shares: weights.map((w) => ({ key: w.key, units: rows.find((r) => r.key === w.key)!.units })),
  };
}

function checkUnits(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer, got ${value}`);
  }
}

/* -------------------------------------------------------------- distribution */

export interface AccountPayout {
  account_id: string;
  deposited: string;
  swept_share: string;
  /** Stake back plus the swept share: what the account is credited in total. */
  payout: string;
}

export interface DepositLine {
  deposit_id: string;
  account_id: string;
  side: PoolSide;
  deposited: string;
  swept_share: string;
  payout: string;
}

export interface SettlementDistribution {
  policy: typeof LEDGER_POLICY;
  kind: "sweep" | "refund";
  outcome: EvaluationResult;
  winning_side: PoolSide | null;
  rake_bps: number;
  totals: { yes: string; no: string; pot: string };
  swept: string;
  rake: string;
  payouts: AccountPayout[];
  lines: DepositLine[];
  /** Losing-side deposits that were swept, per account. Never paid. */
  forfeited: { account_id: string; deposited: string }[];
  refunds: { account_id: string; deposited: string; refund: string }[];
}

export interface SettlementPlan {
  outcome: EvaluationResult;
  kind: "sweep" | "refund";
  winningSide: PoolSide | null;
  sweptUnits: number;
  rakeUnits: number;
  potUnits: number;
  distribution: SettlementDistribution;
  reason: string | null;
}

function winnerFor(outcome: EvaluationResult): PoolSide | null {
  if (outcome === "met") return "yes";
  if (outcome === "not_met") return "no";
  return null;
}

/**
 * Turn a verdict and the deposit rows into the exact numbers a settlement writes.
 *
 * Pure: no I/O, no clock. The three invariants it enforces before returning are the ones
 * a settlement must never violate — the swept amount plus the rake is the losing side,
 * the payouts plus the rake is the pot, and the swept shares sum to the swept amount.
 */
export function planSettlement(input: {
  outcome: EvaluationResult;
  deposits: PoolDeposit[];
  rakeBps?: number;
}): SettlementPlan {
  const rakeBps = input.rakeBps ?? RAKE_BPS;
  const totals = totalsOf(input.deposits);
  const pot = totals.yes + totals.no;
  const winningSide = winnerFor(input.outcome);
  const totalsJson = { yes: formatAmount(totals.yes), no: formatAmount(totals.no), pot: formatAmount(pot) };

  const refund = (reason: string): SettlementPlan => {
    const perAccount = new Map<string, number>();
    for (const d of input.deposits) {
      perAccount.set(d.account_id, (perAccount.get(d.account_id) ?? 0) + parseAmount(d.amount)!);
    }
    const refunds = [...perAccount.entries()]
      .map(([account_id, units]) => ({ account_id, deposited: formatAmount(units), refund: formatAmount(units) }))
      .sort((a, b) => (a.account_id < b.account_id ? -1 : 1));
    const refunded = refunds.reduce((sum, r) => sum + parseAmount(r.refund)!, 0);
    if (refunded !== pot) {
      throw new Error(`refund of ${refunded} units does not equal the pot of ${pot}`);
    }
    const distribution: SettlementDistribution = {
      policy: LEDGER_POLICY,
      kind: "refund",
      outcome: input.outcome,
      winning_side: null,
      rake_bps: rakeBps,
      totals: totalsJson,
      swept: formatAmount(0),
      rake: formatAmount(0),
      payouts: [],
      lines: [],
      forfeited: [],
      refunds,
    };
    return { outcome: input.outcome, kind: "refund", winningSide: null, sweptUnits: 0, rakeUnits: 0, potUnits: pot, distribution, reason };
  };

  if (!winningSide) {
    return refund(`unresolvable:${input.outcome}`);
  }

  const winning = input.deposits.filter((d) => d.side === winningSide);
  if (winning.length === 0) {
    // Nobody is on the winning side, so there is no one to sweep to. Refunding is the
    // only outcome that does not quietly keep the money.
    return refund("no_winning_deposits");
  }

  const losing = input.deposits.filter((d) => d.side !== winningSide);
  const losingUnits = winningSide === "yes" ? totals.no : totals.yes;
  const rakeUnits = Number((BigInt(losingUnits) * BigInt(rakeBps)) / 10_000n);
  const sweptUnits = losingUnits - rakeUnits;

  const winningUnits = winningSide === "yes" ? totals.yes : totals.no;
  const allocation = allocateProRata(
    sweptUnits,
    winning.map((d) => ({ key: d.id, units: parseAmount(d.amount)! })),
  );
  const sweptByDeposit = new Map(allocation.shares.map((s) => [s.key, s.units]));

  const lines: DepositLine[] = winning
    .map((d) => {
      const deposited = parseAmount(d.amount)!;
      const sweptShare = sweptByDeposit.get(d.id) ?? 0;
      return {
        deposit_id: d.id,
        account_id: d.account_id,
        side: d.side,
        deposited: formatAmount(deposited),
        swept_share: formatAmount(sweptShare),
        payout: formatAmount(deposited + sweptShare),
      };
    })
    .sort((a, b) => (a.deposit_id < b.deposit_id ? -1 : a.deposit_id > b.deposit_id ? 1 : 0));

  const perAccount = new Map<string, { deposited: number; swept: number }>();
  for (const line of lines) {
    const current = perAccount.get(line.account_id) ?? { deposited: 0, swept: 0 };
    current.deposited += parseAmount(line.deposited)!;
    current.swept += parseAmount(line.swept_share)!;
    perAccount.set(line.account_id, current);
  }
  const payouts: AccountPayout[] = [...perAccount.entries()]
    .map(([account_id, v]) => ({
      account_id,
      deposited: formatAmount(v.deposited),
      swept_share: formatAmount(v.swept),
      payout: formatAmount(v.deposited + v.swept),
    }))
    .sort((a, b) => (a.account_id < b.account_id ? -1 : 1));

  const forfeitByAccount = new Map<string, number>();
  for (const d of losing) {
    forfeitByAccount.set(d.account_id, (forfeitByAccount.get(d.account_id) ?? 0) + parseAmount(d.amount)!);
  }
  const forfeited = [...forfeitByAccount.entries()]
    .map(([account_id, units]) => ({ account_id, deposited: formatAmount(units) }))
    .sort((a, b) => (a.account_id < b.account_id ? -1 : 1));

  const distributedUnits = payouts.reduce((sum, p) => sum + parseAmount(p.payout)!, 0);
  const sweptShareTotal = lines.reduce((sum, l) => sum + parseAmount(l.swept_share)!, 0);
  if (sweptUnits + rakeUnits !== losingUnits) {
    throw new Error(`swept ${sweptUnits} + rake ${rakeUnits} != losing ${losingUnits}`);
  }
  if (distributedUnits + rakeUnits !== pot) {
    throw new Error(`payouts ${distributedUnits} + rake ${rakeUnits} != pot ${pot}`);
  }
  if (sweptShareTotal !== sweptUnits) {
    throw new Error(`swept shares ${sweptShareTotal} != swept ${sweptUnits}`);
  }
  if (winningUnits + losingUnits !== pot) {
    throw new Error(`side totals ${winningUnits} + ${losingUnits} != pot ${pot}`);
  }

  const distribution: SettlementDistribution = {
    policy: LEDGER_POLICY,
    kind: "sweep",
    outcome: input.outcome,
    winning_side: winningSide,
    rake_bps: rakeBps,
    totals: totalsJson,
    swept: formatAmount(sweptUnits),
    rake: formatAmount(rakeUnits),
    payouts,
    lines,
    forfeited,
    refunds: [],
  };
  return { outcome: input.outcome, kind: "sweep", winningSide, sweptUnits, rakeUnits, potUnits: pot, distribution, reason: null };
}

/* ----------------------------------------------------------------- postings */

export type PostingRole = "payout" | "refund" | "rake" | "pot" | "draw";

export interface SettlementPosting {
  account_id: string;
  role: PostingRole;
  /** Signed base units: what leaves the pot is negative, what it is credited to is positive. */
  units: number;
}

/**
 * What a settlement owes, against what its pot holds. The shortfall is defined here, once,
 * and everywhere else in this module reads it from this function.
 *
 * `requiredUnits` is everything the entry must credit: the payouts to the winning side, the
 * refunds on an unresolvable settlement, and the rake. `potUnits` is what the pool took in
 * deposits, which is the only thing a settlement can spend without help. The difference,
 * floored at zero, is the **shortfall**: the amount the reserve has to stand behind so the
 * settlement still pays. A negative difference is a **surplus** and is never paid out of a
 * settlement: an entry that debited more than it credited would hide a defect, so
 * `settlementPostings` refuses it.
 *
 * With the shipped planner this is always zero, because the plan is derived from the same
 * deposit rows the pot sums. It is a guard, not a daily flow.
 */
export interface SettlementFunding {
  requiredUnits: number;
  potUnits: number;
  shortfallUnits: number;
  surplusUnits: number;
}

export function settlementFunding(plan: SettlementPlan, potUnits: number = plan.potUnits): SettlementFunding {
  const requiredUnits =
    plan.distribution.payouts.reduce((sum, payout) => sum + (decimalToUnits(payout.payout) ?? 0), 0) +
    plan.distribution.refunds.reduce((sum, refund) => sum + (decimalToUnits(refund.refund) ?? 0), 0) +
    plan.rakeUnits;
  const difference = requiredUnits - potUnits;
  return {
    requiredUnits,
    potUnits,
    shortfallUnits: Math.max(0, difference),
    surplusUnits: Math.max(0, -difference),
  };
}

/** The settlement's own pot, named by its Take. The one line every entry debits. */
export function potAccountId(takeId: string): string {
  return `pool:${takeId}`;
}

/**
 * The entry a settlement writes: every credit it pays out, one debit of the pot, and, when
 * the plan owes more than the pot holds, one debit of the reserve for the difference.
 *
 * This is what gives the rake a destination instead of leaving it a number in a column, and
 * it is what makes a shortfall a posting rather than an exception: the vault line is signed
 * negatively, so the same entry that pays a deposit more than its pool took also reduces the
 * reserve, and the entry still sums to zero. A refund writes no rake line, because it takes
 * no rake, and no draw line, because a refund can never exceed the pot it returns.
 */
export function settlementPostings(
  plan: SettlementPlan,
  takeId: string,
  potUnits: number = plan.potUnits,
): SettlementPosting[] {
  const funding = settlementFunding(plan, potUnits);
  if (funding.surplusUnits > 0) {
    throw new Error(
      `the plan for ${takeId} owes ${funding.requiredUnits} units against a pot of ${potUnits}, a surplus of ${funding.surplusUnits}: a settlement may not debit more than it credits`,
    );
  }

  const postings: SettlementPosting[] = [];
  for (const payout of plan.distribution.payouts) {
    postings.push({ account_id: payout.account_id, role: "payout", units: parseAmount(payout.payout)! });
  }
  for (const refund of plan.distribution.refunds) {
    postings.push({ account_id: refund.account_id, role: "refund", units: parseAmount(refund.refund)! });
  }
  if (plan.rakeUnits > 0) {
    postings.push({ account_id: VAULT_ACCOUNT_ID, role: "rake", units: plan.rakeUnits });
  }
  if (funding.shortfallUnits > 0) {
    postings.push({ account_id: VAULT_ACCOUNT_ID, role: "draw", units: -funding.shortfallUnits });
  }
  postings.push({ account_id: potAccountId(takeId), role: "pot", units: -potUnits });

  const total = postings.reduce((sum, p) => sum + p.units, 0);
  if (total !== 0) {
    throw new Error(`the postings for ${takeId} sum to ${total} units, not zero`);
  }
  return postings;
}

/** The reserve's balance: the sum of the postings made to it. */
async function reserveUnitsIn(store: PoolLedgerStore): Promise<number> {
  const rows = await store.query<{ total: unknown }>(
    "SELECT COALESCE(SUM(units), 0) AS total FROM ledger_postings WHERE account_id = $1",
    [VAULT_ACCOUNT_ID],
  );
  return storedUnits(rows[0]?.total);
}

/**
 * A settlement owed more than its pot held, and the reserve could not cover the difference.
 *
 * Thrown, never returned as a status: a caller that forgot to read a new field would carry
 * on as if the pool had settled. It is raised inside the transaction that would have written
 * the entry, so the settlement stays `pending`, no posting lands, and the reserve cannot go
 * negative by a rounding error nobody looked at.
 */
export class VaultReserveShortfallError extends Error {
  readonly detail: {
    takeId: string;
    requiredUnits: number;
    potUnits: number;
    shortfallUnits: number;
    reserveUnits: number;
  };

  constructor(detail: VaultReserveShortfallError["detail"]) {
    super(
      `settlement for ${detail.takeId} owes ${formatAmount(detail.requiredUnits)} units against a pot of ${formatAmount(detail.potUnits)}, ` +
        `a shortfall of ${formatAmount(detail.shortfallUnits)}, and the reserve holds ${formatAmount(detail.reserveUnits)}: ` +
        "refusing to settle rather than pay what the vault does not have",
    );
    this.name = "VaultReserveShortfallError";
    this.detail = detail;
  }
}

/**
 * Write the entry. Called only inside the transaction that flips the settlement off
 * `pending`, so a settlement cannot exist without its entry and a second flip cannot
 * write a second one — `uniq_ledger_posting_line` refuses that at the index.
 */
async function writeSettlementPostings(
  store: PoolLedgerStore,
  takeId: string,
  plan: SettlementPlan,
  createdAt: string,
  potUnits: number,
): Promise<void> {
  for (const posting of settlementPostings(plan, takeId, potUnits)) {
    await store.execute(
      `INSERT INTO ledger_postings (id, settlement_take_id, account_id, role, units, created_at)
       VALUES ($1, $2, $3, $4, $5::numeric, $6)`,
      [newId("post"), takeId, posting.account_id, posting.role, String(posting.units), createdAt],
    );
  }
}

/* --------------------------------------------------------------- settlements */

export interface SettlementRow {
  take_id: string;
  status: SettlementStatus;
  outcome: EvaluationResult;
  opened_on_outcome: EvaluationResult;
  winning_side: PoolSide | null;
  swept_amount: string | null;
  rake_amount: string | null;
  distribution: SettlementDistribution | null;
  reason: string | null;
  settles_at: string;
  settled_at: string | null;
  created_at: string;
}

interface RawSettlement {
  take_id: string;
  status: SettlementStatus;
  outcome: EvaluationResult;
  opened_on_outcome: EvaluationResult;
  winning_side: PoolSide | null;
  swept_amount: unknown;
  rake_amount: unknown;
  distribution_json: unknown;
  reason: string | null;
  settles_at: string | Date;
  settled_at: string | Date | null;
  created_at: string | Date;
}

function toSettlement(row: RawSettlement): SettlementRow {
  return {
    take_id: String(row.take_id),
    status: row.status,
    outcome: row.outcome,
    opened_on_outcome: row.opened_on_outcome,
    winning_side: row.winning_side,
    swept_amount: row.swept_amount === null || row.swept_amount === undefined ? null : formatAmount(decimalToUnits(row.swept_amount) ?? 0),
    rake_amount: row.rake_amount === null || row.rake_amount === undefined ? null : formatAmount(decimalToUnits(row.rake_amount) ?? 0),
    distribution: row.distribution_json === null || row.distribution_json === undefined
      ? null
      : typeof row.distribution_json === "string"
        ? (JSON.parse(row.distribution_json) as SettlementDistribution)
        : (row.distribution_json as SettlementDistribution),
    reason: row.reason === null || row.reason === undefined ? null : String(row.reason),
    settles_at: new Date(row.settles_at).toISOString(),
    settled_at: row.settled_at === null || row.settled_at === undefined ? null : new Date(row.settled_at).toISOString(),
    created_at: new Date(row.created_at).toISOString(),
  };
}

export async function settlementFor(
  takeId: string,
  store: PoolLedgerStore = defaultStore,
): Promise<SettlementRow | null> {
  const rows = await store.query<RawSettlement>("SELECT * FROM pool_settlements WHERE take_id = $1", [takeId]);
  return rows[0] ? toSettlement(rows[0]) : null;
}

export type OpenSettlementOutcome =
  | { status: "take_not_found" }
  | { status: "not_due"; horizonAt: string }
  | { status: "awaiting_verdict"; horizonAt: string; detail: string }
  | { status: SettlementStatus; created: boolean; settlement: SettlementRow };

/**
 * Open the settlement at the horizon: `pending`, nothing paid.
 *
 * The outcome comes from the stored evaluation and nowhere else. If no evaluation exists
 * yet there is no verdict to settle on, so nothing is written and the call reports
 * `awaiting_verdict` — a settlement invented here would be a second opinion.
 */
export async function openSettlement(
  takeId: string,
  deps: PoolLedgerDeps = defaultPoolLedgerDeps,
): Promise<OpenSettlementOutcome> {
  const take = await deps.getTake(takeId);
  if (!take) return { status: "take_not_found" };

  const existing = await settlementFor(takeId, deps.store);
  if (existing) return { status: existing.status, created: false, settlement: existing };

  const horizonMs = toMs(take.horizon_at);
  if (horizonMs === null) return { status: "not_due", horizonAt: take.horizon_at };
  if (deps.now() < horizonMs) {
    return { status: "not_due", horizonAt: new Date(horizonMs).toISOString() };
  }

  const evaluation = await deps.getEvaluation(takeId);
  if (!evaluation) {
    return {
      status: "awaiting_verdict",
      horizonAt: new Date(horizonMs).toISOString(),
      detail: "no take_evaluations row exists, so there is no verdict to settle on",
    };
  }

  const settlesAt = settleDueAt(take.horizon_at);
  const winningSide = winnerFor(evaluation.result);
  await deps.store.execute(
    `INSERT INTO pool_settlements
       (take_id, status, outcome, opened_on_outcome, winning_side, reason, settles_at, created_at)
     VALUES ($1, 'pending', $2, $2, $3, $4, $5, $6)
     ON CONFLICT (take_id) DO NOTHING`,
    [
      takeId,
      evaluation.result,
      winningSide,
      winningSide ? null : `unresolvable:${evaluation.result}`,
      settlesAt,
      nowIso(),
    ],
  );

  const settlement = await settlementFor(takeId, deps.store);
  return settlement
    ? { status: settlement.status, created: true, settlement }
    : { status: "awaiting_verdict", horizonAt: new Date(horizonMs).toISOString(), detail: "settlement insert did not land" };
}

export type SettleOutcome =
  | { status: "take_not_found" }
  | { status: "no_settlement"; detail: string }
  | { status: "awaiting_verdict"; settlement: SettlementRow; detail: string }
  | { status: "dispute_window_open"; settlement: SettlementRow }
  | { status: SettlementStatus; changed: boolean; settlement: SettlementRow };

/**
 * The `pending -> settled` (or `pending -> refunded`) transition.
 *
 * Nothing moves before `settles_at`, and at that instant the verdict is read again: if it
 * was corrected inside the window, this settles on the corrected reading and the row
 * keeps both (`opened_on_outcome` vs `outcome`). The UPDATE is guarded on
 * `status = 'pending'`, so two callers cannot both pay.
 *
 * The plan, the pot, the reserve and the entry are all read and written inside one
 * transaction, so the balance the shortfall guard saw is the balance the drawing lands
 * against. A plan that owes more than its pot is covered from `vault:commons` by a `draw`
 * posting; a shortfall larger than the reserve throws `VaultReserveShortfallError` and
 * writes nothing at all.
 */
export async function settle(
  takeId: string,
  deps: PoolLedgerDeps = defaultPoolLedgerDeps,
): Promise<SettleOutcome> {
  const settlement = await settlementFor(takeId, deps.store);
  if (!settlement) return { status: "no_settlement", detail: "no settlement has been opened for this Take" };
  if (settlement.status !== "pending") return { status: settlement.status, changed: false, settlement };

  if (deps.now() < toMs(settlement.settles_at)!) {
    return { status: "dispute_window_open", settlement };
  }

  const evaluation = await deps.getEvaluation(takeId);
  if (!evaluation) {
    return {
      status: "awaiting_verdict",
      settlement,
      detail: "the verdict was removed during the dispute window, so nothing can settle on it",
    };
  }

  const take = await deps.getTake(takeId);
  if (!take) return { status: "take_not_found" };
  const planOf = deps.planSettlement ?? planSettlement;
  const settledAt = new Date(deps.now()).toISOString();

  const updated = await deps.store.transaction(async (db) => {
    const deposits = await listDeposits(takeId, db);
    const plan = planOf({ outcome: evaluation.result, deposits });
    const totals = totalsOf(deposits);
    const potUnits = totals.yes + totals.no;
    const funding = settlementFunding(plan, potUnits);

    if (funding.shortfallUnits > 0) {
      const reserveUnits = await reserveUnitsIn(db);
      if (reserveUnits < funding.shortfallUnits) {
        throw new VaultReserveShortfallError({
          takeId,
          requiredUnits: funding.requiredUnits,
          potUnits,
          shortfallUnits: funding.shortfallUnits,
          reserveUnits,
        });
      }
    }

    const rows = await db.execute(
      `UPDATE pool_settlements SET
         status = $2,
         outcome = $3,
         winning_side = $4,
         swept_amount = $5::numeric,
         rake_amount = $6::numeric,
         distribution_json = $7::jsonb,
         reason = $8,
         settled_at = $9
       WHERE take_id = $1 AND status = 'pending'`,
      [
        takeId,
        plan.kind === "refund" ? "refunded" : "settled",
        plan.outcome,
        plan.winningSide,
        formatAmount(plan.sweptUnits),
        formatAmount(plan.rakeUnits),
        JSON.stringify(plan.distribution),
        plan.reason,
        settledAt,
      ],
    );
    // The entry that says where the pot went is written by the same transaction that
    // flips the status, and only when the flip actually happened: a settlement that
    // already moved cannot post its pot a second time.
    if (rows > 0) await writeSettlementPostings(db, takeId, plan, settledAt, potUnits);
    return rows;
  });

  const after = await settlementFor(takeId, deps.store);
  if (!after) throw new Error("settlement disappeared during the transition");
  return { status: after.status, changed: updated > 0, settlement: after };
}

/* ------------------------------------------------------------------- reading */

export interface TakeLedger {
  pool: PoolState;
  deposits: PoolDeposit[];
  settlement: SettlementRow | null;
}

export async function ledgerForTake(
  takeId: string,
  deps: PoolLedgerDeps = defaultPoolLedgerDeps,
): Promise<TakeLedger> {
  return {
    pool: await poolState(takeId, deps),
    deposits: await listDeposits(takeId, deps.store),
    settlement: await settlementFor(takeId, deps.store),
  };
}
