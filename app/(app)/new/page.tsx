import Link from "next/link";
import { AppShell } from "@/components/ceramic/app-shell";
import { NewTakeGate } from "@/components/ceramic/new-take-gate";
import { TakeComposer } from "@/components/take-composer";
import { getTake, listEvidence, listTokens } from "@/lib/repo";
import { getSessionIdentity } from "@/lib/session";
import { revisionPrefill } from "@/lib/revisions";
import { parseForecast, parseInvalidations } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * `/new`, page four's composer.
 *
 * Publishing a Take is the point of the product, so this route has to be a door
 * rather than a form that fails on submit. A visitor with no signature gets the
 * page explaining what signing in actually requires, in the same shell, with the
 * connect action beside it; the URL keeps its `token`, `parent` and `revise`
 * parameters through the sign-in, so the fork or revision they clicked still
 * opens once the session exists.
 *
 * The form itself is the composer this build already has, with its validation and
 * its compiled-predicate behaviour untouched. What changed is where it sits: on
 * the ceramic surface, inside the shell, and never drawn for someone who cannot
 * publish from it.
 */
export default async function NewTakePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; parent?: string; revise?: string }>;
}) {
  const params = await searchParams;
  const [tokens, session] = await Promise.all([
    listTokens(),
    getSessionIdentity(),
  ]);
  const accountId = session?.accountId ?? null;

  // A fork link always names its parent; resolve it so the composer opens on the
  // parent's token even when the URL arrives without ?token=.
  const parent = params.parent ? await getTake(params.parent) : undefined;
  const parentTakeId = parent?.id ?? null;

  // A revision link names the version being restated. The composer opens with
  // that version's own words, and the API still enforces that only its author
  // can publish the revision.
  const revising = params.revise ? await getTake(params.revise) : undefined;
  const revision = revising
    ? revisionPrefill({
        take: {
          id: revising.id,
          title: revising.title,
          body: revising.body,
          stance: revising.stance,
          horizon_at: revising.horizon_at,
        },
        invalidationConditions: parseInvalidations(revising.invalidation_conditions_json),
        forecast: parseForecast(revising.forecast_spec_json),
        evidence: (await listEvidence(revising.id)).map((e) => e.claim),
      })
    : null;

  const requestedToken = params.token ?? parent?.token_id ?? revising?.token_id ?? null;
  const preselected =
    requestedToken && tokens.some((t) => t.id === requestedToken) ? requestedToken : null;
  const preselectedSymbol = tokens.find((t) => t.id === preselected)?.symbol ?? null;

  const heading = revision ? "Publish a revision" : parentTakeId ? "Fork into a new Take" : "Write a Take";
  const intent = revision
    ? `Forking is a new record: this one restates the version below and gets its own baseline, horizon and evaluation. The version you are revising stays published exactly as it was.`
    : "A Take is permanent once published. State a stance, a horizon, and the conditions that would prove you wrong. It is scored against its own declared forecast when the horizon ends and is never edited afterwards.";

  return (
    <AppShell current="/new">
      <div className="cjn-page">
        <header className="cja-title">
          <p className="cj-eyebrow">
            {revision ? "A revision" : parentTakeId ? "A fork" : "A new argument"}
            {preselectedSymbol ? ` · ${preselectedSymbol}` : ""}
          </p>
          <h1>{heading}</h1>
          <p className="cj-lede">{intent}</p>
          {revision ? (
            <Link className="cjw-link" href={`/take/${revision.takeId}`}>
              Back to the version you are revising
            </Link>
          ) : null}
        </header>

        {tokens.length === 0 ? (
          <div className="cj-card cja-void">
            <p className="cj-eyebrow">Nothing stored</p>
            <h2>No token is registered, so there is nothing to write about yet.</h2>
            <p>
              A Take is attached to a token by network and mint. The token read returned no rows, so this
              form could not publish a Take even with a signature. This is an empty read, not a refusal.
            </p>
          </div>
        ) : accountId ? (
          <div className="cj-card cjn cjn-surface">
            <TakeComposer
              tokens={tokens.map((t) => ({ id: t.id, symbol: t.symbol, name: t.name }))}
              preselectedTokenId={preselected}
              parentTakeId={parentTakeId}
              revision={revision}
              signedInInitially={Boolean(accountId)}
              addressInitially={session?.walletAddress ?? null}
            />
          </div>
        ) : (
          <NewTakeGate
            preselectedSymbol={preselectedSymbol}
            parentTitle={parent?.title ?? null}
            revisingTitle={revising?.title ?? null}
          />
        )}
      </div>
    </AppShell>
  );
}
