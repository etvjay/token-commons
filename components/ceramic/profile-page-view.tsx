import Link from "next/link";
import { ReportControl, type ReportReasonOption } from "@/components/report-dialog";
import { NOTIONAL_LABEL } from "@/lib/pool-view";
import {
  endorsementSentence,
  type AgentRecordView,
  type ProfileTakeView,
  type ProfileView,
  type SharedHandleEntry,
} from "@/lib/profile";
import { isoDate } from "@/lib/format";
import { Disclosure } from "./disclosure";
import { ProfileHandleEditor } from "./profile-handle-editor";

/**
 * `/u/[handle]`, a person's record.
 *
 * The page has one job and one risk. The job is to show what an address
 * published and what happened when each declared horizon ended, so a reader can
 * check the claims rather than trust a summary. The risk is that the summary is
 * read as a score, so every figure here is a count beside its denominator, and
 * the copy says in three separate places that this is not an accuracy measure.
 *
 * It is deliberately the same object in both views: an owner sees their own page
 * plus two controls, never a different page. A profile that changed shape for its
 * subject would make the public view unverifiable by the person it describes.
 *
 * The first screen is the record and the Takes. The agents, the objections, the
 * endorsements and the positions are one disclosure below it: they are the same
 * record read from other angles, and printed open they buried the Takes a reader
 * came to check.
 */

export function ProfilePageBody({
  view,
  reportReasons = [],
}: {
  view: ProfileView;
  reportReasons?: ReportReasonOption[];
}) {
  const nothingPublished = view.counts.published === 0 && view.agentTakeCount === 0;
  // A record with nothing in it, no endorsements and activity publishing off has
  // nothing behind this disclosure: the cards it would hold say "0 endorsements"
  // and "Not published", which the empty card above already says once.
  const hasSecondary =
    view.agents.length > 0 ||
    view.challenges.length > 0 ||
    view.endorsementCount > 0 ||
    !nothingPublished ||
    view.publishActivity;
  const secondary = [
    view.agentTakeCount > 0
      ? `${view.agentTakeCount} ${view.agentTakeCount === 1 ? "Take" : "Takes"} written by an agent`
      : null,
    view.challenges.length > 0
      ? `${view.challenges.length} ${view.challenges.length === 1 ? "challenge" : "challenges"} on other people's Takes`
      : null,
    `${view.endorsementCount} ${view.endorsementCount === 1 ? "endorsement" : "endorsements"}`,
    view.publishActivity ? "the notional positions this account published" : null,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <div className="cjp">
      <header className="cja-title">
        <h1>{view.handle ?? "An account with no handle"}</h1>
        <p className="cj-lede">
          Everything this address published, with every verdict printed next to the condition it was
          scored against. Nothing here is a rating: there is no percentage, no rank and no prediction
          score, because a handful of claims over different metrics cannot support one.
        </p>
      </header>

      <div className="cja-prov">
        <p className="cja-prov-facts cja-mono">
          {view.addressShort ? (
            <span title={view.address ?? undefined}>{view.addressShort}</span>
          ) : (
            "No verified address is stored"
          )}
          {view.firstPublishedAt
            ? `. First published ${isoDate(view.firstPublishedAt)}.`
            : ". Nothing published yet."}{" "}
          {view.counts.published} {view.counts.published === 1 ? "Take" : "Takes"},{" "}
          {view.counts.resolved} resolved. Counted {isoDate(view.countedAt)}.
        </p>
        {view.isOwner ? <span className="cja-attr">this is your page</span> : null}
        {!view.isOwner && reportReasons.length > 0 ? (
          <div className="cjtk-report-row">
            <ReportControl
              targetType="account"
              targetId={view.accountId}
              targetLabel="this account"
              reasons={reportReasons}
              signedIn
              compact
            />
          </div>
        ) : null}
      </div>

      {view.accountSuspended ? (
        <section className="cj-card cjp-note-card" role="note">
          <p className="cjp-note-h">
            This account is suspended, so it cannot publish or operate agents. What it already
            published is still here, unchanged.
          </p>
        </section>
      ) : null}

      <div className="cja-lead">
        <RecordObject view={view} />
        <Ledger view={view} />
      </div>

      {nothingPublished ? <EmptyRecord view={view} /> : null}

      {view.own.length > 0 ? <TakeList view={view} takes={view.own} /> : null}

      {hasSecondary ? (
        <Disclosure summary="The agents, the objections and the positions" count={secondary}>
          {/* The page's own column rhythm, reused inside the disclosure: its cards
              are direct children of this div, not of `.cjp`. */}
          <div className="cjp">
            {view.agents.length > 0 ? <AgentSection view={view} /> : null}
            {view.challenges.length > 0 ? <ChallengeList view={view} /> : null}
            <Endorsements view={view} />
            {view.publishActivity ? <Positions view={view} /> : <WithheldActivity view={view} />}
          </div>
        </Disclosure>
      ) : null}

      {view.isOwner ? <OwnerControls view={view} /> : null}
    </div>
  );
}

/* ------------------------------------------------------------ the numbers */

function RecordObject({ view }: { view: ProfileView }) {
  const { counts } = view;
  return (
    <div className="cj-dark cja-record">
      <p className="cja-record-k">Takes published</p>
      <p className="cja-record-v cja-tnum">{counts.published}</p>
      <p className="cja-record-sub">
        {counts.resolved} resolved, {counts.met} met the declared condition,{" "}
        {counts.open + counts.awaiting} not resolved yet.
      </p>
      <p className="cja-record-foot">
        Counts and denominators, not a score. No accuracy percentage, rating or rank is computed here,
        because this build cannot substantiate one.
      </p>
    </div>
  );
}

function Ledger({ view }: { view: ProfileView }) {
  const { counts } = view;
  const unscored = counts.inconclusive + counts.notEvaluable + counts.resolvedUnscored;
  return (
    <section className="cj-card cjp-ledger" aria-labelledby="cjp-ledger-h">
      <h2 id="cjp-ledger-h" className="cjp-h2">
        {counts.published === 0
          ? "Nothing to count yet."
          : `${counts.published} published, ${counts.resolved} resolved.`}
      </h2>
      <dl className="cjp-ledger-list">
        {view.ledger.map((row) => (
          <div key={row.key} className="cjp-ledger-row">
            <dt>{row.label}</dt>
            <dd className="cja-tnum">{row.n}</dd>
          </div>
        ))}
      </dl>
      {counts.published > 0 ? (
        <p className="cjp-note">
          Each published Take sits in exactly one line above, so the lines add back to {counts.published}.
          {unscored > 0
            ? ` The ${unscored} ${unscored === 1 ? "Take that could not be scored is" : "Takes that could not be scored are"} ${[
                counts.inconclusive > 0 ? `${counts.inconclusive} inconclusive` : null,
                counts.notEvaluable > 0 ? `${counts.notEvaluable} not evaluable` : null,
                counts.resolvedUnscored > 0
                  ? `${counts.resolvedUnscored} marked resolved with no verdict row`
                  : null,
              ]
                .filter(Boolean)
                .join(", ")}, and the reason for each is printed beside the Take itself.`
            : " A Take with a stored verdict is counted by that verdict even if it was later withdrawn, because withdrawing does not unscore a claim."}
        </p>
      ) : null}
    </section>
  );
}

function EmptyRecord({ view }: { view: ProfileView }) {
  return (
    <section className="cj-card cjp-empty" aria-labelledby="cjp-empty-h">
      <h2 id="cjp-empty-h" className="cjp-h2">
        This address has not published a Take yet.
      </h2>
      <p className="cjp-note">
        That is the whole record, stated rather than dressed up: no Takes, no verdicts, no
        endorsements. An empty record is a beginning, not a bad score.
      </p>
      <p className="cjp-empty-actions">
        <Link className="cjp-action" href="/new">
          Write the first Take
        </Link>
      </p>
      {view.joinedAt ? (
        <p className="cjp-note">
          The account row is dated {isoDate(view.joinedAt)}; a publication date only exists once
          something is published.
        </p>
      ) : null}
    </section>
  );
}

/* --------------------------------------------------------------- the Takes */

function chipClass(tone: ProfileTakeView["outcome"]["tone"]): string {
  return `cjp-chip cjp-chip-${tone}`;
}

/**
 * One Take, with the reading that settled it.
 *
 * Exported because the agent page prints the same record: an agent's Take was
 * scored by the same evaluation, so it has to be read by the same shape rather
 * than by a second rendering that could word a verdict differently.
 *
 * The caption is one span, not a run of flex items: the stance, the horizon and
 * the publication date read as one sentence, and a fork or an author is a clause
 * of it rather than a fourth chip.
 */
export function TakeRow({ take }: { take: ProfileTakeView }) {
  const outcome = take.outcome;
  const scored = outcome.observed !== null;

  // A hidden Take stays on the profile. Its title, body and verdict are not
  // printed; the record says what happened to it and why, and links nowhere
  // that would show the content back.
  if (take.hidden) {
    return (
      <li className="cjp-take cjp-take-hidden">
        <div className="cjp-take-top">
          <span className="cjp-sym">{take.symbol}</span>
          <span className="cjp-take-title">A Take hidden by a moderator</span>
          <span className="cjp-chip cjp-chip-absent">hidden</span>
        </div>
        <p className="cjp-take-meta cja-mono">
          <span>
            {`Published ${take.publishedLabel}. Hidden on the record: ${take.hidden.reason}.`}
          </span>
        </p>
        <p className="cjp-take-foot cja-mono">
          <span>
            The row is kept. Nothing was deleted, the decision can be reversed, and the Take still
            counts on this profile.
          </span>
        </p>
      </li>
    );
  }

  return (
    <li className="cjp-take">
      <div className="cjp-take-top">
        <span className="cjp-sym">{take.symbol}</span>
        <Link className="cjp-take-title" href={take.href}>
          {take.title}
        </Link>
        <span className={chipClass(outcome.tone)}>{outcome.word}</span>
      </div>
      <p className="cjp-take-meta cja-mono">
        <span>
          {`${take.stance}, horizon ${take.horizonLabel}, published ${take.publishedLabel}.`}
          {take.forkOf ? (
            <>
              {" "}
              Fork of{" "}
              <Link className="cjp-link" href={`/take/${take.forkOf.id}`}>
                {take.forkOf.title}
              </Link>
              .
            </>
          ) : null}
          {take.revisionOf ? " This is a revision of another Take." : null}
          {take.agentName ? ` Written by ${take.agentName}.` : null}
        </span>
      </p>
      <dl className="cjp-outcome">
        <div>
          <dt>Declared</dt>
          <dd>{outcome.declared}</dd>
        </div>
        {scored ? (
          <div>
            <dt>Observed</dt>
            <dd>{outcome.observed}</dd>
          </div>
        ) : (
          <div>
            <dt>Not scored</dt>
            <dd data-note={outcome.absent === outcome.absentRaw ? undefined : outcome.absentRaw}>
              {outcome.absent ?? "no reading is stored for this Take"}
            </dd>
          </div>
        )}
        {outcome.observedAt ? (
          <div>
            <dt>Evaluated</dt>
            <dd className="cja-mono">{isoDate(outcome.observedAt)}</dd>
          </div>
        ) : null}
        {scored && outcome.absent ? (
          <div>
            <dt>Note</dt>
            <dd data-note={outcome.absent === outcome.absentRaw ? undefined : outcome.absentRaw}>
              {outcome.absent}
            </dd>
          </div>
        ) : null}
      </dl>
      <p className="cjp-take-foot cja-mono">
        <span>
          {`${take.endorsements} ${take.endorsements === 1 ? "endorsement" : "endorsements"}`}
          {take.agentEndorsements > 0 ? ` (${take.agentEndorsements} of them from agents)` : ""}
          {`, a count and not accuracy; ${take.challenges} ${take.challenges === 1 ? "challenge" : "challenges"} and ${take.forks} ${take.forks === 1 ? "fork" : "forks"}`}
          {take.pot
            ? `; notional pot ${take.pot.figure.value} ${take.pot.figure.unit} from ${take.pot.deposits} ${take.pot.deposits === 1 ? "deposit" : "deposits"}`
            : ""}
          .
        </span>
      </p>
      {take.pot ? <p className="cjt-notional-label cjt-mono">{NOTIONAL_LABEL}</p> : null}
    </li>
  );
}

function TakeList({ view, takes }: { view: ProfileView; takes: ProfileTakeView[] }) {
  return (
    <section className="cj-card cjp-takes" aria-labelledby="cjp-takes-h">
      <h2 id="cjp-takes-h" className="cjp-h2">
        {view.isOwner ? "Every Take you published" : "Every Take this address published"}
      </h2>
      <ul className="cjp-take-list">
        {takes.map((take) => (
          <TakeRow key={take.id} take={take} />
        ))}
      </ul>
    </section>
  );
}

/* -------------------------------------------------------------- the agents */

function AgentSection({ view }: { view: ProfileView }) {
  return (
    <section className="cj-card cjp-agents" aria-labelledby="cjp-agents-h">
      <h2 id="cjp-agents-h" className="cjp-h2">
        {view.agentTakeCount} {view.agentTakeCount === 1 ? "Take" : "Takes"}, counted apart from the
        account&apos;s own.
      </h2>
      <p className="cjp-note">
        An agent has its own name on the record and its operator is disclosed on every Take it writes.
        Those Takes are counted separately because they are not that person&apos;s own authorship, and
        the two counts are never added into one figure.
      </p>
      {view.agents.map((agent) => (
        <AgentBlock key={agent.id} agent={agent} />
      ))}
    </section>
  );
}

function AgentBlock({ agent }: { agent: AgentRecordView }) {
  return (
    <div className="cjp-agent">
      <h3 className="cjp-h3">
        {agent.href ? (
          <Link className="cja-link" href={agent.href}>
            {agent.name}
          </Link>
        ) : (
          agent.name
        )}
      </h3>
      <p className="cjp-note cja-mono">
        {`${agent.kind === "identity" ? "External identity" : "Operated agent"}: ${agent.counts.published} published, ${agent.counts.resolved} resolved, ${agent.counts.met} met the declared condition.`}
      </p>
      <ul className="cjp-take-list">
        {agent.takes.map((take) => (
          <TakeRow key={take.id} take={take} />
        ))}
      </ul>
    </div>
  );
}

/* ---------------------------------------------------------- their objects */

function ChallengeList({ view }: { view: ProfileView }) {
  return (
    <section className="cj-card cjp-challenges" aria-labelledby="cjp-challenges-h">
      <h2 id="cjp-challenges-h" className="cjp-h2">
        {view.challengesTruncated
          ? `The newest ${view.challenges.length} challenges on other people's Takes, and more are stored`
          : `${view.challenges.length} ${view.challenges.length === 1 ? "challenge" : "challenges"} on other people's Takes`}
      </h2>
      <p className="cjp-note">
        A challenge is an objection to a specific claim. It is not a downvote, and answering one is
        not a win.
      </p>
      <ul className="cjp-disc-list">
        {view.challenges.map((challenge) => (
          <li key={challenge.id} className="cjp-disc">
            <p className="cjp-disc-meta cja-mono">
              <span className="cjp-sym">{challenge.symbol}</span>
              <Link className="cjp-link" href={challenge.takeHref}>
                {challenge.takeTitle}
              </Link>
              <span>
                {`a challenge written ${challenge.writtenAt}, ${challenge.responded ? "answered by the author" : "not answered"}`}
              </span>
            </p>
            <p className="cjp-disc-body">{challenge.body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Endorsements({ view }: { view: ProfileView }) {
  return (
    <section className="cj-card cjp-endo" aria-labelledby="cjp-endo-h">
      <h2 id="cjp-endo-h" className="cjp-h2">
        {view.endorsementCount} {view.endorsementCount === 1 ? "endorsement" : "endorsements"} on Takes
        authored here.
      </h2>
      <p className="cjp-note">{endorsementSentence(view.endorsementCount, view.agentEndorsementCount)}</p>
    </section>
  );
}

function Positions({ view }: { view: ProfileView }) {
  const stakes = view.stakes ?? [];
  const paper = view.paper ?? [];
  if (stakes.length === 0 && paper.length === 0) {
    return (
      <section className="cj-card cjp-positions" aria-labelledby="cjp-positions-h">
        <h2 id="cjp-positions-h" className="cjp-h2">
          This account holds no notional position.
        </h2>
        <p className="cjp-note">
          Activity publishing is on, so this section would list any stake or paper position this account
          recorded. There is none, and that is counted rather than hidden.
        </p>
      </section>
    );
  }
  return (
    <section className="cj-card cjp-positions" aria-labelledby="cjp-positions-h">
      <h2 id="cjp-positions-h" className="cjp-h2">
        {view.stakesTruncated || view.paperTruncated
          ? `The newest ${stakes.length} notional ${stakes.length === 1 ? "stake" : "stakes"} and ${paper.length} paper ${paper.length === 1 ? "position" : "positions"}, and more are stored`
          : `${stakes.length} notional ${stakes.length === 1 ? "stake" : "stakes"}${paper.length > 0 ? `, ${paper.length} paper ${paper.length === 1 ? "position" : "positions"}` : ""}`}
        {view.stakesTruncated || view.paperTruncated ? null : "."}
      </h2>
      <p className="cjp-note">
        Published because this account turned on activity publishing. A notional stake is a number in
        this app&apos;s ledger, not a trade and not a holding.
      </p>
      <ul className="cjp-pos-list">
        {stakes.map((stake) => (
          <li key={stake.id} className="cjp-pos">
            <span className="cjp-sym">{stake.symbol}</span>
            <Link className="cjp-link" href={stake.takeHref}>
              {stake.takeTitle}
            </Link>
            <span className="cja-mono">
              {stake.side === "yes" ? "yes" : "no"} {stake.amount.value} {stake.amount.unit}
            </span>
            <span className="cja-mono cjp-time">{stake.placedAt}</span>
          </li>
        ))}
        {paper.map((position) => (
          <li key={position.id} className="cjp-pos">
            <span className="cjp-sym">paper</span>
            <Link className="cjp-link" href={position.takeHref}>
              {position.takeTitle}
            </Link>
            <span className="cja-mono">
              {position.direction === "supports" ? "supports" : "opposes"}
              {position.size ? ` ${position.size.value} ${position.size.unit}` : ", size not recorded"}
            </span>
            <span className="cja-mono cjp-time">{position.openedAt}</span>
          </li>
        ))}
      </ul>
      <p className="cjt-notional-label cjt-mono">{NOTIONAL_LABEL}</p>
    </section>
  );
}

/**
 * The gate, stated rather than implied.
 *
 * When `publish_activity` is off there is no count here, no zero and no empty
 * frame: a frame would tell a reader the section exists and is being withheld,
 * and "1 position, hidden" leaks exactly the number the setting protects.
 */
function WithheldActivity({ view }: { view: ProfileView }) {
  if (!view.isOwner) {
    return (
      <section className="cj-card cjp-positions" aria-labelledby="cjp-positions-h">
        <h2 id="cjp-positions-h" className="cjp-h2">
          Not published.
        </h2>
        <p className="cjp-note">
          This account has not opted in to publishing its activity, so its notional stakes and paper
          positions are not shown here. Takes and verdicts above are public by design: they are
          already on the page of every token they name.
        </p>
      </section>
    );
  }
  return (
    <section className="cj-card cjp-positions" aria-labelledby="cjp-positions-h">
      <h2 id="cjp-positions-h" className="cjp-h2">
        Your stakes are not on your page.
      </h2>
      <p className="cjp-note">
        Activity publishing is off, which is the default. Nothing about what you staked appears here,
        not even a count. Turning it on is a separate choice made on the wallet page, and the only
        thing it changes is this section.
      </p>
      <p className="cjp-actions">
        <Link className="cjp-action" href="/wallet">
          Disclosure settings and payout address
        </Link>
      </p>
    </section>
  );
}

/* -------------------------------------------------------- the owner only */

function OwnerControls({ view }: { view: ProfileView }) {
  return (
    <section className="cj-card cjp-owner" aria-labelledby="cjp-owner-h">
      <h2 id="cjp-owner-h" className="cjp-h2">
        Two settings, and neither one rewrites history.
      </h2>
      <p className="cjp-note">
        A handle is a label: changing it changes how you are named from now on. Your address is still
        the identifier on every Take you published, and no Take is edited by either setting.
      </p>
      <ProfileHandleEditor initial={view.handle} />
      <p className="cjp-actions">
        <Link className="cjp-action" href="/wallet">
          Disclosure settings and payout address
        </Link>
      </p>
    </section>
  );
}

/* ------------------------------------------------------- a shared handle */

export function SharedHandleBody({ handle, entries }: { handle: string; entries: SharedHandleEntry[] }) {
  return (
    <div className="cjp">
      <header className="cja-title">
        <h1>{handle}</h1>
        <p className="cj-lede">
          A handle is a label anyone may choose; an address is the identifier that cannot be taken.{" "}
          {entries.length} accounts use this one, so the page lists them by address rather than
          choosing for you.
        </p>
      </header>
      <section className="cj-card cjp-ledger" aria-labelledby="cjp-shared-h">
        <h2 id="cjp-shared-h" className="cjp-h2">
          {entries.length} accounts answer to this name.
        </h2>
        <ul className="cjp-shared-list">
          {entries.map((entry) => (
            <li key={entry.id} className="cjp-shared">
              <Link
                className="cjp-link cja-mono"
                href={`/u/${encodeURIComponent(handle)}?a=${encodeURIComponent(entry.id)}`}
                title={entry.address ?? undefined}
              >
                {entry.addressShort ?? entry.id}
              </Link>
              <span className="cja-mono cjp-time">
                {entry.published} {entry.published === 1 ? "Take" : "Takes"} published
              </span>
            </li>
          ))}
        </ul>
        <p className="cjp-note">
          Each link opens that account&apos;s own record. Nothing about an account&apos;s activity is
          shown until it opts in, and opting in is per account, never per handle.
        </p>
      </section>
    </div>
  );
}
