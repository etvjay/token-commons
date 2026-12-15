/**
 * The token index at `/tokens`, tested where it can lie.
 *
 * The page's whole job is to say what is stored and what is not, so every test
 * here is about a figure that could be invented: a token with no market read, a
 * token with no pool row, a token with no Takes, a filter that matches nothing,
 * a database with no rows, and a read that failed. Each one is rendered and read
 * as a person would read it, because a model that returns `null` and a page that
 * prints `$0.00` are the same bug seen from two ends.
 *
 * The other half is the shell: the wallet control is the app's real signature
 * flow and cannot be rendered in this harness, so its mount is read from source,
 * and the attributions are asserted in the markup the page composes.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  assembleTokenIndex,
  indexHref,
  parseIndexQuery,
  selectIndexRows,
  type IndexQuery,
  type TokenIndexLive,
  type TokenIndexRead,
} from "./token-index";
import { NOTIONAL_LABEL } from "./pool-view";
import {
  countInstruments,
  type InstrumentCounts,
  type RecordCounts,
  type TakeCounts,
} from "./counts";
import { APP_SECTIONS, CERAMIC_SHELL_ROUTES, HEADER_SECTIONS, sectionActive, usesCeramicShell } from "./shell-routes";
import { DataAttribution } from "../components/data-attribution";
import { IndexProvenance, TokenIndexBody } from "../components/ceramic/token-index-view";
import { SectionRail } from "../components/ceramic/section-rail";
import { AppFooter } from "../components/ceramic/app-footer";
import type { MarketSnapshotPayload } from "./coingecko";
import type { Token } from "./types";

const NOW = Date.parse("2026-12-15T05:00:00Z");
const GUARD = /\bshort(ing|ed|s)?\b(?!\w)/i;
const EM_DASH = /\u2014/;

function token(symbol: string, over: Partial<Token> = {}): Token {
  return {
    id: `tok_${symbol}`,
    network: "solana-mainnet-beta",
    address: `mint_${symbol}_address_000000000000000000`,
    symbol,
    name: `${symbol} name`,
    coingecko_id: `${symbol.toLowerCase()}-id`,
    decimals: 8,
    metadata_source: "coingecko",
    is_demo: false,
    asset_class: "tokenized_equity",
    underlying_symbol: symbol.replace(/x$|on$/, ""),
    ...over,
  };
}

function payload(over: Partial<MarketSnapshotPayload> = {}): MarketSnapshotPayload {
  return {
    id: "cg",
    symbol: "X",
    name: "X",
    current_price: 124.2,
    market_cap: 1_000_000,
    market_cap_rank: 1,
    fully_diluted_valuation: null,
    total_volume: 500_000,
    high_24h: 125,
    low_24h: 123,
    price_change_percentage_24h: -2.86,
    price_change_percentage_7d_in_currency: -6.65,
    circulating_supply: 1,
    total_supply: 1,
    max_supply: null,
    ath: 130,
    ath_change_percentage: -4,
    last_updated: "2026-12-15T03:35:56Z",
    ...over,
  };
}

function read(over: Partial<TokenIndexRead> & { token: Token }): TokenIndexRead {
  return {
    payload: payload(),
    observedAt: "2026-12-15T03:34:40Z",
    retrievedAt: "2026-12-15T03:35:56Z",
    provider: "CoinGecko",
    pool: {
      poolName: `${over.token.symbol} / USDC`,
      reserveUsd: 2_204_781,
      volume24hUsd: 1_874_914,
      provider: "GeckoTerminal",
      retrievedAt: "2026-12-15T03:35:56Z",
    },
    openTakes: 2,
    resolvedTakes: 0,
    totalTakes: 2,
    forks: 0,
    revisions: 0,
    lastTakeAt: "2026-12-15T04:30:00Z",
    ...over,
  };
}

const QUERY: IndexQuery = { klass: "all", sort: "activity", q: "" };

/**
 * The record's size, built from the fixture's own rows.
 *
 * The page reads these from `lib/counts.ts` over the whole table rather than from
 * the rows it displays, so the test has to supply them the same way. Building them
 * with the module's own pure function keeps the fixture honest: a row with no
 * usable read is the same kind of absence here as it is in the query.
 */
function factsFor(rows: TokenIndexRead[], over: Partial<TakeCounts> = {}): RecordCounts {
  const instruments: InstrumentCounts = countInstruments(
    rows.map((r) => ({
      network: r.token.network,
      assetClass: r.token.asset_class === "tokenized_equity" ? "tokenized_equity" : "crypto",
      currentPrice: r.payload?.current_price ?? null,
      retrievedAt: r.retrievedAt,
      hasPoolRead: r.pool !== null,
    })),
  );
  const takes: TakeCounts = {
    roots: rows.reduce((n, r) => n + r.totalTakes - r.forks - r.revisions, 0),
    forks: rows.reduce((n, r) => n + r.forks, 0),
    revisions: rows.reduce((n, r) => n + r.revisions, 0),
    onRecord: rows.reduce((n, r) => n + r.totalTakes, 0),
    open: rows.reduce((n, r) => n + r.openTakes, 0),
    openRoots: 0,
    resolved: rows.reduce((n, r) => n + r.resolvedTakes, 0),
    withdrawn: 0,
    superseded: 0,
    challenges: 0,
    replies: 0,
    ...over,
  };
  return { instruments, takes };
}

function indexOf(rows: TokenIndexRead[], facts: RecordCounts = factsFor(rows)) {
  return assembleTokenIndex(rows, facts);
}

function live(rows: TokenIndexRead[], over: Partial<TokenIndexLive> = {}): TokenIndexLive {
  const view = indexOf(rows);
  return { ...view, error: null, ...over };
}

const render = (view: TokenIndexLive, query: IndexQuery = QUERY) =>
  renderToStaticMarkup(
    createElement(
      TokenIndexBody,
      { view, query, nowMs: NOW },
      createElement(
        IndexProvenance,
        { facts: view.facts, capturedAt: view.capturedAt },
        createElement(DataAttribution, { source: "market", tone: "ceramic" }),
        createElement(DataAttribution, { source: "onchain", tone: "ceramic" }),
      ),
    ),
  );

/* ------------------------------------------------------------------ the model */

test("a stock token's change names its clock, and a crypto token's names its own", () => {
  const view = indexOf([
    read({ token: token("NVDAx") }),
    read({ token: token("JUP", { asset_class: "crypto", underlying_symbol: null }) }),
  ]);
  const equity = view.rows.find((r) => r.symbol === "NVDAx")!;
  const crypto = view.rows.find((r) => r.symbol === "JUP")!;
  assert.equal(equity.dayClock, "on-chain day");
  assert.equal(equity.weekClock, "on-chain 7 d");
  assert.equal(crypto.dayClock, "24 h");
  assert.equal(crypto.weekClock, "7 d");
  assert.equal(equity.dayChangePct, -2.86);
  assert.equal(equity.weekChangePct, -6.65);
});

test("a token with no stored read is named, and carries no figure at all", () => {
  const view = indexOf([read({ token: token("CRCLx"), payload: null, retrievedAt: null })]);
  const row = view.rows[0];
  assert.equal(row.read, null);
  assert.equal(row.priceUsd, null);
  assert.equal(row.dayChangePct, null);
  assert.equal(row.noReadWhy, "no stored market read");
  assert.equal(view.facts.instruments.withRead, 0);
  assert.equal(view.facts.instruments.unreadable, 1);
});

test("a stored read with no price is not a read, and says which part is missing", () => {
  const view = indexOf([read({ token: token("MSTRx"), payload: payload({ current_price: null }) })]);
  assert.equal(view.rows[0].read, null);
  assert.equal(view.rows[0].noReadWhy, "the stored read carries no price");
});

test("a fixture read is labelled a fixture and never a provider read", () => {
  const view = indexOf([read({ token: token("JUP"), provider: "demo-fixture" })]);
  assert.equal(view.rows[0].read!.fixture, true);
  assert.equal(view.rows[0].read!.provider, "demo-fixture");
});

test("a token with no pool row has no depth, and no depth is not a zero", () => {
  const view = indexOf([
    read({ token: token("CRCLx"), pool: null }),
    read({ token: token("TSLAx") }),
  ]);
  const crcl = view.rows.find((r) => r.symbol === "CRCLx")!;
  assert.equal(crcl.depth, null);
  assert.equal(view.facts.instruments.withPoolRead, 1);
  assert.equal(view.facts.instruments.market - view.facts.instruments.withPoolRead, 1);
  assert.equal(view.deepest?.symbol, "TSLAx");
});

test("with no pool read anywhere the page has no deepest pool to name", () => {
  const view = indexOf([read({ token: token("CRCLx"), pool: null })]);
  assert.equal(view.deepest, null);
});

test("unknowns sort last for every measure", () => {
  const rows = indexOf([
    read({ token: token("AAA"), payload: payload({ price_change_percentage_24h: 1 }), pool: null }),
    read({ token: token("BBB"), payload: payload({ price_change_percentage_24h: -9 }), pool: { poolName: "BBB / USDC", reserveUsd: 10, volume24hUsd: 1, provider: "GeckoTerminal", retrievedAt: "2026-12-15T03:35:56Z" } }),
    read({ token: token("CCC"), payload: null, retrievedAt: null, pool: { poolName: "CCC / USDC", reserveUsd: 5000, volume24hUsd: 1, provider: "GeckoTerminal", retrievedAt: "2026-12-15T03:35:56Z" } }),
  ]).rows;

  assert.deepEqual(
    selectIndexRows(rows, { ...QUERY, sort: "depth" }).rows.map((r) => r.symbol),
    ["CCC", "BBB", "AAA"],
  );
  assert.deepEqual(
    selectIndexRows(rows, { ...QUERY, sort: "move" }).rows.map((r) => r.symbol),
    ["BBB", "AAA", "CCC"],
  );
});

test("sorting by Takes counts open Takes, then the record behind them", () => {
  const rows = indexOf([
    read({ token: token("AAA"), openTakes: 1, totalTakes: 9 }),
    read({ token: token("BBB"), openTakes: 3, totalTakes: 3 }),
    read({ token: token("CCC"), openTakes: 1, totalTakes: 2 }),
  ]).rows;
  assert.deepEqual(
    selectIndexRows(rows, { ...QUERY, sort: "takes" }).rows.map((r) => r.symbol),
    ["BBB", "AAA", "CCC"],
  );
});

test("activity is the newest Take, pool read or market read, and it sorts first", () => {
  const rows = indexOf([
    read({ token: token("OLD"), lastTakeAt: "2026-11-01T00:00:00Z", pool: null, retrievedAt: "2026-11-02T00:00:00Z" }),
    read({ token: token("NEW"), lastTakeAt: "2026-12-15T04:00:00Z" }),
  ]).rows;
  assert.equal(rows.find((r) => r.symbol === "NEW")!.activityAt, "2026-12-15T04:00:00Z");
  assert.deepEqual(
    selectIndexRows(rows, { ...QUERY, sort: "activity" }).rows.map((r) => r.symbol),
    ["NEW", "OLD"],
  );
});

test("the search matches a symbol, a name and a mint, in any case", () => {
  const rows = indexOf([
    read({ token: token("NVDAx") }),
    read({ token: token("JUP", { name: "Jupiter", address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" }) }),
  ]).rows;
  const bySymbol = selectIndexRows(rows, { ...QUERY, q: "nvd" });
  assert.deepEqual(bySymbol.rows.map((r) => r.symbol), ["NVDAx"]);
  const byName = selectIndexRows(rows, { ...QUERY, q: "jupiter" });
  assert.deepEqual(byName.rows.map((r) => r.symbol), ["JUP"]);
  const byMint = selectIndexRows(rows, { ...QUERY, q: "jupyiwr" });
  assert.deepEqual(byMint.rows.map((r) => r.symbol), ["JUP"]);
  const none = selectIndexRows(rows, { ...QUERY, q: "zzzz" });
  assert.equal(none.rows.length, 0);
  assert.equal(none.total, 2);
});

test("the class filter counts the class before the search narrows it", () => {
  const rows = indexOf([
    read({ token: token("NVDAx") }),
    read({ token: token("JUP", { asset_class: "crypto", underlying_symbol: null }) }),
  ]).rows;
  const crypto = selectIndexRows(rows, { ...QUERY, klass: "crypto" });
  assert.deepEqual(crypto.rows.map((r) => r.symbol), ["JUP"]);
  assert.equal(crypto.inClass, 1);
  assert.equal(crypto.total, 2);
});

test("a view is a URL: the query keeps its other parts and drops the defaults", () => {
  const base: IndexQuery = { klass: "crypto", sort: "depth", q: "jup" };
  assert.equal(indexHref(base, {}), "/tokens?klass=crypto&sort=depth&q=jup");
  assert.equal(indexHref(base, { sort: "activity" }), "/tokens?klass=crypto&q=jup");
  assert.equal(indexHref(base, { klass: "all" }), "/tokens?sort=depth&q=jup");
  assert.equal(indexHref(base, { klass: "all", sort: "activity", q: "" }), "/tokens");
});

test("an unknown filter or sort falls back to the whole set, it does not throw", () => {
  assert.deepEqual(parseIndexQuery({ klass: "bogus", sort: "sideways", q: "  jup  " }), {
    klass: "all",
    sort: "activity",
    q: "jup",
  });
});

/* ------------------------------------------------------------- the page as read */

test("the page prints the day change with its clock, and the 7 day change with its own", () => {
  const html = render(live([read({ token: token("NVDAx") })]));
  assert.match(html, /-2\.86%/);
  assert.match(html, /on-chain day/);
  assert.match(html, /-6\.65%/);
  assert.match(html, /on-chain 7 d/);
  assert.match(html, /cja-tnum/, "figures are set in tabular numerals");
});

test("a token with no stored read prints the absence, never a price and never a zero", () => {
  const html = render(live([read({ token: token("CRCLx"), payload: null, retrievedAt: null, pool: null })]));
  assert.match(html, /no stored market read/);
  assert.match(html, /no pool read stored/);
  assert.doesNotMatch(html, /\$0\.00/);
  assert.doesNotMatch(html, /0\.00%/);
});

test("a token with no Takes says so and offers the first one", () => {
  const html = render(
    live([read({ token: token("TSLAx"), openTakes: 0, resolvedTakes: 0, totalTakes: 0, lastTakeAt: null })]),
  );
  assert.match(html, /no Takes yet/);
  assert.match(html, /Write the first one/);
  assert.match(html, /\/new\?token=tok_TSLAx/);
  assert.doesNotMatch(html, />0<\s*\/b>\s*<span>open/, "an empty count is not printed as a figure");
});

test("a row prints open Takes over the divisor they are open out of", () => {
  const html = render(live([read({ token: token("NVDAx"), openTakes: 3, resolvedTakes: 2, totalTakes: 5 })]));
  // One ratio, not two bare figures: a 3 beside a 2 read as two unrelated counts,
  // and neither said what either was a fraction of.
  assert.match(html, />3 open of 5 on record</);
  assert.doesNotMatch(html, />3<\/b>\s*<span>open/, "the numerator never prints without its divisor");
});

test("every market figure carries its own retrieval clock, and so does the depth", () => {
  const html = render(live([read({ token: token("NVDAx") })]));
  const stamps = html.match(/15 Dec 2026, 03:35 UTC/g) ?? [];
  assert.ok(stamps.length >= 2, `expected a clock on the market read and on the pool read, found ${stamps.length}`);
  assert.match(html, /via <a href="https:\/\/www\.coingecko\.com"[^>]*>CoinGecko<\/a>/);
  assert.match(html, /via <a href="https:\/\/www\.geckoterminal\.com"[^>]*>GeckoTerminal<\/a>/);
});

test("a fixture instrument says it is a fixture and does not claim a provider read", () => {
  const html = render(live([read({ token: token("JUP"), provider: "demo-fixture" })]));
  assert.match(html, /embedded app fixture/);
  assert.doesNotMatch(html, /via <a href="https:\/\/www\.coingecko\.com"/);
});

test("the two provider attributions are hyperlinked in the provenance line", () => {
  const html = render(live([read({ token: token("NVDAx") })]));
  assert.match(html, /Data provided by[\s\S]{0,160}CoinGecko/);
  assert.match(html, /On-chain data provided by[\s\S]{0,160}GeckoTerminal/);
  assert.ok(html.includes('href="https://www.coingecko.com/"'));
  assert.ok(html.includes('href="https://www.geckoterminal.com/"'));
});

test("the deepest stored pool is the page's one dark object, and it prints every digit", () => {
  const html = render(live([read({ token: token("NVDAx") })]));
  assert.match(html, /Deepest stored pool/);
  assert.match(html, /\$2,204,781/);
  assert.match(html, /On-chain data provided by/);
  assert.equal((html.match(/cj-dark/g) ?? []).length, 1, "one dark object per page");
});

test("with no pool read stored, the dark object says so instead of showing a depth", () => {
  const html = render(live([read({ token: token("CRCLx"), pool: null })]));
  assert.match(html, /no pool read is stored/);
  assert.doesNotMatch(html, /\$2,204,781/);
});

test("a filter that matches nothing names the filter, the search and the absence", () => {
  const html = render(
    live([read({ token: token("NVDAx") }), read({ token: token("JUP", { asset_class: "crypto", underlying_symbol: null }) })]),
    { ...QUERY, klass: "crypto", q: "zzzz" },
  );
  assert.match(html, /No token matches/);
  assert.match(html, /zzzz/);
  assert.match(html, /2 market instruments are stored/);
  assert.match(html, /1 of them passes the crypto contrast filter/);
  assert.match(html, /Show every token/);
  assert.doesNotMatch(html, /Deepest stored pool/, "a filtered-out view does not print objects from outside it");
});

test("an empty database prints one absence and no figure anywhere", () => {
  const html = render(live([]));
  assert.match(html, /No token is stored/);
  assert.match(html, /the token read returned no rows/);
  assert.doesNotMatch(html, /\$\d/);
  assert.doesNotMatch(html, /Data provided by/);
  assert.doesNotMatch(html, /Deepest stored pool/);
});

test("a failed read is not an empty table, and the page says which one happened", () => {
  const html = render(live([], { error: "the token read did not complete" }));
  assert.match(html, /The token read did not complete/);
  assert.match(html, /This is a failed read and not an empty table/);
  assert.doesNotMatch(html, /No token is stored/);
});

test("the page carries no em dash, no guarded word, and no bare notional amount", () => {
  const views = [
    ["full", live([read({ token: token("NVDAx") }), read({ token: token("JUP", { asset_class: "crypto", underlying_symbol: null }), pool: null })])],
    ["empty", live([])],
    ["failed", live([], { error: "the token read did not complete" })],
  ] as const;
  for (const [name, view] of views) {
    const html = render(view);
    assert.ok(!EM_DASH.test(html), `em dash in the ${name} page`);
    assert.equal((html.match(GUARD) ?? []).length, 0, `the guarded word appears in the ${name} page`);
    for (const match of html.matchAll(/notional/gi)) {
      const window = html.slice(match.index, match.index + 320);
      if (/\$\d/.test(window)) {
        assert.ok(window.includes(NOTIONAL_LABEL), `a notional amount printed without its sentence: ${window.slice(0, 120)}`);
      }
    }
  }
});

test("no copy claims custody, a guaranteed outcome or a share price", () => {
  const html = render(live([read({ token: token("NVDAx") })]));
  for (const phrase of [/\bwe hold\b/i, /\bguaranteed\b/i, /\bshare price\b/i, /\binsured\b/i]) {
    assert.doesNotMatch(html, phrase);
  }
});

/* ------------------------------------------------------- the shell and the page */

test("the shell applies to the rebuilt pages and to nothing that has not been rebuilt", () => {
  // The reader's feed first, then page one's market index, search, page two the
  // token record, page three the Take, page four the wallet, the first run and
  // the composer, page five a person's record, page six an agent's identity and
  // its registration, page seven the vault, page eight notifications, and the
  // moderator queue.
  // Every other interior route still wears the chrome it shipped with.
  assert.deepEqual(
    [...CERAMIC_SHELL_ROUTES],
    [
      "/feed",
      "/tokens",
      "/search",
      "/token",
      "/take",
      "/wallet",
      "/new",
      "/onboarding",
      "/u",
      "/agent",
      "/vault",
      "/notifications",
      "/moderation",
    ],
  );
  assert.equal(usesCeramicShell("/tokens"), true);
  assert.equal(usesCeramicShell("/tokens/"), true);
  assert.equal(usesCeramicShell("/search"), true, "search is a page in the shell");
  assert.equal(usesCeramicShell("/token/solana-mainnet-beta/x"), true);
  assert.equal(usesCeramicShell("/take/t1"), true);
  assert.equal(usesCeramicShell("/wallet"), true);
  assert.equal(usesCeramicShell("/new"), true);
  assert.equal(usesCeramicShell("/onboarding"), true);
  assert.equal(usesCeramicShell("/u/mira-okonjo"), true);
  assert.equal(usesCeramicShell("/vault"), true);
  assert.equal(usesCeramicShell("/notifications"), true);
  assert.equal(usesCeramicShell("/agent/agt_1"), true);
  assert.equal(usesCeramicShell("/agent/new"), true);
  assert.equal(usesCeramicShell("/"), false, "the landing page is not an interior route");
  assert.equal(usesCeramicShell(null), false);
});

test("the rail marks where the reader is and every section leads to a route", () => {
  const html = renderToStaticMarkup(createElement(SectionRail, { current: "/tokens" }));
  assert.match(html, /aria-current="page"/);
  assert.match(html, /aria-expanded="false"/, "the rail is collapsible below 1024");
  assert.match(html, /aria-controls="cja-rail-body"/);
  for (const section of APP_SECTIONS) {
    assert.ok(html.includes(`href="${section.href}"`), `${section.href} is missing from the rail`);
  }
  assert.equal(sectionActive("/tokens", "/tokens"), true);
  assert.equal(sectionActive("/new", "/tokens"), false);
});

test("the header keeps its primary sections inside the rail's own list", () => {
  for (const href of HEADER_SECTIONS) {
    assert.ok(
      APP_SECTIONS.some((s) => s.href === href),
      `${href} is in the header but not the rail, so a narrow screen would lose it`,
    );
  }
});

test("the footer carries both attribution links", () => {
  const html = renderToStaticMarkup(createElement(AppFooter));
  assert.ok(html.includes('href="https://www.coingecko.com"'));
  assert.ok(html.includes('href="https://www.geckoterminal.com"'));
  assert.match(html, /No funds are held or transferred/);
});

test("the page mounts both attributions and the real wallet control", () => {
  const page = readFileSync(join(process.cwd(), "app/(app)/tokens/page.tsx"), "utf8");
  assert.match(page, /<DataAttribution\s[^>]*source="market"/);
  assert.match(page, /<DataAttribution\s[^>]*source="onchain"/);
  assert.match(page, /<AppShell\s/);

  // The wallet control is the app's own signature flow, not a local invention:
  // it reads the session the server sets and hands control to the wallet. The
  // flow itself lives in `lib/wallet-connect.ts`, where every branch is tested.
  const wallet = readFileSync(join(process.cwd(), "components/ceramic/connect-control.tsx"), "utf8");
  assert.match(wallet, /from "@\/lib\/wallet-client"/);
  assert.match(wallet, /from "@\/lib\/wallet-connect"/);
  assert.match(wallet, /fetchSession/);
  assert.match(wallet, /runWalletConnect/);
  assert.match(wallet, /abbreviateAddr/);
  assert.match(wallet, /Connect wallet/);
  assert.match(wallet, /Disconnect/);
  assert.doesNotMatch(wallet, /localStorage|fake|mock/i, "a connected state is never drawn locally");

  const header = readFileSync(join(process.cwd(), "components/ceramic/app-header.tsx"), "utf8");
  assert.match(header, /action="\/search"/);
  assert.match(header, /name="q"/);
  assert.match(header, /<WalletControl \/>/);
});

/**
 * Page one's source list lived here and named twelve files by hand. Page two
 * proved the list was the bug: a page could carry a dash and the guard still
 * passed, because nobody had added its files. The scan now derives its file set
 * from `CERAMIC_SHELL_ROUTES` and walks every import, so it is in
 * `lib/shell-copy.test.ts` and covers every route in the shell, this one
 * included.
 */

