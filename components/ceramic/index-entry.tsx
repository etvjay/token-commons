import type { LandingDepth } from "@/lib/landing";
import { Spark } from "./spark";

/**
 * Index entry: one token in the universe, with the depth of the market that
 * carries it. A price with no venue behind it is a price nobody can exit.
 *
 * Anatomy from `card-system.html` B4: symbol → name → price → one delta →
 * sparkline → the deepest pool's reserve and 24 h volume on a hairline.
 *
 * The depth pair is on-chain data and is attributed to GeckoTerminal where it is
 * printed, never to CoinGecko, because the two providers are not interchangeable. When
 * no pool read is stored for the mint, the card says so and shows no depth: a
 * made-up reserve would be the worst figure on the page, because depth is the
 * one thing a reader cannot check for themselves.
 */
export function IndexEntryCard({
  entry,
  layout = "rail",
  sparkId,
}: {
  entry: LandingDepth;
  layout?: "rail" | "plain";
  sparkId: string;
}) {
  const articleClass = [
    "cj-card",
    "cj-index",
    "cj-lift",
    layout === "rail" ? "cj-w-index cj-sized" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <article className={articleClass}>
      <div className="cj-row1">
        <span className="cj-sym2">{entry.symbol}</span>
        <a
          className="cj-arrow"
          href={`/token/${entry.network}/${entry.address}`}
          aria-label={`Open ${entry.symbol}`}
        >
          ↗
        </a>
      </div>
      <div className="cj-nm">{entry.name}</div>
      <div className="cj-pr">
        $
        {entry.priceUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
      </div>
      <div className={`cj-d1 ${entry.change24hPct === null ? "" : entry.change24hPct >= 0 ? "cj-up" : "cj-down"}`}>
        {entry.change24hPct === null ? "no 24 h change" : `${entry.change24hPct >= 0 ? "+" : ""}${entry.change24hPct.toFixed(2)}%`}{" "}
        <span className="cj-winb">24 H</span>
      </div>
      {entry.series.length >= 2 ? (
        <div style={{ marginTop: 12, color: "var(--acid)" }}>
          <Spark series={entry.series} width={128} height={28} id={sparkId} />
        </div>
      ) : null}
      <div className="cj-dep">
        <div>
          <div className="cj-dv">
            {entry.reserveUsd === null
              ? "no reserve read"
              : `$${Math.round(entry.reserveUsd).toLocaleString("en-US")}`}
          </div>
          <div className="cj-dk">deepest reserve</div>
        </div>
        <div style={{ textAlign: "right" }}>
          <div className="cj-dv">
            {entry.volume24hUsd === null
              ? "no volume read"
              : `$${Math.round(entry.volume24hUsd).toLocaleString("en-US")}`}
          </div>
          <div className="cj-dk">pool 24 h</div>
        </div>
      </div>
      <p className="cj-index-note">
        {entry.poolName} · on-chain data provided by{" "}
        <a
          href="https://www.geckoterminal.com"
          target="_blank"
          rel="noreferrer noopener"
          style={{ textDecoration: "underline", textUnderlineOffset: 2 }}
        >
          GeckoTerminal
        </a>
      </p>
    </article>
  );
}
