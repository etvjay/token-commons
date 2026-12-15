import type { LandingQuote } from "@/lib/landing";
import type { SeriesPoint } from "@/lib/ceramic-chart";
import { Spark } from "./spark";

/**
 * Instrument: the figure card.
 *
 * Anatomy from `card-system.html` B2: symbol + the window label → price in serif
 * tabular with a mono `USD` qualifier → two signed deltas, each window named
 * beneath → a monotone sparkline with no axes → attribution and the retrieval
 * time on a hairline.
 *
 * No title, no stance, no action: this is the evidence a Claim cites. A window
 * that is not named is a number pretending to be a fact, so a tokenized equity's
 * change is labelled on-chain and a crypto token's is labelled by its own window.
 */

export function InstrumentCard({
  quote,
  series,
  capturedLabel,
  layout = "plain",
  sparkId,
}: {
  quote: LandingQuote;
  series: SeriesPoint[];
  capturedLabel: string;
  layout?: "rail" | "wide" | "plain";
  sparkId: string;
}) {
  const equity = quote.assetClass === "tokenized_equity";
  const windowLabel = equity ? "on-chain day" : "24 h";
  const dayLabel = equity ? "24 h on-chain" : "24 h";
  const articleClass = [
    "cj-card",
    "cj-inst",
    layout === "rail" ? "cj-w-inst cj-sized" : "",
    layout === "wide" ? "cj-c5" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const delta = (value: number | null, label: string) =>
    value === null ? null : (
      <div>
        <span className={`cj-delta ${value >= 0 ? "cj-up" : "cj-down"}`}>
          {value >= 0 ? "+" : ""}
          {value.toFixed(2)}%
        </span>
        <span className="cj-lbl">{label}</span>
      </div>
    );

  return (
    <article className={articleClass}>
      <div className="cj-top">
        <span className="cj-sym">{quote.symbol}</span>
        <span className="cj-win">{windowLabel}</span>
      </div>
      <div className="cj-price">
        $
        {quote.priceUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
        <span className="cj-cur">USD</span>
      </div>
      <div className="cj-deltas">
        {delta(quote.change24hPct, dayLabel)}
        {delta(quote.change7dPct, "7 d")}
        {quote.change24hPct === null && quote.change7dPct === null ? (
          <span className="cj-lbl">the stored snapshot carries no change figures</span>
        ) : null}
      </div>
      {series.length >= 2 ? (
        <div style={{ marginTop: 15, color: "var(--acid)" }}>
          <Spark series={series} width={256} height={52} id={sparkId} />
        </div>
      ) : (
        <p className="cj-lbl" style={{ marginTop: 15 }}>
          no stored closes to draw
        </p>
      )}
      <p className="cj-src">
        {quote.fixture ? (
          <>
            {series.length >= 2 ? `${series.length} stored closes from the ` : ""}embedded app fixture, not
            a provider read, captured {capturedLabel}.
          </>
        ) : (
          <>
            Data provided by{" "}
            <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
              CoinGecko
            </a>
            {series.length >= 2 ? `, ${series.length} stored closes` : ""}, read {capturedLabel}.
          </>
        )}
      </p>
    </article>
  );
}
