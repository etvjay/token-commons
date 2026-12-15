import Link from "next/link";
import { DataAttribution } from "@/components/data-attribution";
import type { FeedBrief } from "@/lib/news-read";
import { BRIEF_LABEL } from "@/lib/news-brief";

/**
 * The newest briefs, for the reader's feed.
 *
 * Three things this card must never do: print a brief without naming what it is,
 * list a source without a link to it, or present a brief's window as "today".
 * The label and the window line are therefore part of the card, not of the page
 * around it, so a card lifted anywhere still says both.
 */
export function NewsBriefFeed({ briefs }: { briefs: FeedBrief[] }) {
  if (briefs.length === 0) {
    return (
      <section className="cjbr-feed" aria-labelledby="cjbr-feed-h">
        <div className="cj-sechead">
          <div className="cj-l">
            <p className="cj-eyebrow">News briefs</p>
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
          <p className="cj-eyebrow">News briefs</p>
          <h2 id="cjbr-feed-h">The newest briefs, and the sources behind them</h2>
          <p className="cj-lede">
            One brief per token per window. Each is written by a model from the items listed beneath
            it, and every sentence cites the items it rests on.
          </p>
        </div>
      </div>

      <ul className="cjbr-feed-list">
        {briefs.map(({ brief, token }) => (
          <li key={brief.id} className="cj-card cjbr-brief">
            <div className="cjbr-head">
              <Link className="cjbr-token" href={`/token/${token.network}/${token.address}`}>
                {token.symbol}
              </Link>
              <span className="cjbr-window cja-mono">
                covers {brief.windowLabel} · written {brief.writtenLabel}
              </span>
            </div>
            <p className="cjbr-body">{brief.body}</p>
            <p className="cjbr-label">{BRIEF_LABEL}</p>
            <ol className="cjbr-sources">
              {brief.sources.map((source) => (
                <li key={source.id}>
                  <a href={source.url} target="_blank" rel="noreferrer">
                    {source.title}
                  </a>
                  <span className="cjbr-src-meta cja-mono">
                    {source.publisher} · {source.publishedLabel}
                  </span>
                  {source.reason ? <span className="cjbr-why">{source.reason}</span> : null}
                </li>
              ))}
            </ol>
            {brief.sourcesMissing > 0 ? (
              <p className="cjbr-void">
                {brief.sourcesMissing} cited {brief.sourcesMissing === 1 ? "source is" : "sources are"} no
                longer stored, so {brief.sourcesMissing === 1 ? "it is" : "they are"} named here as absent
                rather than dropped.
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      <DataAttribution source="news" tone="ceramic" className="cjbr-attr" />
    </section>
  );
}
