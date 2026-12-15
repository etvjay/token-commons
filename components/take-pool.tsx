"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { signInWithWallet } from "@/lib/wallet-client";
import { Badge } from "@/components/ui";
import { countdown, isoDate, relativeTime } from "@/lib/format";
import type { PoolFigure, TakePoolView } from "@/lib/pool-view";

/**
 * The notional pool on a Take (#64).
 *
 * Every amount on this panel is rendered through `NotionalAmount`, which prints the
 * figure's own `notional` field — "notional — no funds are held or transferred" — beside
 * the number. The sentence is not decoration and not a footnote: a payout preview that
 * reads like a real return would make the whole demonstration dishonest, so no figure can
 * reach the page without it.
 *
 * A stake is its own action with its own button. Endorsing or challenging a Take deposits
 * nothing (D-015), and this panel says so where the reader decides.
 */

export function NotionalAmount({
  figure,
  size = "md",
}: {
  figure: PoolFigure;
  size?: "sm" | "md" | "lg";
}) {
  const value = size === "lg" ? "text-[18px]" : size === "sm" ? "text-[12.5px]" : "text-[15px]";
  return (
    <span className="inline-flex flex-col gap-0.5">
      <span className={`tnum font-semibold text-ink-50 ${value}`}>
        {figure.value}{" "}
        <span className="text-[10.5px] font-normal uppercase tracking-wider text-ink-400">
          {figure.unit}
        </span>
      </span>
      <span className="text-[10px] leading-tight text-ink-500">{figure.notional}</span>
    </span>
  );
}

function FigureBlock({ label, figure }: { label: string; figure: PoolFigure }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] font-medium uppercase tracking-wider text-ink-400">{label}</span>
      <NotionalAmount figure={figure} size="sm" />
    </div>
  );
}

export function TakePool({ view }: { view: TakePoolView }) {
  const router = useRouter();
  const [side, setSide] = useState<"yes" | "no">("yes");
  const [amount, setAmount] = useState("10");
  const [busy, setBusy] = useState<null | "deposit" | "signin">(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [signedIn, setSignedIn] = useState(view.position.signedIn);

  const closed = view.cutoff.state === "closed";

  async function signIn() {
    setError(null);
    setBusy("signin");
    try {
      await signInWithWallet();
      setSignedIn(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function submitDeposit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setDone(null);
    setBusy("deposit");
    try {
      const res = await fetch(`/api/takes/${view.takeId}/pool`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ side, amount }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        closedAt?: string;
        note?: string;
      };
      if (res.status === 401) {
        setSignedIn(false);
        setError("Your session expired. Sign in again to deposit.");
        return;
      }
      if (res.status === 409) {
        setError(
          json.closedAt
            ? `Deposits closed at ${isoDate(json.closedAt)}. Nothing was recorded.`
            : (json.error ?? "deposits are closed on this Take"),
        );
        router.refresh();
        return;
      }
      if (!res.ok || !json.ok) {
        setError(json.error ?? `deposit failed (${res.status})`);
        return;
      }
      setDone(json.note ?? "Notional deposit recorded.");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  const settlement = view.settlement;

  return (
    <section id="pool" className="card flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-ink-100">Notional pool</h2>
        <span className="text-[11px] text-ink-500">
          two sides · one claim · a ledger, not a wallet
        </span>
      </div>

      <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11.5px] leading-relaxed text-amber-200/90">
        Every figure on this panel is <strong className="font-semibold">notional: no funds are
        held or transferred</strong>. Nothing here is a balance, a return, or a holding; a deposit
        is a row in this app&apos;s own ledger, and a payout is arithmetic on those rows.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        {[view.yes, view.no].map((s) => (
          <div
            key={s.side}
            className="flex flex-col gap-2 rounded-lg border border-ink-700/70 bg-ink-850 p-3"
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-[12px] font-semibold text-ink-100">{s.label}</span>
              <Badge tone={s.side === "yes" ? "jade" : "rose"}>{s.side}</Badge>
            </div>
            <NotionalAmount figure={s.total} />
            <span className="text-[11px] text-ink-500">
              {s.depositCount === 0
                ? "no stakes yet"
                : `${s.depositCount} ${s.depositCount === 1 ? "stake" : "stakes"}`}
              {s.potSharePct === null ? "" : ` · ${s.potSharePct}% of the pot`}
            </span>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-end justify-between gap-3 border-y border-ink-800 py-2.5">
        <FigureBlock label="Pot · both sides" figure={view.pot} />
        <div className="flex flex-col items-end gap-1">
          {closed ? (
            <Badge tone="amber">deposits closed</Badge>
          ) : (
            <Badge tone="jade">deposits open</Badge>
          )}
          <span className="tnum text-right text-[11px] text-ink-500">
            {closed
              ? `closed ${isoDate(view.cutoff.at)} · ${view.cutoff.windowHours}h before the horizon`
              : `closes ${isoDate(view.cutoff.at)} · ${countdown(view.cutoff.at)}`}
          </span>
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-ink-500">
        {closed
          ? `Deposits closed at ${isoDate(view.cutoff.at)}, ${view.cutoff.windowHours}h before the horizon at ${isoDate(view.cutoff.horizonAt)}. The window is the last min(25% of the horizon, 24h), and it exists so nobody stakes on an outcome that is already visible. Nothing can be deposited now, and the API refuses it too.`
          : `Deposits close at ${isoDate(view.cutoff.at)}, ${view.cutoff.windowHours}h before the horizon at ${isoDate(view.cutoff.horizonAt)}. The window is the last min(25% of the horizon, 24h).`}
      </p>

      {closed ? null : signedIn ? (
        <form onSubmit={submitDeposit} className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex overflow-hidden rounded-md border border-ink-600">
              {(["yes", "no"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setSide(s)}
                  className={`px-3 py-1.5 text-[12px] font-medium transition ${
                    side === s
                      ? "bg-violet-500 text-white"
                      : "bg-ink-850 text-ink-300 hover:bg-ink-800"
                  }`}
                >
                  {s === "yes" ? "Stake on yes" : "Stake on no"}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-1.5 text-[11px] text-ink-400">
              <input
                value={amount}
                onChange={(e) => setAmount(e.target.value.slice(0, 24))}
                inputMode="decimal"
                className="tnum w-24 rounded-md border border-ink-700 bg-ink-850 px-2 py-1.5 text-[12.5px] text-ink-100 outline-none focus:border-violet-500"
                aria-label="Notional amount"
              />
              notional USDC
            </label>
            <button
              type="submit"
              disabled={busy === "deposit"}
              className="rounded-md bg-violet-500 px-3.5 py-1.5 text-[12px] font-semibold text-white transition hover:bg-violet-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {busy === "deposit" ? "Recording…" : "Deposit notional stake"}
            </button>
          </div>
          <p className="text-[11px] leading-relaxed text-ink-500">
            A stake is its own deliberate action: this button and nothing else. Endorsing or
            challenging the Take deposits nothing, and depositing endorses nothing (D-015). Six
            decimals at most; an amount is never a fee, because nothing is transferred.
          </p>
          {done ? <p className="text-[11.5px] text-jade-400">{done}</p> : null}
          {error ? <p className="text-[11.5px] text-rose-400">{error}</p> : null}
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={signIn}
            disabled={busy === "signin"}
            className="rounded-md border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-[12px] font-medium text-violet-300 transition hover:bg-violet-500/20 disabled:opacity-50"
          >
            {busy === "signin" ? "Waiting for wallet…" : "Sign in to stake notionally"}
          </button>
          <span className="text-[11px] text-ink-500">
            Signing proves you control the address; it approves no transaction and moves no funds.
          </span>
          {error ? <p className="text-[11.5px] text-rose-400">{error}</p> : null}
        </div>
      )}

      <div className="flex flex-col gap-2 rounded-md border border-ink-700/70 bg-ink-850/60 px-3 py-2.5">
        <span className="text-[10px] font-medium uppercase tracking-wider text-ink-400">
          Your position
        </span>
        {!view.position.signedIn ? (
          <span className="text-[11.5px] text-ink-500">
            Sign in to see your own notional stake in this pool.
          </span>
        ) : view.position.sides.length === 0 ? (
          <span className="text-[11.5px] text-ink-500">
            You hold no notional stake on either side of this pool.
          </span>
        ) : (
          <div className="flex flex-col gap-2">
            {view.position.sides.map((p) => (
              <div key={p.side} className="flex flex-wrap items-center justify-between gap-2">
                <NotionalAmount figure={p.deposited} size="sm" />
                <span className="tnum text-[11px] text-ink-500">
                  {p.side} · {p.sideSharePct}% of that side · {p.potSharePct}% of the pot ·{" "}
                  {p.depositCount} {p.depositCount === 1 ? "stake" : "stakes"}
                </span>
              </div>
            ))}
            <div className="border-t border-ink-800 pt-2">
              <FigureBlock label="Your notional stake, both sides" figure={view.position.total} />
            </div>
          </div>
        )}
      </div>

      {view.projections.length > 0 && settlement.state !== "settled" && settlement.state !== "refunded" ? (
        <div className="flex flex-col gap-2">
          {view.projections.map((p) => (
            <div
              key={p.winningSide}
              className="flex flex-col gap-2 rounded-md border border-violet-500/25 bg-violet-500/5 px-3 py-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-ink-100">{p.headline}</span>
                <Badge tone="violet">{p.disclaimer}</Badge>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <FigureBlock label="Your stake" figure={p.deposited} />
                <FigureBlock label="Pro-rata share of the losing side" figure={p.sweptShare} />
                <FigureBlock label="Projected credit" figure={p.payout} />
              </div>
              <p className="text-[11px] leading-relaxed text-ink-500">
                {p.forfeitedIfOtherSideLost
                  ? `Your ${p.forfeitedIfOtherSideLost.value} on the other side would be swept and lose. `
                  : "You hold nothing on the other side, so nothing is swept. "}
                {view.rakePct}% of the losing side ({p.rake.value} here) is credited to the{" "}
                {p.rakeVault.label} account. This is a projection of arithmetic, not a promise: the
                settlement re-reads the verdict at its due time and writes what the ledger
                ({p.policy}) computes then.
              </p>
            </div>
          ))}
          <p className="text-[11px] leading-relaxed text-ink-500">{view.rakeSentence}</p>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 rounded-md border border-ink-700/70 px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10px] font-medium uppercase tracking-wider text-ink-400">
            Settlement
          </span>
          {settlement.state === "none" ? (
            <Badge>not opened</Badge>
          ) : settlement.state === "pending" ? (
            <Badge tone="amber">pending</Badge>
          ) : settlement.state === "settled" ? (
            <Badge tone="jade">settled</Badge>
          ) : (
            <Badge tone="violet">refunded</Badge>
          )}
        </div>

        {settlement.state === "none" ? (
          <p className="text-[11.5px] leading-relaxed text-ink-400">
            No settlement is open. One opens at the horizon ({isoDate(view.cutoff.horizonAt)}), and
            the distribution is written 72h later, after the dispute window, from the verdict on record
            at that instant. No figure above moves before then.
          </p>
        ) : null}

        {settlement.state === "pending" ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-[11.5px] leading-relaxed text-ink-300">
              Opened on the stored verdict{" "}
              <span className="font-semibold text-ink-100">
                {settlement.outcome?.replace(/_/g, " ")}
              </span>
              . Nothing has moved: a settlement in <code className="text-ink-200">pending</code> is
              a promise of arithmetic, not a balance.
            </p>
            <p className="text-[11.5px] leading-relaxed text-ink-400">
              Settles {isoDate(settlement.settlesAt)} · {countdown(settlement.settlesAt ?? "")}: the
              end of the 72h dispute window, when the verdict is read again and the distribution is
              written.
            </p>
            {settlement.winningSide === null ? (
              <p className="text-[11.5px] leading-relaxed text-amber-300/90">
                The verdict is not a win for either side. If it still reads that way at settlement,
                every deposit is refunded in full and no rake is taken.
              </p>
            ) : null}
            {settlement.correctedInWindow ? (
              <p className="text-[11px] text-amber-300/90">
                The verdict changed after this settlement opened; it will settle on the reading that
                stands at the end of the window.
              </p>
            ) : null}
          </div>
        ) : null}

        {settlement.state === "settled" ? (
          <div className="flex flex-col gap-2.5">
            <p className="text-[11.5px] leading-relaxed text-ink-300">
              Settled {isoDate(settlement.settledAt)} on{" "}
              <span className="font-semibold text-ink-100">
                {settlement.outcome?.replace(/_/g, " ")}
              </span>
              . The{" "}
              {settlement.winningSide === "yes" ? "yes" : settlement.winningSide === "no" ? "no" : "–"}{" "}
              side holds the winning deposits.
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {settlement.pot ? <FigureBlock label="Pot" figure={settlement.pot} /> : null}
              {settlement.swept ? (
                <FigureBlock label="Swept to the winning side" figure={settlement.swept} />
              ) : null}
              {settlement.rake ? (
                <FigureBlock
                  label={
                    settlement.rakeVault ? `Rake → ${settlement.rakeVault.label}` : "Rake"
                  }
                  figure={settlement.rake}
                />
              ) : null}
            </div>
            {settlement.rake && settlement.rakeVault ? (
              <p className="text-[11.5px] leading-relaxed text-ink-400">
                The rake is credited to{" "}
                <code className="text-ink-200">{settlement.rakeVault.account}</code>, the{" "}
                {settlement.rakeVault.label}, in the same entry that debits this pool, so the
                settlement balances to zero. It is the notional reserve behind settlement: it covers a
                shortfall when a pool owes more than it took, and it pays no person, so nothing is
                withdrawn from it.
              </p>
            ) : null}
            {settlement.viewerPayout ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11.5px] text-ink-300">Your credit:</span>
                <NotionalAmount figure={settlement.viewerPayout} size="sm" />
              </div>
            ) : settlement.viewerForfeit ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11.5px] text-ink-300">Your deposit was swept:</span>
                <NotionalAmount figure={settlement.viewerForfeit} size="sm" />
              </div>
            ) : null}
            {settlement.payouts.length > 0 ? (
              <ul className="flex flex-col gap-2 border-t border-ink-800 pt-2">
                {settlement.payouts.slice(0, 10).map((p) => (
                  <li
                    key={p.account}
                    className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-400"
                  >
                    <span className="text-ink-300">{p.label}</span>
                    <span className="flex flex-wrap items-center gap-3">
                      <FigureBlock label="Stake" figure={p.deposited} />
                      <FigureBlock label="Credit" figure={p.payout} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
            {settlement.payouts.length > 10 ? (
              <span className="text-[11px] text-ink-500">
                and {settlement.payouts.length - 10} more credited accounts
              </span>
            ) : null}
            {settlement.correctedInWindow ? (
              <p className="text-[11px] text-amber-300/90">
                The verdict was corrected inside the dispute window; this settled on the corrected
                reading, and both are stored on the settlement row.
              </p>
            ) : null}
            <p className="text-[11px] leading-relaxed text-ink-500">
              Every line above is notional: no funds are held or transferred.
            </p>
          </div>
        ) : null}

        {settlement.state === "refunded" ? (
          <div className="flex flex-col gap-2">
            <p className="text-[11.5px] leading-relaxed text-ink-300">{settlement.reason}</p>
            <p className="text-[11.5px] leading-relaxed text-ink-400">
              Refunded {isoDate(settlement.settledAt)} across{" "}
              {settlement.refunds.length}{" "}
              {settlement.refunds.length === 1 ? "account" : "accounts"}. Total refunded:
            </p>
            {settlement.refundTotal ? <NotionalAmount figure={settlement.refundTotal} size="sm" /> : null}
            {settlement.viewerRefund ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11.5px] text-ink-300">Your refund:</span>
                <NotionalAmount figure={settlement.viewerRefund} size="sm" />
              </div>
            ) : null}
            {settlement.reasonCode ? (
              <span className="tnum text-[10.5px] text-ink-500">stored reason: {settlement.reasonCode}</span>
            ) : null}
            <p className="text-[11px] leading-relaxed text-ink-500">
              A refund returns each deposit in full and takes no rake. It is notional: no funds are
              held or transferred.
            </p>
          </div>
        ) : null}
      </div>
    </section>
  );
}
