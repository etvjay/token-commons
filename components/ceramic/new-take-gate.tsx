import Link from "next/link";
import { ConnectPanel } from "./connect-control";

/**
 * What a visitor meets at `/new` before they have signed in.
 *
 * Not a disabled form and not a button that answers with a 401. It says what a
 * signature is for here, what it costs (nothing), what it does not do (approve a
 * transaction, publish a balance), and what happens after it: the form appears on
 * this same URL with whatever fork or revision they clicked still selected.
 *
 * The fork and revision links are the reason this matters. Somebody who clicks
 * "Fork into a new Take" on a Take page and lands on a sign-in wall has lost the
 * thing they came to do; the URL keeps it, and this page names it so they know it
 * survived.
 */
export function NewTakeGate({
  preselectedSymbol,
  parentTitle,
  revisingTitle,
}: {
  preselectedSymbol: string | null;
  parentTitle: string | null;
  revisingTitle: string | null;
}) {
  return (
    <>
      <section className="cj-card cjw-connect">
        <ConnectPanel
          heading="Publishing a Take needs a wallet signature"
          lede={
            preselectedSymbol
              ? `You are writing about ${preselectedSymbol}. Signing in proves you control a Solana wallet so the Take can be attributed to an address. Nothing is published by signing in, and nothing leaves your wallet.`
              : "Signing in proves you control a Solana wallet so the Take can be attributed to an address. Nothing is published by signing in, and nothing leaves your wallet."
          }
        />
      </section>

      {parentTitle || revisingTitle ? (
        <div className="cj-card cjn-intent">
          <p className="cj-eyebrow">Kept for you</p>
          <p className="cjw-note">
            {revisingTitle
              ? `The revision of "${revisingTitle}" stays attached to this page through the sign-in. The composer opens with that version's words.`
              : `The fork of "${parentTitle}" stays attached to this page through the sign-in. The composer opens on its token and records the parent.`}
          </p>
        </div>
      ) : null}

      <section className="cjn-gate-grid">
        <div className="cj-card cjn-gate">
          <p className="cj-eyebrow">What you are about to write</p>
          <h2 className="cjw-h2">A Take is a claim, not a post</h2>
          <ul className="cjc-list">
            <li>One token, named by network and mint rather than by ticker.</li>
            <li>A stance, a horizon in days, and at least one condition that would prove it wrong.</li>
            <li>
              An optional numeric forecast. With one, the Take is scored when the horizon ends; without
              one it is recorded as not evaluable rather than guessed at.
            </li>
            <li>
              A market snapshot is captured at publication as the baseline. If the market read fails, the
              Take is refused rather than published without one.
            </li>
          </ul>
        </div>

        <div className="cj-card cjn-gate">
          <p className="cj-eyebrow">Before you start</p>
          <h2 className="cjw-h2">Read what publishing discloses</h2>
          <p className="cjw-note">
            An author&apos;s address is on every Take, challenge and endorsement they publish, and a Take is
            never edited afterwards. The wallet page lists the whole disclosure: what becomes public, what
            stays yours, and how to end the session.
          </p>
          <p className="cjn-gate-actions">
            <Link className="cj-btn cj-btn-ghost cja-btn-sm" href="/wallet">
              Open the wallet page
            </Link>
            <Link className="cj-btn cj-btn-ghost cja-btn-sm" href="/tokens">
              Read the feed first
            </Link>
          </p>
        </div>
      </section>
    </>
  );
}
