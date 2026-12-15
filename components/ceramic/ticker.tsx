import type { LandingBasis, LandingQuote } from "@/lib/landing";

/**
 * The ticker: every stored quote in the universe on one line, plus the basis and
 * the capture stamp.
 *
 * The track is rendered twice so the CSS loop has something to scroll into, and
 * the run pauses on hover or focus. A reader who has asked for reduced motion
 * gets a static row. Nothing here is a live price: the stamp names the retrieval
 * time so a figure is never read as current when it is stored.
 */
export function Ticker({
  quotes,
  basis,
  capturedLabel,
}: {
  quotes: LandingQuote[];
  basis: LandingBasis | null;
  capturedLabel: string;
}) {
  if (quotes.length === 0) return null;

  const items = (
    <>
      {quotes.map((q) => (
        <div className="cj-it" key={q.symbol}>
          <b>{q.symbol}</b>
          <span>
            $
            {q.priceUsd.toLocaleString("en-US", {
              minimumFractionDigits: 2,
              maximumFractionDigits: q.priceUsd < 1 ? 4 : 2,
            })}
          </span>
          <span className={q.change24hPct === null ? "" : q.change24hPct >= 0 ? "cj-u" : "cj-dn"}>
            {q.change24hPct === null
              ? "no 24h move"
              : `${q.change24hPct >= 0 ? "+" : ""}${q.change24hPct.toFixed(2)}% 24h`}
          </span>
          <span className={q.change7dPct === null ? "" : q.change7dPct >= 0 ? "cj-u" : "cj-dn"}>
            {q.change7dPct === null ? "" : `${q.change7dPct >= 0 ? "+" : ""}${q.change7dPct.toFixed(2)}% 7d`}
          </span>
        </div>
      ))}
      {basis ? (
        <div className="cj-it">
          <b>Basis</b>
          <span>
            {basis.a.symbol} {Math.abs(basis.gapPct).toFixed(2)}% {basis.gapPct < 0 ? "below" : "above"}{" "}
            {basis.b.symbol}
          </span>
        </div>
      ) : null}
      <div className="cj-it cj-stamp">
        Stored {capturedLabel} on the on-chain day, 00:00 to 00:00 UTC. Data provided by{" "}
        {/* The stamp rode with the figures as plain text while every other
            CoinGecko read on the page carried a hyperlink. The attribution rule
            is text plus link wherever the data appear, so this one links too. */}
        <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
          CoinGecko
        </a>
      </div>
    </>
  );

  return (
    <div className="cj-ticker" role="region" aria-label={`Stored market figures, ${capturedLabel}`}>
      <div className="cj-track">
        {items}
        <div aria-hidden="true" style={{ display: "contents" }}>
          {items}
        </div>
      </div>
    </div>
  );
}
