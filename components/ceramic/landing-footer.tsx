import type { LandingQuote } from "@/lib/landing";

/**
 * The footer panel.
 *
 * Not a strip of links: the panel repeats the page's own facts (how many
 * instruments, how many Takes, when the figures were read) so the last thing a
 * reader sees is the state of the data rather than a logo. Both mandatory
 * attributions are here as text plus hyperlink, which is the permitted form: no
 * logo is downloaded or modified, and nothing implies a partnership.
 */
export function LandingFooter({
  quotes,
  takeTotal,
  feedLength,
  capturedLabel,
}: {
  quotes: LandingQuote[];
  /** Take rows in the database, which is the figure the footer's "on record" line means. */
  takeTotal: number;
  /** How many Takes the feed above printed, so the two numbers can be told apart. */
  feedLength: number;
  capturedLabel: string;
}) {
  return (
    <footer className="cj-footer">
      <div className="cj-wrap">
        <div className="cj-card cj-fpanel">
          <div className="cj-ftop">
            <div>
              <div className="cj-brand" style={{ fontSize: 17 }}>
                <span className="cj-mark" aria-hidden="true" />
                Token Commons
              </div>
              <div className="cj-st">
                A market network for Solana tokens. Each Take names what would prove it wrong, and the date
                it gets judged.
              </div>
            </div>
            <div
              className="cj-mono"
              style={{
                fontSize: 9.5,
                letterSpacing: ".1em",
                textTransform: "uppercase",
                color: "var(--ink-3)",
                textAlign: "right",
                lineHeight: 2,
              }}
            >
              Stored universe · {String(quotes.length).padStart(2, "0")} instruments
              <br />
              {/* The record count is every Take row, not the seven the feed printed:
                  printing the feed's length here stated a false total. */}
              {takeTotal} {takeTotal === 1 ? "Take" : "Takes"} on record
              {feedLength > 0 && feedLength !== takeTotal ? ` · ${feedLength} shown` : ""}
              <br />
              Figures read {capturedLabel}
            </div>
          </div>

          <div className="cj-fcols">
            <div>
              <div className="cj-c">Instruments</div>
              {quotes.length === 0 ? (
                <span style={{ fontSize: 13, color: "var(--ink-3)" }}>none readable</span>
              ) : (
                quotes.map((q) => (
                  <a key={q.symbol} href={`/token/${q.network}/${q.address}`}>
                    {q.symbol}
                  </a>
                ))
              )}
            </div>
            <div>
              <div className="cj-c">Method</div>
              <a href="#method">How verdicts work</a>
              <a href="#basis">One share, two prices</a>
              <a href="#settlement">Settlement</a>
              <a href="#method">Attesting a record</a>
            </div>
            <div>
              <div className="cj-c">Data</div>
              <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
                CoinGecko
              </a>
              <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer noopener">
                GeckoTerminal
              </a>
              <a href="#basis">Freshness and clocks</a>
            </div>
            <div>
              <div className="cj-c">Record</div>
              <a href="#universes">The four cards</a>
              <a href="#settlement">Ledger policy</a>
              <a href="#feed">Every Take</a>
            </div>
          </div>

          <div className="cj-fbot">
            <span>© 2026 Token Commons. Not an offer, a broker or a venue for real funds.</span>
            <span>
              Data provided by{" "}
              <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
                CoinGecko
              </a>{" "}
              · On-chain data provided by{" "}
              <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer noopener">
                GeckoTerminal
              </a>
            </span>
          </div>
        </div>
      </div>
    </footer>
  );
}
