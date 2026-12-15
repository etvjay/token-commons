import type { LandingTake } from "@/lib/landing";
import { NOTIONAL_LABEL } from "@/lib/pool-view";

/**
 * Claim — the Take card, the feed's only unit of argument.
 *
 * Anatomy from `card-system.html` B1: meta row (symbol · stance dot + word ·
 * horizon pill) → serif title → excerpt → predicate chips → footer (counts left,
 * notional chip right) → an action row that expands on hover or keyboard focus
 * and is always open on a touch pointer.
 *
 * Stance is carried by a dot **and a word**, never by colour: a signed market
 * delta is the only thing on this page that is allowed to be green or red.
 *
 * Every number arrives in `take`; nothing here computes a figure. The two
 * derived labels (horizon, predicate) were derived in `lib/landing.ts` from the
 * Take's own rows.
 */

const STANCE = {
  bullish: { word: "Bullish", dot: "cj-dot" },
  bearish: { word: "Bearish", dot: "cj-dot cj-dot-bear" },
  neutral: { word: "Neutral", dot: "cj-dot cj-dot-neutral" },
} as const;

export function ClaimCard({
  take,
  layout = "cell",
}: {
  take: LandingTake;
  /** `rail` fixes the archetype width; `lead` and `cell` take their measure from the feed grid. */
  layout?: "rail" | "lead" | "cell";
}) {
  const stance = STANCE[take.stance];
  const articleClass = [
    "cj-card",
    "cj-claim",
    "cj-lift",
    layout === "rail" ? "cj-w-claim cj-sized" : "",
    layout === "lead" ? "cj-c7" : "",
    layout === "cell" ? "cj-c4 cj-claim-narrow" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <article className={articleClass}>
      <div className="cj-meta">
        <span className="cj-sym">{take.symbol}</span>
        <span className="cj-stance">
          <i className={stance.dot} aria-hidden="true" />
          {stance.word}
        </span>
        <span className="cj-pill" style={{ marginLeft: "auto" }}>
          {take.horizonLabel}
        </span>
      </div>

      <h3 className="cj-title">
        <a href={`/take/${take.id}`}>{take.title}</a>
      </h3>

      <p className="cj-excerpt">{layout === "lead" ? take.excerpt : take.excerptBrief}</p>

      <div className="cj-chips">
        <span className={`cj-chip${take.predicate.kind === "compiled" ? "" : " cj-chip-none"}`}>
          {take.predicate.summary}
        </span>
        {take.invalidationCount > 0 ? (
          <span className="cj-chip">invalidation × {take.invalidationCount}</span>
        ) : null}
      </div>

      <div className="cj-foot">
        <div className="cj-counts">
          <span>
            endorse <b>{take.endorse}</b>
          </span>
          <span>
            challenge <b>{take.challenge}</b>
          </span>
          <span>
            fork <b>{take.fork}</b>
          </span>
        </div>
        {take.notionalPot === null ? null : (
          <span className="cj-poolchip">{take.notionalPot} notional</span>
        )}
      </div>

      {take.notionalPot === null ? null : (
        <p
          style={{
            fontFamily: "var(--mono)",
            fontSize: 8.5,
            letterSpacing: ".04em",
            color: "var(--ink-4)",
            margin: "0 24px 14px",
          }}
        >
          {NOTIONAL_LABEL}
        </p>
      )}

      <div className="cj-actions">
        <a className="cj-b-s cj-primary" href={`/take/${take.id}`}>
          Read
        </a>
        <a className="cj-b-s" href={`/take/${take.id}`}>
          Challenge
        </a>
        <a className="cj-b-s" href={`/take/${take.id}`}>
          Fork
        </a>
      </div>
      <div className="cj-claim-spacer" />
    </article>
  );
}
