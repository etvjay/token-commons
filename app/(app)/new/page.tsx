import Link from "next/link";
import { getTake, listEvidence, listTokens } from "@/lib/repo";
import { TakeComposer } from "@/components/take-composer";
import { revisionPrefill } from "@/lib/revisions";
import { parseForecast, parseInvalidations } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function NewTakePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; parent?: string; revise?: string }>;
}) {
  const params = await searchParams;
  const tokens = (await listTokens()).map((t) => ({ id: t.id, symbol: t.symbol, name: t.name }));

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

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1.5">
        <Link href="/tokens" className="text-[12px] text-ink-500 hover:text-ink-300">
          ← feed
        </Link>
        <h1 className="mt-1 text-[24px] font-semibold tracking-tight text-ink-50">
          {revision ? "Publish a revision" : parentTakeId ? "Fork into a new Take" : "Write a Take"}
        </h1>
        <p className="max-w-2xl text-[13px] leading-relaxed text-ink-400">
          {revision
            ? "This publishes a new Take that restates the version below. The version you are revising stays published exactly as it was, marked superseded — nothing is edited in place, and this revision gets its own baseline snapshot, horizon and evaluation."
            : "A Take is permanent once published. State a stance, a horizon, and the conditions that would prove you wrong. It will be scored against its own declared forecast when the horizon ends — and never edited after publication."}
        </p>
        {revision ? (
          <Link
            href={`/take/${revision.takeId}`}
            className="w-fit text-[12px] text-violet-400 hover:text-violet-300"
          >
            ← back to the version you are revising
          </Link>
        ) : null}
      </div>

      {tokens.length === 0 ? (
        <div className="card px-6 py-12 text-center text-[13px] text-ink-400">
          No tokens are registered. Run <span className="tnum text-ink-200">npm run seed</span> first.
        </div>
      ) : (
        <TakeComposer
          tokens={tokens}
          preselectedTokenId={preselected}
          parentTakeId={parentTakeId}
          revision={revision}
        />
      )}
    </div>
  );
}
