import Link from "next/link";
import { poolFigure, type PoolFigure } from "@/lib/pool-view";
import type { VaultPageView, VaultSettlementView } from "@/lib/vault-page";

/**
 * `/vault`, page seven of the interior rebuild.
 *
 * The page states one thing in four ways: the rake credits a ledger account, and
 * that account only accumulates a number. So the copy in the first card is the
 * contract, the balance card proves the accumulation, and the settlements show
 * where each credit came from.
 *
 * Two rules are structural rather than editorial:
 *
 *   * every amount is printed through `VaultAmount`, which carries the figure's
 *     own `notional` field. There is no second way to print a number here.
 *   * the three checks the ledger guarantees (balance equals the rake credited,
 *     the book sums to zero, an entry sums to zero) are carried as booleans on
 *     the view and rendered either way. A failing check is shown, not hidden.
 */
export function VaultPageBody({ view }: { view: VaultPageView }) {
  const empty = view.contributionCount === 0;

  return (
    <div className="cjv">
      <header className="cja-title">
        <p className="cj-eyebrow">Notional ledger</p>
        <h1>The {view.account.label} is where the rake accumulates, and nothing is paid out.</h1>
        <p className="cj-lede">
          Every settled notional pool takes {view.rakePct}% of its losing side as a rake. That money is not
          held, transferred or spent anywhere: it is a posting against an account in this app&apos;s own
          ledger, and this page is that account&apos;s statement. The balance below is the sum of those
          postings, read from the ledger each time the page loads.
        </p>
      </header>

      <div className="cja-prov">
        <p className="cja-prov-facts cja-mono">
          {empty ? "no contribution yet" : `${view.contributionCount} ${view.contributionCount === 1 ? "settlement" : "settlements"} credited`}
          <span className="cja-dot">·</span>
          {view.settlementsSettled} settled
          <span className="cja-dot">·</span>
          {view.settlementsRefunded} refunded
          <span className="cja-dot">·</span>
          {view.postingCount} postings in the book
          <span className="cja-dot">·</span>
          read {view.readLabel}
        </p>
        <div className="cja-prov-attr">
          <span className="cja-attr">{view.notional}</span>
        </div>
      </div>

      <section className="cj-card cjv-balance" aria-labelledby="cjv-balance-h">
        <div className="cjv-balance-head">
          <div>
            <p className="cj-eyebrow">Balance</p>
            <h2 id="cjv-balance-h" className="cjv-balance-v">
              <span className="cjv-balance-n">{view.balance.value}</span>
              <span className="cjv-balance-u">{view.balance.unit}</span>
            </h2>
            <p className="cjv-notional">{view.balance.notional}</p>
          </div>
          <div className="cjv-balance-aside">
            <span className="cjv-state">
              {empty ? "no contribution yet" : `accruing since ${view.firstCreditedAt ? view.firstCreditedAt.slice(0, 10) : view.readAt.slice(0, 10)}`}
            </span>
            <span className="cjv-account cja-mono">{view.account.id}</span>
            {view.lastCreditedAt ? (
              <span className="cjv-account">last credit {view.lastCreditedAt.slice(0, 10)}</span>
            ) : null}
          </div>
        </div>

        <dl className="cjv-checks">
          <div>
            <dt>Balance, from the postings made to this account</dt>
            <dd>
              <VaultAmount figure={view.balance} />
            </dd>
          </div>
          <div>
            <dt>Rake credited, read from the rake postings alone</dt>
            <dd>
              <VaultAmount figure={view.rakeCredited} />
              <span className={`cjv-check ${view.balanceMatchesRake ? "cjv-ok" : "cjv-bad"}`}>
                {view.balanceMatchesRake
                  ? "the two reads agree"
                  : "the two reads disagree, so one of them is wrong"}
              </span>
            </dd>
          </div>
          <div>
            <dt>Every posting in the book, added up</dt>
            <dd>
              <VaultAmount figure={view.ledgerTotal} />
              <span className={`cjv-check ${view.bookBalances ? "cjv-ok" : "cjv-bad"}`}>
                {view.bookBalances
                  ? "zero, because a settlement is a transfer between accounts"
                  : "not zero, so the ledger does not balance"}
              </span>
            </dd>
          </div>
        </dl>
      </section>

      <section className="cjv-limits" aria-label="What this account holds and what it never does">
        <div className="cj-card cjv-limit">
          <p className="cj-eyebrow">What it holds</p>
          <h2 className="cjv-h2">One number, and the rows behind it</h2>
          <p className="cjv-note">{view.account.description ?? "The rake posted to this ledger account."}</p>
          <ul className="cjv-list">
            <li>
              A posting for each settlement that took a rake, written in the same transaction that settled the
              pool. Nothing else is written here.
            </li>
            <li>
              No deposit reaches this account. A stake is a row in a pool, not a balance, so there is nothing
              to post when one is recorded.
            </li>
            <li>
              A settlement that refunded every deposit takes no rake, so it writes no line and appears below as
              a refund rather than as a zero.
            </li>
          </ul>
        </div>

        <div className="cj-card cjv-limit">
          <p className="cj-eyebrow">What it never does</p>
          <h2 className="cjv-h2">Four things this account cannot do</h2>
          <ul className="cjv-list cjv-list-no">
            <li>It pays nobody. There is no withdrawal, no payout button and no route that debits it.</li>
            <li>It promises no return, no yield and no share of anything.</li>
            <li>It backs no stake and covers no loss. A pool pays out of its own deposits.</li>
            <li>
              It is not a reserve. The balance guarantees nothing to anyone, and no figure here is a claim on
              funds.
            </li>
          </ul>
        </div>
      </section>

      {empty ? (
        <section className="cj-card cjv-empty" aria-labelledby="cjv-empty-h">
          <p className="cj-eyebrow">Nothing credited yet</p>
          <h2 id="cjv-empty-h" className="cjv-h2">
            No settlement has taken a rake, so this account holds nothing.
          </h2>
          <p className="cjv-note">
            The balance reads {view.balance.value} {view.balance.unit} because the query returned no posting
            for this account, not because a zero was stored. A pool credits this account only when it settles
            with a winning side and a losing side to rake; a refund credits nothing.
          </p>
          <p className="cjv-note">
            <Link className="cja-link" href="/tokens">
              The feed
            </Link>{" "}
            lists the Takes whose pools can settle, and each Take page shows its own notional pool.
          </p>
        </section>
      ) : (
        <section className="cjv-contributions" aria-labelledby="cjv-contributions-h">
          <div className="cjv-sec-head">
            <div>
              <p className="cj-eyebrow">Contributions</p>
              <h2 id="cjv-contributions-h" className="cjv-h2">
                The settlements that credited this account
              </h2>
            </div>
            <span className="cja-mono cjv-sec-count">
              {view.contributionsTruncated
                ? `the ${view.contributions.length} most recent of ${view.contributionCount}`
                : `all ${view.contributionCount}`}
            </span>
          </div>

          <ul className="cjv-settles">
            {view.contributions.map((settlement) => (
              <SettlementEntry key={settlement.takeId} settlement={settlement} />
            ))}
          </ul>

          <p className="cjv-note">
            Each block is one settlement&apos;s entry, read from the ledger as it was written: the pot it came
            from is debited, the winning deposits are credited, and the rake is credited here. The entry total
            is the sum of those lines, so &quot;it adds up&quot; is a read rather than a claim.
          </p>
        </section>
      )}

      {view.refundCount > 0 ? (
        <section className="cjv-refunds" aria-labelledby="cjv-refunds-h">
          <div className="cjv-sec-head">
            <div>
              <p className="cj-eyebrow">Refunded settlements</p>
              <h2 id="cjv-refunds-h" className="cjv-h2">
                A refund credits this account nothing
              </h2>
            </div>
            <span className="cja-mono cjv-sec-count">
              {view.refundsTruncated ? `the ${view.refunds.length} most recent of ${view.refundCount}` : `all ${view.refundCount}`}
            </span>
          </div>
          <ul className="cjv-refund-list">
            {view.refunds.map((refund) => (
              <li key={refund.takeId} className="cj-card cjv-refund">
                <div className="cjv-refund-head">
                  <span>
                    {refund.href ? (
                      <Link className="cjv-take-link" href={refund.href}>
                        {refund.title ?? refund.takeId}
                      </Link>
                    ) : (
                      <span className="cjv-take-gone">A Take that is no longer in the record</span>
                    )}
                    {refund.symbol ? <span className="cjv-take-sym cja-mono">{refund.symbol}</span> : null}
                  </span>
                  <span className="cjv-settle-meta">{refund.settledLabel}</span>
                </div>
                <p className="cjv-note">{refund.reason}</p>
                <p className="cjv-refund-why">
                  Zero was credited here, and no posting was written for this settlement at all. It is listed
                  so the record does not read as if the settlement never happened.
                  {refund.reasonCode ? (
                    <span className="cja-mono cjv-reason-code"> stored reason: {refund.reasonCode}</span>
                  ) : null}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** One amount, always with the sentence that says no funds are held or transferred. */
function VaultAmount({ figure, debit = false }: { figure: PoolFigure; debit?: boolean }) {
  return (
    <span className="cjv-fig">
      <span className="cjv-fig-v cja-mono">
        {debit ? "−" : ""}
        {figure.value}
        <i>{figure.unit}</i>
      </span>
      <span className="cjv-fig-n">{figure.notional}</span>
    </span>
  );
}

function SettlementEntry({ settlement }: { settlement: VaultSettlementView }) {
  const pool = `pool:${settlement.takeId}`;
  return (
    <li className="cj-card cjv-settle">
      <div className="cjv-settle-head">
        <span className="cjv-settle-take">
          {settlement.href ? (
            <Link className="cjv-take-link" href={settlement.href}>
              {settlement.title ?? settlement.takeId}
            </Link>
          ) : (
            <span className="cjv-take-gone">A Take that is no longer in the record</span>
          )}
          {settlement.symbol ? <span className="cjv-take-sym cja-mono">{settlement.symbol}</span> : null}
        </span>
        <span className="cjv-settle-meta">
          {settlement.status === "settled" ? "settled" : settlement.status} ·{" "}
          {settlement.payoutCount} {settlement.payoutCount === 1 ? "payout" : "payouts"} · credited{" "}
          {settlement.creditedLabel}
        </span>
      </div>

      <div className="cjv-pool-line">
        <span className="cjv-pool-k">The pool this rake came from</span>
        <span className="cja-mono cjv-pool-id">{pool}</span>
      </div>

      <dl className="cjv-entries">
        {settlement.entries.map((entry) => (
          <div className="cjv-entry" key={`${entry.role}:${entry.accountId}`}>
            <dt>
              <b>{entry.label}</b>
              <span className="cja-mono">{entry.accountLabel}</span>
            </dt>
            <dd>
              <VaultAmount figure={entry.figure} debit={entry.debit} />
            </dd>
          </div>
        ))}
        <div className="cjv-entry cjv-entry-tot">
          <dt>
            <b>entry total</b>
            <span className={settlement.balances ? "cjv-ok" : "cjv-bad"}>
              {settlement.balances ? "the entry balances to zero" : "the entry does not balance"}
            </span>
          </dt>
          <dd>
            <VaultAmount figure={poolFigure(settlement.entryTotalUnits)} />
          </dd>
        </div>
      </dl>

    </li>
  );
}

/**
 * The ledger could not be read.
 *
 * A failed read is named as a failed read. Rendering a zero balance instead would
 * be indistinguishable from an empty vault, and the two mean opposite things: one
 * is a fact about the record, the other is a fact about this request.
 */
export function VaultReadFailed() {
  return (
    <div className="cjv">
      <header className="cja-title">
        <p className="cj-eyebrow">Notional ledger</p>
        <h1>The Commons vault could not be read.</h1>
        <p className="cj-lede">
          The read of the ledger failed, so this page shows no balance rather than a zero. An empty vault and
          an unreadable one look the same on a page and mean opposite things.
        </p>
      </header>
      <section className="cj-card cjv-empty" role="note">
        <p className="cj-eyebrow">Named absence</p>
        <h2 className="cjv-h2">No figure is printed, because none was read.</h2>
        <p className="cjv-note">
          The query against the ledger postings did not answer. Nothing about the vault changed; this page
          simply could not ask. Reloading the page runs the read again.
        </p>
      </section>
    </div>
  );
}
