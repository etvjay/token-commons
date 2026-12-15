import Link from "next/link";
import { AppShell } from "@/components/ceramic/app-shell";
import { NewTakeGate } from "@/components/ceramic/new-take-gate";
import { TakeComposer } from "@/components/take-composer";
import { getTake, latestPrices, listEvidence, listTokens } from "@/lib/repo";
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
 * The form itself asks three questions and compiles the rest. It is handed the
 * stored level for each token, because the composer has to be able to compile a
 * target without calling a market provider: a page render must not spend a rate
 * limit, and the level the claim is compiled against has to be one the reader can
 * go and check.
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
  const prices = await latestPrices(tokens);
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

  const heading = revision ? "Publish a revision" : parentTakeId ? "Fork into a new Take" : "Say what you think, and when.";
  // The page explains the consequence, not the vocabulary. The three questions
  // below it are the explanation of what a Take is, and a sentence that opens
  // with "stance" or "horizon" would be asking the reader to learn our words
  // before they have said anything.
  const intent = revision
    ? "This restates the version below in your own words and gets its own date and its own verdict. The version you are revising stays exactly as it was published."
    : parentTakeId
      ? "This answers the claim below, and it is a claim of its own: its own date, its own verdict, and its own record."
      : "Three answers: what happens, by when, and what would prove you wrong. When the date arrives the market settles it and the verdict stays on your record. Nothing here is edited afterwards.";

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
              tokens={tokens.map((t) => {
                const price = prices.get(t.id);
                return {
                  id: t.id,
                  symbol: t.symbol,
                  name: t.name,
                  priceUsd: price?.priceUsd ?? null,
                  priceProvider: price?.provider ?? null,
                  priceAt: price?.retrievedAt ?? null,
                };
              })}
              preselectedTokenId={preselected}
              parentTakeId={parentTakeId}
              parentTitle={parent?.title ?? null}
              revision={revision}
              signedInInitially={Boolean(accountId)}
              addressInitially={session?.walletAddress ?? null}
              nowMs={Date.now()}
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
