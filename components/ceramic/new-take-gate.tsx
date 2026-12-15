import Link from "next/link";
import { ConnectPanel, SignInPolicy } from "./connect-control";
import { Gate } from "./gate";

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
 * thing they came to do; the URL keeps it, and this gate says so in its first
 * sentence rather than in a card of its own.
 *
 * What a Take is takes three lines here and the rest of its answer moves into the
 * disclosure: a reader deciding whether to sign in needs to know a Take is a claim
 * with a date and a falsifier, not the shape of every field.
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
  const kept = revisingTitle
    ? `The revision of "${revisingTitle}" stays attached to this page through the sign-in, and the composer opens with that version's words.`
    : parentTitle
      ? `The fork of "${parentTitle}" stays attached to this page through the sign-in, and the composer opens on its token.`
      : null;

  return (
    <Gate
      heading="Publishing a Take needs a signature."
      purpose={
        kept ??
        `Signing in attributes the Take to an address${preselectedSymbol ? ` on ${preselectedSymbol}` : ""}, and nothing is published or moved by signing in.`
      }
      points={[
        "One token, named by network and mint rather than by ticker.",
        "A stance, a horizon, and one condition that would prove it wrong.",
        "No numeric forecast means the Take is scored not evaluable, never guessed.",
        "A market snapshot taken at publication is the baseline, and a failed read refuses the Take.",
      ]}
      action={<ConnectPanel />}
      disclosure={
        <>
          {kept ? (
            <p>
              Signing in publishes nothing and moves nothing: it attributes the Take to an address, and the
              form then opens with the fork or the version you came in with.
            </p>
          ) : null}
          <p>
            A Take is a claim, not a post. It names the token by network and mint so the claim cannot land
            on a different asset with the same ticker.
          </p>
          <p>
            The horizon is a date, and the software will score the forecast you declared against the metric
            you named on that date. A Take with no numeric forecast is recorded as not evaluable rather
            than scored against something you did not say.
          </p>
          <p>
            The market read at publication is stored as the baseline. If that read fails, the route refuses
            the Take instead of publishing one with no starting point.
          </p>
          <p>
            Your address is on every Take, challenge and endorsement you publish, and a Take is never
            edited afterwards. The{" "}
            <Link className="cja-link" href="/wallet">
              wallet page
            </Link>{" "}
            lists the whole disclosure: what becomes public, what stays yours, and how to end the session.
          </p>
          <SignInPolicy />
        </>
      }
    />
  );
}
