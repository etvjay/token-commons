import {
  VaultReserveShortfallError,
  defaultPoolLedgerDeps,
  openSettlement,
  settle,
  type PoolLedgerDeps,
  type PoolLedgerStore,
  type PoolSide,
  type SettlementRow,
  type SettlementStatus,
} from "./pool-ledger";
import type { EvaluationResult } from "./types";

/**
 * The settlement sweep (#68).
 *
 * `lib/pool-ledger.ts` is correct and tested, but nothing invoked it on a clock: a pool
 * stayed `pending` forever unless somebody called the ledger by hand, so no pool ever
 * paid out in a running app. This module is the clock — it walks the Takes that hold
 * deposits and drives the two transitions the ledger owns:
 *
 *   - **open** a `pending` settlement once the horizon has passed and no settlement row
 *     exists, taking the outcome from the stored verdict;
 *   - **settle** it once `settles_at` has passed and it is still `pending`, re-reading the
 *     verdict at that instant.
 *
 * It does not reimplement either transition, and it holds no arithmetic: the cutoff, the
 * dispute window, the pro-rata split, the rake and the `status = 'pending'` guard on the
 * UPDATE all stay in `lib/pool-ledger.ts`. A sweep therefore cannot pay twice, cannot
 * invent a verdict and cannot move a number the ledger would not have moved.
 *
 * Idempotence is a property of the calls, not of this loop: a second run in the same
 * minute finds the settlement already open (`created: false`) and not yet due
 * (`dispute_window_open`), or already final, and writes nothing. The report says
 * `changes: 0` when it did.
 */

export interface SweepDeps {
  /** Used to find the Takes that hold deposits. The ledger does the rest. */
  store: PoolLedgerStore;
  ledger: PoolLedgerDeps;
}

export const defaultSweepDeps: SweepDeps = {
  store: defaultPoolLedgerDeps.store,
  ledger: defaultPoolLedgerDeps,
};

export interface OpenedSettlement {
  takeId: string;
  outcome: EvaluationResult;
  winningSide: PoolSide | null;
  settlesAt: string;
}

export interface ClosedSettlement {
  takeId: string;
  status: Extract<SettlementStatus, "settled" | "refunded">;
  outcome: EvaluationResult;
  /** The verdict the settlement was opened on, which a correction may have changed. */
  openedOnOutcome: EvaluationResult;
  winningSide: PoolSide | null;
  swept: string | null;
  rake: string | null;
  reason: string | null;
  settledAt: string | null;
}

export interface SweepNote {
  takeId: string;
  reason: string;
  detail: string;
}

export interface SweepReport {
  ranAt: string;
  /** Takes holding at least one deposit. A Take with no deposits has no pool to settle. */
  scanned: number;
  opened: OpenedSettlement[];
  closed: ClosedSettlement[];
  /** Open settlements still inside their 72h dispute window. Funds have not moved. */
  waiting: { takeId: string; settlesAt: string }[];
  /** Takes this run deliberately did nothing for, each with the reason. */
  skipped: SweepNote[];
  /**
   * Settlements the reserve could not cover: a plan that owed more than its pot, against a
   * vault that held less than the difference. Nothing was written for these and they are
   * still `pending`, which is the loud failure rather than a payout the book cannot back.
   */
  refused: { takeId: string; shortfallUnits: number; reserveUnits: number; detail: string }[];
  /** Rows this run opened or settled. Zero on a repeat run. */
  changes: number;
}

function closedFrom(settlement: SettlementRow): ClosedSettlement {
  return {
    takeId: settlement.take_id,
    status: settlement.status === "refunded" ? "refunded" : "settled",
    outcome: settlement.outcome,
    openedOnOutcome: settlement.opened_on_outcome,
    winningSide: settlement.winning_side,
    swept: settlement.swept_amount,
    rake: settlement.rake_amount,
    reason: settlement.reason,
    settledAt: settlement.settled_at,
  };
}

/**
 * Open every due settlement and settle every one whose dispute window has closed.
 *
 * The walk is sequential on purpose: each Take is a small, independent transaction and
 * the ledger's own guards are what make concurrency safe, so there is nothing to gain
 * from racing them against each other.
 */
export async function sweepSettlements(deps: SweepDeps = defaultSweepDeps): Promise<SweepReport> {
  const rows = await deps.store.query<{ take_id: string }>(
    "SELECT DISTINCT take_id FROM pool_deposits ORDER BY take_id",
  );

  const report: SweepReport = {
    ranAt: new Date(deps.ledger.now()).toISOString(),
    scanned: rows.length,
    opened: [],
    closed: [],
    waiting: [],
    skipped: [],
    refused: [],
    changes: 0,
  };

  for (const row of rows) {
    const takeId = String(row.take_id);
    const opened = await openSettlement(takeId, deps.ledger);

    switch (opened.status) {
      case "take_not_found":
        report.skipped.push({ takeId, reason: "take_not_found", detail: "a deposit references a Take that no longer exists" });
        continue;
      case "not_due":
        report.skipped.push({ takeId, reason: "horizon_not_reached", detail: `its horizon is ${opened.horizonAt}` });
        continue;
      case "awaiting_verdict":
        report.skipped.push({ takeId, reason: "awaiting_verdict", detail: opened.detail });
        continue;
      default:
        break;
    }

    if (opened.created) {
      report.opened.push({
        takeId,
        outcome: opened.settlement.outcome,
        winningSide: opened.settlement.winning_side,
        settlesAt: opened.settlement.settles_at,
      });
      report.changes += 1;
    }

    let result: Awaited<ReturnType<typeof settle>>;
    try {
      result = await settle(takeId, deps.ledger);
    } catch (error) {
      // One pool the reserve cannot back must not stop the others settling, and it must not
      // be reported as a skip: the run names the shortfall it refused to pay.
      if (!(error instanceof VaultReserveShortfallError)) throw error;
      report.refused.push({
        takeId,
        shortfallUnits: error.detail.shortfallUnits,
        reserveUnits: error.detail.reserveUnits,
        detail: error.message,
      });
      continue;
    }

    switch (result.status) {
      case "take_not_found":
        report.skipped.push({ takeId, reason: "take_not_found", detail: "the Take disappeared during the sweep" });
        continue;
      case "no_settlement":
        report.skipped.push({ takeId, reason: "no_settlement", detail: result.detail });
        continue;
      case "awaiting_verdict":
        report.skipped.push({ takeId, reason: "awaiting_verdict", detail: result.detail });
        continue;
      case "dispute_window_open":
        report.waiting.push({ takeId, settlesAt: result.settlement.settles_at });
        continue;
      default:
        break;
    }

    if (result.changed) {
      report.closed.push(closedFrom(result.settlement));
      report.changes += 1;
    } else {
      report.skipped.push({
        takeId,
        reason: `already_${result.status}`,
        detail: `its settlement is already ${result.status}`,
      });
    }
  }

  return report;
}

/* ---------------------------------------------------------------- env gate */

export interface EnvGate {
  ready: boolean;
  missing: { name: string; why: string }[];
}

/**
 * The sweep needs a database and nothing else: it reads a verdict that is already stored
 * and writes numbers into a `jsonb` column. No provider credential, no chain, no wallet.
 *
 * It still skips rather than fails when the database is missing, so the scheduled job is
 * green and explicit on a repository that has not configured its secrets yet.
 */
export function sweepEnvGate(env: Record<string, string | undefined>): EnvGate {
  const missing: EnvGate["missing"] = [];
  if (!env.DATABASE_URL?.trim()) {
    missing.push({ name: "DATABASE_URL", why: "there is no database to sweep settlements in" });
  }
  return { ready: missing.length === 0, missing };
}
