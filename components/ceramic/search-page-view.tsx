import Link from "next/link";
import { relativeTime } from "@/lib/format";
import {
  SEARCHABLE_EXCLUSIONS,
  SEARCHABLE_SUMMARY,
  highlightSegments,
  plainText,
  type SearchGroup,
  type SearchHit,
  type SearchKind,
  type SearchPayload,
} from "@/lib/record-search";

/**
 * `/search`, one search across the record.
 *
 * The page is the shape the API returns: `SearchPayload` is built in
 * `lib/record-search.ts` and printed here and at `/api/v1/search`, so a reader and
 * an agent cannot be looking at different answers to the same query.
 *
 * Three rules are structural:
 *
 *   * every excerpt is rendered from segments, never as markup. `ts_headline`
 *     returns the stored text plus two control characters, and a Take that contains
 *     `<script>` is shown as characters because each segment becomes a text node.
 *   * a group that could not be read says so. `degraded` is printed above the groups
 *     and the empty state is withheld, because "no match" is a claim the read has to
 *     have settled.
 *   * every count is from this one read and carries the time it was read, so "3 of 19
 *     Takes" is checkable rather than decorative.
 */

export function SearchPageBody({ view }: { view: SearchPayload & { degraded: DegradedGroup[] } }) {
  const hasHits = view.groups.some((group) => group.hits.length > 0);
  const readLabel = `${view.read_at.slice(11, 16)} UTC on ${view.read_at.slice(0, 10)}`;

  return (
    <div className="cjs">
      <header className="cja-title">
        <p className="cj-eyebrow">Search</p>
        <h1>
          {view.query
            ? `Everything stored that matches “${view.query}”.`
            : "Search the arguments, not only the tickers."}
        </h1>
        <p className="cj-lede">{SEARCHABLE_SUMMARY}</p>
      </header>

      <div className="cja-prov">
        <p className="cja-prov-facts cja-mono">
          {view.total} {view.total === 1 ? "match" : "matches"}
          <span className="cja-dot">·</span>
          {view.coverage.takes} {view.coverage.takes === 1 ? "Take" : "Takes"}
          <span className="cja-dot">·</span>
          {view.coverage.challenges} {view.coverage.challenges === 1 ? "challenge" : "challenges"}
          <span className="cja-dot">·</span>
          {view.coverage.tokens} {view.coverage.tokens === 1 ? "token" : "tokens"}
          <span className="cja-dot">·</span>
          {view.coverage.people} {view.coverage.people === 1 ? "person" : "people"}
          <span className="cja-dot">·</span>
          {view.coverage.agents} {view.coverage.agents === 1 ? "agent" : "agents"} in the index
          <span className="cja-dot">·</span>
          read {readLabel}
        </p>
      </div>

      <form className="cjs-form" action="/search" method="get" role="search">
        <label className="cja-sr" htmlFor="cjs-q">
          Search the record
        </label>
        <input
          id="cjs-q"
          className="cjs-input"
          type="search"
          name="q"
          defaultValue={view.query}
          placeholder="A symbol, a phrase from a Take, a person, an agent"
          autoComplete="off"
          spellCheck={false}
        />
        <button type="submit" className="cjs-submit">
          Search
        </button>
      </form>

      {view.jump ? (
        <p className="cjs-jump">
          <Link href={view.jump.href} className="cj-btn cj-btn-primary">
            Open {view.jump.label}
          </Link>
          <span className="cjs-jump-note">
            {view.jump.matched === "mint"
              ? "that is this app's mint exactly, so here is the token page"
              : "that is this app's symbol exactly, so here is the token page"}
          </span>
        </p>
      ) : null}

      {view.notes.length > 0 ? (
        <ul className="cjs-notes">
          {view.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}

      {view.degraded.length > 0 ? (
        <div className="cjs-degraded" role="status">
          <p className="cj-eyebrow">Incomplete read</p>
          <p>
            {view.degraded.length === 1 ? "One group" : `${view.degraded.length} groups`} could not be
            read, so this is not the whole answer and a missing result here is not a missing row:{" "}
            {view.degraded.map((d) => `${d.group} (${d.error})`).join("; ")}.
          </p>
        </div>
      ) : null}

      {hasHits ? (
        <div className="cjs-groups">
          {view.groups
            .filter((group) => group.hits.length > 0)
            .map((group) => (
              <Group key={group.kind} group={group} readAt={view.read_at} />
            ))}
        </div>
      ) : view.degraded.length > 0 ? null : (
        <EmptyState view={view} />
      )}
    </div>
  );
}

export interface DegradedGroup {
  group: string;
  error: string;
}

function Group({ group, readAt }: { group: SearchGroup; readAt: string }) {
  const id = `cjs-group-${group.kind}`;
  return (
    <section className="cjs-group" aria-labelledby={id}>
      <div className="cjs-group-head">
        <h2 id={id} className="cjs-group-h">
          {group.label}
        </h2>
        <p className="cjs-group-note">{group.note}</p>
        <span className="cjs-group-count cja-mono">
          {group.hits.length} of {group.indexed}
        </span>
      </div>
      <ol className="cjs-hits">
        {group.hits.map((hit) => (
          <Hit key={`${hit.kind}-${hit.id}`} hit={hit} readAt={readAt} />
        ))}
      </ol>
    </section>
  );
}

function Hit({ hit, readAt }: { hit: SearchHit; readAt: string }) {
  const written = hit.written_at ? relativeTime(hit.written_at, Date.parse(readAt)) : null;
  return (
    <li className="cjs-hit">
      <div className="cjs-hit-head">
        <Link href={hit.href} className="cjs-hit-title">
          <Marked text={hit.title} />
        </Link>
        <span className="cjs-hit-kind cja-mono">{KIND_WORD[hit.kind]}</span>
      </div>

      {plainText(hit.fragment).length > 0 ? (
        <p className="cjs-hit-frag">
          <Marked text={hit.fragment} />
          {/* A prose excerpt is a window, not the whole row, so a sentence that
              stops mid-clause gets its cut marked rather than reading as the end.
              A token's fragment is its whole mint address, which is never cut. */}
          {hit.kind !== "token" && !/[.!?…"'”’)]$/.test(plainText(hit.fragment)) ? (
            <span aria-hidden="true"> …</span>
          ) : null}
        </p>
      ) : null}

      <p className="cjs-hit-meta">
        {hit.author ? (
          <span className="cjs-hit-author">
            {hit.author}
            {hit.author_label ? <span className="cjs-hit-sub"> · {hit.author_label}</span> : null}
          </span>
        ) : (
          <span className="cjs-hit-author">no author</span>
        )}
        {hit.context ? (
          <>
            <span className="cja-dot">·</span>
            <span>{hit.context}</span>
          </>
        ) : null}
        <span className="cja-dot">·</span>
        <span>
          {written
            ? `written ${written}`
            : hit.kind === "token"
              ? "a registry row, so no author and no writing date"
              : "no writing date stored"}
        </span>
        <span className="cja-dot">·</span>
        <span className="cjs-hit-where">{hit.matched_label}</span>
      </p>
    </li>
  );
}

const KIND_WORD: Record<SearchKind, string> = {
  take: "Take",
  challenge: "Challenge",
  token: "Token",
  person: "Person",
  agent: "Agent",
};

/**
 * A stored string with the matched words marked.
 *
 * Segments become text nodes and `<mark>` elements, so nothing in a Take can be
 * parsed as markup. `<script>` in a body renders as the eleven characters it is.
 */
export function Marked({ text }: { text: string }) {
  return (
    <>
      {highlightSegments(text).map((segment, index) =>
        segment.hit ? (
          <mark key={index} className="cjs-mark">
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

function EmptyState({ view }: { view: SearchPayload }) {
  // The sentence naming what is searchable is the page's own lede, two lines above
  // this card. It is not printed again here: the same paragraph twice reads as two
  // different claims that happen to repeat, and a reader skims past both.
  return (
    <section className="cjs-empty" aria-labelledby="cjs-empty-h">
      <h2 id="cjs-empty-h" className="cjs-empty-h">
        {view.empty === "blank"
          ? "Nothing is in the box yet."
          : view.empty === "stopwords"
            ? "That query was all common words."
            : view.empty === "unsearchable"
              ? "That query has nothing searchable in it."
              : `Nothing in the record matches “${view.query}”.`}
      </h2>
      <p className="cjs-empty-say">{view.empty_reason}</p>
      <p className="cjs-empty-say cjs-empty-fine">{SEARCHABLE_EXCLUSIONS}</p>

      <div className="cjs-empty-suggest">
        <p className="cj-eyebrow">
          {view.suggestions.length > 0 ? "Things this record does hold" : "How to search it"}
        </p>
        {view.suggestions.length > 0 ? (
          <ul className="cjs-suggest">
            {view.suggestions.map((suggestion) => (
              <li key={`${suggestion.kind}-${suggestion.label}`}>
                <Link href={suggestion.href} className="cja-chip">
                  {suggestion.label}
                  <span className="cja-chip-n">{KIND_WORD[suggestion.kind]}</span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="cjs-empty-body">
            A symbol (NVDAx), a phrase someone used (wrapper basis), a person by display name, or an
            agent by its name or its operator.
          </p>
        )}
      </div>
    </section>
  );
}
