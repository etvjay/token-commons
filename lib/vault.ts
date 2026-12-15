import {
  VAULT_ACCOUNT_ID,
  VAULT_LABEL,
  defaultPoolLedgerDeps,
  type PoolLedgerStore,
} from "./pool-ledger";

/**
 * The Commons vault's ledger balance (#76).
 *
 * The rake used to be a number in `pool_settlements.rake_amount` with no account behind
 * it, which read as money withheld from somewhere and accounted nowhere. `settle()` now
 * writes every settlement as postings that sum to zero, and the rake is credited to
 * `vault:commons` like any other line.
 *
 * This module only reads. It cannot pay out of the vault, lend from it, promise a return
 * or describe it as backing a pool — there is no writer here and nothing to write to. A
 * balance is the sum of the postings made to that account, and the same read proves the
 * ledger balances, so the figure on the page and the invariant are the same query.
 */

export interface VaultAccount {
  id: string;
  label: string;
  /** The account's own note, from `ledger_accounts`. Null when the row has none. */
  description: string | null;
}

export interface VaultContribution {
  takeId: string;
  /** Base units credited to the vault by that settlement. */
  units: number;
  /** When the settlement that credited it was written. */
  creditedAt: string;
}

export interface VaultLedger {
  account: VaultAccount;
  /** Sum of every posting to the vault. Zero until a settlement first takes a rake. */
  balanceUnits: number;
  /** Settlements that credited the vault, newest first. */
  contributions: VaultContribution[];
  /** Sum of every posting in the ledger. Zero when the ledger balances. */
  ledgerTotalUnits: number;
  /** First and last credit, for "accruing since". Null when the vault is empty. */
  firstCreditedAt: string | null;
  lastCreditedAt: string | null;
}

function unitsOf(value: unknown): number {
  const text = String(value ?? "0").trim();
  if (!/^-?\d+$/.test(text)) return 0;
  const units = Number(text);
  return Number.isSafeInteger(units) ? units : 0;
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
 * Read the vault: its balance from its own postings, the settlements that put it there,
 * and the ledger-wide total that must be zero.
 */
export async function vaultLedger(
  store: PoolLedgerStore = defaultPoolLedgerDeps.store,
): Promise<VaultLedger> {
  const account = await readAccount(store);
  const postings = await store.query<{ settlement_take_id: string; units: unknown; created_at: string | Date }>(
    `SELECT settlement_take_id, units, created_at
       FROM ledger_postings
      WHERE account_id = $1
      ORDER BY created_at DESC, settlement_take_id DESC`,
    [VAULT_ACCOUNT_ID],
  );
  const total = await store.query<{ total: unknown }>(
    "SELECT COALESCE(SUM(units), 0) AS total FROM ledger_postings",
  );

  const contributions = postings.map((row) => ({
    takeId: String(row.settlement_take_id),
    units: unitsOf(row.units),
    creditedAt: new Date(row.created_at).toISOString(),
  }));

  return {
    account,
    balanceUnits: contributions.reduce((sum, c) => sum + c.units, 0),
    contributions,
    ledgerTotalUnits: unitsOf(total[0]?.total),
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
