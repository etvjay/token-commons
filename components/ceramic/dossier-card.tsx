import type { LandingTake } from "@/lib/landing";

/**
 * Dossier — the record card.
 *
 * Anatomy from `card-system.html` B3: label + serif title + status tag → four
 * key–value rows on hairlines → a hash well (inset surface, 1px border, inner top
 * shadow).
 *
 * What it holds is a real Take's immutable fields and the SHA-256 of its
 * canonical payload — the digest a reader can recompute through
 * `/api/takes/<id>/attestation` without trusting the server that served this
 * page. There is no *verified* badge: nothing here has been broadcast to a chain,
 * and the card would be lying if it implied otherwise. When no Take could be
 * read, the card says that instead of showing an empty well that looks like a
 * record.
 */
export function DossierCard({
  take,
  layout = "rail",
}: {
  take: LandingTake | null;
  layout?: "rail" | "plain";
}) {
  const articleClass = [
    "cj-card",
    "cj-dossier",
    layout === "rail" ? "cj-w-dossier cj-sized" : "",
  ]
    .filter(Boolean)
    .join(" ");

  if (!take) {
    return (
      <article className={articleClass}>
        <div className="cj-hd">
          <div>
            <div className="cj-lbl">Record</div>
            <div className="cj-ttl">No Take could be read</div>
          </div>
        </div>
        <p style={{ marginTop: 16, fontSize: 13, lineHeight: 1.6, color: "var(--ink-2)" }}>
          The record card prints the digest of a published Take. With none readable in the database,
          there is no digest to show — this is the absence, not a placeholder.
        </p>
      </article>
    );
  }

  const grouped = take.contentHash
    ? take.contentHash.replace(/(.{8})/g, "$1 ").trim()
    : null;

  return (
    <article className={articleClass}>
      <div className="cj-hd">
        <div>
          <div className="cj-lbl">Specimen · record</div>
          <div className="cj-ttl">{take.title}</div>
        </div>
        <span className={take.state === "open" ? "cj-tag" : "cj-tag cj-tag-amber"}>
          {take.state.replace(/_/g, " ")}
        </span>
      </div>

      <div className="cj-kv">
        <div className="cj-row">
          <span className="cj-k">stance</span>
          <span className="cj-v">{take.stance}</span>
        </div>
        <div className="cj-row">
          <span className="cj-k">metric</span>
          <span className="cj-v">{take.predicate.summary}</span>
        </div>
        <div className="cj-row">
          <span className="cj-k">horizon</span>
          <span className="cj-v">
            {new Date(take.horizonAt).toISOString().slice(0, 10)}
          </span>
        </div>
        <div className="cj-row">
          <span className="cj-k">invalidation</span>
          <span className="cj-v">{take.invalidationCount}</span>
        </div>
      </div>

      {grouped === null ? (
        <p className="cj-hash" style={{ fontFamily: "var(--mono)", fontSize: 10, color: "var(--ink-4)" }}>
          digest unavailable for this Take
        </p>
      ) : (
        <div className="cj-hash">
          <div className="cj-l">content hash · sha-256 · token-commons.take.v1</div>
          <div className="cj-h">{grouped}</div>
        </div>
      )}
    </article>
  );
}
