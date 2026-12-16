import type { LandingQuote } from "@/lib/landing";
import { takeBreakdown, takeRatio, type InstrumentCounts, type TakeCounts } from "@/lib/counts";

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
  instruments,
  takes,
  feedLength,
  capturedLabel,
}: {
  quotes: LandingQuote[];
  /** The record's instrument figures, from `lib/counts.ts`; null when unread. */
  instruments: InstrumentCounts | null;
  /** Every Take row, split by kind, from `lib/counts.ts`; null when unread. */
  takes: TakeCounts | null;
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
            <p className="cj-st cj-fstats">
              {/* Numerator and denominator from one definition, so the last line
                  of the page cannot describe a different set from the first. */}
              {instruments === null || takes === null
                ? "The record's size could not be read, so this line names no figure."
                : `${instruments.market} ${instruments.market === 1 ? "market instrument" : "market instruments"} stored. ${takeRatio(takes)}, which is ${takeBreakdown(takes)}${feedLength > 0 && feedLength !== takes.onRecord ? `, ${feedLength} shown above` : ""}.`}{" "}
              Figures were read {capturedLabel}.
            </p>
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
              <div className="cj-c">Data</div>
              <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
                CoinGecko
              </a>
              <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer noopener">
                GeckoTerminal
              </a>
              <a href="#basis">Freshness and clocks</a>
            </div>
          </div>

          <div className="cj-fbot">
            <span>© 2026 Token Commons. Not an offer, a broker or a venue for real funds.</span>
            <span>
              Data provided by{" "}
              <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
                CoinGecko
              </a>
              . On-chain data provided by{" "}
              <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer noopener">
                GeckoTerminal
              </a>
              .
            </span>
            <a href="/docs">Docs</a>
          </div>
        </div>
      </div>
    </footer>
  );
}
