import Link from "next/link";
import { DataAttribution } from "@/components/data-attribution";
import type { FeedBrief } from "@/lib/news-read";
import { BRIEF_LABEL } from "@/lib/news-brief";
import { briefHeadline } from "@/lib/news-view";

/**
 * The newest briefs, for the reader's feed.
 *
 * One line per brief: the token, the model's own first sentence, and a badge that
 * is the source it opens. The full paragraph, every cited item and the window are
 * one click away on the token page, which is where a reader who wants the receipt
 * goes. What the line keeps is what decides whether to click: whose token it is
 * about, what it says, and who published the source.
 *
 * The label saying what a brief is sits once under the heading rather than under
 * every card, because a rule stated once is read and a rule repeated four times is
 * furniture.
 */
export function NewsBriefFeed({ briefs }: { briefs: FeedBrief[] }) {
  if (briefs.length === 0) {
    return (
      <section className="cjbr-feed" aria-labelledby="cjbr-feed-h">
        <div className="cj-sechead">
          <div className="cj-l">
            <h2 id="cjbr-feed-h">No brief has been written yet</h2>
            <p className="cj-lede">
              A brief appears here only after a news item is ingested, attached to a token by a
              named term, and cited by a model. Until then the feed is empty rather than filled.
            </p>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="cjbr-feed" aria-labelledby="cjbr-feed-h">
      <div className="cj-sechead">
        <div className="cj-l">
          <h2 id="cjbr-feed-h">The newest briefs, and the source behind each one</h2>
          <p className="cj-lede">
            One brief per token per window. Each is the model&rsquo;s first sentence, and the badge is
            the source it opens. {BRIEF_LABEL}
          </p>
        </div>
      </div>

      <ul className="cjbr-feed-list">
        {briefs.map(({ brief, token }) => {
          const source = brief.sources[0] ?? null;
          return (
            <li key={brief.id} className="cjbr-line">
              <Link className="cjbr-line-token" href={`/token/${token.network}/${token.address}`}>
                {token.symbol}
              </Link>
              <Link
                className="cjbr-line-h"
                href={`/token/${token.network}/${token.address}`}
                title={`covers ${brief.windowLabel}`}
              >
                {briefHeadline(brief.body)}
              </Link>
              {source ? (
                <a className="cjbr-line-src" href={source.url} target="_blank" rel="noreferrer">
                  {source.publisher}
                </a>
              ) : (
                <span className="cjbr-line-src cjbr-line-none">no source stored</span>
              )}
            </li>
          );
        })}
      </ul>
      {briefs.some(({ brief }) => brief.sourcesMissing > 0) ? (
        <p className="cjbr-void">
          A cited source that is no longer stored is named here as absent rather than dropped, on the
          brief&rsquo;s own page.
        </p>
      ) : null}
      <DataAttribution source="news" tone="ceramic" className="cjbr-attr" />
    </section>
  );
}
