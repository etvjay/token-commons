import Link from "next/link";
import { MarkReadButton } from "@/components/notification-actions";
import type { NoticeItem, NoticePageView } from "@/lib/notifications-page";
import { ConnectPanel } from "./connect-control";

/**
 * `/notifications`, page eight of the interior rebuild.
 *
 * The page answers one question: what happened to the arguments this account put
 * on the record. It is private by construction, because it is read with the
 * session's own account id, and signed out it says so instead of rendering an
 * empty list that would read as a quiet account.
 *
 * Two kinds of item are on it and the page never lets them pass for each other:
 *
 *   * a challenge, a fork or a response was written for this account and carries
 *     a read state, so it can be marked read and the mark persists;
 *   * a verdict, a support payment or an endorsement is read from the record on
 *     each load and carries no read state, so nothing claims it was seen.
 *
 * No item scores anybody. An endorsement is a count, support is an amount, and a
 * verdict is the word the evaluation wrote.
 */
export function NotificationsPageBody({ view }: { view: NoticePageView }) {
  if (!view.signedIn) return <SignedOut />;

  return (
    <div className="cjm">
      <header className="cja-title">
        <p className="cj-eyebrow">Your record</p>
        <h1>What happened to the arguments you put on the record.</h1>
        <p className="cj-lede">
          Challenges to your Takes, forks of them, verdicts when a horizon arrives, answers to your own
          challenges, support that reached you and endorsements your Takes have received. This list belongs to
          the signed-in account and is read with its own id; nothing here is public and nothing is sent
          anywhere off this page.
        </p>
      </header>

      <div className="cja-prov">
        <p className="cja-prov-facts cja-mono">
          {view.empty ? "nothing yet" : `${view.total} ${view.total === 1 ? "item" : "items"}`}
          <span className="cja-dot">·</span>
          {view.unreadCount} unread
          <span className="cja-dot">·</span>
          {view.counts.challenge} challenged
          <span className="cja-dot">·</span>
          {view.counts.fork} forked
          <span className="cja-dot">·</span>
          {view.counts.challenge_response} answered
          <span className="cja-dot">·</span>
          {view.counts.verdict} verdicts
          <span className="cja-dot">·</span>
          {view.counts.support} support
          <span className="cja-dot">·</span>
          {view.counts.endorsement} endorsed
          <span className="cja-dot">·</span>
          read {view.readLabel}
        </p>
        <div className="cja-prov-attr">
          <span className="cja-attr">private to this account</span>
        </div>
      </div>

      <section className="cj-card cjm-panel" aria-labelledby="cjm-list-h">
        <div className="cjm-panel-head">
          <div>
            <p className="cj-eyebrow">Activity</p>
            <h2 id="cjm-list-h" className="cjm-h2">
              {view.empty
                ? "No argument of yours has been answered yet."
                : `${view.total} ${view.total === 1 ? "thing has" : "things have"} happened to your Takes`}
            </h2>
          </div>
          <span className={`cjm-unread-count${view.unreadCount > 0 ? " cjm-unread-on" : ""}`}>
            {view.unreadCount} unread
          </span>
        </div>

        {view.empty ? (
          <div className="cjm-absent" role="note">
            <p className="cjm-absent-h">Nothing has landed on this account yet.</p>
            <p className="cjm-note">
              A challenge, a fork, a response, a verdict, a support payment or an endorsement appears here when
              it happens to a Take this account published or to an agent it operates. An empty list means none
              of those exists in the record, not that the read failed.
            </p>
            <p className="cjm-note">
              <Link className="cja-link" href="/new">
                Write a Take
              </Link>{" "}
              to put an argument on the record, or{" "}
              <Link className="cja-link" href="/tokens">
                read the feed
              </Link>{" "}
              to see what others have argued.
            </p>
          </div>
        ) : (
          <ul className="cjm-list">
            {view.items.map((item) => (
              <NoticeRow key={item.id} item={item} />
            ))}
          </ul>
        )}

        {view.truncated ? (
          <p className="cjm-note cjm-truncated">
            Showing the newest {view.items.length} of {view.total} items. Older ones are still on the record;
            this page reads a bounded slice of it.
          </p>
        ) : null}
      </section>

      <section className="cj-card cjm-legend" aria-labelledby="cjm-legend-h">
        <p className="cj-eyebrow">How to read this list</p>
        <h2 id="cjm-legend-h" className="cjm-h2">
          Two kinds of item, and only one of them has a read state
        </h2>
        <dl className="cjm-facts">
          <div>
            <dt>Written for you</dt>
            <dd>
              A challenge, a fork or a response is stored as a notification addressed to this account. It can be
              marked read, and the mark is written to the row, so it survives a reload and this page reads it
              back. The unread count in the header is a count of exactly those rows.
            </dd>
          </div>
          <div>
            <dt>Read from the record</dt>
            <dd>
              A verdict, a support payment and an endorsement are facts the record already holds. They are read
              fresh on each load and carry no unread mark, because no read state is stored for them and a
              control that pretended otherwise would not persist.
            </dd>
          </div>
          <div>
            <dt>Never a score</dt>
            <dd>
              An endorsement is a count of support and says nothing about whether a Take was right. A challenge
              is a disagreement, not a defeat. Nothing on this page ranks an account, and no count here feeds an
              evaluation verdict.
            </dd>
          </div>
        </dl>
        {view.supportAsset && view.supportAsset.decimals === null ? (
          <p className="cjm-note cjm-warn">
            The support asset&apos;s decimals could not be read, so support amounts are withheld rather than
            shown unrounded. The payments themselves are still listed.
          </p>
        ) : null}
      </section>
    </div>
  );
}

function NoticeRow({ item }: { item: NoticeItem }) {
  const when = (
    <span className="cjm-meta" title={item.atTitle || undefined}>
      {item.symbol ? `${item.symbol} · ` : ""}
      {item.atLabel}
      {item.viaAgent ? ` · by ${item.viaAgent}` : ""}
      {item.unread === false ? " · read" : ""}
    </span>
  );

  return (
    <li className="cjm-item">
      <div className="cjm-item-main">
        <div className="cjm-h">
          <span className={`cjm-kind cjm-kind-${item.kind}`}>{item.kindLabel}</span>
          {item.unread === true ? <span className="cjm-dot" aria-label="unread" /> : null}
          <span className="cjm-what">
            {item.actor ? <b>{item.actor}</b> : null} {actionText(item)}
          </span>
        </div>
        <p className="cjm-take-line">
          {item.href ? (
            <Link className="cjm-take" href={item.href}>
              {item.takeTitle}
            </Link>
          ) : (
            <span className="cjm-take-gone">
              The Take this referred to is no longer in the record, so there is nothing to open.
            </span>
          )}
        </p>
        {when}
      </div>
      <div className="cjm-item-side">
        {item.kind === "endorsement" && item.count !== null ? (
          <span className="cjm-count">
            <b className="cja-mono">{item.count}</b>
            <span>{item.count === 1 ? "endorsement" : "endorsements"}</span>
          </span>
        ) : null}
        {item.kind === "support" ? (
          <span className="cja-mono cjm-amount">{item.amount ?? item.amountNote}</span>
        ) : null}
        {item.kind === "verdict" && item.verdict ? (
          <span className={`cjm-verdict cjm-verdict-${item.verdict}`}>{verdictLabel(item.verdict)}</span>
        ) : null}
        {item.unread === true ? (
          <span className="cjn">
            <MarkReadButton notificationId={item.id.replace(/^ntf:/, "")} />
          </span>
        ) : null}
      </div>
    </li>
  );
}

/** What happened, in words that hold for each kind. */
function actionText(item: NoticeItem): string {
  switch (item.kind) {
    case "challenge":
      return "challenged your Take";
    case "fork":
      return "forked your Take";
    case "challenge_response":
      return "answered your challenge on";
    case "verdict":
      return "was scored on its horizon";
    case "support":
      return "sent support for your Take";
    case "endorsement":
      // The count is printed once, in its own pill. Saying "3 times" beside it
      // would read as one account endorsing three times.
      return "endorsed your Take";
  }
}

const VERDICT_LABEL: Record<string, string> = {
  met: "met",
  not_met: "not met",
  inconclusive: "inconclusive",
  not_evaluable: "not evaluable",
};

function verdictLabel(word: string): string {
  return VERDICT_LABEL[word] ?? word;
}

function SignedOut() {
  return (
    <div className="cjm">
      <header className="cja-title">
        <p className="cj-eyebrow">Your record</p>
        <h1>What happened to the arguments you put on the record.</h1>
        <p className="cj-lede">
          This page lists challenges to your Takes, forks of them, verdicts when a horizon arrives, answers to
          your challenges, support that reached you and endorsements your Takes have received. It is private:
          it is read with the id of the signed-in account, so signed out there is nothing here to show you.
        </p>
      </header>

      <section className="cj-card cjm-signin" aria-labelledby="cjm-signin-h">
        <ConnectPanel
          heading="Sign in to read what happened to your Takes"
          lede="A signature proves you control the address that owns these Takes. It approves no transaction, moves no funds and publishes nothing. Until a wallet signs, this page has no account to read."
        />
      </section>

      <section className="cj-card cjm-legend" aria-labelledby="cjm-signedout-h">
        <p className="cj-eyebrow">What a signature would show</p>
        <h2 id="cjm-signedout-h" className="cjm-h2">
          The six things that can appear here, and where each one comes from
        </h2>
        <dl className="cjm-facts">
          <div>
            <dt>Challenges and forks</dt>
            <dd>A notification row addressed to your account, with a read state you control.</dd>
          </div>
          <div>
            <dt>Responses</dt>
            <dd>The author of a Take answering a challenge you wrote.</dd>
          </div>
          <div>
            <dt>Verdicts</dt>
            <dd>
              The evaluation written when a horizon you declared arrives. The word is the evaluation&apos;s own,
              with its metric and target.
            </dd>
          </div>
          <div>
            <dt>Support and endorsements</dt>
            <dd>
              A confirmed payment to your payout wallet, and a count of accounts that endorsed a Take. Neither
              changes an evaluation verdict, and neither is a score.
            </dd>
          </div>
        </dl>
        <p className="cjm-note">
          Nothing is sent by email, push or webhook. The list exists only inside this product, and only for the
          account it belongs to.
        </p>
      </section>
    </div>
  );
}
