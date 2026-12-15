import Link from "next/link";
import { relativeTime } from "@/lib/format";
import type { ModerationQueueItem } from "@/lib/moderation";
import { hideReportedItem, releaseReportedItem } from "@/app/(app)/moderation/actions";
import { ConnectPanel, SignInPolicy } from "./connect-control";
import { Gate } from "./gate";

/**
 * The moderation queue, rendered.
 *
 * Read top to bottom it answers, for each reported item: what the item is and
 * who wrote it, how many accounts reported it and for what reasons, what has
 * already been done, and what a moderator can do now. Every figure comes from
 * `reports` and `moderation_hides`; nothing here is estimated.
 *
 * The page says out loud that a report is not a verdict, because the surface
 * that acts on reports is exactly where that distinction is easiest to lose.
 */
/**
 * `/moderation` for a reader with no session.
 *
 * The route answered a signed-out visitor with the app's not-found page, which
 * tells them the address in the link is wrong: "a token is addressed by its
 * network and mint", "check the Take id". Their URL is not wrong and no Take id
 * is involved; they are signed out. Being signed out is the fact the page can
 * state, and it says only that, so nothing about what the queue holds leaks to a
 * reader who cannot see it anyway.
 */
export function ModerationSignedOut() {
  return (
    <div className="cjt cjmod">
      <Gate
        level={1}
        heading="You are signed out."
        purpose="This page is read with the account signed in on this browser, and there is no account here to read it for. The link is intact."
        points={[
          "Being signed out is not a broken or mistyped address: nothing in the URL is wrong.",
          "Signing in proves you control a wallet address; it approves no transaction and moves no funds.",
          "Whether this page belongs to your account is answered only after you sign in.",
        ]}
        action={<ConnectPanel />}
        disclosure={
          <>
            <p>
              The page holds nothing that can be read without a session, and signing in does not
              grant anything beyond what the account already has.
            </p>
            <SignInPolicy />
          </>
        }
      />
    </div>
  );
}

export function ModerationBody({
  items,
  nowMs,
  notice,
  error,
}: {
  items: ModerationQueueItem[];
  nowMs: number;
  notice?: string | null;
  error?: string | null;
}) {
  return (
    <div className="cjt cjmod">
      <header className="cjtk-head">
        <h1>The queue</h1>
        <p className="cj-lede">
          Every item here has been reported. A report is a claim, not a verdict: nothing on this page
          was acted on automatically, and every item stays public until a moderator hides it. Hiding
          never deletes the row and can be reversed, and the reason is shown to everyone who opens
          the item.
        </p>
      </header>

      {notice ? <p className="cjmod-flash">{notice}</p> : null}
      {error ? <p className="cjmod-flash cjmod-flash-error">{error}</p> : null}

      {items.length === 0 ? (
        <div className="cj-card cjt-void">
          <h3>No item has been reported.</h3>
          <p>
            When a reader reports a Take, a challenge or an account, it appears here with the count
            and the reasons. An empty queue means nobody has made a claim, not that the record is
            clean.
          </p>
        </div>
      ) : (
        <ul className="cjmod-list">
          {items.map((item) => (
            <li className="cj-card cjmod-item" key={`${item.targetType}:${item.targetId}`}>
              <div className="cjmod-head">
                <div className="cjmod-head-l">
                  <p className="cjmod-kind">
                    {item.targetType}
                    {item.hidden ? <span className="cjmod-flag">hidden</span> : null}
                  </p>
                  <h2>
                    {item.target ? (
                      item.target.href ? (
                        <Link href={item.target.href}>{item.target.title}</Link>
                      ) : (
                        item.target.title
                      )
                    ) : (
                      <span>{item.targetId} (no longer readable)</span>
                    )}
                  </h2>
                  <p className="cjmod-meta">
                    {item.target ? `by ${item.target.authorLabel}` : "author unknown"}
                    {item.target?.createdAt ? ` · published ${relativeTime(item.target.createdAt, nowMs)}` : ""}
                  </p>
                </div>
                <div className="cjmod-head-r">
                  <span className="cjmod-n">{item.reportCount}</span>
                  <span className="cjmod-n-label">
                    {item.reportCount === 1 ? "report" : "reports"} from {item.reporterCount}{" "}
                    {item.reporterCount === 1 ? "account" : "accounts"}
                  </span>
                </div>
              </div>

              {item.target?.excerpt ? <p className="cjmod-excerpt">{item.target.excerpt}</p> : null}

              <div className="cjmod-mix">
                {item.reasons.map((r) => (
                  <div className="cjmod-mix-row" key={r.reason}>
                    <span className="cjmod-mix-label">{r.label}</span>
                    <span className="cjmod-mix-bar" aria-hidden="true">
                      <i style={{ width: `${Math.round(r.share * 100)}%` }} />
                    </span>
                    <span className="cjmod-mix-n">
                      {r.count} of {item.reportCount}
                    </span>
                  </div>
                ))}
              </div>

              <div className="cjmod-history">
                <h3>History</h3>
                <ul>
                  {item.history.map((h, i) => (
                    <li key={i} className={`cjmod-h cjmod-h-${h.kind}`}>
                      <span className="cjmod-h-at">{relativeTime(h.at, nowMs)}</span>
                      <span className="cjmod-h-label">{h.label}</span>
                      <span className="cjmod-h-actor">{h.actor}</span>
                      {h.detail ? <span className="cjmod-h-detail">{h.detail}</span> : null}
                    </li>
                  ))}
                </ul>
              </div>

              {item.hidden ? (
                <div className="cjmod-act">
                  <p className="cjmod-hidden-note">
                    Hidden {relativeTime(item.hidden.at, nowMs)} by {item.hidden.moderatorLabel}.
                    Reason on the record: {item.hidden.reason}
                  </p>
                  <form action={releaseReportedItem}>
                    <input type="hidden" name="targetType" value={item.targetType} />
                    <input type="hidden" name="targetId" value={item.targetId} />
                    <label className="cjmod-field">
                      <span>Why it is being released</span>
                      <input
                        type="text"
                        name="reason"
                        maxLength={500}
                        placeholder="Optional note kept on the record"
                      />
                    </label>
                    <button type="submit" className="cjtk-ghost-2">
                      Release to the record
                    </button>
                  </form>
                </div>
              ) : (
                <div className="cjmod-act">
                  <form action={hideReportedItem}>
                    <input type="hidden" name="targetType" value={item.targetType} />
                    <input type="hidden" name="targetId" value={item.targetId} />
                    <label className="cjmod-field">
                      <span>Why it is being hidden (shown to everyone on the item)</span>
                      <input
                        type="text"
                        name="reason"
                        maxLength={500}
                        placeholder="Spam, abuse, or a manipulation attempt: say which"
                        required
                      />
                    </label>
                    <button type="submit" className="cjtk-ghost">
                      Hide from the public record
                    </button>
                  </form>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
