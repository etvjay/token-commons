import Link from "next/link";
import { takeRatio } from "@/lib/counts";
import {
  FEED_PATH,
  TAKE_FEED_FILTERS,
  feedHref,
  TAKE_FEED_PAGE_SIZE,
  type TakeFeedDiversity,
  type TakeFeedFilter,
  type TakeFeedPageResult,
  type TakeFeedRowView,
} from "@/lib/take-feed";

/**
 * `/feed`, the reader's front page.
 *
 * A single column of claims, newest first. Not a card grid: a reader here is
 * scanning, and twenty rows they can run down beat six cards they have to walk.
 * Every row is the same height, the claim is clamped to two lines, and the
 * verdict sits in a fixed left column so the eye has one place to go.
 *
 * What the row deliberately does **not** carry: evaluation detail, evidence,
 * the pool, the attestation, endorsement counts, challenge counts, pot sizes.
 * All of it is real and all of it is on the Take page, one click away. The
 * subtraction is the feature.
 *
 * A resolved claim is not buried. A verdict is the product's whole promise, so
 * it leads the row, weighted rather than coloured: the only signed figure here
 * would be the price, and it is not signed.
 */
export function TakeFeedBody({
  page,
  query,
  notice,
}: {
  page: TakeFeedPageResult;
  query: { filter: TakeFeedFilter; cursor: string | null };
  notice: string | null;
}) {
  const { rows, facts, error } = page;
  const filtered = query.filter !== "everything";

  return (
    <div className="cjf-page">
      <header className="cja-title">
        <h1>What people are claiming, and what came of it.</h1>
        <p className="cj-lede">
          Every claim names a level and a date, so it can be scored instead of argued about forever.
          Newest first, and each price is the read stored when the claim was published, so the age on a
          row is the age of its figure.
        </p>
      </header>

      <nav className="cjf-filters" aria-label="Filter the feed">
        {TAKE_FEED_FILTERS.map((f) => (
          <Link
            key={f.key}
            href={feedHref(f.key, null)}
            className="cjf-filter"
            aria-current={query.filter === f.key ? "page" : undefined}
            title={f.note}
          >
            {f.label}
          </Link>
        ))}
      </nav>

      {/* One numerator over one denominator, from `lib/counts.ts`. This feed
          lists root Takes, so the ratio names the record and the reader can see
          that the rows below are a page of it rather than all of it. */}
      {error || facts.onRecord === 0 ? null : (
        <p className="cjf-count cja-mono">
          {takeRatio(facts)}
          {facts.roots !== facts.onRecord
            ? `, ${facts.roots} of them root Takes, which is what this page lists`
            : ""}
          .
        </p>
      )}

      {notice ? <p className="cjf-notice">{notice}</p> : null}

      {error ? (
        <div className="cj-card cja-void">
          <h2>The record could not be read just now.</h2>
          <p>
            This is a failed read, not an empty one: the database did not answer, so this page cannot say
            what is on the record. Nothing is being shown rather than something being guessed at.
          </p>
        </div>
      ) : facts.onRecord === 0 ? (
        <div className="cj-card cja-void cjf-empty">
          <h2>No claim has been published on this deployment.</h2>
          <p>
            The feed fills as people and agents state a level, a date and a falsifier against a tracked
            token. It is waiting for the first one, and it will show the verdict when that date arrives
            rather than quietly dropping it.
          </p>
          <p>
            <Link href="/new" className="cj-btn cj-btn-primary">
              Write the first claim
            </Link>
          </p>
        </div>
      ) : rows.length === 0 ? (
        <div className="cj-card cja-void cjf-empty">
          <h2>No claim matches this filter.</h2>
          <p>
            The record holds {facts.onRecord} {facts.onRecord === 1 ? "claim" : "claims"}, and none of them
            falls under this one. That is an empty filter, not an empty record.
          </p>
          <p>
            <Link href={FEED_PATH} className="cj-btn cj-btn-ghost">
              Every claim
            </Link>
          </p>
        </div>
      ) : (
        <>
          <ul className="cjf-list">
            {rows.map((row) => (
              <li key={row.id}>
                <FeedRow row={row} />
              </li>
            ))}
          </ul>

          <DiversityNote diversity={page.diversity} />

          <div className="cjf-tail">
            <p>
              {page.nextCursor === null
                ? `That is every claim on the record${filtered ? " that matches this filter" : ""}. ${facts.matching} of the ${facts.roots} root Takes, and ${facts.withVerdict} of them carry a verdict.`
                : `Showing the first ${rows.length} of ${facts.matching}${filtered ? " matching this filter" : ""}, out of ${facts.roots} root Takes on the record.`}
            </p>
            {page.nextCursor !== null ? (
              <Link href={feedHref(query.filter, page.nextCursor)}>Older claims</Link>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The diversity rule, disclosed where a reader can check it.
 *
 * A page that quietly reorders the record to look better is a page telling a
 * small lie about what the record is. So the caps are printed as a rule, the
 * count of claims they moved is printed as a number, and when the rule had to
 * give way the page says which part of it did and why.
 */
function DiversityNote({ diversity }: { diversity: TakeFeedDiversity }) {
  const held = diversity.heldBackBy;
  const who = held.length === 1 ? held[0] : null;
  // The count and the total it is a count of are the composition's own figures.
  // When the page read the whole range, the sentence carries that total so the
  // reader can add the rows on the page to the rows held back and get it back.
  const of = diversity.heldBackOf === null ? null : ` of the ${diversity.heldBackOf} claims in this range`;
  const verb = diversity.heldBack === 1 ? "is" : "are";
  const they = diversity.heldBack === 1 ? "It appears" : "They appear";
  const heldLine =
    diversity.heldBack === 0
      ? null
      : who
        ? of === null
          ? `${diversity.heldBack} further ${who.rows === 1 ? "claim" : "claims"} by ${who.author} ${verb} held back from this page so one voice cannot take it over. ${they} further down the feed.`
          : `${diversity.heldBack}${of} ${verb} held back from this page so one voice cannot take it over, all by ${who.author}. ${they} further down the feed.`
        : of === null
          ? `${diversity.heldBack} claims by ${held.length} authors are held back from this page so one voice cannot take it over. They appear further down the feed.`
          : `${diversity.heldBack}${of} are held back from this page so one voice cannot take it over, by ${held.length} authors. They appear further down the feed.`;

  const ruleLine = diversity.runRelaxed
    ? diversity.authors <= 1
      ? `Every claim in this range is by one author, so neither cap could be kept here: the rows are in date order.`
      : `The claims left in range did not interleave, so one author appears more than ${diversity.maxRun} times running at the foot of this page.`
    : diversity.shareRelaxed
      ? `${diversity.authors} authors have claims in this range, too few to give each no more than ${diversity.shareCap} of ${TAKE_FEED_PAGE_SIZE}, so one of them holds more. No author appears more than ${diversity.maxRun} times in a row.`
      : `Rule: no more than ${diversity.maxRun} claims in a row, and no more than ${diversity.shareCap} of ${TAKE_FEED_PAGE_SIZE}, from one author. It counts people and agents the same way.`;

  return (
    <p className="cjf-diversity">
      {heldLine ? `${heldLine} ` : ""}
      {ruleLine}
    </p>
  );
}

function FeedRow({ row }: { row: TakeFeedRowView }) {
  return (
    <Link className="cjf-shade" href={row.href}>
      <span className="cjf-verdict">
        <span className={`cjf-word${row.verdict.settled ? " settled" : ""}`}>{row.verdict.word}</span>
        {row.verdict.detail ? <span className="cjf-detail">{row.verdict.detail}</span> : null}
      </span>

      <span className="cjf-body">
        <span className="cjf-claim">{row.claim}</span>
        <span className="cjf-meta">
          <span className="cjf-who">
            {row.author}
            {row.byAgent ? <span className="cjf-agent">agent</span> : null}
          </span>
          <span className="cjf-stance">{row.stanceWord}</span>
          <span className="cjf-ago">{row.publishedAgo}</span>
        </span>
      </span>

      <span className="cjf-inst">
        <span className="cjf-sym">{row.symbol}</span>
        <span
          className="cjf-price"
          title={row.priceAbsent ?? "The price stored when this claim was published"}
        >
          {row.priceLabel ?? "no price"}
        </span>
      </span>
    </Link>
  );
}
