/**
 * Rule 9 across every route in the ceramic shell, not one page at a time.
 *
 * Page one shipped with a hand-written list of twelve files to scan. The list
 * was the bug: it only knew about the files someone remembered to add, so the
 * token page could carry a dash and the guard still passed. This scan derives
 * its file set from the route list itself:
 *
 *   1. every `page.tsx` under the app group whose URL sits under a route in
 *      `CERAMIC_SHELL_ROUTES`;
 *   2. every module that page imports, transitively, inside this repository;
 *   3. the seeded prose, which becomes Take bodies and is never imported by a
 *      page, so no import walk can reach it.
 *
 * A page added to the shell is scanned the moment it is listed. The rendered
 * assertions at the end cover the other path a dash takes: data, including a
 * provider's own description, which is quoted and excluded by name rather than
 * rewritten.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TokenPageBody } from "../components/ceramic/token-page-view";
import { TokenIndexBody } from "../components/ceramic/token-index-view";
import { AppHeader } from "../components/ceramic/app-header";
import { AppFooter } from "../components/ceramic/app-footer";
import { LandingPageBody } from "../components/ceramic/landing-page";
import { SectionRail } from "../components/ceramic/section-rail";
import { DocsHeader } from "../components/docs/docs-header";
import { assembleLanding, type LandingInput } from "./landing";
import { APP_SECTIONS, CERAMIC_SHELL_ROUTES, HEADER_SECTIONS, sectionActive } from "./shell-routes";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { EM_DASH, emDashCopyLines, emDashCount, renderedEmDashes, stripProviderQuotes } from "./copy-guard";
import { assembleTokenPage } from "./token-page";
import { assembleTokenIndex, type TokenIndexRead } from "./token-index";
import type { RecordCounts } from "./counts";

const ROOT = process.cwd();

/** Every page in the app group, with the URL pattern its path implies. */
function appPages(): { file: string; pattern: string }[] {
  const out: { file: string; pattern: string }[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        walk(path);
      } else if (entry.name === "page.tsx") {
        const url = relative(join(ROOT, "app"), path)
          .replace(/\\/g, "/")
          .replace(/\/?page\.tsx$/, "")
          .split("/")
          .filter((segment) => segment.length > 0 && !segment.startsWith("("))
          // A dynamic segment keeps its own brackets; a route group is dropped.
          ;
        out.push({ file: path, pattern: `/${url.join("/")}` });
      }
    }
  };
  walk(join(ROOT, "app"));
  return out;
}

/** A page belongs to the shell when its URL sits at or under a shell route. */
function shellPages(): { file: string; pattern: string }[] {
  return appPages().filter((page) =>
    CERAMIC_SHELL_ROUTES.some(
      (route) => page.pattern === route || page.pattern.startsWith(`${route}/`),
    ),
  );
}

const IMPORT = /(?:from\s+|import\()\s*["']([^"']+)["']/g;

/** One import specifier resolved to a file in this repository, or null. */
function resolveImport(spec: string, from: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(ROOT, spec.slice(2));
  else if (spec.startsWith("./") || spec.startsWith("../")) base = resolve(dirname(from), spec);
  else return null;

  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, `${base}.css`, join(base, "index.ts"), join(base, "index.tsx")]) {
    if (!existsSync(candidate)) continue;
    const info = statSync(candidate);
    if (info.isFile()) return candidate;
  }
  return null;
}

/** Every repository module reachable from a page, the page included. */
function reachableModules(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.(ts|tsx|css)$/.test(file) || /\.test\.(ts|tsx)$/.test(file)) continue;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT)) {
      const next = resolveImport(match[1], file);
      if (next) queue.push(next);
    }
  }
  return [...seen];
}

test("every page in the ceramic shell is found by the scan", () => {
  const pages = shellPages();
  assert.ok(pages.length >= 13, `expected thirteen rebuilt page routes, found ${pages.length}`);
  const patterns = pages.map((p) => p.pattern).sort();
  assert.deepEqual(patterns, [
    "/agent/[agentId]",
    "/agent/new",
    "/feed",
    "/moderation",
    "/new",
    "/notifications",
    "/onboarding",
    "/search",
    "/take/[takeId]",
    "/token/[network]/[address]",
    "/tokens",
    "/u/[handle]",
    "/vault",
    "/wallet",
  ]);
});

test("no module a shell page imports carries an em dash in copy", () => {
  const offenders: string[] = [];
  let scanned = 0;
  for (const page of shellPages()) {
    for (const file of reachableModules(page.file)) {
      if (!/\.(ts|tsx|css)$/.test(file)) continue;
      scanned += 1;
      const lines = emDashCopyLines(readFileSync(file, "utf8"));
      if (lines.length > 0) {
        offenders.push(`${relative(ROOT, file)}:${lines.join(",")}`);
      }
    }
  }
  assert.ok(scanned > 10, `expected to scan the page surface, scanned ${scanned}`);
  assert.deepEqual(offenders, [], `em dash in copy at: ${offenders.join("; ")}`);
});

test("the seeded prose that becomes Take bodies carries no em dash", () => {
  // These two files write the demo Takes. They are data by the time a page
  // reads them, so an import walk never reaches them and the guard has to name
  // them. A dash here is rendered on the feed and on the token page alike.
  const offenders: string[] = [];
  for (const file of ["scripts/seed.ts", "lib/seed-timeline.ts"]) {
    const lines = emDashCopyLines(readFileSync(join(ROOT, file), "utf8"));
    if (lines.length > 0) offenders.push(`${file}:${lines.join(",")}`);
  }
  assert.deepEqual(offenders, [], `em dash in seeded prose at: ${offenders.join("; ")}`);
});

/* ------------------------------------------------------------- rendered pages */

const NOW = Date.parse("2026-12-15T05:00:00Z");

function tokenRead(): TokenIndexRead {
  return {
    token: {
      id: "tok_JUP",
      network: "solana-mainnet-beta",
      address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      symbol: "JUP",
      name: "Jupiter",
      coingecko_id: "jupiter-exchange-solana",
      decimals: 6,
      metadata_source: "coingecko",
      is_demo: false,
      asset_class: "crypto",
      underlying_symbol: null,
    },
    payload: null,
    observedAt: null,
    retrievedAt: null,
    provider: null,
    pool: null,
    openTakes: 0,
    resolvedTakes: 0,
    totalTakes: 0,
    forks: 0,
    revisions: 0,
    lastTakeAt: null,
  };
}

const EMPTY_COUNTS: RecordCounts = {
  instruments: {
    stored: 1,
    devnet: 0,
    market: 1,
    equities: 0,
    crypto: 1,
    unreadable: 1,
    withRead: 0,
    withPoolRead: 0,
  },
  takes: {
    roots: 0,
    forks: 0,
    revisions: 0,
    onRecord: 0,
    open: 0,
    openRoots: 0,
    resolved: 0,
    withdrawn: 0,
    superseded: 0,
    challenges: 0,
    replies: 0,
  },
};

const indexView = {
  ...assembleTokenIndex([tokenRead()], EMPTY_COUNTS),
  error: null,
} as unknown as Parameters<typeof TokenIndexBody>[0]["view"];

const tokenView = assembleTokenPage({
  takeCounts: EMPTY_COUNTS.takes,
  token: tokenRead().token,
  nowMs: NOW,
  market: {
    provider: "CoinGecko",
    freshness: "unavailable",
    retrievedAt: null,
    observedAt: null,
    error: null,
    priceUsd: null,
    change24hPct: null,
    change7dPct: null,
    marketCapUsd: null,
    volume24hUsd: null,
  },
  series: [],
  seriesNote: null,
  takes: [],
  counts: { rootTakes: 0, events: 0, marketUpdates: 0, marketDays: 0, challenges: 0, forks: 0, endorsements: 0 },
  evaluations: new Map(),
  pots: new Map(),
  timeline: [],
  marketRowsOmitted: 0,
  marketPopulations: { readDays: 0, fixtureDays: 0 },
  pools: {
    provider: "GeckoTerminal",
    sourceEndpoint: null,
    freshness: "unavailable",
    retrievedAt: null,
    deepestPool: null,
    pools: [],
    error: null,
  },
  wrapper: null,
  profile: null,
  sort: "latest",
});

const conviction = {
  window: { kind: 30, label: "last 30 days", startIso: "2026-11-16T00:00:00.000Z", endIso: "2026-12-15T00:00:00.000Z", days: 30, truncatedToHistory: false },
  empty: true,
  emptyReason: "no observations in this window",
  daily: [],
  counts: { takes: 0, endorsements: 0, challenges: 0, forks: 0 },
  price: null,
  engagement: null,
  omitted: [],
} as never;

test("the rendered shell pages carry no em dash of our own", () => {
  const feed = renderToStaticMarkup(
    createElement(TokenIndexBody, { view: indexView, query: { q: "", klass: "all", sort: "activity" } as never }),
  );
  const token = renderToStaticMarkup(
    createElement(TokenPageBody, { view: tokenView, conviction, nowMs: NOW }),
  );
  assert.equal(renderedEmDashes(feed), 0, "em dash on the feed");
  assert.equal(renderedEmDashes(token), 0, "em dash on the token page");
});

test("a quoted provider description is excluded from the rule, not edited into it", () => {
  // The xStocks description published by CoinGecko contains dashes. Rewriting a
  // vendor's sentence to satisfy our punctuation would misquote it, so the block
  // is marked as a quotation and the guard steps over it.
  const quoted = "It has been complicated, costly, and \u2014 for millions \u2014 out of reach.";
  const markup = `<p>Ours, no dash.</p><blockquote data-provider-quote="coingecko">${quoted}<cite>quoted from the provider</cite></blockquote>`;
  assert.equal(emDashCount(markup), 2, "the quotation does contain the dash");
  assert.equal(renderedEmDashes(markup), 0, "and the guard excludes exactly that block");
  assert.ok(stripProviderQuotes(markup).includes("Ours"), "our own copy is still scanned");
});

test("the guard fails on a dash in our own copy", () => {
  const bad = `<p>It is a wrapper basis \u2014 two issuers, two custody arrangements.</p>`;
  assert.equal(renderedEmDashes(bad), 1);
  assert.deepEqual(emDashCopyLines('const copy = "one \u2014 two";'), [1]);
  assert.deepEqual(emDashCopyLines("// a comment — with a dash"), []);
  assert.equal(EM_DASH, "\u2014");
});

/* ------------------------------------------------- a way home from every page */

/**
 * The owner found this by clicking the wordmark and getting nothing, so the guard
 * is a render and a read of the hrefs rather than an assertion about a string.
 *
 * The defect it exists for: the wordmark pointed at `/feed`, which is also the
 * first section in the header's own nav, and no section resolved to `/` at all,
 * so a reader inside the shell had no control that returned them to the page
 * that says what the product is. Both halves are asserted below, and the third
 * test generalises the first: no header may send its wordmark to a page its own
 * nav already carries, because that click can only reload what is on screen.
 */

const stubRouter = {
  push: () => {},
  replace: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
  prefetch: () => {},
} as never;

function anchors(markup: string): { href: string; className: string }[] {
  return (markup.match(/<a\b[^>]*>/g) ?? []).map((tag) => ({
    href: tag.match(/href="([^"]*)"/)?.[1] ?? "",
    className: tag.match(/class="([^"]*)"/)?.[1] ?? "",
  }));
}

const appHeader = (current: string) =>
  renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: stubRouter },
      createElement(AppHeader, { current }),
    ),
  );

test("the rail carries a way out to the landing page", () => {
  const homes = APP_SECTIONS.filter((section) => section.href === "/");
  assert.equal(homes.length, 1, "exactly one section resolves to /");
  assert.equal(APP_SECTIONS[0].href, "/", "and it is the first the rail lists");
  assert.equal(homes[0].group, "read");
  assert.ok(homes[0].note.trim().length > 0, "the rail prints a note beside it");
  assert.equal(sectionActive("/", "/"), true, "it marks itself current on the landing page");
  assert.equal(sectionActive("/feed", "/"), false, "and on no page inside the shell");
  assert.ok(
    !(HEADER_SECTIONS as readonly string[]).includes("/"),
    "the header nav keeps the three sections it shows",
  );
});

test("the wordmark leads home from every page in the shell", () => {
  for (const current of ["/feed", "/tokens", "/search", "/vault", ""]) {
    const brand = anchors(appHeader(current)).find((a) => a.className.includes("cja-brand"));
    assert.ok(brand, `no wordmark rendered for ${current || "a page with no path"}`);
    assert.equal(brand.href, "/", `the wordmark on ${current} points at ${brand.href}`);
  }
});

test("no header's wordmark points at a page its own nav carries", () => {
  const headers: [string, string][] = [
    ["the app header", appHeader("/feed")],
    ["the docs header", renderToStaticMarkup(createElement(DocsHeader, { index: [] }))],
  ];
  for (const [name, markup] of headers) {
    const links = anchors(markup).filter((a) => a.href.startsWith("/"));
    const brand = links.find((a) => a.className.includes("brand"));
    assert.ok(brand, `${name} has no wordmark`);
    const nav = links.filter((link) => link !== brand).map((link) => link.href);
    assert.ok(
      !nav.includes(brand.href),
      `${name} sends its wordmark to ${brand.href}, which its own nav already carries`,
    );
  }
});

test("the docs header keeps one explicit way back into the app", () => {
  const intoApp = anchors(renderToStaticMarkup(createElement(DocsHeader, { index: [] })))
    .map((a) => a.href)
    .filter((href) =>
      CERAMIC_SHELL_ROUTES.some((route) => href === route || href.startsWith(`${route}/`)),
    );
  assert.ok(intoApp.length >= 1, "no link in the docs header returns to a page in the shell");
});

/* ---------------------------------------------- a way into the documentation */

/**
 * The docs were written, published and serving at `/docs` while nothing in the
 * product linked to them, so the owner concluded they had been lost. Typing the
 * URL was the only way in. Reading found this class of defect three times and a
 * test found it never, so the guard renders the surfaces a reader starts from
 * and reads their anchors rather than asserting that a string exists somewhere.
 *
 * The landing page is rendered from the same assembler a request uses, with an
 * empty record: the link is chrome and must be there whether or not the database
 * answered.
 */
const EMPTY_LANDING: LandingInput = {
  snapshots: [],
  takes: [],
  counts: {
    instruments: {
      stored: 0,
      devnet: 0,
      market: 0,
      equities: 0,
      crypto: 0,
      unreadable: 0,
      withRead: 0,
      withPoolRead: 0,
    },
    takes: {
      roots: 0,
      forks: 0,
      revisions: 0,
      onRecord: 0,
      open: 0,
      openRoots: 0,
      resolved: 0,
      withdrawn: 0,
      superseded: 0,
      challenges: 0,
      replies: 0,
    },
  },
  pools: [],
  closes: new Map(),
  recordedSettlement: null,
  pots: new Map(),
  nowMs: NOW,
};

test("the rail, the app footer and the landing page each carry a link to /docs", () => {
  const surfaces: [string, string][] = [
    ["the rail", renderToStaticMarkup(createElement(SectionRail, { current: "/feed" }))],
    ["the app footer", renderToStaticMarkup(createElement(AppFooter))],
    [
      "the landing page",
      renderToStaticMarkup(createElement(LandingPageBody, { view: assembleLanding(EMPTY_LANDING) })),
    ],
  ];
  for (const [name, markup] of surfaces) {
    assert.ok(
      anchors(markup).some((anchor) => anchor.href === "/docs"),
      `${name} carries no link to /docs, so the documentation is reachable only by typing the URL`,
    );
  }
});

test("docs is one entry in the rail and stays out of the header nav", () => {
  const docs = APP_SECTIONS.filter((section) => section.href === "/docs");
  assert.equal(docs.length, 1, "the rail lists Docs once");
  assert.equal(docs[0].group, "read");
  assert.ok(docs[0].note.trim().length > 0, "the rail prints a note beside it");
  assert.ok(
    !(HEADER_SECTIONS as readonly string[]).includes("/docs"),
    "the header nav keeps the three sections it shows",
  );
});
