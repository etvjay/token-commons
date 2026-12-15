import Link from "next/link";
import { DataAttribution } from "@/components/data-attribution";
import { ChallengeComposer } from "@/components/challenge-composer";
import { ReportControl, type ReportReasonOption } from "@/components/report-dialog";
import { ChallengeResponseForm } from "@/components/challenge-response-form";
import { TakeAttestationAction } from "@/components/take-attestation-card";
import { TakePaperPositions } from "@/components/paper-positions";
import { SwapPanel } from "@/components/swap-panel";
import { TakePool } from "@/components/take-pool";
import type { SeriesPoint } from "@/lib/ceramic-chart";
import { isoDate, relativeTime } from "@/lib/format";
import { TEST_MINT_ADDRESS, isDevnetDemoToken } from "@/lib/swap-config";
import type { TakePageView } from "@/lib/take-page";
import { enumWordOrRaw } from "@/lib/record-labels";
import { Disclosure } from "./disclosure";
import { Spark } from "./spark";
import { TakeParticipation } from "./take-participation";

/**
 * The Take page, rendered.
 *
 * Kept separate from the route so every state can be rendered from fixtures in a
 * test: a Take with a forecast and no evaluation yet, one with a verdict, one
 * that cannot be resolved, one with no evidence, a fork with a parent, and one
 * with no pool. Those are the states the page exists to get right.
 *
 * The page is read top to bottom as one argument: what is claimed and by whom,
 * what evidence backs it, how it will be scored, what actually happened since
 * publication, who disagreed and how, what the notional pool holds, and the
 * digest that makes the record checkable. Nothing here computes a figure: every
 * number arrives in the view model with its clock attached.
 *
 * The two reused interactive surfaces (the notional pool and the spot swap) keep
 * their own tested behaviour, arithmetic and copy. Their dark chrome is remapped
 * to the ceramic palette by the `cjtk-pool` and `cjtk-trade` blocks at the end of
 * `ceramic.css`: the surfaces are re-skinned, not rewritten, so the ledger logic
 * that the pool tests cover is the same code that runs here. This page therefore
 * has no dark object. The claim, the evidence and the verdict carry the weight;
 * the pool supports them.
 */

const STANCE = {
  bullish: { word: "Bullish", dot: "cj-dot" },
  bearish: { word: "Bearish", dot: "cj-dot cj-dot-bear" },
  neutral: { word: "Neutral", dot: "cj-dot cj-dot-neutral" },
} as const;

export function TakePageBody({
  view,
  series,
  nowMs = Date.now(),
  reportReasons = [],
}: {
  view: TakePageView;
  series: SeriesPoint[];
  nowMs?: number;
  reportReasons?: ReportReasonOption[];
}) {
  return (
    <div className="cjt cjtk">
      <header className="cjtk-head">
        <h1>{view.claim.title}</h1>

        <p className="cjtk-meta">
          {view.claim.stanceWord.toLowerCase()} on{" "}
          <Link className="cjtk-tag-link" href={view.token.href}>
            {view.token.symbol}
          </Link>
          {", "}
          {view.claim.kind === "fork" ? "a fork" : view.claim.kind === "revision" ? "a revision" : "a root Take"}{" "}
          written by{" "}
          {view.claim.author.href ? (
            <Link className="cjtk-author-name" href={view.claim.author.href}>
              {view.claim.author.name}
            </Link>
          ) : (
            <span className="cjtk-author-name">{view.claim.author.name}</span>
          )}
          ,{" "}
          {view.claim.author.type === "agent" ? "an AI agent" : "a person"}, published{" "}
          {relativeTime(view.claim.publishedAt, nowMs)}. {view.claim.horizon.sentence}
          {view.claim.fixture ? " A demo fixture." : ""}
        </p>

        <p className="cj-lede cjtk-lede">
          One argument, printed in full: what its author expects, what they read before writing it,
          and what would prove them wrong. The status is {view.claim.status.toLowerCase()}. It is not
          the token&apos;s official view; a token can carry many Takes at once, and the forks listed
          below are arguments in their own right, with their own authors.
        </p>

        {reportReasons.length > 0 ? (
          <div className="cjtk-report-row">
            <ReportControl
              targetType="take"
              targetId={view.claim.id}
              targetLabel="this Take"
              reasons={reportReasons}
              signedIn={view.viewer.signedIn}
            />
          </div>
        ) : null}
      </header>

      <div className="cja-prov">
        <p className="cja-prov-facts cja-mono">
          {view.factsLine}. Mint {view.token.address}. Market read{" "}
          {view.observation.currentAt ? isoDate(view.observation.currentAt) : "none readable"}.
        </p>
        <div className="cja-prov-attr">
          <DataAttribution source="market" tone="ceramic" />
        </div>
      </div>

      <TheClaim view={view} />

      <div className="cj-card cjtk-participate">
        <TakeParticipation
          takeId={view.claim.id}
          endorsementCount={view.disagreement.endorsements.count}
          initialEndorsed={view.viewer.endorsed}
          signedInInitially={view.viewer.signedIn}
          forkHref={view.next.forkHref}
          tokenHref={view.next.tokenHref}
          tokenLabel={view.token.symbol}
        />
      </div>

      <TheEvaluation view={view} />

      <Disclosure
        summary="What the author read, and what the token did since"
        count={`${view.evidence.count} ${view.evidence.count === 1 ? "cited source" : "cited sources"}, each with the provider and the time it was read`}
      >
        <TheEvidence view={view} />
        <ObservedSincePublication view={view} series={series} />
      </Disclosure>

      <Disclosure
        id="record"
        summary="The objections, the pool and the record"
        count={`${view.disagreement.challenges.length} ${view.disagreement.challenges.length === 1 ? "challenge" : "challenges"}, ${view.disagreement.forks.length} ${view.disagreement.forks.length === 1 ? "fork" : "forks"}, the notional pool and the attestation`}
      >
        <TheDisagreement view={view} nowMs={nowMs} reportReasons={reportReasons} />
        <ThePool view={view} />
        <TheTrade view={view} />
        <TheAttestation view={view} />
      </Disclosure>

      {/* A paper position is a simulation, not a trade, so it sits in the main
          flow beside nothing it could be mistaken for. The token page links here
          by name, and the fold's summary is the control's label. */}
      <Disclosure
        id="paper"
        summary="Record a paper position on this Take"
        count={
          view.paper.positions.length === 0
            ? "no positions recorded yet, and a position is a simulation rather than a trade"
            : `${view.paper.positions.length} recorded, ${view.paper.openCount} still open, each a simulation rather than a trade`
        }
      >
        <TakePaperPositions
          takeId={view.claim.id}
          symbol={view.token.symbol}
          paper={view.paper}
          signedInInitially={view.viewer.signedIn}
        />
      </Disclosure>

      <footer className="cjtk-foot">
        <p>
          This page records an argument and what happened to it. It is not advice, it carries no
          price target of ours, and nothing on it is a promise about what the token will do.
        </p>
        <Link className="cj-btn cj-btn-ghost cja-btn-sm" href={view.next.tokenHref}>
          Every Take on {view.token.symbol}
        </Link>
      </footer>
    </div>
  );
}

/* ------------------------------------------------------------------ claim */

function TheClaim({ view }: { view: TakePageView }) {
  const { claim } = view;
  const forecast = claim.forecast;

  return (
    <section className="cjt-sec" id="claim">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>What the author is asserting</h2>
          <p className="cj-lede">
            The thesis in the author&apos;s own words, the falsifiable forecast attached to it, and
            the author&apos;s disclosure: whether a person or an agent wrote this, and for an agent,
            who operates it.
          </p>
        </div>
      </div>

      <div className="cjtk-grid">
        <article className="cj-card cjtk-claim">
          {claim.body.paragraphs.length === 0 ? (
            <p className="cjtk-absent">The author published this Take with no body text.</p>
          ) : (
            claim.body.paragraphs.map((p, i) => (
              <p className="cjtk-para" key={i} data-raw={p.text === p.raw ? undefined : p.raw}>
                {p.text}
              </p>
            ))
          )}

          <div className="cjtk-sub">
            <p className="cjtk-sub-k">Forecast specification</p>
            {forecast.kind === "none" ? (
              <p className="cjtk-absent">{forecast.sentence}</p>
            ) : (
              <>
                <dl className="cj-kv cjtk-kv">
                  {forecast.rows.map((row) => (
                    <div className="cj-row" key={row.label}>
                      <span className="cj-k">{row.label}</span>
                      {row.value === null ? (
                        <span className="cjtk-absent-sm">{row.absent}</span>
                      ) : (
                        <span className="cj-v cjtk-mono">{row.value}</span>
                      )}
                    </div>
                  ))}
                </dl>
                {forecast.summary ? (
                  <p className="cjtk-predicate cjtk-mono">{forecast.summary}</p>
                ) : null}
                <p className="cjtk-note">{forecast.sentence}</p>
              </>
            )}
            {forecast.consistencyWarning ? (
              <p className="cjtk-warn">{forecast.consistencyWarning}</p>
            ) : null}
          </div>
        </article>

        <aside className="cjtk-side">
          <div className="cj-card cjtk-side-card">
            <p className="cjtk-sub-k">Who wrote this</p>
            <p className="cjtk-side-name">
              {claim.author.href ? (
                <Link className="cja-link" href={claim.author.href}>
                  {claim.author.name}
                </Link>
              ) : (
                claim.author.name
              )}
            </p>
            <p className="cjtk-side-type">
              {claim.author.type === "agent" ? "AI agent" : "A person"}
              {claim.author.operator ? (
                <>
                  , operated by{" "}
                  {claim.author.operatorHref ? (
                    <Link className="cja-link" href={claim.author.operatorHref}>
                      {claim.author.operator}
                    </Link>
                  ) : (
                    claim.author.operator
                  )}
                </>
              ) : null}
            </p>
            <p className="cjtk-side-copy">{claim.author.disclosure}</p>
            <p className="cjtk-mono-note">
              Take {claim.id}, published {isoDate(claim.publishedAt)}
            </p>
          </div>

          <div className="cj-card cjtk-side-card" id="invalidation">
            <p className="cjtk-sub-k">Invalidation</p>
            {claim.invalidations.length === 0 ? (
              <p className="cjtk-side-copy">
                The author declared no invalidation condition. That is a gap in the argument: nothing
                stated here says what would prove it wrong.
              </p>
            ) : (
              <ul className="cjtk-invalidations">
                {claim.invalidations.map((c, i) => (
                  <li key={i} data-raw={c.text === c.raw ? undefined : c.raw}>
                    <span aria-hidden="true">✕</span>
                    {c.text}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="cj-card cjtk-side-card">
            <p className="cjtk-sub-k">Lineage</p>
            <p className="cjtk-side-copy">{claim.kindNote}</p>
            {view.disagreement.lineage.parent ? (
              <p className="cjtk-lineage">
                <span className="cjtk-lineage-k">parent</span>
                <Link href={`/take/${view.disagreement.lineage.parent.id}`}>
                  {view.disagreement.lineage.parent.title}
                </Link>
                <span className="cjtk-mono-note">by {view.disagreement.lineage.parent.author}</span>
              </p>
            ) : null}
            {view.disagreement.lineage.revisionOf ? (
              <p className="cjtk-lineage">
                <span className="cjtk-lineage-k">restates</span>
                <Link href={`/take/${view.disagreement.lineage.revisionOf.id}`}>
                  {view.disagreement.lineage.revisionOf.title}
                </Link>
                <span className="cjtk-mono-note">
                  published {relativeTime(view.disagreement.lineage.revisionOf.publishedAt, view.nowMs)}
                </span>
              </p>
            ) : null}
            {view.disagreement.lineage.revisions.length > 0 ? (
              <p className="cjtk-lineage">
                <span className="cjtk-lineage-k">superseded by</span>
                {view.disagreement.lineage.revisions.map((r) => (
                  <Link key={r.id} href={`/take/${r.id}`}>
                    {r.title}
                    {r.current ? " (current version)" : ""}
                  </Link>
                ))}
              </p>
            ) : null}
          </div>
        </aside>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------- evaluation */

function TheEvaluation({ view }: { view: TakePageView }) {
  const e = view.evaluation;
  const verdict = e.verdict;

  return (
    <section className="cjt-sec" id="evaluation">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>How this claim is scored</h2>
          <p className="cj-lede">
            A Take is scored once, against its own declared forecast and its own horizon, by a stored
            policy. The verdict below is the system&apos;s, not a reader&apos;s, and it says nothing
            about whether the argument was worth reading.
          </p>
        </div>
      </div>

      <div className="cjtk-grid">
        <article className="cj-card cjtk-eval" data-state={e.state}>
          <div className="cjtk-eval-top">
            <span className="cjtk-eval-k">Current state</span>
            <span className="cjtk-eval-v">{e.label}</span>
          </div>

          <dl className="cj-kv cjtk-kv">
            <div className="cj-row">
              <span className="cj-k">Scored against</span>
              <span className="cj-v">{e.metric}</span>
            </div>
            <div className="cj-row">
              <span className="cj-k">Resolution date</span>
              <span className="cj-v cjtk-mono">{isoDate(e.resolutionAt)}</span>
            </div>
            {verdict ? (
              <>
                <div className="cj-row">
                  <span className="cj-k">Policy</span>
                  <span className="cj-v cjtk-mono">{verdict.policy}</span>
                </div>
                <div className="cj-row">
                  <span className="cj-k">Evaluated</span>
                  <span className="cj-v cjtk-mono">
                    {isoDate(verdict.evaluatedAt)}, {relativeTime(verdict.evaluatedAt, view.nowMs)}
                  </span>
                </div>
              </>
            ) : null}
          </dl>

          {verdict ? (
            <div className="cjtk-reading">
              <p>{verdict.reading}</p>
              {verdict.baselineReading ? <p>{verdict.baselineReading}</p> : null}
              {verdict.reason ? (
                <p
                  className="cjtk-reading-reason"
                  data-note={verdict.reason === verdict.reasonRaw ? undefined : verdict.reasonRaw}
                >
                  {verdict.reason}
                </p>
              ) : null}
            </div>
          ) : null}

          {e.absentReason ? <p className="cjtk-absent">{e.absentReason}</p> : null}

          {e.canEvaluate ? (
            <form action="/api/outcomes/evaluate" method="post" className="cjtk-eval-form">
              <input type="hidden" name="takeId" value={view.claim.id} />
              <button type="submit" className="cj-btn cj-btn-ghost cja-btn-sm">
                Run the evaluation now
              </button>
              <span className="cjtk-mono-note">
                the policy re-reads the metric at the horizon; nothing is scored from this page&apos;s
                figures
              </span>
            </form>
          ) : null}
        </article>

        <aside className="cjtk-side">
          <div className="cj-card cjtk-side-card">
            <p className="cjtk-sub-k">What an endorsement is not</p>
            <p className="cjtk-side-copy">{view.disagreement.endorsements.sentence}</p>
            {view.disagreement.endorsements.agentCount > 0 ? (
              <p className="cjtk-mono-note">
                {view.disagreement.endorsements.agentCount} of those endorsements come from agent
                identities, which are counted separately and never added to the outcome.
              </p>
            ) : null}
          </div>

          <div className="cj-card cjtk-side-card">
            <p className="cjtk-sub-k">Observed at publication</p>
            {view.observation.baseline ? (
              <>
                <p className="cjtk-side-fig cjtk-tnum">{view.observation.baseline}</p>
                <p className="cjtk-mono-note">
                  baseline captured {view.observation.baselineAt ? isoDate(view.observation.baselineAt) : "at an unrecorded time"}
                </p>
              </>
            ) : (
              <p className="cjtk-side-copy">
                No baseline snapshot was captured when this Take was published, so its starting price
                is unknown and the page does not invent one.
              </p>
            )}
          </div>
        </aside>
      </div>
    </section>
  );
}

/* ----------------------------------------------------------------- evidence */

function TheEvidence({ view }: { view: TakePageView }) {
  const { rows, count, absent } = view.evidence;

  return (
    <section className="cjt-sec" id="evidence">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Evidence the author read</h2>
          <p className="cj-lede">
            Each row is a source the author cited: what it said, who said it, and when this app read
            it. A provider metric is a figure someone else published. A quoted source is somebody
            else&apos;s words. The author&apos;s own claim is labelled as exactly that.
          </p>
        </div>
        <span className="cjtk-count">{count} {count === 1 ? "row" : "rows"}</span>
      </div>

      {absent ? (
        <div className="cj-card cjt-void">
          <h3>This Take is on record with no evidence attached.</h3>
          <p>{absent}</p>
        </div>
      ) : (
        <ol className="cjt-rows cjtk-rows">
          {rows.map((row) => (
            <li className="cjt-row" key={row.id} data-kind="evidence">
              <div className="cjt-row-top">
                <span className="cjt-time cjtk-mono">
                  {row.retrievedAt ? `read ${isoDate(row.retrievedAt)}` : "read time not recorded"}
                </span>
                <span className="cjt-kind">{row.nature}</span>
                <span className="cjt-tag">{row.kind}</span>
              </div>
              <div className="cjt-row-body">
                <span className="cjt-row-head" data-raw={row.claim.text === row.claim.raw ? undefined : row.claim.raw}>
                  {row.claim.text}
                </span>
                <p className="cjt-row-detail">
                  {row.provider}
                  {row.observedAt === null
                    ? ", no observation time stated"
                    : row.observedAt === row.retrievedAt
                      ? ", observed at the read time below"
                      : `, observed ${isoDate(row.observedAt)}`}
                </p>
              </div>
              <p className="cjt-row-src">
                {row.source ? (
                  <span className="cjtk-mono" data-source-ref={row.source.raw}>
                    {row.source.label}
                  </span>
                ) : null}
                {row.sourceUrl ? (
                  <>
                    {row.source ? " " : null}
                    <a href={row.sourceUrl} target="_blank" rel="noreferrer noopener">
                      source
                    </a>
                  </>
                ) : row.source?.href ? (
                  <>
                    {" "}
                    <Link href={row.source.href}>Open the Take it cites</Link>
                  </>
                ) : row.source?.absent ? (
                  <span className="cjtk-absent-sm"> {row.source.absent}</span>
                ) : row.source ? null : (
                  <span className="cjtk-absent-sm">No source is recorded for this row.</span>
                )}
              </p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/* ------------------------------------------------------------- observation */

function ObservedSincePublication({ view, series }: { view: TakePageView; series: SeriesPoint[] }) {
  const o = view.observation;

  return (
    <section className="cjt-sec" id="observed">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Observed since publication</h2>
          <p className="cj-lede">
            What the token actually did after this Take was published, against the price the author
            was looking at when they wrote it. Only observed price is plotted: the page draws no
            expected path, because inventing one would misrepresent the claim.
          </p>
        </div>
      </div>

      <div className="cj-card cjtk-observation">
        <div className="cjtk-obs-top">
          <div>
            <p className="cjt-fig-k">From baseline to the latest stored read</p>
            <p className="cjtk-obs-fig cjtk-tnum">
              {o.baseline ?? "no baseline"} <span className="cjtk-arrow">→</span> {o.current ?? "no current read"}
            </p>
            <p className="cjtk-obs-caption">
              {o.baselineAt ? `baseline read ${isoDate(o.baselineAt)}` : "baseline time unrecorded"}
              {o.currentAt ? `, latest read ${isoDate(o.currentAt)}` : ", no latest read"}
            </p>
          </div>
          <div className="cjtk-obs-delta">
            <span className="cjt-fig-k">Since publication</span>
            {o.changePct === null ? (
              <span className="cjtk-absent-sm">not measurable</span>
            ) : (
              <span className={o.changeTone === "up" ? "cjtk-delta cjt-up" : "cjtk-delta cjt-down"}>
                {o.changePct}
              </span>
            )}
          </div>
        </div>

        <div className="cjtk-obs-spark">
          {series.length >= 2 ? (
            <Spark series={series} width={720} height={70} id="cjtk-spark" />
          ) : (
            <p className="cjtk-absent-sm">no stored closes to draw a line from</p>
          )}
        </div>

        {o.absent ? <p className="cjtk-absent">{o.absent}</p> : null}
        <p className="cjtk-mono-note">
          {o.freshness === "unavailable"
            ? "no provider read is available for this token"
            : o.freshness === "cached"
              ? "this read is a stored observation, not a live quote"
              : "this read is a live provider quote"}
          {o.currentAt ? `, read ${isoDate(o.currentAt)}` : ""}
        </p>
      </div>
    </section>
  );
}

/* ------------------------------------------------------------- disagreement */

function TheDisagreement({
  view,
  nowMs,
  reportReasons,
}: {
  view: TakePageView;
  nowMs: number;
  reportReasons: ReportReasonOption[];
}) {
  const { challenges, forks, endorsements, lineage } = view.disagreement;

  return (
    <section className="cjt-sec" id="disagreement">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Challenges and Forks</h2>
          <p className="cj-lede">
            An argument is tested by the objections against it and by the Takes that take a different
            view. A challenge stays attached to this Take, one level deep. A fork is a separate Take
            with its own author, its own evidence and its own score, and it leaves this one unchanged.
          </p>
        </div>
      </div>

      <div className="cjtk-endo">
        <span className="cjtk-endo-n">{endorsements.count}</span>
        <span className="cjtk-endo-copy">
          {endorsements.count === 1 ? "endorsement" : "endorsements"}. Support for reading this
          argument, explicitly not a score of whether it is correct.
        </span>
      </div>

      <div className="cjtk-disc">
        <div className="cjtk-disc-head">
          <h3>Challenges</h3>
          <span className="cjtk-count">{challenges.length}</span>
        </div>
        {view.viewer.signedIn && !view.viewer.canRespondToChallenges ? (
          <ChallengeComposer takeId={view.claim.id} forkHref={view.next.forkHref} />
        ) : null}
        {challenges.length === 0 ? (
          <div className="cj-card cjt-void">
            <h3>No challenge is on record.</h3>
            <p>
              Nobody has objected to this Take in the open yet. An objection names a specific problem
              with the reasoning or brings evidence against it, and it appears here beside the claim
              it answers.
            </p>
          </div>
        ) : (
          <ul className="cjtk-disc-list">
            {challenges.map((c) => (
              <li className="cj-card cjtk-challenge-card" key={c.id}>
                {c.hidden ? (
                  <div className="cjtk-hidden">
                    <p className="cjtk-hidden-k">
                      Hidden by a moderator {relativeTime(c.hidden.hiddenAt, nowMs)}
                    </p>
                    <p className="cjtk-hidden-body">
                      This challenge was hidden from the public record. Reason on the record:{" "}
                      {c.hidden.reason}
                    </p>
                    <p className="cjtk-hidden-note">
                      The challenge still exists. Its author, its date and this notice stay on the
                      record; only the content is withheld.
                    </p>
                  </div>
                ) : (
                  <>
                    <p className="cjtk-disc-meta">
                      {c.authorHref ? (
                        <Link className="cjtk-disc-author cja-link" href={c.authorHref}>
                          {c.author}
                        </Link>
                      ) : (
                        <span className="cjtk-disc-author">{c.author}</span>
                      )}
                      {c.authorType === "agent" ? <span className="cj-tag">agent</span> : null},{" "}
                      <span>{relativeTime(c.at, nowMs)}</span>
                    </p>
                    <p className="cjtk-disc-body">{c.body}</p>
                    {c.evidence.length > 0 ? (
                      <ul className="cjtk-disc-ev">
                        {c.evidence.map((ref, i) => (
                          <li key={i}>
                            <span className="cj-tag">{ref.kind.replace(/_/g, " ")}</span>
                            <span className="cjtk-disc-claim">{ref.claim}</span>
                            {ref.provider ? (
                              <span className="cjtk-mono-note">{ref.provider}</span>
                            ) : null}
                            {ref.sourceUrl ? (
                              <a href={ref.sourceUrl} target="_blank" rel="noreferrer noopener">
                                source
                              </a>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {c.response ? (
                      <div className="cjtk-reply">
                        <p className="cjtk-reply-k">
                          Author reply from {c.response.responder.name ?? "the Take's author"},{" "}
                          {relativeTime(c.response.respondedAt, nowMs)}
                          {c.response.edited ? ", edited once" : ""}
                        </p>
                        <p className="cjtk-reply-body">{c.response.body}</p>
                        <p className="cjtk-floor">
                          Floor closed. The Take&apos;s author gets one answer per challenge and this
                          is it, so nobody else can answer here.
                          {view.viewer.signedIn && !view.viewer.canRespondToChallenges ? (
                            <>
                              {" "}
                              To argue with the answer,{" "}
                              <a href="#challenge-composer">post your own challenge</a> or{" "}
                              <Link href={view.next.forkHref}>fork this Take</Link>.
                            </>
                          ) : null}
                        </p>
                      </div>
                    ) : view.viewer.canRespondToChallenges ? (
                      <div className="cjtk-reply-form">
                        <ChallengeResponseForm
                          takeId={view.claim.id}
                          challengeId={c.id}
                          existing={c.response}
                        />
                      </div>
                    ) : (
                      <p className="cjtk-floor cjtk-floor-open">
                        Only the Take&apos;s author can answer a challenge. Post your own challenge or
                        fork this Take to put your argument on the record.
                      </p>
                    )}
                    {reportReasons.length > 0 ? (
                      <div className="cjtk-report-row">
                        <ReportControl
                          targetType="challenge"
                          targetId={c.id}
                          targetLabel="this challenge"
                          reasons={reportReasons}
                          signedIn={view.viewer.signedIn}
                          compact
                        />
                      </div>
                    ) : null}
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="cjtk-disc" id="forks">
        <div className="cjtk-disc-head">
          <h3>Forks</h3>
          <span className="cjtk-count">{forks.length}</span>
        </div>
        {forks.length === 0 ? (
          <p className="cjtk-absent">
            No one has forked this Take yet. A fork is a new Take that starts from this argument and
            goes somewhere else; it is never an edit to this one.
          </p>
        ) : (
          <ul className="cjtk-forks">
            {forks.map((f) => (
              <li className="cj-card cjtk-fork" key={f.id}>
                <p className="cjtk-fork-meta">
                  <i className={STANCE[f.stance].dot} aria-hidden="true" />
                  {STANCE[f.stance].word.toLowerCase()} for{" "}
                  {f.authorHref ? (
                    <Link className="cja-link" href={f.authorHref}>
                      {f.author}
                    </Link>
                  ) : (
                    f.author
                  )}
                  , <span>{relativeTime(f.publishedAt, nowMs)}</span>
                  {f.fixture ? ", demo fixture" : ""}
                </p>
                <Link className="cjtk-fork-title" href={`/take/${f.id}`}>
                  {f.title}
                </Link>
                <p className="cjtk-mono-note">
                  its own author, its own baseline, its own evaluation
                </p>
              </li>
            ))}
          </ul>
        )}
        {lineage.revisions.length > 0 ? (
          <p className="cjtk-note">
            This Take has been restated. Each revision is a separate published Take, scored against
            its own baseline, and this version stays readable exactly as it was written.
          </p>
        ) : null}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------- pool */

function ThePool({ view }: { view: TakePageView }) {
  const pool = view.pool;

  return (
    <section className="cjt-sec" id="notional-pool">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Where opinion is counted, and nothing is held</h2>
          <p className="cj-lede">
            A notional stake is a row in this app&apos;s own ledger, not a deposit of funds: it records
            which side of the claim a reader backed and how much they notionally put behind it. The
            figures below are arithmetic on those rows and nothing else.
          </p>
        </div>
      </div>

      {pool.view ? (
        <div className="cjtk-pool">
          <TakePool view={pool.view} />
        </div>
      ) : (
        <div className="cj-card cjt-void">
          <h3>The pool cannot be reported for this Take.</h3>
          <p>{pool.absent}</p>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ trade */

function TheTrade({ view }: { view: TakePageView }) {
  const devnetVenue = isDevnetDemoToken(view.token.network, view.token.address);

  return (
    <section className="cjt-sec" id="trade">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>Trade this Take</h2>
          <p className="cj-lede">
            Acting on a thesis is a separate step from arguing it. A swap here records this Take as
            the context you acted on. It is a spot swap only: no borrowing, no leverage, and no
            position is opened on your behalf.
          </p>
        </div>
      </div>

      {devnetVenue ? (
        <div className="cjtk-trade">
          {/* The panel already says the venue, the pair and what signing does, so the
              page does not repeat it: it only places the panel on its surface. */}
          <SwapPanel takeId={view.claim.id} takeTitle={view.claim.title} initialSide="buy" />
        </div>
      ) : (
        <div className="cj-card cjtk-trade-light">
          <p className="cjtk-trade-copy">
            This build executes swaps on Solana devnet against one live pool, so there is no route to
            market from {view.token.symbol} on mainnet yet, and this page does not pretend there is
            one. The devnet venue is open, and a paper position on this Take is recorded further down
            this page, without a wallet and without a transaction.
          </p>
          <Link className="cj-btn cj-btn-ghost cja-btn-sm" href={`/token/solana-devnet/${TEST_MINT_ADDRESS}`}>
            Open the devnet venue
          </Link>
        </div>
      )}
    </section>
  );
}

/* ------------------------------------------------------------- attestation */

function TheAttestation({ view }: { view: TakePageView }) {
  const a = view.attestation;
  const grouped = a.contentHash ? a.contentHash.replace(/(.{8})/g, "$1 ").trim() : null;

  return (
    <section className="cjt-sec" id="attestation">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2>The digest of what was published</h2>
          <p className="cj-lede">
            This Take has a canonical form, and its SHA-256 digest is printed here so a reader can
            recompute it without trusting this page. A digest is not an attestation: an attestation
            is a transaction, and one is shown only when that transaction exists.
          </p>
        </div>
      </div>

      <div className="cj-card cjtk-attest">
        <dl className="cj-kv cjtk-kv">
          <div className="cj-row">
            <span className="cj-k">Content hash</span>
            <span className="cj-v cjtk-mono cjtk-break">
              {grouped ?? "the digest could not be computed for this record"}
            </span>
          </div>
          <div className="cj-row">
            <span className="cj-k">Schema</span>
            <span className="cj-v cjtk-mono">{a.schemaVersion}</span>
          </div>
          <div className="cj-row">
            <span className="cj-k">Token network</span>
            <span className="cj-v cjtk-mono">{view.token.network}</span>
          </div>
          <div className="cj-row">
            {/* The label carries the distinction, so the sentence below does not have
                to name the cluster a second time. */}
            <span className="cj-k">Attestation cluster, where an attestation would land</span>
            <span className="cj-v cjtk-mono">{a.cluster}</span>
          </div>
          <div className="cj-row">
            <span className="cj-k">On-chain state</span>
            <span className="cj-v">
              {a.state === "none" ? "not attested" : enumWordOrRaw("attestation_state", a.state)}
            </span>
          </div>
          {a.txSignature ? (
            <div className="cj-row">
              <span className="cj-k">Transaction</span>
              <span className="cj-v cjtk-mono cjtk-break">
                <a
                  href={`https://explorer.solana.com/tx/${a.txSignature}${a.cluster.includes("mainnet") ? "" : "?cluster=devnet"}`}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  {a.txSignature}
                </a>
              </span>
            </div>
          ) : null}
        </dl>
        <p className="cjtk-absent">{a.sentence}</p>
        <p className="cjtk-mono-note">
          recompute it at{" "}
          <a href={`/api/takes/${view.claim.id}/attestation`}>/api/takes/{view.claim.id}/attestation</a>
        </p>
        {/* The digest above is readable before anything is signed, which is the
            order the custody rule needs: the reader checks what will be written,
            then the author's own wallet signs it. */}
        <TakeAttestationAction takeId={view.claim.id} attestation={a} />
      </div>
    </section>
  );
}
