import Link from "next/link";
import { docHeadings, type DocPage, type SearchChunk } from "@/lib/docs/types";
import { docsPageActive, neighbours, sectionedPages } from "@/lib/docs/registry";
import { DocBlocks } from "./doc-render";
import { DocsHeader } from "./docs-header";

/**
 * A docs page: header, sidebar, article, on-this-page rail and prev/next.
 *
 * The current path is passed in rather than read from the browser, so the
 * `aria-current` marker is correct in the server response and cannot differ
 * after hydration. That is the same rule the app shell's rail follows.
 */

function SidebarList({ current }: { current: string }) {
  return (
    <>
      {sectionedPages().map((group) => (
        <div className="docs-side-group" key={group.section}>
          <p className="docs-side-head">{group.section}</p>
          <ul className="docs-side-list">
            {group.pages.map((page) => (
              <li key={page.href}>
                <Link
                  href={page.href}
                  className="docs-side-link"
                  aria-current={docsPageActive(current, page.href) ? "page" : undefined}
                >
                  {page.navLabel}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="docs-side-foot">
        Takes are opinions, not advice. Endorsement is not accuracy. Market data by{" "}
        <a href="https://www.coingecko.com" target="_blank" rel="noreferrer noopener">
          CoinGecko
        </a>
        .
      </p>
    </>
  );
}

export function DocsArticle({
  page,
  index,
  current,
}: {
  page: DocPage;
  index: SearchChunk[];
  current: string;
}) {
  const headings = docHeadings(page);
  const { prev, next } = neighbours(page.href);
  const sectionLabel = page.section;
  const mobileCurrent = headings.find((heading) => heading.depth === 2)?.id;

  return (
    <div className="docs">
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
      <link
        rel="stylesheet"
        precedence="default"
        href="https://fonts.googleapis.com/css2?family=Newsreader:ital,opsz,wght@0,6..72,300..600;1,6..72,300..500&family=Inter:wght@400;500;600&family=IBM+Plex+Mono:wght@400;500&display=swap"
      />

      <a className="d-skip" href="#doc-content">
        Skip to the content
      </a>

      <DocsHeader index={index} />

      <div className="docs-body">
        <nav className="docs-side" aria-label="Documentation">
          <SidebarList current={current} />
        </nav>

        <main className="docs-main" id="doc-content">
          <details className="docs-side-mobile">
            <summary>
              All pages
              {mobileCurrent ? <span className="docs-side-now"> · this page: {page.navLabel}</span> : null}
            </summary>
            <SidebarList current={current} />
          </details>

          <p className="docs-breadcrumb">
            <Link href="/docs">Docs</Link>
            <span aria-hidden="true"> / </span>
            {sectionLabel}
          </p>

          <h1 className="docs-title">{page.title}</h1>
          <p className="docs-lede">{page.lede}</p>
          <p className="docs-meta">
            <span className="docs-chip docs-chip-quiet">
              <i aria-hidden="true" />
              Devnet build
            </span>
            <span className="docs-meta-note">Read API v1, generated from the document this build serves</span>
          </p>

          <article className="docs-article">
            <DocBlocks blocks={page.blocks} />
          </article>

          <nav className="docs-prevnext" aria-label="Documentation pages">
            {prev ? (
              <Link className="docs-prevnext-link docs-prevnext-prev" href={prev.href}>
                <span className="docs-prevnext-label">Previous</span>
                <span className="docs-prevnext-title">{prev.navLabel}</span>
              </Link>
            ) : (
              <span />
            )}
            {next ? (
              <Link className="docs-prevnext-link docs-prevnext-next" href={next.href}>
                <span className="docs-prevnext-label">Next</span>
                <span className="docs-prevnext-title">{next.navLabel}</span>
              </Link>
            ) : (
              <span />
            )}
          </nav>
        </main>

        <aside className="docs-toc" aria-label="On this page">
          <p className="docs-toc-head">On this page</p>
          <ul className="docs-toc-list">
            {headings.map((heading) => (
              <li key={heading.id}>
                <a
                  className={heading.depth === 3 ? "docs-toc-link docs-toc-sub" : "docs-toc-link"}
                  href={`#${heading.id}`}
                >
                  {heading.text}
                </a>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}
