import Link from "next/link";
import { poolFigure, type PoolFigure } from "@/lib/pool-view";
import { Gate } from "./gate";
import type { VaultPageView, VaultSettlementView } from "@/lib/vault-page";

/**
 * `/vault`, page seven of the interior rebuild.
 *
 * The page states one thing in four ways: the vault is the notional reserve behind
 * settlement, it is funded by the rake, it covers a settlement's shortfall, and it pays no
 * person. The opening gate says that in one heading, one sentence and four lines, and the
 * paragraphs that used to carry it are behind its disclosure. The balance card proves the
 * accumulation and the drawings, the reserve card measures it against what it stands behind,
 * and the settlements show where each credit came from.
 *
 * Two rules are structural rather than editorial:
 *
 *   * every amount is printed through `VaultAmount`, which carries the figure's
 *     own `notional` field. There is no second way to print a number here.
 *   * the checks the ledger guarantees (the balance is the rake less the drawings,
 *     the book sums to zero, an entry sums to zero) and whether the reserve covers
 *     its open obligations are carried as booleans on the view and rendered either
 *     way. A failing check is shown, not hidden.
 */
export function VaultPageBody({ view }: { view: VaultPageView }) {
  const empty = view.contributionCount === 0;

  return (
    <div className="cjv">
      <Gate
        level={1}
        heading={`The ${view.account.label} is the reserve behind settlement, and it pays no one.`}
        purpose={`Every settled notional pool takes ${view.rakePct}% of its losing side as a rake, the rake is credited here, and a settlement that owes more than its pot holds draws the difference from here.`}
        points={[
          "It covers a shortfall, never a payout.",
          "It pays nobody: there is no withdrawal and no route to a person.",
          "It promises no return, no yield and no share of anything.",
          "It holds no custody: every figure here is notional.",
        ]}
        action={
          <Link className="cj-btn cj-btn-ghost cja-btn-sm" href="/feed">
            Read the Takes whose pools feed it
          </Link>
        }
        disclosure={
          <>
            <p>{view.account.description ?? "The rake posted to this ledger account."}</p>
            <p>
              A settlement pays out of its own pot, and this reserve stands behind that: if one ever owes
              more than its pot holds, the difference comes from here. The reserve&apos;s job is the
              shortfall, not the payout, because a pool pays its own depositors.
            </p>
            <ul>
              <li>
                A posting for each settlement that took a rake, written in the transaction that settled the
                pool.
              </li>
              <li>
                A negative posting when a settlement owes more than its pot holds. That drawing is part of
                the settlement&apos;s own entry, so the entry still sums to zero, and the reserve is the
                only account that covers a shortfall.
              </li>
              <li>
                No deposit reaches this account. A stake is a row in a pool, not a balance, so there is
                nothing to post when one is recorded.
              </li>
              <li>
                A settlement that refunded every deposit takes no rake, so it writes no line and appears
                below as a refund rather than as a zero.
              </li>
            </ul>
            <p>
              If a settlement owes a side more than its pool collected, or a refund more than the pool took,
              the difference is drawn from this balance in the same entry, so the settlement still pays.
            </p>
            <p>
              If the balance is smaller than a shortfall, the settlement does not run: it stays pending and
              the sweep reports the shortfall it refused to pay. The reserve cannot go negative, and it is
              not a promise to anyone holding a deposit.
            </p>
            <p>
              Nothing is held, transferred or paid to a person: a drawing is a line in the ledger, and the
              balance is read from those lines each time the page loads.
            </p>
          </>
        }
      />

      <div className="cja-prov">
        <p className="cja-prov-facts cja-mono">
          {empty
            ? "no settlement has posted here yet"
            : `${view.contributionCount} ${view.contributionCount === 1 ? "settlement" : "settlements"} posted here`}
          . {view.postingCount} postings in the book. Read {view.readLabel}.
        </p>
        <div className="cja-prov-attr">
          <span className="cja-attr">{view.notional}</span>
        </div>
      </div>

      <section className="cj-card cjv-balance" aria-labelledby="cjv-balance-h">
        <div className="cjv-balance-head">
          <div>
            <h2 id="cjv-balance-h" className="cjv-balance-v">
              <span className="cjv-balance-n">{view.balance.value}</span>
              <span className="cjv-balance-u">{view.balance.unit}</span>
            </h2>
            <p className="cjv-notional">{view.balance.notional}</p>
          </div>
          <div className="cjv-balance-aside">
            <span className="cjv-account cja-mono">{view.account.id}</span>
            {view.lastCreditedAt ? (
              <span className="cjv-account">last posting {view.lastCreditedAt.slice(0, 10)}</span>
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
            </dd>
          </div>
          <div>
            <dt>Drawn for shortfalls, read from the draw postings alone</dt>
            <dd>
              <VaultAmount figure={view.drawn} />
              <span className={`cjv-check ${view.balanceMatchesRoles ? "cjv-ok" : "cjv-bad"}`}>
                {view.balanceMatchesRoles
                  ? "the rake less the drawings is the balance"
                  : "the balance is not the rake less the drawings, so one of these reads is wrong"}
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

      <section className="cj-card cjv-balance" aria-labelledby="cjv-reserve-h">
        <div className="cjv-balance-head">
          <div>
            <h2 id="cjv-reserve-h" className="cjv-h2">
              {view.obligationCount === 0
                ? "No pool is waiting to pay, so nothing is standing against the reserve today."
                : `The ${view.obligationCount === 1 ? "pool" : `${view.obligationCount} pools`} whose settlement is open and unpaid.`}
            </h2>
            <p className="cjv-note">
              The most every open settlement could owe at once, against the balance that covers it.
            </p>
          </div>
        </div>

        <dl className="cjv-checks">
          <div>
            <dt>The reserve, as of this read</dt>
            <dd>
              <VaultAmount figure={view.balance} />
            </dd>
          </div>
          <div>
            <dt>Open obligations, the pots of settlements not yet paid</dt>
            <dd>
              <VaultAmount figure={view.obligation} />
              <span className={`cjv-check ${view.coversObligations ? "cjv-ok" : "cjv-bad"}`}>
                {view.coversObligations
                  ? "the reserve covers them"
                  : "the reserve does not cover them"}
              </span>
            </dd>
          </div>
          {view.coversObligations ? null : (
            <div>
              <dt>What the reserve cannot cover, if every open settlement needed its full payout at once</dt>
              <dd>
                <VaultAmount figure={view.uncovered} />
                <span className="cjv-check cjv-bad">so a settlement this large would not run</span>
              </dd>
            </div>
          )}
        </dl>

        <p className="cjv-note">
          {view.drawnUnits === 0
            ? "No settlement has ever owed more than its pot held, so nothing has been drawn."
            : "Shortfalls have been covered from this balance, each drawn in the same entry that paid its pool."}
        </p>

        {view.obligations.length > 0 ? (
          <>
            <ul className="cjv-list">
              {view.obligations.map((obligation) => (
                <li key={obligation.takeId}>
                  <span className="cjv-oblig">
                    <Link className="cjv-take-link" href={obligation.href}>
                      {obligation.title ?? obligation.takeId}
                    </Link>
                    {obligation.symbol ? <span className="cjv-take-sym cja-mono">{obligation.symbol}</span> : null}
                  </span>
                  <VaultAmount figure={obligation.pot} />
                  <span className="cjv-oblig-due">pays after {obligation.settlesLabel}</span>
                </li>
              ))}
            </ul>
            {view.obligationsTruncated ? (
              <p className="cjv-note">
                The {view.obligations.length} nearest of {view.obligationCount} are listed. The total above is
                the sum of all of them, not of this list.
              </p>
            ) : null}
          </>
        ) : null}
      </section>

      {empty ? (
        <section className="cj-card cjv-empty" aria-labelledby="cjv-empty-h">
          <h2 id="cjv-empty-h" className="cjv-h2">
            No settlement has taken a rake, so this account holds nothing.
          </h2>
          <p className="cjv-note">
            The balance reads {view.balance.value} {view.balance.unit} because the query returned no posting
            for this account, not because a zero was stored.
          </p>
        </section>
      ) : (
        <section className="cjv-contributions" aria-labelledby="cjv-contributions-h">
          <div className="cjv-sec-head">
            <div>
              <h2 id="cjv-contributions-h" className="cjv-h2">
                The settlements that posted to this account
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
            Each block is one settlement&apos;s entry as the ledger wrote it, and the entry total is the sum
            of its own lines.
          </p>
        </section>
      )}

      {view.refundCount > 0 ? (
        <section className="cjv-refunds" aria-labelledby="cjv-refunds-h">
          <div className="cjv-sec-head">
            <div>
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
          {settlement.status === "settled" ? "Settled" : settlement.status},{" "}
          {settlement.payoutCount} {settlement.payoutCount === 1 ? "payout" : "payouts"}, credited{" "}
          {settlement.creditedLabel}.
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
        <h1>The Commons vault could not be read.</h1>
        <p className="cj-lede" style={{ fontSize: 16.5 }}>
          The read of the ledger failed, so this page shows no balance rather than a zero. An empty vault and
          an unreadable one look the same on a page and mean opposite things.
        </p>
      </header>
      <section className="cj-card cjv-empty" role="note">
        <h2 className="cjv-h2">No figure is printed, because none was read.</h2>
        <p className="cjv-note">
          The query against the ledger postings did not answer. Nothing about the vault changed; this page
          simply could not ask, and reloading runs the read again.
        </p>
      </section>
    </div>
  );
}
