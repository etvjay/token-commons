/**
 * The shell's footer strip.
 *
 * It carries the two attribution links and the two rules that hold on every
 * interior page: a figure is dated, and a Take is an opinion. It is a strip
 * rather than a panel because the page above it is the content; the landing page
 * has the room for a footer panel, and this surface does not.
 */
export function AppFooter() {
  return (
    <footer className="cja-footer">
      <div className="cja-footer-in">
        <p className="cja-footer-brand">
          <span className="cj-mark" aria-hidden="true" />
          Token Commons
        </p>
        <p className="cja-footer-note">
          Takes are opinions, not advice. Endorsement is not accuracy. No funds are held or transferred by
          this app.
        </p>
        <div className="cja-footer-links">
          <a href="/docs">Docs</a>
          <span className="cja-footer-head">Data sources</span>
          <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
            CoinGecko
          </a>
          <a href="https://www.geckoterminal.com" target="_blank" rel="noreferrer noopener">
            GeckoTerminal
          </a>
        </div>
      </div>
    </footer>
  );
}
