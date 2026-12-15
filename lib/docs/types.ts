/**
 * The documentation content model.
 *
 * The docs at `/docs` have three consumers of the same facts: the page renderer,
 * the on-this-page list, and the docs search index. If each read a different
 * source they would drift the first time a heading moved. So a page is data, and
 * everything below is derived from that data:
 *
 *   - `docHeadings` feeds the on-this-page rail and the anchor links;
 *   - `searchChunks` feeds the search box, scoped to `/docs`;
 *   - the renderer in `components/docs/doc-render.tsx` paints it.
 *
 * Content is written as blocks rather than markdown so nothing has to parse
 * markdown at request time, and so a test can assert a page's structure (every
 * heading id unique, every code block labelled) without a browser.
 */

export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "link"; text: string; href: string };

/**
 * One API operation, generated from `lib/api/openapi.ts` plus a captured
 * example. It is its own block kind because it carries structure the other
 * blocks do not: a method, a path, auth, parameters and the status codes.
 */
export interface ApiBlock {
  kind: "api";
  method: string;
  path: string;
  id: string;
  summary: string;
  /** "none" for the public reads, otherwise the scope name. */
  auth: string;
  description?: string;
  parameters: { name: string; where: string; required: boolean; description: string }[];
  statuses: { status: string; description: string }[];
  request?: { lang: string; code: string };
  response: { lang: string; code: string; status: string };
}

export type DocBlock =
  | { kind: "p"; text: string }
  | { kind: "h2"; id: string; text: string }
  | { kind: "h3"; id: string; text: string }
  | { kind: "code"; lang: string; label?: string; code: string }
  | { kind: "list"; ordered?: boolean; items: string[] }
  | { kind: "steps"; items: { title: string; body: string }[] }
  | { kind: "table"; head: string[]; rows: string[][]; caption?: string }
  | { kind: "fields"; items: { name: string; value: string }[]; caption?: string }
  | { kind: "note"; tone: "info" | "warn"; title?: string; text: string }
  | { kind: "cards"; items: { title: string; body: string; href: string }[] }
  | { kind: "image"; src: string; alt: string; caption?: string }
  | ApiBlock;

export interface DocPage {
  /** URL segment after `/docs`. The overview is the empty path. */
  slug: string;
  /** The href as a reader sees it, always `/docs` or `/docs/<slug>`. */
  href: string;
  title: string;
  /** Shorter name for the sidebar, where the full title does not fit. */
  navLabel: string;
  /** Sidebar group. */
  section: string;
  /** One sentence saying what the page answers. */
  lede: string;
  blocks: DocBlock[];
}

export interface DocHeading {
  id: string;
  text: string;
  depth: 2 | 3;
}

export interface SearchChunk {
  href: string;
  pageTitle: string;
  section: string;
  heading: string | null;
  anchor: string | null;
  text: string;
}

/** The text of a block, for the search index. Code is included: a reader searches tool names too. */
export function blockText(block: DocBlock): string {
  switch (block.kind) {
    case "p":
      return block.text;
    case "h2":
    case "h3":
      return block.text;
    case "code":
      return block.code;
    case "list":
      return block.items.join(" ");
    case "steps":
      return block.items.map((item) => `${item.title} ${item.body}`).join(" ");
    case "table":
      return [block.head.join(" "), ...block.rows.map((row) => row.join(" "))].join(" ");
    case "fields":
      return block.items.map((item) => `${item.name} ${item.value}`).join(" ");
    case "note":
      return [block.title ?? "", block.text].join(" ").trim();
    case "cards":
      return block.items.map((item) => `${item.title} ${item.body}`).join(" ");
    case "image":
      return [block.alt, block.caption ?? ""].join(" ").trim();
    case "api":
      return [
        `${block.method} ${block.path}`,
        block.summary,
        block.description ?? "",
        block.parameters.map((p) => `${p.name} ${p.description}`).join(" "),
        block.request?.code ?? "",
        block.response.code,
      ]
        .join(" ")
        .trim();
  }
}

/**
 * The headings a page shows in its on-this-page rail.
 *
 * API operations are headings too: an operation is the unit a reader links to on
 * a reference page, so it must be listed and anchorable like any `h2`.
 */
export function docHeadings(page: DocPage): DocHeading[] {
  const headings: DocHeading[] = [];
  for (const block of page.blocks) {
    if (block.kind === "h2") headings.push({ id: block.id, text: block.text, depth: 2 });
    else if (block.kind === "h3") headings.push({ id: block.id, text: block.text, depth: 3 });
    else if (block.kind === "api") {
      headings.push({ id: block.id, text: `${block.method} ${block.path}`, depth: 2 });
    }
  }
  return headings;
}

/**
 * Split a page into searchable sections: the text under one heading, or the
 * page's lede when nothing precedes the first heading.
 */
export function searchChunks(page: DocPage): SearchChunk[] {
  const chunks: SearchChunk[] = [];
  let heading: DocHeading | null = null;
  let buffer: string[] = [page.lede];

  const flush = () => {
    const text = buffer.join(" ").replace(/\s+/g, " ").trim();
    if (text) {
      chunks.push({
        href: page.href,
        pageTitle: page.title,
        section: page.section,
        heading: heading ? heading.text : null,
        anchor: heading ? heading.id : null,
        text,
      });
    }
    buffer = [];
  };

  for (const block of page.blocks) {
    const next = block.kind === "h2" || block.kind === "h3" || block.kind === "api" ? block : null;
    if (next) {
      flush();
      heading =
        next.kind === "api"
          ? { id: next.id, text: `${next.method} ${next.path}`, depth: 2 }
          : { id: next.id, text: next.text, depth: next.kind === "h2" ? 2 : 3 };
      buffer.push(heading.text);
      if (next.kind === "api") buffer.push(next.summary);
      continue;
    }
    buffer.push(blockText(block));
  }
  flush();
  return chunks;
}
