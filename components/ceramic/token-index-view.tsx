import Link from "next/link";
import type { ReactNode } from "react";
import { abbreviateAddr, pct, relativeTime, usd } from "@/lib/format";
import { stampLabel } from "@/lib/landing";
import {
  INDEX_CLASSES,
  INDEX_SORTS,
  indexHref,
  selectIndexRows,
  type IndexQuery,
  type TokenIndexLive,
  type TokenIndexRow,
} from "@/lib/token-index";

/**
 * The token index, rendered.
 *
 * Kept separate from the route so every absence can be rendered from fixtures in
 * a test: a token with no stored read, a token with no pool row, a token with no
 * Takes, a filter that matches nothing, and a database with no rows at all. Those
 * are the cases the page exists to get right, and none of them can be reached
 * reliably against a live database.
 *
 * The one dark object is the deepest stored pool. It is the figure that decides
 * whether an exit exists at all, and it is the only place on the page where a
 * single number is allowed to lead.
 */

/**
 * A row's clock, to the minute. The seconds a snapshot was written at are in the
 * stored row and in the provenance line; in a 24px-wide cell they only push the
 * line onto a third row.
 */
function shortStamp(iso: string | null): string {
  const full = stampLabel(iso);
  if (full === "no stored read") return full;
  return full.replace(/:\d{2}(?= UTC$)/, "");
}

/** A depth is a dollar figure a reader compares, so it prints every digit. */
function depthUsd(v: number | null): string {
  return v === null ? "no reserve stored" : `$${Math.round(v).toLocaleString("en-US")}`;
}

const PROVIDER_LINKS = {
  market: { label: "CoinGecko", href: "https://www.coingecko.com" },
  onchain: { label: "GeckoTerminal", href: "https://www.geckoterminal.com" },
} as const;

function Provider({ source }: { source: keyof typeof PROVIDER_LINKS }) {
  const p = PROVIDER_LINKS[source];
  return (
    <a href={p.href} target="_blank" rel="noreferrer noopener">
      {p.label}
    </a>
  );
}

export function TokenIndexBody({
  view,
  query,
  nowMs = Date.now(),
  children,
}: {
  view: TokenIndexLive;
  query: IndexQuery;
  nowMs?: number;
  /** The provenance line, composed by the page so the attributions live with it. */
  children?: ReactNode;
}) {
  const selection = selectIndexRows(view.rows, query);
  const rows = selection.rows;
  const classLabel =
    INDEX_CLASSES.find((c) => c.key === query.klass)?.label ?? INDEX_CLASSES[0].label;

  return (
    <div className="cja-index">
      <header className="cja-title">
        <p className="cj-eyebrow">The feed</p>
        <h1>Every token we track, and the arguments about it.</h1>
        <p className="cj-lede">
          One row per token: the market read stored for it, the depth of the pool that carries it, and how
          many Takes are open or resolved. A figure is printed only when it was stored, and it always
          carries the time it was read.
        </p>
      </header>

      {view.empty ? null : children}

      {view.empty ? (
        <IndexVoid error={view.error} />
      ) : (
        <>
          <div className="cja-controls">
            <div className="cja-filters" role="group" aria-label="Filter by token class">
              {INDEX_CLASSES.map((c) => {
                const count =
                  c.key === "all"
                    ? view.facts.tokens
                    : c.key === "equities"
                      ? view.facts.equities
                      : view.facts.crypto;
                const active = query.klass === c.key;
                return (
                  <Link
                    key={c.key}
                    href={indexHref(query, { klass: c.key })}
                    className="cja-chip"
                    aria-current={active ? "page" : undefined}
                  >
                    {c.label}
                    <span className="cja-chip-n cja-tnum">{count}</span>
                  </Link>
                );
              })}
            </div>

            <div className="cja-sorts" role="group" aria-label="Sort the feed">
              <span className="cja-sorts-label">Sort</span>
              {INDEX_SORTS.map((s) => {
                const active = query.sort === s.key;
                return (
                  <Link
                    key={s.key}
                    href={indexHref(query, { sort: s.key })}
                    className="cja-sort"
                    aria-current={active ? "page" : undefined}
                    title={s.note}
                  >
                    {s.label}
                  </Link>
                );
              })}
            </div>
          </div>

          {query.q ? (
            <p className="cja-searchline">
              Searching for <strong>{query.q}</strong> in symbols, names and mints
              {rows.length > 0 ? `: ${rows.length} of ${view.facts.tokens} tokens match` : ""}.
              <Link href={indexHref(query, { q: "" })} className="cja-searchclear">
                Clear the search
              </Link>
            </p>
          ) : null}

          {rows.length === 0 ? (
            <NoMatch query={query} classLabel={classLabel} inClass={selection.inClass} facts={view.facts} />
          ) : (
            <>
              {/* The two objects above the rows describe the whole stored set, so
                  they belong to a view that has rows. Under a filter that matches
                  nothing they printed a token the reader had just filtered out. */}
              <div className="cja-lead">
                <DeepestPool row={view.deepest} facts={view.facts} />
                <EntryPoint row={view.busiest} facts={view.facts} total={view.facts.tokens} />
              </div>
              <div className="cja-rowhead" aria-hidden="true">
                <span>Token</span>
                <span>Market read</span>
                <span>Deepest pool</span>
                <span>Takes</span>
              </div>
              <ul className="cja-rows">
                {rows.map((row) => (
                  <IndexRow key={row.id} row={row} nowMs={nowMs} />
                ))}
              </ul>
              <p className="cja-rowfoot">
                Showing {rows.length} of {view.facts.tokens} stored tokens, sorted by{" "}
                {INDEX_SORTS.find((s) => s.key === query.sort)?.note}. Market figures are CoinGecko reads,
                pool figures are GeckoTerminal reads, and each cell states when its own figure was read.
              </p>
            </>
          )}
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------- chrome slots */

/**
 * The provenance line under the title block: what the page is made of, when the
 * newest market read happened, and the two attributions the providers require.
 */
export function IndexProvenance({
  facts,
  capturedAt,
  children,
}: {
  facts: TokenIndexLive["facts"];
  capturedAt: string | null;
  children?: ReactNode;
}) {
  return (
    <div className="cja-prov">
      <p className="cja-prov-facts cja-mono">
        {facts.tokens} {facts.tokens === 1 ? "token" : "tokens"} stored
        <span className="cja-dot">·</span>
        {facts.withRead} with a readable market read
        {facts.withoutRead > 0 ? (
          <>
            <span className="cja-dot">·</span>
            {facts.withoutRead} without one
          </>
        ) : null}
        <span className="cja-dot">·</span>
        {facts.withDepth} with a stored pool read
        <span className="cja-dot">·</span>
        {facts.openTakes} open {facts.openTakes === 1 ? "Take" : "Takes"}
        <span className="cja-dot">·</span>
        newest market read {stampLabel(capturedAt)}
      </p>
      {children ? <div className="cja-prov-attr">{children}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------- the objects */

function DeepestPool({ row, facts }: { row: TokenIndexRow | null; facts: TokenIndexLive["facts"] }) {
  if (!row || !row.depth) {
    return (
      <div className="cj-dark cja-record">
        <p className="cja-record-k">Deepest stored pool</p>
        <p className="cja-record-absent">no pool read is stored</p>
        <p className="cja-record-foot">
          No token has a stored GeckoTerminal pool read, so this object has no depth to show.
          {facts.withRead > 0
            ? " The market reads below are still stored and dated."
            : " No market read is stored either."}
        </p>
      </div>
    );
  }

  const depth = row.depth;
  return (
    <div className="cj-dark cja-record">
      <p className="cja-record-k">Deepest stored pool</p>
      <p className="cja-record-v cja-tnum">{depthUsd(depth.reserveUsd)}</p>
      <p className="cja-record-sub">
        <Link href={`/token/${row.network}/${row.address}`}>{row.symbol}</Link> · {depth.poolName}
        {row.underlying ? ` · wraps ${row.underlying}` : ""}
      </p>
      <p className="cja-record-foot">
        On-chain data provided by <Provider source="onchain" /> · read {stampLabel(depth.retrievedAt)}
        {depth.volume24hUsd === null ? " · no 24 h volume stored" : ` · 24 h volume ${usd(depth.volume24hUsd)}`}
      </p>
    </div>
  );
}

function EntryPoint({
  row,
  facts,
  total,
}: {
  row: TokenIndexRow | null;
  facts: TokenIndexLive["facts"];
  total: number;
}) {
  if (row) {
    return (
      <div className="cj-card cja-entry">
        <p className="cj-eyebrow">Where to start</p>
        <h2 className="cja-entry-h">
          <Link href={`/token/${row.network}/${row.address}`}>{row.symbol}</Link> carries the most open
          arguments.
        </h2>
        <p className="cja-entry-copy">
          {row.openTakes} open {row.openTakes === 1 ? "Take" : "Takes"} across {row.totalTakes} on record
          {row.resolvedTakes > 0 ? `, ${row.resolvedTakes} resolved` : ", none resolved yet"}.{" "}
          {row.lastTakeAt
            ? `The newest was published ${relativeTime(row.lastTakeAt)}.`
            : "No publication time is stored for it."}
        </p>
        <div className="cja-entry-actions">
          <Link className="cj-btn cj-btn-primary cja-btn-sm" href={`/token/${row.network}/${row.address}`}>
            Read the Takes
          </Link>
          <Link className="cj-btn cj-btn-ghost cja-btn-sm" href="/new">
            Add one
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="cj-card cja-entry">
      <p className="cj-eyebrow">Where to start</p>
      <h2 className="cja-entry-h">No Take is on record yet.</h2>
      <p className="cja-entry-copy">
        {total} {total === 1 ? "token is" : "tokens are"} stored with market context, and none has an
        argument attached. The first Take on any of them states a stance, a horizon and the condition that
        would prove it wrong, and it is scored when that horizon ends.
      </p>
      <div className="cja-entry-actions">
        <Link className="cj-btn cj-btn-primary cja-btn-sm" href="/new">
          Write the first Take
        </Link>
        <span className="cja-entry-foot cja-mono">
          {facts.withDepth} of {facts.tokens} tokens carry a stored pool read
        </span>
      </div>
    </div>
  );
}

function IndexRow({ row, nowMs }: { row: TokenIndexRow; nowMs: number }) {
  const open = `/token/${row.network}/${row.address}`;
  const move = row.dayChangePct;
  const week = row.weekChangePct;

  return (
    <li>
      <article className="cj-card cj-lift cja-row" aria-label={`${row.symbol}, ${row.name}`}>
        <div className="cja-row-id">
          <Link className="cja-sym" href={open}>
            {row.symbol}
          </Link>
          <span className="cja-name">{row.name}</span>
          <span className="cja-addr cja-mono" title={row.address}>
            {abbreviateAddr(row.address)}
          </span>
          <span className="cja-kind">
            {row.assetClass === "tokenized_equity" ? "tokenized equity" : "crypto"}
            {row.underlying ? ` · wraps ${row.underlying}` : ""}
          </span>
        </div>

        <div className="cja-row-market">
          {row.read ? (
            <>
              <span className="cja-price cja-tnum">{usd(row.priceUsd)}</span>
              <span
                className={`cja-delta cja-tnum ${move === null ? "" : move >= 0 ? "cja-up" : "cja-down"}`}
              >
                {move === null ? "no day change stored" : pct(move)}
                <em className="cja-clock-lbl">{row.dayClock}</em>
              </span>
              <span className="cja-week cja-tnum">
                {week === null ? "no 7 day change stored" : pct(week)}
                <em className="cja-clock-lbl">{row.weekClock}</em>
              </span>
              <span className="cja-clock">
                {row.read.fixture ? (
                  <>
                    embedded app fixture · observed {shortStamp(row.read.observedAt)}
                  </>
                ) : (
                  <>
                    via <Provider source="market" /> · read {shortStamp(row.read.retrievedAt)}
                  </>
                )}
              </span>
            </>
          ) : (
            <span className="cja-absent">{row.noReadWhy}</span>
          )}
        </div>

        <div className="cja-row-depth">
          {row.depth ? (
            <>
              <span className="cja-depth cja-tnum">{depthUsd(row.depth.reserveUsd)}</span>
              <span className="cja-depth-lbl">{row.depth.poolName}</span>
              <span className="cja-clock">
                via <Provider source="onchain" /> · read {shortStamp(row.depth.retrievedAt)}
              </span>
            </>
          ) : (
            <span className="cja-absent">no pool read stored</span>
          )}
        </div>

        <div className="cja-row-takes">
          {row.totalTakes === 0 ? (
            <>
              <span className="cja-absent">no Takes yet</span>
              <Link className="cja-row-action" href={`/new?token=${row.id}`}>
                Write the first one
              </Link>
            </>
          ) : (
            <>
              <span className="cja-stats">
                <span className="cja-stat">
                  <b className="cja-tnum">{row.openTakes}</b>
                  <span>open</span>
                </span>
                <span className="cja-stat">
                  <b className="cja-tnum">{row.resolvedTakes}</b>
                  <span>resolved</span>
                </span>
              </span>
              <span className="cja-clock">
                {row.lastTakeAt ? `newest Take ${relativeTime(row.lastTakeAt, nowMs)}` : "no publication time stored"}
              </span>
              <Link className="cja-row-action" href={open}>
                Open {row.symbol}
              </Link>
            </>
          )}
        </div>
      </article>
    </li>
  );
}

/* -------------------------------------------------------------- absences */

function IndexVoid({ error }: { error: string | null }) {
  if (error) {
    return (
      <div className="cj-card cja-void">
        <p className="cj-eyebrow">No read</p>
        <h2>The token read did not complete.</h2>
        <p>
          The database did not answer, so no row on this page carries a figure. This is a failed read and
          not an empty table: nothing below is a zero, because nothing below was read.
        </p>
      </div>
    );
  }
  return (
    <div className="cj-card cja-void">
      <p className="cj-eyebrow">Nothing stored</p>
      <h2>No token is stored.</h2>
      <p>
        The database answered and returned no token rows, so there is no market read, no pool depth and no
        Take count to show. The page is empty rather than zero: seeding a token is what puts a first row
        here.
      </p>
      <p className="cja-void-foot cja-mono">the token read returned no rows</p>
    </div>
  );
}

function NoMatch({
  query,
  classLabel,
  inClass,
  facts,
}: {
  query: IndexQuery;
  classLabel: string;
  inClass: number;
  facts: TokenIndexLive["facts"];
}) {
  const cleared = indexHref(query, { q: "", klass: "all" });
  return (
    <div className="cj-card cja-void">
      <p className="cj-eyebrow">No match</p>
      <h2>
        {query.q ? <>No token matches “{query.q}”.</> : <>No token is in this class.</>}
      </h2>
      <p>
        {facts.tokens} {facts.tokens === 1 ? "token is" : "tokens are"} stored, and {inClass} of them pass
        the {classLabel.toLowerCase()} filter.
        {query.q
          ? ` The search matched no symbol, name or mint among those ${inClass}.`
          : " Nothing has been seeded into this filter, so it names an absence rather than a zero count."}
      </p>
      <Link className="cj-btn cj-btn-ghost cja-btn-sm" href={cleared}>
        Show every token
      </Link>
    </div>
  );
}
