import {
  RAKE_BPS,
  depositWindow,
  formatAmount,
  parseAmount,
  planSettlement,
  totalsOf,
  type PoolDeposit,
  type PoolSide,
  type SettlementDistribution,
  type SettlementStatus,
  type TakeLedger,
} from "./pool-ledger";
import { isoDate } from "./format";
import { VAULT_ACCOUNT_ID, VAULT_LABEL } from "./vault";
import type { EvaluationResult } from "./types";

/**
 * The Take page's notional pool view (#64).
 *
 * This module holds no arithmetic of its own: totals come from the deposit rows, and a
 * payout projection is the ledger's own `planSettlement` run against a hypothetical
 * outcome, so what the page previews is what a settlement would write. It exists so the
 * page has nothing to compute and nothing to remember about honesty — notably that every
 * figure carries the words "notional, no funds are held or transferred" as data. A
 * figure cannot be rendered without them, because `PoolFigure` is what the UI prints and
 * the label is one of its fields.
 */

/** The sentence that sits next to every figure. Not a footnote, not a tooltip. */
export const NOTIONAL_LABEL = "notional, no funds are held or transferred";

/** What a notional unit is called wherever an amount is printed. */
export const NOTIONAL_UNIT = "notional USDC";

export interface PoolFigure {
  /** Amount, six-decimal ledger precision with trailing zeros trimmed to two places. */
  value: string;
  unit: typeof NOTIONAL_UNIT;
  /** The words that must be printed next to the amount. */
  notional: typeof NOTIONAL_LABEL;
}

/** One unit of notional USDC, as a figure. Every amount on the panel goes through here. */
export function poolFigure(units: number): PoolFigure {
  return { value: displayUnits(units), unit: NOTIONAL_UNIT, notional: NOTIONAL_LABEL };
}

/** Ledger precision, readable: `10.000000` -> `10.00`, `2.666667` stays exact. */
export function displayUnits(units: number): string {
  const fixed = formatAmount(units);
  const [whole, fraction = ""] = fixed.split(".");
  let trimmed = fraction.replace(/0+$/, "");
  if (trimmed.length < 2) trimmed = fraction.slice(0, 2);
  return `${whole}.${trimmed}`;
}

export interface PoolSideView {
  side: PoolSide;
  /** "Yes: the claim resolves met" */
  label: string;
  total: PoolFigure;
  depositCount: number;
  /** This side's share of the pot, as a percentage. Null when the pot is empty. */
  potSharePct: number | null;
}

export interface PoolPositionSideView {
  side: PoolSide;
  deposited: PoolFigure;
  depositCount: number;
  /** The viewer's share of that side, as a percentage. */
  sideSharePct: number;
  /** The viewer's share of the whole pot, as a percentage. */
  potSharePct: number;
}

export interface PoolPositionView {
  signedIn: boolean;
  /** One entry per side the viewer holds; empty when they hold nothing. */
  sides: PoolPositionSideView[];
  total: PoolFigure;
}

export const PROJECTION_DISCLAIMER = "projection · not a balance";

/**
 * The account a rake accrues to, named on the panel.
 *
 * The vault holds no funds and covers a shortfall: the words are the account's name and
 * id, nothing more. A settlement view that said "withheld" left the reader unable to tell
 * withheld from lost.
 */
export interface RakeDestination {
  account: string;
  label: string;
}

export interface PoolProjectionView {
  /** The side that would win, in this projection. */
  winningSide: PoolSide;
  /** Printed beside the headline: this is a projection, not a balance. */
  disclaimer: typeof PROJECTION_DISCLAIMER;
  outcome: Extract<EvaluationResult, "met" | "not_met">;
  headline: string;
  /** The viewer's stake on the winning side. */
  deposited: PoolFigure;
  /** Their pro-rata slice of the losing side, after the rake. */
  sweptShare: PoolFigure;
  /** Stake plus swept share: what a settlement would credit. */
  payout: PoolFigure;
  /** The viewer's stake on the other side, which the rake and the winners take. Null when they hold none. */
  forfeitedIfOtherSideLost: PoolFigure | null;
  /** 20% of the losing side, credited to the vault. Symmetric. */
  rake: PoolFigure;
  /** Where that rake would be credited. Named, not implied. */
  rakeVault: RakeDestination;
  /** The ledger that produced these numbers, so the preview is auditable. */
  policy: string;
}

export interface PoolCutoffView {
  state: "open" | "closed";
  /** The instant deposits closed, or will close. */
  at: string;
  horizonAt: string;
  /** `min(25% of the horizon, 24h)`, in hours, for the sentence that explains it. */
  windowHours: number;
  /** Milliseconds until deposits close; 0 once closed. */
  closesInMs: number;
}

export interface PoolPayoutLineView {
  account: string;
  label: string;
  deposited: PoolFigure;
  payout: PoolFigure;
}

export interface PoolRefundLineView {
  account: string;
  label: string;
  refund: PoolFigure;
}

export interface PoolSettlementView {
  state: "none" | SettlementStatus;
  /**
   * What to say when no settlement row exists, in the tense the clock has earned.
   *
   * The panel used to print "one opens at the horizon (date)" whenever no row was
   * stored, so a horizon two days gone was still described as a promise. A date in
   * the past is a fact, not a future event, and a settlement that should have
   * opened and did not has to be said plainly rather than left hopeful.
   */
  absentSentence: string | null;
  outcome: EvaluationResult | null;
  winningSide: PoolSide | null;
  /** When the 72h dispute window ends and the distribution is written. */
  settlesAt: string | null;
  settledAt: string | null;
  /** Human sentence for a refund. Never a verdict. */
  reason: string | null;
  /** The stored reason code, unedited. */
  reasonCode: string | null;
  pot: PoolFigure | null;
  swept: PoolFigure | null;
  rake: PoolFigure | null;
  /** The account the rake was credited to. Null when no rake was taken. */
  rakeVault: RakeDestination | null;
  payouts: PoolPayoutLineView[];
  payoutTotal: PoolFigure | null;
  refunds: PoolRefundLineView[];
  refundTotal: PoolFigure | null;
  viewerPayout: PoolFigure | null;
  viewerRefund: PoolFigure | null;
  viewerForfeit: PoolFigure | null;
  /** True when the verdict changed during the dispute window. */
  correctedInWindow: boolean;
}

export interface TakePoolView {
  takeId: string;
  notional: typeof NOTIONAL_LABEL;
  yes: PoolSideView;
  no: PoolSideView;
  pot: PoolFigure;
  cutoff: PoolCutoffView;
  position: PoolPositionView;
  /** Payout previews, one per side the viewer holds. Always labelled projections. */
  projections: PoolProjectionView[];
  settlement: PoolSettlementView;
  /** The symmetric rake, stated once for the panel's explanatory sentence. */
  rakePct: number;
  rakeSentence: string;
}

const SIDE_LABEL: Record<PoolSide, string> = {
  yes: "Yes: the claim resolves met",
  no: "No: the claim resolves not met",
};

const REFUND_REASONS: Record<string, string> = {
  "unresolvable:inconclusive":
    "The claim could not be resolved: the evaluation came back inconclusive, so there is no winning side to pay. Every deposit is refunded in full.",
  "unresolvable:not_evaluable":
    "The claim could not be resolved: the evaluation could not read the metric it depends on, so there is no winning side to pay. Every deposit is refunded in full.",
  no_winning_deposits:
    "The claim resolved, but no one had deposited on the winning side, so there is no one to sweep to. Every deposit is refunded in full.",
};

export function refundReason(code: string | null): string | null {
  if (!code) return null;
  return REFUND_REASONS[code] ?? `The settlement refunded every deposit. Stored reason: "${code}".`;
}

function pctOf(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part / whole) * 10000) / 100;
}

export interface TakePoolViewInput {
  ledger: TakeLedger;
  take: { horizon_at: string | Date; created_at: string | Date };
  viewerAccountId: string | null;
  nowMs: number;
}

export function takePoolView(input: TakePoolViewInput): TakePoolView {
  const { ledger, take, viewerAccountId, nowMs } = input;
  const deposits: PoolDeposit[] = ledger.deposits;
  const totals = totalsOf(deposits);
  const potUnits = totals.yes + totals.no;
  const window = depositWindow(take);
  const cutoffMs = Date.parse(window.cutoffAt);

  const viewerDeposits = viewerAccountId
    ? deposits.filter((d) => d.account_id === viewerAccountId)
    : [];
  const viewerYes = viewerDeposits.filter((d) => d.side === "yes");
  const viewerNo = viewerDeposits.filter((d) => d.side === "no");
  const viewerYesUnits = viewerYes.reduce((sum, d) => sum + (parseAmount(d.amount) ?? 0), 0);
  const viewerNoUnits = viewerNo.reduce((sum, d) => sum + (parseAmount(d.amount) ?? 0), 0);

  const positionSides: PoolPositionSideView[] = [];
  for (const side of ["yes", "no"] as const) {
    const mine = side === "yes" ? viewerYesUnits : viewerNoUnits;
    const sideUnits = side === "yes" ? totals.yes : totals.no;
    if (mine === 0) continue;
    positionSides.push({
      side,
      deposited: poolFigure(mine),
      depositCount: (side === "yes" ? viewerYes : viewerNo).length,
      sideSharePct: pctOf(mine, sideUnits) ?? 0,
      potSharePct: pctOf(mine, potUnits) ?? 0,
    });
  }

  const projections: PoolProjectionView[] = [];
  for (const side of positionSides.map((p) => p.side)) {
    const outcome = side === "yes" ? "met" : "not_met";
    // The same function a settlement calls, run against a hypothetical verdict: the
    // preview cannot drift from the payout, because it *is* the payout computation.
    const plan = planSettlement({ outcome, deposits });
    if (plan.kind !== "sweep") continue;
    const mine = plan.distribution.payouts.find((p) => p.account_id === viewerAccountId);
    if (!mine) continue;
    projections.push({
      winningSide: side,
      disclaimer: PROJECTION_DISCLAIMER,
      outcome,
      headline:
        side === "yes"
          ? "Projection if the claim resolves met"
          : "Projection if the claim resolves not met",
      deposited: poolFigure(parseAmount(mine.deposited) ?? 0),
      sweptShare: poolFigure(parseAmount(mine.swept_share) ?? 0),
      payout: poolFigure(parseAmount(mine.payout) ?? 0),
      forfeitedIfOtherSideLost:
        (side === "yes" ? viewerNoUnits : viewerYesUnits) > 0
          ? poolFigure(side === "yes" ? viewerNoUnits : viewerYesUnits)
          : null,
      rake: poolFigure(plan.rakeUnits),
      rakeVault: { account: VAULT_ACCOUNT_ID, label: VAULT_LABEL },
      policy: plan.distribution.policy,
    });
  }

  const settlement = settlementView(ledger, viewerAccountId, totals, potUnits, {
    nowMs,
    horizonAt: window.horizonAt,
  });
  // Once a settlement is final, the distribution is the fact and a projection beside it
  // would invite the reader to compare a preview with a payout. The preview disappears.
  const projectionsForPanel =
    settlement.state === "settled" || settlement.state === "refunded" ? [] : projections;

  return {
    takeId: ledger.pool.takeId,
    notional: NOTIONAL_LABEL,
    yes: {
      side: "yes",
      label: SIDE_LABEL.yes,
      total: poolFigure(totals.yes),
      depositCount: totals.yesCount,
      potSharePct: pctOf(totals.yes, potUnits),
    },
    no: {
      side: "no",
      label: SIDE_LABEL.no,
      total: poolFigure(totals.no),
      depositCount: totals.noCount,
      potSharePct: pctOf(totals.no, potUnits),
    },
    pot: poolFigure(potUnits),
    cutoff: {
      state: nowMs > cutoffMs ? "closed" : "open",
      at: window.cutoffAt,
      horizonAt: window.horizonAt,
      windowHours: Math.round((window.cutoffWindowMs / 3_600_000) * 100) / 100,
      closesInMs: Math.max(0, cutoffMs - nowMs),
    },
    position: {
      signedIn: viewerAccountId !== null,
      sides: positionSides,
      total: poolFigure(viewerYesUnits + viewerNoUnits),
    },
    projections: projectionsForPanel,
    settlement,
    rakePct: RAKE_PCT,
    rakeSentence: rakeSentence(),
  };
}

/**
 * The settlement panel's sentence when no settlement row exists.
 *
 * Three facts decide it, and the clock is one of them: a horizon still ahead is
 * a moment a settlement will open, a horizon that has passed without one is a
 * gap in the record and is named as a gap. The sweep opens a settlement only
 * once the horizon has passed and a verdict is on record, so the past tense
 * names the condition rather than promising the date again.
 */
export function settlementAbsentSentence(nowMs: number, horizonAt: string): string {
  const horizonMs = Date.parse(horizonAt);
  if (!Number.isFinite(horizonMs)) {
    return "No settlement is open, and this Take has no horizon that could open one. The distribution is written 72h after a horizon, from the verdict on record at that instant.";
  }
  if (nowMs < horizonMs) {
    return `No settlement is open. One opens at the horizon (${isoDate(horizonAt)}), and the distribution is written 72h later, after the dispute window, from the verdict on record at that instant. No figure above moves before then.`;
  }
  return `No settlement has opened. The horizon was ${isoDate(horizonAt)} and it has passed; a settlement opens once the horizon has passed and a verdict is on record, and no figure above moves until one is written.`;
}

function settlementView(
  ledger: TakeLedger,
  viewerAccountId: string | null,
  totals: { yes: number; no: number },
  potUnits: number,
  clock: { nowMs: number; horizonAt: string },
): PoolSettlementView {
  const row = ledger.settlement;
  if (!row) {
    return {
      state: "none",
      absentSentence: settlementAbsentSentence(clock.nowMs, clock.horizonAt),
      outcome: null,
      winningSide: null,
      settlesAt: null,
      settledAt: null,
      reason: null,
      reasonCode: null,
      pot: null,
      swept: null,
      rake: null,
      rakeVault: null,
      payouts: [],
      payoutTotal: null,
      refunds: [],
      refundTotal: null,
      viewerPayout: null,
      viewerRefund: null,
      viewerForfeit: null,
      correctedInWindow: false,
    };
  }

  const distribution: SettlementDistribution | null = row.distribution;
  const label = (account: string) =>
    viewerAccountId && account === viewerAccountId ? "you" : shortAccount(account);

  const payouts: PoolPayoutLineView[] = (distribution?.payouts ?? []).map((p) => ({
    account: p.account_id,
    label: label(p.account_id),
    deposited: poolFigure(parseAmount(p.deposited) ?? 0),
    payout: poolFigure(parseAmount(p.payout) ?? 0),
  }));
  const refunds: PoolRefundLineView[] = (distribution?.refunds ?? []).map((r) => ({
    account: r.account_id,
    label: label(r.account_id),
    refund: poolFigure(parseAmount(r.refund) ?? 0),
  }));

  const payoutTotalUnits = (distribution?.payouts ?? []).reduce(
    (sum, p) => sum + (parseAmount(p.payout) ?? 0),
    0,
  );
  const refundTotalUnits = (distribution?.refunds ?? []).reduce(
    (sum, r) => sum + (parseAmount(r.refund) ?? 0),
    0,
  );

  const mine = viewerAccountId
    ? distribution?.payouts.find((p) => p.account_id === viewerAccountId)
    : undefined;
  const myRefund = viewerAccountId
    ? distribution?.refunds.find((r) => r.account_id === viewerAccountId)
    : undefined;
  const myForfeit = viewerAccountId
    ? distribution?.forfeited.find((f) => f.account_id === viewerAccountId)
    : undefined;

  return {
    state: row.status,
    absentSentence: null,
    outcome: row.outcome,
    winningSide: row.winning_side,
    settlesAt: row.settles_at,
    settledAt: row.settled_at,
    reason: refundReason(row.reason),
    reasonCode: row.reason,
    pot: distribution ? poolFigure(parseAmount(distribution.totals.pot) ?? 0) : poolFigure(potUnits),
    swept: row.swept_amount === null ? null : poolFigure(parseAmount(row.swept_amount) ?? 0),
    rake: row.rake_amount === null ? null : poolFigure(parseAmount(row.rake_amount) ?? 0),
    // Only a settlement that actually took a rake has a destination to name. A refund
    // credits the vault nothing, so it names nothing.
    rakeVault:
      row.status === "settled" && (parseAmount(row.rake_amount ?? "0") ?? 0) > 0
        ? { account: VAULT_ACCOUNT_ID, label: VAULT_LABEL }
        : null,
    payouts,
    payoutTotal: distribution?.kind === "sweep" ? poolFigure(payoutTotalUnits) : null,
    refunds,
    refundTotal: distribution?.kind === "refund" ? poolFigure(refundTotalUnits) : null,
    viewerPayout: mine ? poolFigure(parseAmount(mine.payout) ?? 0) : null,
    viewerRefund: myRefund ? poolFigure(parseAmount(myRefund.refund) ?? 0) : null,
    viewerForfeit: myForfeit ? poolFigure(parseAmount(myForfeit.deposited) ?? 0) : null,
    correctedInWindow: row.opened_on_outcome !== row.outcome,
  };
}

function shortAccount(accountId: string): string {
  if (accountId.length <= 12) return accountId;
  return `${accountId.slice(0, 6)}…${accountId.slice(-4)}`;
}

/** 20% of the losing side, as a percentage, for the rake sentence. */
export const RAKE_PCT = RAKE_BPS / 100;

/** Exposed for the deposit panel's own sentence: what a winning side is paid, and where the rest goes. */
export function rakeSentence(): string {
  return `${RAKE_PCT}% of the losing side is credited to the ${VAULT_LABEL} account as the symmetric rake; the rest is split pro-rata across the winning side by deposit.`;
}
