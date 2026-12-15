import Link from "next/link";
import { Badge } from "@/components/ui";
import { NotionalAmount } from "@/components/take-pool";
import { displayUnits, poolFigure } from "@/lib/pool-view";
import { vaultLedger } from "@/lib/vault";
import { isoDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "The Commons vault — Token Commons",
};

/**
 * The vault page (#76).
 *
 * Every figure is read from `ledger_postings`: the balance is the sum of the postings made
 * to the vault, the contributions are the settlements that made them, and the ledger total
 * is the sum of every posting in the book, which has to be zero. Nothing on this page is
 * computed from a constant or remembered from a write.
 *
 * It is deliberately a ledger surface and not a treasury one. There is no payout button, no
 * yield figure and no promise: the vault is where the rake accrues, and the copy says so in
 * the same words the rest of the pool UI uses.
 */
export default async function VaultPage() {
  const vault = await vaultLedger();
  const balance = poolFigure(vault.balanceUnits);
  const recent = vault.contributions.slice(0, 8);
  const balanced = vault.ledgerTotalUnits === 0;

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <header>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-ink-50">
            The {vault.account.label}
          </h1>
          <Badge tone="violet">notional</Badge>
        </div>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-400">
          Where the 20% rake from settled notional pools accrues. It is an account in this
          app&apos;s own ledger, not a treasury: nothing is deposited into it, nothing is paid out of
          it, and it backs no stake.
        </p>
      </header>

      <section className="card flex flex-col gap-4 p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <span className="text-[10px] font-medium uppercase tracking-wider text-ink-400">
              Balance
            </span>
            <NotionalAmount figure={balance} size="lg" />
          </div>
          <div className="flex flex-col items-end gap-1 text-right">
            <Badge tone={vault.contributions.length > 0 ? "jade" : "default"}>
              {vault.contributions.length === 0
                ? "no contributions yet"
                : `${vault.contributions.length} ${
                    vault.contributions.length === 1 ? "settlement" : "settlements"
                  } contributed`}
            </Badge>
            <span className="text-[11px] text-ink-500">
              {vault.firstCreditedAt
                ? `accruing since ${isoDate(vault.firstCreditedAt)}`
                : "the rake credits this account when a pool settles"}
            </span>
          </div>
        </div>

        <div className="grid gap-2 border-t border-ink-800 pt-3 text-[11.5px] text-ink-400 sm:grid-cols-2">
          <p>
            Account <code className="text-ink-200">{vault.account.id}</code>. The balance is the sum
            of the postings made to it — one per settled pool that took a rake.
          </p>
          <p>
            Ledger total across every account:{" "}
            <span className={`tnum font-semibold ${balanced ? "text-jade-400" : "text-amber-300"}`}>
              {balanced ? "0.00" : displayUnits(vault.ledgerTotalUnits)}
            </span>
            . A settlement debits the pool and credits its payouts and this account, so the book
            always sums to zero.
          </p>
        </div>

        <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11.5px] leading-relaxed text-amber-200/90">
          Every figure here is <strong className="font-semibold">notional — no funds are held or
          transferred</strong>. The vault is a ledger destination, not a pool of money: it makes no
          payouts, pays no yield, and covers no losses.
        </p>
      </section>

      <section className="card flex flex-col gap-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold text-ink-100">Contributions</h2>
          <span className="text-[11px] text-ink-500">
            {recent.length === vault.contributions.length
              ? "every settlement that credited the vault"
              : `the ${recent.length} most recent of ${vault.contributions.length}`}
          </span>
        </div>

        {vault.contributions.length === 0 ? (
          <p className="text-[11.5px] leading-relaxed text-ink-400">
            No settlement has taken a rake yet. A pool that refunds credits this account nothing, so
            a refunded settlement will never appear here.
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {recent.map((c) => (
              <li
                key={c.takeId}
                className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-800/70 pb-2 last:border-b-0 last:pb-0"
              >
                <span className="flex flex-col gap-0.5">
                  <Link
                    href={`/take/${c.takeId}`}
                    className="text-[12px] text-ink-200 underline decoration-ink-600 underline-offset-2 hover:text-ink-50"
                  >
                    {c.takeId}
                  </Link>
                  <span className="tnum text-[10.5px] text-ink-500">
                    settled {isoDate(c.creditedAt)}
                  </span>
                </span>
                <NotionalAmount figure={poolFigure(c.units)} size="sm" />
              </li>
            ))}
          </ul>
        )}

        <p className="text-[11px] leading-relaxed text-ink-500">
          Each line is one posting, written in the same transaction that settled the pool. A pool
          settles once, and the posting index refuses a second line for the same settlement, so a
          re-run credits nothing again.
        </p>
      </section>
    </div>
  );
}
