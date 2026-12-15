/**
 * The docs, checked where they can lie.
 *
 * Documentation drifts in three ways, and each has a case here:
 *
 *   1. structure: a duplicated heading id makes an anchor ambiguous, and a link
 *      to a page or anchor that does not exist is a dead end;
 *   2. the API reference: it is generated, so the risk is a route with no example
 *      or an example with no route, which a join check catches;
 *   3. the numbers and the program id: these are imported from the modules that
 *      enforce them, so a policy change breaks the build until the page quotes
 *      the new value.
 *
 * The rendered checks read the actual markup, so a page can still be structurally
 * valid and fail them (for example, if the sidebar stopped marking the current
 * page).
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DocsArticle } from "../../components/docs/docs-article";
import { DOC_PAGES, DOC_SECTIONS, docsIndex, neighbours, sectionedPages } from "./registry";
import { EXAMPLE_FOR, apiOperations, operationId } from "./content/api-reference";
import { CAPTURED } from "./examples";
import { parseInline } from "./inline";
import { searchDocs } from "./search";
import { blockText, docHeadings, type DocBlock } from "./types";
import { POLICY_VERSION } from "../evaluate";
import {
  DISPUTE_WINDOW_MS,
  LEDGER_POLICY,
  MAX_CUTOFF_MS,
  RAKE_BPS,
  UNITS_PER_AMOUNT,
} from "../pool-ledger";
import { TAKE_ATTESTATION_SCHEMA_VERSION } from "../attestation";

const GLOBAL_INDEX = docsIndex();

function pageBySlug(slug: string) {
  const page = DOC_PAGES.find((candidate) => candidate.slug === slug);
  assert.ok(page, `no page with slug ${slug}`);
  return page;
}

function pageText(slug: string): string {
  const page = pageBySlug(slug);
  return page.blocks
    .map((block) => blockText(block))
    .concat([page.title, page.lede])
    .join(" ");
}

/** Every string in a page, so a scan sees copy inside tables and notes too. */
function stringsIn(blocks: DocBlock[]): string[] {
  const out: string[] = [];
  for (const block of blocks) {
    out.push(blockText(block));
    if (block.kind === "fields") {
      out.push(...block.items.flatMap((item) => [item.name, item.value]));
    }
    if (block.kind === "cards") {
      out.push(...block.items.flatMap((item) => [item.title, item.body]));
    }
    if (block.kind === "api") {
      out.push(...block.parameters.map((param) => param.description));
      out.push(...block.statuses.map((status) => status.description));
    }
  }
  return out;
}

test("every page has a unique slug, href and title", () => {
  const slugs = DOC_PAGES.map((page) => page.slug);
  const hrefs = DOC_PAGES.map((page) => page.href);
  assert.equal(new Set(slugs).size, slugs.length, "two pages share a slug");
  assert.equal(new Set(hrefs).size, hrefs.length, "two pages share an href");
  for (const page of DOC_PAGES) {
    assert.ok(page.title.trim().length > 0, `${page.slug} has no title`);
    assert.ok(page.lede.trim().length > 0, `${page.slug} has no lede`);
    assert.equal(page.href, page.slug ? `/docs/${page.slug}` : "/docs");
  }
});

test("headings are unique, linkable ids and the on-this-page list has them all", () => {
  for (const page of DOC_PAGES) {
    const headings = docHeadings(page);
    const ids = headings.map((heading) => heading.id);
    assert.equal(new Set(ids).size, ids.length, `${page.slug} repeats a heading id`);
    assert.ok(headings.length > 0, `${page.slug} has no headings`);
    for (const heading of headings) {
      assert.match(heading.id, /^[a-z0-9]+(-[a-z0-9]+)*$/, `${page.slug}#${heading.id} is not a link-safe id`);
    }
  }
});

test("every internal link points at a page and an anchor that exist", () => {
  const anchorsByHref = new Map(DOC_PAGES.map((page) => [page.href, new Set(docHeadings(page).map((h) => h.id))]));
  for (const page of DOC_PAGES) {
    const strings = stringsIn(page.blocks).flatMap((text) => parseInline(text));
    const cards = page.blocks.flatMap((block) => (block.kind === "cards" ? block.items : []));
    for (const token of strings) {
      if (token.kind !== "link") continue;
      if (/^https?:\/\//.test(token.href)) continue;
      assert.ok(token.href.startsWith("/"), `${page.slug} links to a relative path: ${token.href}`);
      const [path, anchor] = token.href.split("#");
      if (!path.startsWith("/docs")) continue;
      const anchors = anchorsByHref.get(path);
      assert.ok(anchors, `${page.slug} links to ${path}, which is not a docs page`);
      if (anchor) assert.ok(anchors.has(anchor), `${page.slug} links to ${path}#${anchor}, which has no heading`);
    }
    for (const card of cards) {
      assert.ok(anchorsByHref.has(card.href), `${page.slug} card points at ${card.href}, which is not a docs page`);
    }
  }
});

test("no delivered docs copy uses an em dash", () => {
  for (const page of DOC_PAGES) {
    const text = [page.title, page.lede, ...stringsIn(page.blocks)].join("\n");
    assert.equal(text.includes("\u2014"), false, `${page.slug} contains an em dash`);
  }
});

test("every code block names its language and is not empty", () => {
  for (const page of DOC_PAGES) {
    for (const block of page.blocks) {
      if (block.kind !== "code") continue;
      assert.ok(block.lang.trim().length > 0, `${page.slug} has a code block with no language`);
      assert.ok(block.code.trim().length > 0, `${page.slug} has an empty code block`);
    }
  }
});

test("the sidebar has every section and every page exactly once", () => {
  const groups = sectionedPages();
  assert.deepEqual(
    groups.map((group) => group.section),
    [...DOC_SECTIONS],
  );
  const listed = groups.flatMap((group) => group.pages.map((page) => page.slug));
  assert.deepEqual(listed, DOC_PAGES.map((page) => page.slug));
});

test("prev and next form one chain from the overview to the last page", () => {
  const first = DOC_PAGES[0];
  const last = DOC_PAGES[DOC_PAGES.length - 1];
  assert.equal(neighbours(first.href).prev, null);
  assert.equal(neighbours(last.href).next, null);
  for (let index = 0; index < DOC_PAGES.length - 1; index += 1) {
    assert.equal(neighbours(DOC_PAGES[index].href).next?.slug, DOC_PAGES[index + 1].slug);
    assert.equal(neighbours(DOC_PAGES[index + 1].href).prev?.slug, DOC_PAGES[index].slug);
  }
});

test("the search index covers every page and every search result stays in the docs", () => {
  for (const page of DOC_PAGES) {
    assert.ok(
      GLOBAL_INDEX.some((chunk) => chunk.href === page.href),
      `${page.slug} contributes nothing to the search index`,
    );
  }
  for (const chunk of GLOBAL_INDEX) {
    assert.ok(
      DOC_PAGES.some((page) => page.href === chunk.href),
      `a search chunk points outside the docs: ${chunk.href}`,
    );
  }
});

test("searching the docs returns docs, with an anchor, and nothing from the feed", () => {
  const hits = searchDocs("attestation", GLOBAL_INDEX);
  assert.ok(hits.length > 0, "a term the docs use heavily returns nothing");
  for (const hit of hits) {
    assert.match(hit.href, /^\/docs/);
  }
  assert.ok(
    hits.some((hit) => hit.href.includes("#")),
    "results should land on the section that matched",
  );

  const toolHits = searchDocs("get_token_feed", GLOBAL_INDEX);
  assert.ok(toolHits.length > 0, "a tool name is not searchable");
  assert.ok(toolHits.some((hit) => hit.href.startsWith("/docs/quickstart/agent")));

  assert.deepEqual(searchDocs("a", GLOBAL_INDEX), [], "one character is not a query");
  assert.deepEqual(searchDocs("   ", GLOBAL_INDEX), []);
});

test("every operation in the OpenAPI document has an example and a section", () => {
  const operations = apiOperations();
  assert.ok(operations.length >= 17, "the document lost operations");

  const page = pageBySlug("api");
  const renderedIds = new Set(
    page.blocks.filter((block) => block.kind === "api").map((block) => (block.kind === "api" ? block.id : "")),
  );

  for (const { method, path } of operations) {
    const key = `${method} ${path}`;
    const exampleId = EXAMPLE_FOR[key];
    assert.ok(exampleId, `${key} has no example mapping`);
    assert.ok(CAPTURED[exampleId], `${key} maps to ${exampleId}, which was never captured`);
    assert.equal(
      CAPTURED[exampleId].method,
      method,
      `${key} maps to a capture made with ${CAPTURED[exampleId].method}`,
    );
    const pattern = new RegExp(`^${path.replace(/\{[^}]+\}/g, "[^/?#]+").replace(/\?/g, "\\?")}$`);
    assert.match(
      CAPTURED[exampleId].path.split("?")[0],
      pattern,
      `${key} maps to a capture of ${CAPTURED[exampleId].path}`,
    );
    assert.ok(renderedIds.has(operationId(method, path)), `${key} is missing from the reference page`);
  }

  // And the other direction: no captured call is orphaned, and no example id lingers.
  const mapped = new Set(Object.values(EXAMPLE_FOR));
  for (const exampleId of mapped) {
    assert.ok(CAPTURED[exampleId], `EXAMPLE_FOR names ${exampleId}, which does not exist`);
  }
  // Registration and key issuance live on the application's own routes, not on
  // `/api/v1`, so they are rendered by the agent quickstart instead of the
  // reference. That is still a render, and it is checked as one.
  const agentPage = pageBySlug("quickstart/agent");
  const agentText = stringsIn(agentPage.blocks).join("\n");
  for (const exampleId of Object.keys(CAPTURED)) {
    if (mapped.has(exampleId)) continue;
    assert.ok(
      agentText.includes(CAPTURED[exampleId].request),
      `${exampleId} was captured but nothing renders it`,
    );
  }
});

test("the reference takes auth from the document, not from a guess", () => {
  const page = pageBySlug("api");
  const apiBlocks = page.blocks.filter((block) => block.kind === "api");
  for (const block of apiBlocks) {
    if (block.kind !== "api") continue;
    if (block.method === "GET") assert.equal(block.auth, "none", `${block.method} ${block.path} claims auth`);
    if (block.path.endsWith("/endorse") || block.path.endsWith("/challenges")) {
      assert.match(block.auth, /write:engagement/);
    }
    if (block.path === "/api/v1/takes" || block.path.endsWith("/fork")) {
      assert.match(block.auth, /write:takes/);
    }
    assert.ok(block.response.code.length > 0, `${block.path} has no captured response`);
    assert.ok(block.request?.code.length, `${block.path} has no captured request`);
  }
});

test("the pages quote the policy constants they claim to quote", () => {
  const concepts = pageText("concepts");
  assert.ok(concepts.includes(POLICY_VERSION), `concepts does not name ${POLICY_VERSION}`);
  assert.ok(concepts.includes(LEDGER_POLICY), `concepts does not name ${LEDGER_POLICY}`);
  assert.ok(concepts.includes(TAKE_ATTESTATION_SCHEMA_VERSION), "concepts does not name the attestation schema");
  assert.ok(concepts.includes(`${RAKE_BPS / 100}%`), "concepts does not state the rake");
  assert.ok(concepts.includes(`${DISPUTE_WINDOW_MS / 3_600_000} hours`), "concepts does not state the dispute window");
  assert.ok(concepts.includes(`${MAX_CUTOFF_MS / 3_600_000} hours`), "concepts does not state the cutoff ceiling");
  assert.ok(concepts.includes(`${UNITS_PER_AMOUNT}`), "concepts does not state the ledger precision");
});

test("the contract page quotes the program id that the program declares", () => {
  const rust = readFileSync(new URL("../../programs/take_attestation/src/lib.rs", import.meta.url), "utf8");
  const declared = rust.match(/declare_id!\("([1-9A-HJ-NP-Za-km-z]{32,44})"\)/);
  assert.ok(declared, "the program does not declare an id");
  const contract = pageText("contract");
  assert.ok(contract.includes(declared[1]), `contract page does not name ${declared[1]}`);
});

test("no page prints a registry install for a package that is not on the registry", () => {
  // The npm registry answers `{"error":"Not found"}` for `@token-commons/mcp`, so
  // `npx @token-commons/mcp` is a copy-paste command that fails. The quickstart
  // installs from the checkout and says the package is unpublished, and no page,
  // nor the host configuration block, offers the registry name as a command.
  for (const page of DOC_PAGES) {
    for (const block of page.blocks) {
      if (block.kind !== "code") continue;
      assert.doesNotMatch(
        block.code,
        /(npx|npx -y|npm (install|exec) (--yes )?)@token-commons\/mcp/,
        `${page.slug} prints a registry install for the unpublished package: ${block.code}`,
      );
      assert.doesNotMatch(
        block.code,
        /"@token-commons\/mcp"/,
        `${page.slug} names the unpublished package inside a command block: ${block.code}`,
      );
    }
  }

  const quickstart = pageBySlug("quickstart/agent");
  const codes = quickstart.blocks.flatMap((block) => (block.kind === "code" ? [block.code] : []));
  const firstBash = codes[0];
  assert.match(firstBash, /cd mcp && npm install/, "the first command is the checkout install");
  assert.match(firstBash, /node mcp\/bin\/token-commons-mcp\.js/, "the first command runs the file that exists");

  const text = pageText("quickstart/agent");
  assert.match(text, /not on npm yet/, "the page says the package is unpublished");
  assert.match(text, /Not found/, "the page names the registry's answer");
});

test("the quickstart's tool count is the rows it lists and the tools the package declares", () => {
  // The page printed "seven read tools" over a table of seven while `mcp/src/tools.js`
  // declared eight: a count a reader can check against the source, and it was wrong.
  const page = pageBySlug("quickstart/agent");
  const table = page.blocks.find((block) => block.kind === "table" && block.head[0] === "Tool");
  assert.ok(table && table.kind === "table", "the quickstart lists the read tools");
  const packageSource = readFileSync(new URL("../../mcp/src/tools.js", import.meta.url), "utf8");
  const declared = [...packageSource.matchAll(/^\s+name: "([a-z_]+)",$/gm)].map((m) => m[1]);

  assert.equal(table.rows.length, declared.length, "one table row per declared tool");
  const words = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
  assert.match(
    pageText("quickstart/agent"),
    new RegExp(`\\b${words[declared.length]}\\b read tools`),
    `the page states ${declared.length} read tools`,
  );
  for (const row of table.rows) {
    const name = row[0].replace(/`/g, "").trim();
    assert.ok(declared.includes(name), `${name} is listed in the table and not declared in the package`);
  }
});

test("the overview explains the product before it explains a Take", () => {
  const overview = pageBySlug("");
  const firstParagraph = overview.blocks.find((block) => block.kind === "p");
  assert.ok(firstParagraph && firstParagraph.kind === "p");
  assert.match(firstParagraph.text, /Token Commons is a Solana-native market network/);
});

test("a rendered page carries the sidebar, the current marker, the anchors and the pager", () => {
  const page = pageBySlug("concepts");
  const html = renderToStaticMarkup(
    createElement(DocsArticle, { page, index: GLOBAL_INDEX, current: page.href }),
  );
  assert.match(html, /aria-current="page" href="\/docs\/concepts">Concepts</);
  assert.match(html, /On this page/);
  assert.match(html, /id="evaluation-policy"/);
  assert.match(html, /href="#evaluation-policy"/);
  assert.match(html, /Previous/);
  assert.match(html, /Next/);
  assert.match(html, /Skip to the content/);
  // The heading appears twice: once as the heading, once in the on-this-page rail.
  assert.equal((html.match(/id="evaluation-policy"/g) ?? []).length, 1);
});

test("the API reference renders one section per operation with method chips", () => {
  const page = pageBySlug("api");
  const html = renderToStaticMarkup(
    createElement(DocsArticle, { page, index: GLOBAL_INDEX, current: page.href }),
  );
  const operations = apiOperations();
  for (const { method, path } of operations) {
    assert.ok(html.includes(`id="${operationId(method, path)}"`), `${method} ${path} is not anchored`);
  }
  assert.equal((html.match(/d-method d-method-/g) ?? []).length, operations.length);
});
