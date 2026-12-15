import Link from "next/link";
import { APP_SECTIONS, HEADER_SECTIONS, sectionActive } from "@/lib/shell-routes";
import { WalletControl } from "./connect-control";

/**
 * The app shell's header.
 *
 * Four things: the wordmark, the primary sections, one search, and the wallet
 * control. The sections shown here are the three a reader moves between most;
 * the rail carries all of them at every width, and the header's own links step
 * aside below 1024 rather than wrapping the bar into two lines.
 *
 * The search is a plain `GET` form to `/tokens`: no JavaScript runs before it can
 * be used, the term is in the URL so a result can be linked, and the feed's own
 * matcher (symbol, name and mint) decides what it means.
 */
export function AppHeader({ current, search = "" }: { current: string; search?: string }) {
  const sections = APP_SECTIONS.filter((section) =>
    (HEADER_SECTIONS as readonly string[]).includes(section.href),
  );

  return (
    <header className="cja-header">
      <div className="cja-header-in">
        <Link href="/tokens" className="cja-brand">
          <span className="cj-mark" aria-hidden="true" />
          Token Commons
        </Link>

        <nav className="cja-nav" aria-label="Primary sections">
          {sections.map((section) => {
            const active = sectionActive(current, section.href);
            return (
              <Link
                key={section.href}
                href={section.href}
                aria-current={active ? "page" : undefined}
              >
                {section.label}
              </Link>
            );
          })}
        </nav>

        <form className="cja-search" role="search" action="/tokens" method="get">
          <label className="cja-sr" htmlFor="cja-search">
            Search a token by symbol, name or mint
          </label>
          <input
            id="cja-search"
            className="cja-search-input"
            type="search"
            name="q"
            defaultValue={search}
            placeholder="Symbol or mint"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className="cja-search-btn">
            Search
          </button>
        </form>

        <div className="cja-header-right">
          <Link href="/new" className="cj-btn cj-btn-ghost cja-btn-sm cja-write">
            Write a Take
          </Link>
          <WalletControl />
        </div>
      </div>
    </header>
  );
}
