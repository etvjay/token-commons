import type { LandingBasis, LandingQuote, LandingTake } from "@/lib/landing";
import { amountLabel } from "@/lib/landing";
import { NOTIONAL_LABEL } from "@/lib/pool-view";
import type { SeriesPoint } from "@/lib/ceramic-chart";
import { Spark } from "./spark";

/**
 * The hero shell: a miniature of the real Feed surface, not a picture of
 * software that does not exist (`notes.md` §3).
 *
 * Every tile is a stored quote, every row is a published Take, and the open count
 * is the real count of open root Takes. The floating objects carry the same
 * figures: the instrument card is one of the shell's own tiles, lifted out.
 */

export function Shell({
  tiles,
  rows,
  openCount,
  capturedLabel,
}: {
  tiles: { quote: LandingQuote; series: SeriesPoint[] }[];
  rows: LandingTake[];
  openCount: number;
  capturedLabel: string;
}) {
  return (
    /* The miniature is a picture of the app, so it is hidden from assistive
       technology: every figure in it is printed again in the page's own content,
       and exposed it contributed a stray `h4` before the first `h2` plus six
       duplicate Take links. Sighted readers keep the preview. */
    <div className="cj-shell" aria-hidden="true">
      <div className="cj-appbar">
        <div className="cj-brand">
          <span className="cj-mark" aria-hidden="true" />
          Token Commons
        </div>
        <div className="cj-search">Search a token or a claim…</div>
        <div className="cj-bell" aria-hidden="true" />
        <div className="cj-av" aria-hidden="true" />
      </div>
      <div className="cj-appbody">
        <div className="cj-side">
          <div className="cj-it on">
            <i aria-hidden="true" />
            Feed
          </div>
          <div className="cj-it">
            <i aria-hidden="true" />
            Instruments
          </div>
          <div className="cj-it">
            <i aria-hidden="true" />
            Pools
          </div>
          <div className="cj-it">
            <i aria-hidden="true" />
            Settlement
          </div>
          <div className="cj-sep" />
          <div className="cj-it">
            <i aria-hidden="true" />
            Method
          </div>
          <div className="cj-it">
            <i aria-hidden="true" />
            Vault
          </div>
        </div>
        <div className="cj-main">
          <div className="cj-mhead">
            <div className="cj-mh">The feed</div>
            <span className="cj-c">{openCount} open</span>
            <div className="cj-filters">
              <span className="on">All</span>
              <span>Equities</span>
              <span>Crypto</span>
            </div>
          </div>

          {tiles.length === 0 ? (
            <p className="cj-shell-note">
              No market read is stored for this environment. The tiles above the feed would carry the last
              stored quote, and there is none.
            </p>
          ) : (
            <div className="cj-tiles">
              {tiles.map(({ quote, series }) => (
                <ShellTile key={quote.tokenId} quote={quote} series={series} />
              ))}
            </div>
          )}

          <div className="cj-rows">
            {rows.map((take) => (
              <div className="cj-mrow" key={take.id}>
                <div className="cj-l">
                  <span className="cj-s">{take.symbol}</span>
                  <span className="cj-t">{take.title}</span>
                </div>
                <div className="cj-r">
                  {pad2(take.endorse)} · {pad2(take.challenge)} · {pad2(take.fork)}
                </div>
              </div>
            ))}
          </div>
          <p className="cj-shell-note">
            endorse · challenge · fork · every figure read {capturedLabel}
          </p>
        </div>
      </div>
    </div>
  );
}

function ShellTile({ quote, series }: { quote: LandingQuote; series: SeriesPoint[] }) {
  const move = quote.change24hPct;
  return (
    <div className="cj-tile">
      <div className="cj-k">{quote.symbol}</div>
      <div className="cj-v">
        $
        {quote.priceUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </div>
      <div className={`cj-d ${move === null ? "" : move >= 0 ? "cj-up" : "cj-down"}`}>
        {move === null ? "no 24 h move" : `${move >= 0 ? "+" : ""}${move.toFixed(2)}%`}
      </div>
      {series.length >= 2 ? (
        <Spark series={series} width={132} height={26} id={`spark-tile-${quote.symbol}`} />
      ) : null}
    </div>
  );
}

function priceLabel(v: number): string {
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/**
 * The one dark object.
 *
 * Its anatomy is the prototype's: a label, one large tabular figure, a two-sided
 * bar with its legend, and a tagline on a hairline. Its *content* is whatever
 * the database can actually support, in this order:
 *
 *   1. the featured Take's notional pool, when that pool holds deposits;
 *   2. otherwise the wrapper basis, the page's one measurable-twice figure;
 *   3. otherwise the absence, said plainly.
 *
 * The prototype filled it with an invented pot tagged *Illustration*. A hero
 * object is read as this product's own number, so an illustration there would be
 * the one place the page asked a reader to believe a figure nothing supported.
 */
export function DarkObject({
  pot,
  basis,
}: {
  pot: { total: number; yes: number; no: number } | null;
  basis: LandingBasis | null;
}) {
  if (pot && pot.total > 0) {
    const yesWidth = Math.round((pot.yes / pot.total) * 100);
    return (
      <div className="cj-dark cj-float-a">
        <div className="cj-k">Notional pot · tc-pool-1</div>
        <div className="cj-v">
          {amountLabel(pot.total)}
          <span>USDC</span>
        </div>
        <div className="cj-bar">
          <i style={{ width: `${yesWidth}%` }} />
          <b style={{ width: `${100 - yesWidth}%` }} />
        </div>
        <div className="cj-lg">
          <span>YES {amountLabel(pot.yes)}</span>
          <span>NO {amountLabel(pot.no)}</span>
        </div>
        <div className="cj-tagline">{NOTIONAL_LABEL}</div>
      </div>
    );
  }

  if (basis) {
    const { gapPct, a, b } = basis;
    const left = Math.max(22, Math.min(78, 50 + (gapPct / 0.5) * 28));
    return (
      <div className="cj-dark cj-float-a">
        <div className="cj-k">
          {basis.underlying} wrapper basis · {a.symbol} / {b.symbol}
        </div>
        <div className="cj-v">
          {gapPct >= 0 ? "+" : "−"}
          {Math.abs(gapPct).toFixed(2)}
          <span>%</span>
        </div>
        <div className="cj-bar">
          <i style={{ width: `${left}%` }} />
          <b style={{ width: `${100 - left}%` }} />
        </div>
        <div className="cj-lg">
          <span>{a.symbol} {priceLabel(a.priceUsd)}</span>
          <span>{b.symbol} {priceLabel(b.priceUsd)}</span>
        </div>
        <div className="cj-tagline">a basis between two issuers · not a share price</div>
      </div>
    );
  }

  return (
    <div className="cj-dark cj-float-a">
      <div className="cj-k">Notional pot · tc-pool-1</div>
      <div className="cj-v" style={{ fontSize: 22 }}>
        no figure readable
      </div>
      <div className="cj-tagline">
        no pool deposits and no wrapper pair are stored, so this object shows neither
      </div>
    </div>
  );
}

/** The instrument lifted out of the shell and floated over its right edge. */
export function FloatingInstrument({
  quote,
  series,
  sparkId,
}: {
  quote: LandingQuote;
  series: SeriesPoint[];
  sparkId: string;
}) {
  const move = quote.change24hPct;
  const week = quote.change7dPct;
  return (
    <div className="cj-card cj-float-b">
      <div className="cj-t">
        <span className="cj-s">{quote.symbol}</span>
        <span className="cj-w">{quote.assetClass === "tokenized_equity" ? "on-chain day" : "24 h"}</span>
      </div>
      <div className="cj-p">
        {quote.priceUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        <em>USD</em>
      </div>
      <div className={`cj-d ${move === null ? "" : move >= 0 ? "cj-up" : "cj-down"}`}>
        {move === null ? "no 24 h move" : `${move >= 0 ? "+" : ""}${move.toFixed(2)}%`}
        {week === null ? "" : ` · 7 d ${week >= 0 ? "+" : ""}${week.toFixed(2)}%`}
      </div>
      {series.length >= 2 ? <Spark series={series} width={210} height={44} id={sparkId} /> : null}
    </div>
  );
}
