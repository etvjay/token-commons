import {
  VAULT_ACCOUNT_ID,
  VAULT_LABEL,
  defaultPoolLedgerDeps,
  storedUnits,
  type PoolLedgerStore,
} from "./pool-ledger";

/**
 * The Commons vault's ledger balance (#76), and what it has stood behind.
 *
 * The rake used to be a number in `pool_settlements.rake_amount` with no account behind
 * it, which read as money withheld from somewhere and accounted nowhere. `settle()` now
 * writes every settlement as postings that sum to zero: the rake is credited to
 * `vault:commons` like any other line, and a settlement that owes more than its pot holds
 * debits it by the difference.
 *
 * So the balance is two kinds of posting read as one account: the rake credited, minus
 * whatever a shortfall has drawn. The reserve is what is left, and the same read proves the
 * ledger still balances, so the figure on the page and the invariant are the same query.
 *
 * This module only reads. It cannot pay a person out of the vault, lend from it, or promise
 * a return: the only debit a settlement can write is a shortfall inside a settlement that
 * is already paying a depositor, and that line is written by `lib/pool-ledger.ts`.
 */

export interface VaultAccount {
  id: string;
  label: string;
  /** The account's own note, from `ledger_accounts`. Null when the row has none. */
  description: string | null;
}

export interface VaultContribution {
  takeId: string;
  /** Signed base units posted to the vault by that settlement: rake positive, a draw negative. */
  units: number;
  /** When the settlement that posted it was written. */
  creditedAt: string;
}

export interface VaultDraw {
  takeId: string;
  /** Positive magnitude of what the settlement took from the reserve. */
  units: number;
  drawnAt: string;
}

export interface VaultLedger {
  account: VaultAccount;
  /** Sum of every posting to the vault: the rake credited less every drawing. */
  balanceUnits: number;
  /** Settlements that posted to the vault, newest first. */
  contributions: VaultContribution[];
  /** The rake alone, read from the rake lines rather than from the balance. */
  rakeCreditedUnits: number;
  /** What shortfalls have taken out of the reserve, as a positive number. */
  drawnUnits: number;
  /** Every settlement that drew on the reserve, newest first. */
  draws: VaultDraw[];
  /** `rakeCreditedUnits - drawnUnits`: what the balance has to be if every line is accounted for. */
  expectedBalanceUnits: number;
  /** Sum of every posting in the ledger. Zero when the ledger balances. */
  ledgerTotalUnits: number;
  /** First and last posting to the account, for "accruing since". Null when there is none. */
  firstCreditedAt: string | null;
  lastCreditedAt: string | null;
}

async function readAccount(store: PoolLedgerStore): Promise<VaultAccount> {
  const rows = await store.query<{ id: string; label: string; description: string | null }>(
    "SELECT id, label, description FROM ledger_accounts WHERE id = $1",
    [VAULT_ACCOUNT_ID],
  );
  const row = rows[0];
  return {
    id: VAULT_ACCOUNT_ID,
    // The stored row is the name; the constant is the fallback so a page never prints an
    // id where a name belongs.
    label: row?.label ? String(row.label) : VAULT_LABEL,
    description: row?.description === null || row?.description === undefined ? null : String(row.description),
  };
}

/**
 * Read the vault: its balance from its own postings, the settlements that put it there or
 * drew on it, and the ledger-wide total that must be zero.
 */
export async function vaultLedger(
  store: PoolLedgerStore = defaultPoolLedgerDeps.store,
): Promise<VaultLedger> {
  const account = await readAccount(store);
  const postings = await store.query<{
    settlement_take_id: string;
    role: string;
    units: unknown;
    created_at: string | Date;
  }>(
    `SELECT settlement_take_id, role, units, created_at
       FROM ledger_postings
      WHERE account_id = $1
      ORDER BY created_at DESC, settlement_take_id DESC, role ASC`,
    [VAULT_ACCOUNT_ID],
  );
  const total = await store.query<{ total: unknown }>(
    "SELECT COALESCE(SUM(units), 0) AS total FROM ledger_postings",
  );

  // Two reads of the same account, by role: the rake that came in, and the drawings that
  // went out. Their difference is the balance, and a page that prints both is a page whose
  // total can be checked against its parts.
  let rakeCreditedUnits = 0;
  const draws: VaultDraw[] = [];
  const contributions: VaultContribution[] = postings.map((row) => {
    const takeId = String(row.settlement_take_id);
    const units = storedUnits(row.units);
    const creditedAt = new Date(row.created_at).toISOString();
    const role = String(row.role);
    if (role === "rake") rakeCreditedUnits += units;
    if (role === "draw") draws.push({ takeId, units: Math.abs(units), drawnAt: creditedAt });
    return { takeId, units, creditedAt };
  });
  const drawnUnits = draws.reduce((sum, d) => sum + d.units, 0);

  return {
    account,
    balanceUnits: contributions.reduce((sum, c) => sum + c.units, 0),
    contributions,
    rakeCreditedUnits,
    drawnUnits,
    draws,
    expectedBalanceUnits: rakeCreditedUnits - drawnUnits,
    ledgerTotalUnits: storedUnits(total[0]?.total),
    firstCreditedAt: contributions.length > 0 ? contributions[contributions.length - 1].creditedAt : null,
    lastCreditedAt: contributions.length > 0 ? contributions[0].creditedAt : null,
  };
}

/** The vault's balance on its own, for a read that needs nothing else. */
export async function vaultBalanceUnits(
  store: PoolLedgerStore = defaultPoolLedgerDeps.store,
): Promise<number> {
  return (await vaultLedger(store)).balanceUnits;
}

/** Re-exported so a surface can name the account without importing the ledger. */
export { VAULT_ACCOUNT_ID, VAULT_LABEL };
