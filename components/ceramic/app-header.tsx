import Link from "next/link";
import { APP_SECTIONS, HEADER_SECTIONS, sectionActive } from "@/lib/shell-routes";
import { WalletControl } from "./connect-control";

/**
 * The app shell's header.
 *
 * Four things: the wordmark, the primary sections, one search, and the wallet
 * control. The wordmark goes to `/`, the one page that says what the product is,
 * which is where a reader expects a logo to lead. `/feed` is the first section in
 * the nav below, so clicking the wordmark on the feed does something rather than
 * reloading the page it is already on; the market index moved to `/tokens` and is
 * the second section. The sections shown here are the three a reader moves between most;
 * the rail carries all of them at every width, and the header's own links step
 * aside below 1024 rather than wrapping the bar into two lines.
 *
 * The search is a plain `GET` form to `/search`: no JavaScript runs before it can
 * be used, the term is in the URL so a result can be linked, and `/search` decides
 * what it means across the whole record. A token still comes back as its own kind of
 * result, and a symbol or mint that matches exactly puts an open-the-token link at
 * the top, so the jump that used to land on the feed still takes one click.
 */
export function AppHeader({ current, search = "" }: { current: string; search?: string }) {
  const sections = APP_SECTIONS.filter((section) =>
    (HEADER_SECTIONS as readonly string[]).includes(section.href),
  );

  return (
    <header className="cja-header">
      <div className="cja-header-in">
        <Link href="/" className="cja-brand">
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

        <form className="cja-search" role="search" action="/search" method="get">
          <label className="cja-sr" htmlFor="cja-search">
            Search Takes, challenges, tokens, people and agents
          </label>
          <input
            id="cja-search"
            className="cja-search-input"
            type="search"
            name="q"
            defaultValue={search}
            placeholder="Search the record"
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
