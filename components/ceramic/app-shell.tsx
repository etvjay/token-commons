import type { ReactNode } from "react";
import "./ceramic.css";
import { AppFooter } from "./app-footer";
import { AppHeader } from "./app-header";
import { SectionRail } from "./section-rail";

/**
 * The shell every rebuilt interior page sits in.
 *
 * One material, declared once: the same ceramic tokens, the same eight-layer
 * stack, glaze, specular arc and radius ladder the landing page uses. Nothing
 * here restates a surface; the classes below are placed, not painted.
 *
 * The landmarks are real (`header`, `nav` twice, `main`, `footer`) and the skip
 * link is first in the document, so a keyboard reader can leave the header in one
 * keystroke. The page passes its own path so the rail and the header can mark
 * where the reader is without reading the URL in the browser.
 */
export function AppShell({
  current,
  search,
  children,
}: {
  current: string;
  /** The search term to keep in the header field on a page that was searched. */
  search?: string;
  children: ReactNode;
}) {
  return (
    <div className="ceramic">
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,300..600;1,6..72,300..500&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap"
      />

      <a className="cj-skip" href="#main">
        Skip to the page
      </a>

      <AppHeader current={current} search={search} />

      <div className="cja-body">
        <SectionRail current={current} />
        <main id="main" className="cja-main">
          {children}
        </main>
      </div>

      <AppFooter />
    </div>
  );
}
