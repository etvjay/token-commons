/**
 * `/vault`, read model.
 *
 * The vault page prints five claims, and every one of them is a query:
 *
 *   1. the reserve's balance is the sum of the postings made to `vault:commons`;
 *   2. that sum is the rake credited less every drawing, which is the same money
 *      read two different ways (`pool_settlements.rake_amount` against the
 *      `ledger_postings` rows);
 *   3. the book total across every posting is zero, because a settlement is a
 *      transfer between accounts and nothing is created;
 *   4. a settlement's entry adds up the way the ledger wrote it: the pot debit
 *      plus anything drawn from the reserve equals its payouts, refunds and rake,
 *      and the entry itself sums to zero;
 *   5. the obligations the reserve stands behind are the pots of settlements that
 *      are open and unpaid, summed by their own query, and the view carries whether
 *      the balance covers them.
 *
 * So the page has nothing to compute. This module reads `ledger_postings`,
 * `pool_settlements`, `pool_deposits`, `takes` and `tokens`, assembles the rows, and
 * carries the checks as booleans on the view. A page that computed a total from a list
 * it had already sliced for display would be printing a figure about the record from
 * the wrong read; the sums here always come from their own query, and
 * `contributions` and `obligations` are truncated *display* lists beside them.
 *
 * The vault is the notional reserve behind settlement. Nothing in this module can pay a
 * person, lend, promise a return or withdraw: the only debit it can describe is the one
 * `lib/pool-ledger.ts` writes when a settlement owes more than its pot holds.
 */

import {
  VAULT_ACCOUNT_ID,
  VAULT_LABEL,
  defaultPoolLedgerDeps,
  storedAmountUnits,
  storedUnits,
  type PoolLedgerStore,
} from "./pool-ledger";
import { vaultLedger, type VaultAccount } from "./vault";
import { NOTIONAL_LABEL, RAKE_PCT, poolFigure, refundReason, type PoolFigure } from "./pool-view";
import { retrievedLabel } from "./format";

/** How many contributing settlements the page prints in full. */
export const VAULT_CONTRIBUTION_LIMIT = 6;
/** How many refunded settlements it names. */
export const VAULT_REFUND_LIMIT = 4;
/** How many of the open obligations it lists, with the total always from its own sum. */
export const VAULT_OBLIGATION_LIMIT = 6;

export type VaultPostingRole = "pot" | "payout" | "refund" | "rake" | "draw";

export interface VaultEntryView {
  role: VaultPostingRole;
  /** `pool:<takeId>`, an account id, or `vault:commons`. */
  accountId: string;
  /** What this line is, in words: the pot, a payout, the rake. */
  label: string;
  /** Who the line belongs to: a short account, or the vault's own name. */
  accountLabel: string;
  /** Signed base units exactly as stored: the pot is negative, credits positive. */
  signedUnits: number;
  /** The absolute amount a reader reads, with the notional sentence beside it. */
  figure: PoolFigure;
  /** Printed with a minus sign by the view, so a debit never reads as a credit. */
  debit: boolean;
}

export interface VaultSettlementView {
  takeId: string;
  href: string;
  /** The Take's title, or null when the Take is no longer in the record. */
  title: string | null;
  symbol: string | null;
  /** The settlement's own write time, which is when the rake was credited. */
  creditedAt: string;
  creditedLabel: string;
  /** The settlement's final status, from `pool_settlements`. */
  status: "settled" | "refunded" | "pending";
  entries: VaultEntryView[];
  /** The pot this settlement took its rake from, as a positive figure. */
  pot: PoolFigure;
  payoutTotal: PoolFigure;
  payoutCount: number;
  rake: PoolFigure;
  /** What a shortfall took from the reserve in this entry, as a positive figure. */
  drawUnits: number;
  drawn: PoolFigure;
  /** What the vault was credited net of any drawing: the rake less the draw. */
  vaultCredit: PoolFigure;
  /** Sum of the entry's signed units. Zero means the entry balances. */
  entryTotalUnits: number;
  balances: boolean;
}

export interface VaultRefundView {
  takeId: string;
  href: string;
  title: string | null;
  symbol: string | null;
  settledAt: string | null;
  settledLabel: string;
  /** Why it refunded, in words. Never a verdict. */
  reason: string;
  /** The stored code, unedited, so the sentence can be checked against the row. */
  reasonCode: string | null;
}

export interface VaultObligationView {
  takeId: string;
  href: string;
  title: string | null;
  symbol: string | null;
  /** The pool's pot: the most its settlement can owe its depositors. */
  pot: PoolFigure;
  /** When the dispute window closes and that settlement pays. */
  settlesAt: string;
  settlesLabel: string;
}

export interface VaultPageView {
  account: VaultAccount;
  /** The reserve's balance: the sum of the postings to the vault. */
  balance: PoolFigure;
  balanceUnits: number;
  /** The same money read from the rake postings alone. */
  rakeCreditedUnits: number;
  rakeCredited: PoolFigure;
  /** What shortfalls have taken out of the reserve, read from the `draw` postings alone. */
  drawnUnits: number;
  drawn: PoolFigure;
  /** True when the balance equals the rake credited less the drawings. False is rendered, never hidden. */
  balanceMatchesRoles: boolean;
  /** The pots of settlements that are open and unpaid: what the reserve stands behind. */
  obligationUnits: number;
  obligation: PoolFigure;
  obligationCount: number;
  obligations: VaultObligationView[];
  obligationsTruncated: boolean;
  /** True when the balance covers every open obligation. False is named, never hidden. */
  coversObligations: boolean;
  /** What is uncovered when it is not: obligations minus balance, otherwise zero. */
  uncoveredUnits: number;
  uncovered: PoolFigure;
  /** Sum of every posting in the book. Zero when the ledger balances. */
  ledgerTotalUnits: number;
  ledgerTotal: PoolFigure;
  bookBalances: boolean;
  /** Every posting in the book, counted, so "the book" is a number and not a phrase. */
  postingCount: number;
  settlementsSettled: number;
  settlementsRefunded: number;
  contributions: VaultSettlementView[];
  contributionCount: number;
  contributionsTruncated: boolean;
  refunds: VaultRefundView[];
  refundCount: number;
  refundsTruncated: boolean;
  firstCreditedAt: string | null;
  lastCreditedAt: string | null;
  /** When this page's read ran. Every figure above is as of this instant. */
  readAt: string;
  readLabel: string;
  notional: typeof NOTIONAL_LABEL;
  rakePct: number;
}

function placeholders(count: number, from = 1): string {
  return Array.from({ length: count }, (_, i) => `$${i + from}`).join(", ");
}

function shortAccount(accountId: string): string {
  if (accountId.length <= 12) return accountId;
  return `${accountId.slice(0, 6)}…${accountId.slice(-4)}`;
}

const ROLE_ORDER: Record<VaultPostingRole, number> = { pot: 0, draw: 1, payout: 2, refund: 3, rake: 4 };

const ROLE_LABEL: Record<VaultPostingRole, string> = {
  pot: "the pot this settlement came from",
  payout: "payout to a winning deposit",
  refund: "refund to a deposit",
  rake: "the rake, credited to the vault",
  draw: "a shortfall, drawn from the vault",
};

interface TakeMeta {
  title: string | null;
  symbol: string | null;
}

interface SettlementMeta {
  status: "settled" | "refunded" | "pending";
  settledAt: string | null;
}

interface RawPosting {
  settlement_take_id: string;
  account_id: string;
  role: string;
  units: unknown;
  created_at: unknown;
}

function isoOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const date = new Date(value as string | number | Date);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function roleOf(value: string): VaultPostingRole {
  return value === "pot" || value === "refund" || value === "rake" || value === "draw" ? value : "payout";
}

/**
 * Read everything `/vault` prints.
 *
 * `store` is the ledger's own store interface, so the suite that proves the
 * arithmetic runs these exact queries against `pg-mem` (or a real database)
 * instead of a mock that could agree with a bug.
 */
export async function vaultPageView(input: {
  store?: PoolLedgerStore;
  nowMs?: number;
  contributionLimit?: number;
  refundLimit?: number;
  obligationLimit?: number;
} = {}): Promise<VaultPageView> {
  const store = input.store ?? defaultPoolLedgerDeps.store;
  const nowMs = input.nowMs ?? Date.now();
  const limit = input.contributionLimit ?? VAULT_CONTRIBUTION_LIMIT;
  const refundLimit = input.refundLimit ?? VAULT_REFUND_LIMIT;
  const obligationLimit = input.obligationLimit ?? VAULT_OBLIGATION_LIMIT;

  const ledger = await vaultLedger(store);
  // One block per settlement, not per posting: a settlement that both raked and drew on
  // the reserve posted twice to this account and is still one entry.
  const takeIds = [...new Set(ledger.contributions.map((c) => c.takeId))];
  const shown = takeIds.slice(0, limit);

  const [rakeCredited, book, settledCount, refundedCount, refundRows, obligationTotal, pendingCount, pendingRows] =
    await Promise.all([
    store.query<{ total: unknown }>(
      "SELECT COALESCE(SUM(units), 0) AS total FROM ledger_postings WHERE account_id = $1 AND role = 'rake'",
      [VAULT_ACCOUNT_ID],
    ),
    store.query<{ total: unknown; n: unknown }>(
      "SELECT COALESCE(SUM(units), 0) AS total, COUNT(*) AS n FROM ledger_postings",
    ),
    store.query<{ n: unknown }>(
      "SELECT COUNT(*) AS n FROM pool_settlements WHERE status = 'settled'",
    ),
    store.query<{ n: unknown }>(
      "SELECT COUNT(*) AS n FROM pool_settlements WHERE status = 'refunded'",
    ),
    store.query<{
      take_id: string;
      settled_at: unknown;
      reason: string | null;
      title: string;
      symbol: string;
    }>(
      `SELECT s.take_id, s.settled_at, s.reason, t.title, tok.symbol
         FROM pool_settlements s
         JOIN takes t ON t.id = s.take_id
         JOIN tokens tok ON tok.id = t.token_id
        WHERE s.status = 'refunded'
        ORDER BY COALESCE(s.settled_at, s.created_at) DESC
        LIMIT $1`,
      [refundLimit + 1],
    ),
    // What an open settlement can owe: the whole pot, because every deposit can be paid back
    // in full and the swept share comes out of the same pot. Summed by its own query so the
    // figure is never a total of the display list.
    store.query<{ total: unknown }>(
      `SELECT COALESCE(SUM(d.amount), 0) AS total
         FROM pool_deposits d
         JOIN pool_settlements s ON s.take_id = d.take_id
        WHERE s.status = 'pending'`,
    ),
    store.query<{ n: unknown }>("SELECT COUNT(*) AS n FROM pool_settlements WHERE status = 'pending'"),
    store.query<{ take_id: string; settles_at: unknown; title: string; symbol: string }>(
      `SELECT s.take_id, s.settles_at, t.title, tok.symbol
         FROM pool_settlements s
         JOIN takes t ON t.id = s.take_id
         JOIN tokens tok ON tok.id = t.token_id
        WHERE s.status = 'pending'
        ORDER BY s.settles_at ASC, s.take_id ASC
        LIMIT $1`,
      [obligationLimit + 1],
    ),
  ]);

  const metas = new Map<string, TakeMeta>();
  const settlements = new Map<string, SettlementMeta>();
  const postings = new Map<string, RawPosting[]>();
  const accountNames = new Map<string, { display: string | null; wallet: string | null }>();

  if (shown.length > 0) {
    const list = placeholders(shown.length);
    const [takeRows, settlementRows, postingRows] = await Promise.all([
      store.query<{ id: string; title: string; symbol: string }>(
        `SELECT t.id, t.title, tok.symbol
           FROM takes t
           JOIN tokens tok ON tok.id = t.token_id
          WHERE t.id IN (${list})`,
        shown,
      ),
      store.query<{ take_id: string; status: string; settled_at: unknown }>(
        `SELECT take_id, status, settled_at FROM pool_settlements WHERE take_id IN (${list})`,
        shown,
      ),
      store.query<RawPosting>(
        `SELECT settlement_take_id, account_id, role, units, created_at
           FROM ledger_postings
          WHERE settlement_take_id IN (${list})
          ORDER BY settlement_take_id ASC, created_at ASC, role ASC, account_id ASC`,
        shown,
      ),
    ]);

    for (const row of takeRows) {
      metas.set(String(row.id), { title: String(row.title), symbol: String(row.symbol) });
    }
    for (const row of settlementRows) {
      const status = String(row.status);
      settlements.set(String(row.take_id), {
        status: status === "settled" || status === "refunded" ? status : "pending",
        settledAt: isoOrNull(row.settled_at),
      });
    }
    for (const row of postingRows) {
      const key = String(row.settlement_take_id);
      const list = postings.get(key) ?? [];
      list.push(row);
      postings.set(key, list);
    }

    const accountIds = [
      ...new Set(
        postingRows
          .map((row) => String(row.account_id))
          .filter((id) => id !== VAULT_ACCOUNT_ID && !id.startsWith("pool:")),
      ),
    ];
    if (accountIds.length > 0) {
      const named = await store.query<{ id: string; display_name: string | null; wallet_address: string | null }>(
        `SELECT a.id, a.display_name, w.wallet_address
           FROM accounts a
           LEFT JOIN wallet_identities w ON w.account_id = a.id
          WHERE a.id IN (${placeholders(accountIds.length)})`,
        accountIds,
      );
      for (const row of named) {
        const id = String(row.id);
        const current = accountNames.get(id) ?? { display: null, wallet: null };
        accountNames.set(id, {
          display: current.display ?? (row.display_name ? String(row.display_name) : null),
          wallet: current.wallet ?? (row.wallet_address ? String(row.wallet_address) : null),
        });
      }
    }
  }

  const accountLabelFor = (accountId: string): string => {
    if (accountId === VAULT_ACCOUNT_ID) return VAULT_LABEL;
    if (accountId.startsWith("pool:")) return "this Take's pot";
    const named = accountNames.get(accountId);
    if (!named) return shortAccount(accountId);
    if (named.display) return named.display;
    if (named.wallet) return shortAccount(named.wallet);
    return shortAccount(accountId);
  };

  const contributions: VaultSettlementView[] = shown.map((takeId) => {
    const rows = (postings.get(takeId) ?? []).slice().sort((a, b) => {
      const roleDiff = ROLE_ORDER[roleOf(String(a.role))] - ROLE_ORDER[roleOf(String(b.role))];
      if (roleDiff !== 0) return roleDiff;
      return String(a.account_id).localeCompare(String(b.account_id));
    });

    const entries: VaultEntryView[] = rows.map((row) => {
      const role = roleOf(String(row.role));
      const signed = storedUnits(row.units);
      return {
        role,
        accountId: String(row.account_id),
        label: ROLE_LABEL[role],
        accountLabel: accountLabelFor(String(row.account_id)),
        signedUnits: signed,
        figure: poolFigure(Math.abs(signed)),
        debit: signed < 0,
      };
    });

    const potUnits = entries
      .filter((entry) => entry.role === "pot")
      .reduce((sum, entry) => sum + Math.abs(entry.signedUnits), 0);
    const payoutEntries = entries.filter((entry) => entry.role === "payout");
    const payoutUnits = payoutEntries.reduce((sum, entry) => sum + entry.signedUnits, 0);
    const rakeUnits = entries
      .filter((entry) => entry.role === "rake")
      .reduce((sum, entry) => sum + entry.signedUnits, 0);
    const drawUnits = entries
      .filter((entry) => entry.role === "draw")
      .reduce((sum, entry) => sum - entry.signedUnits, 0);
    const entryTotalUnits = entries.reduce((sum, entry) => sum + entry.signedUnits, 0);

    const creditedAt =
      ledger.contributions.find((c) => c.takeId === takeId)?.creditedAt ??
      settlements.get(takeId)?.settledAt ??
      isoOrNull(rows[0]?.created_at) ??
      new Date(nowMs).toISOString();

    return {
      takeId,
      href: `/take/${takeId}`,
      title: metas.get(takeId)?.title ?? null,
      symbol: metas.get(takeId)?.symbol ?? null,
      creditedAt,
      creditedLabel: retrievedLabel(creditedAt, nowMs),
      status: settlements.get(takeId)?.status ?? "settled",
      entries,
      pot: poolFigure(potUnits),
      payoutTotal: poolFigure(payoutUnits),
      payoutCount: payoutEntries.length,
      rake: poolFigure(rakeUnits),
      drawUnits,
      drawn: poolFigure(drawUnits),
      vaultCredit: poolFigure(rakeUnits - drawUnits),
      entryTotalUnits,
      balances: entryTotalUnits === 0,
    };
  });

  const refunds: VaultRefundView[] = refundRows.slice(0, refundLimit).map((row) => {
    const settledAt = isoOrNull(row.settled_at);
    return {
      takeId: String(row.take_id),
      href: `/take/${row.take_id}`,
      title: row.title ? String(row.title) : null,
      symbol: row.symbol ? String(row.symbol) : null,
      settledAt,
      settledLabel: settledAt ? retrievedLabel(settledAt, nowMs) : "no settlement time is stored",
      reason: refundReason(row.reason) ?? "The settlement refunded every deposit. No reason code is stored.",
      reasonCode: row.reason === null || row.reason === undefined ? null : String(row.reason),
    };
  });

  const obligationShown = pendingRows.slice(0, obligationLimit);
  const potByTake = new Map<string, number>();
  if (obligationShown.length > 0) {
    const ids = obligationShown.map((row) => String(row.take_id));
    const potRows = await store.query<{ take_id: string; pot: unknown }>(
      `SELECT take_id, COALESCE(SUM(amount), 0) AS pot
         FROM pool_deposits
        WHERE take_id IN (${placeholders(ids.length)})
        GROUP BY take_id`,
      ids,
    );
    for (const row of potRows) potByTake.set(String(row.take_id), storedAmountUnits(row.pot));
  }

  const obligations: VaultObligationView[] = obligationShown.map((row) => {
    const takeId = String(row.take_id);
    const settlesAt = isoOrNull(row.settles_at) ?? new Date(nowMs).toISOString();
    return {
      takeId,
      href: `/take/${takeId}`,
      title: row.title ? String(row.title) : null,
      symbol: row.symbol ? String(row.symbol) : null,
      pot: poolFigure(potByTake.get(takeId) ?? 0),
      settlesAt,
      settlesLabel: retrievedLabel(settlesAt, nowMs),
    };
  });

  const balanceUnits = ledger.balanceUnits;
  const rakeCreditedUnits = storedUnits(rakeCredited[0]?.total);
  const drawnUnits = ledger.drawnUnits;
  const obligationUnits = storedAmountUnits(obligationTotal[0]?.total);
  const pendingTotal = Number(pendingCount[0]?.n ?? 0);
  const ledgerTotalUnits = ledger.ledgerTotalUnits;
  const readAt = new Date(nowMs).toISOString();

  return {
    account: ledger.account,
    balance: poolFigure(balanceUnits),
    balanceUnits,
    rakeCreditedUnits,
    rakeCredited: poolFigure(rakeCreditedUnits),
    drawnUnits,
    drawn: poolFigure(drawnUnits),
    balanceMatchesRoles: balanceUnits === ledger.expectedBalanceUnits,
    obligationUnits,
    obligation: poolFigure(obligationUnits),
    obligationCount: pendingTotal,
    obligations,
    obligationsTruncated: pendingTotal > obligations.length,
    coversObligations: balanceUnits >= obligationUnits,
    uncoveredUnits: Math.max(0, obligationUnits - balanceUnits),
    uncovered: poolFigure(Math.max(0, obligationUnits - balanceUnits)),
    ledgerTotalUnits,
    ledgerTotal: poolFigure(ledgerTotalUnits),
    bookBalances: ledgerTotalUnits === 0,
    postingCount: Number(book[0]?.n ?? 0),
    settlementsSettled: Number(settledCount[0]?.n ?? 0),
    settlementsRefunded: Number(refundedCount[0]?.n ?? 0),
    contributions,
    contributionCount: takeIds.length,
    contributionsTruncated: takeIds.length > contributions.length,
    refunds,
    refundCount: Number(refundedCount[0]?.n ?? 0),
    refundsTruncated: Number(refundedCount[0]?.n ?? 0) > refunds.length,
    firstCreditedAt: ledger.firstCreditedAt,
    lastCreditedAt: ledger.lastCreditedAt,
    readAt,
    readLabel: retrievedLabel(readAt, nowMs),
    notional: NOTIONAL_LABEL,
    rakePct: RAKE_PCT,
  };
}

/** Re-exported so a caller does not have to reach into the ledger to name the account. */
export { VAULT_ACCOUNT_ID, VAULT_LABEL };
