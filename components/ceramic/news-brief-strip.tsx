import { DataAttribution } from "@/components/data-attribution";
import { BRIEF_ABSENCE, BRIEF_LABEL } from "@/lib/news-brief";
import type { NewsBriefView } from "@/lib/news-view";

/**
 * The news strip on a token page: one brief, the sources it cites, and the
 * window it covers.
 *
 * It sits above the timeline because a brief is about what happened elsewhere
 * and the timeline is about what happened here. It renders nothing but the
 * brief it was given: no placeholder sentence, no "check back soon", no count of
 * items it does not have.
 */
export function NewsBriefStrip({
  symbol,
  brief,
}: {
  symbol: string;
  brief: NewsBriefView | null;
}) {
  if (!brief) {
    return (
      <div className="cj-card cjt-void">
        <h3>No brief has been written for {symbol} yet.</h3>
        <p>{BRIEF_ABSENCE(symbol)}</p>
      </div>
    );
  }

  return (
    <article className="cj-card cjbr-brief">
      <div className="cjbr-head">
        <span className="cj-eyebrow">Brief</span>
        <span className="cjbr-window">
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
            <span className="cjbr-src-meta">
              {source.publisher} · {source.publishedLabel}
            </span>
            {source.reason ? <span className="cjbr-why">{source.reason}</span> : null}
          </li>
        ))}
      </ol>
      <DataAttribution source="news" tone="ceramic" />
      {brief.sourcesMissing > 0 ? (
        <p className="cjbr-void">
          {brief.sourcesMissing} cited {brief.sourcesMissing === 1 ? "source is" : "sources are"} no
          longer stored, so {brief.sourcesMissing === 1 ? "it is" : "they are"} named here as absent
          rather than dropped.
        </p>
      ) : null}
    </article>
  );
}
