import Link from "next/link";
import {
  FEED_PATH,
  TAKE_FEED_FILTERS,
  feedHref,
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
        <p className="cj-eyebrow">The record</p>
        <h1>What people are claiming, and what came of it.</h1>
        <p className="cj-lede">
          Every claim here names a level and a date, so it can be scored against the market instead of
          argued about forever. Newest first. Open one to read the argument behind it.
        </p>
        <p className="cjf-note">
          Every price is the market read stored when that claim was published, so the age on the row is the
          age of the figure as well as of the claim.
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

      {notice ? <p className="cjf-notice">{notice}</p> : null}

      {error ? (
        <div className="cj-card cja-void">
          <p className="cj-eyebrow">Nothing was read</p>
          <h2>The record could not be read just now.</h2>
          <p>
            This is a failed read, not an empty one: the database did not answer, so this page cannot say
            what is on the record. Nothing is being shown rather than something being guessed at.
          </p>
        </div>
      ) : facts.onRecord === 0 ? (
        <div className="cj-card cja-void cjf-empty">
          <p className="cj-eyebrow">Nothing on the record yet</p>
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
          <p className="cj-eyebrow">Nothing here yet</p>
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

          <div className="cjf-tail">
            <p>
              {page.nextCursor === null
                ? `That is every claim on the record${filtered ? " that matches this filter" : ""}. ${facts.matching} in all, ${facts.withVerdict} with a verdict.`
                : `Showing the first ${rows.length} of ${facts.matching}${filtered ? " matching this filter" : ""}.`}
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
