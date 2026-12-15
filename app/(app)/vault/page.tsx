import { AppShell } from "@/components/ceramic/app-shell";
import { VaultPageBody, VaultReadFailed } from "@/components/ceramic/vault-page-view";
import { vaultPageView, type VaultPageView } from "@/lib/vault-page";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "The vault · Token Commons",
  description:
    "The Commons vault is the notional reserve behind settlement: the rake accrues here, a shortfall is drawn from here, and nobody is paid out of it.",
};

/**
 * `/vault`, page seven of the interior rebuild.
 *
 * Every figure on the page comes from `ledger_postings` and `pool_deposits` through
 * `vaultPageView`: the balance is the sum of the postings made to the vault, the
 * contributions are the settlements that made them, the obligations are the pots of
 * settlements still to pay, and the ledger total is the sum of every posting in the
 * book, which has to be zero. Nothing here is computed from a constant or remembered
 * from a write.
 *
 * If the ledger cannot be read the page says so rather than rendering zeroes: a
 * zero balance and an unreadable ledger look identical to a reader, and only one
 * of them is a fact.
 */
export default async function VaultPage() {
  let view: VaultPageView | null = null;
  try {
    view = await vaultPageView();
  } catch (error) {
    console.error(
      "vault ledger read failed:",
      error instanceof Error ? error.message : String(error),
    );
  }

  return (
    <AppShell current="/vault">
      {view ? <VaultPageBody view={view} /> : <VaultReadFailed />}
    </AppShell>
  );
}
