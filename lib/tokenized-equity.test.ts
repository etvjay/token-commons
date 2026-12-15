import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EquityWrapperCompare } from "../components/equity-wrapper-compare";
import { MarketHoursListNote, MarketHoursNote } from "../components/market-hours-note";
import {
  LIST_MARKET_HOURS_NOTE,
  US_MARKET_SESSION,
  buildWrapperComparison,
  dailyChangeLabel,
  isTokenizedEquity,
  marketHoursNote,
  onchainCloseNote,
  wrapperBasisNote,
  wrapperBasisPct,
  wrapperBasisSentence,
  type WrapperQuote,
} from "./tokenized-equity";

/**
 * The market-hours problem, asserted rather than described.
 *
 * A tokenized stock trades on-chain 24 hours a day; the equity it wraps only
 * moves in US session hours. A page that prints "-2.86% 24h" and nothing else
 * has told the reader a number that mixes two clocks and implied the equity
 * moved with it. The tests below fail if that wording goes missing from a stock
 * token's surface, exactly as the notional-label tests fail if a pool figure
 * loses its "notional" words.
 *
 * The second half is the wrapper basis: NVDAx and NVDAon wrap the same shares at
 * two prices, and the app must show the gap between them instead of presenting
 * either token as the share price or averaging them into a number nobody traded.
 */

const h = createElement;

/** Markup as a reader sees it: tags removed, entities decoded, whitespace collapsed. */
function textOf(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&#x2F;/g, "/")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,])/g, "$1")
    .trim();
}

function render(element: ReactElement): { html: string; text: string } {
  const html = renderToStaticMarkup(element);
  return { html, text: textOf(html) };
}

const NVDAX = { symbol: "NVDAx", asset_class: "tokenized_equity" as const, underlying_symbol: "NVDA" };
const JUP = { symbol: "JUP", asset_class: "crypto" as const, underlying_symbol: null };

const nvdaxQuote: WrapperQuote = {
  symbol: "NVDAx",
  name: "NVIDIA xStock",
  priceUsd: 124.2,
  observedAt: "2026-12-15T03:34:40.000Z",
  retrievedAt: "2026-12-15T03:35:56.000Z",
};
const nvdaonQuote: WrapperQuote = {
  symbol: "NVDAon",
  name: "NVIDIA (Ondo Tokenized)",
  priceUsd: 124.59,
  observedAt: "2026-12-15T03:34:30.000Z",
  retrievedAt: "2026-12-15T03:35:56.000Z",
};

/* ------------------------------------------------------------ the wording */

test("a stock token's note says which window the number measures and what the equity does", () => {
  const note = marketHoursNote(NVDAX);
  assert.ok(note, "a tokenized equity carries the disclosure");
  // Which clock the 24h number is on.
  assert.match(note, /trades on-chain 24 hours a day/);
  assert.match(note, /the 24h change and every daily close here are measured on the on-chain clock/);
  // What the underlying does in the same window.
  assert.match(note, new RegExp(US_MARKET_SESSION.replace("–", "–")));
  assert.match(note, /NVDA shares only trade in US market hours/);
  // And that the two prices are not the same price.
  assert.match(note, /The token price is not the share price/);
  assert.match(note, /premium or a discount to it/);
});

test("a crypto token has no second clock, so it gets no note", () => {
  assert.equal(marketHoursNote(JUP), null);
  assert.equal(onchainCloseNote(JUP), null);
  assert.equal(isTokenizedEquity(JUP), false);
  assert.equal(isTokenizedEquity(NVDAX), true);
});

test("the daily change label says on-chain for a stock token and stays plain for crypto", () => {
  assert.equal(dailyChangeLabel(NVDAX, "24h"), "24h on-chain");
  assert.equal(dailyChangeLabel(NVDAX, "7d"), "7d on-chain");
  assert.equal(dailyChangeLabel(JUP, "24h"), "24h");
  assert.equal(dailyChangeLabel(JUP, "7d"), "7d");
});

test("a token row missing its underlying still names itself rather than inventing an equity", () => {
  const note = marketHoursNote({ symbol: "XYZx", asset_class: "tokenized_equity", underlying_symbol: null });
  assert.ok(note);
  assert.match(note, /XYZx shares only trade in US market hours/);
});

/* --------------------------------------------------------------- surfaces */

test("the stock token surface renders the market-hours wording", () => {
  const { html, text } = render(h(MarketHoursNote, { token: NVDAX }));
  assert.ok(text.includes("trades on-chain 24 hours a day"), text);
  assert.ok(text.includes("09:30–16:00 ET"), text);
  assert.ok(text.includes("not the share price"), text);
  assert.match(html, /data-market-hours="tokenized_equity"/);
});

test("a crypto token's surface renders nothing at all", () => {
  const { html } = render(h(MarketHoursNote, { token: JUP }));
  assert.equal(html, "", "no empty paragraph, no stray disclosure");
});

test("the mixed list states the same rule once", () => {
  const { text } = render(h(MarketHoursListNote, {}));
  assert.ok(text.includes("Tokenized stocks trade on-chain 24 hours a day"), text);
  assert.ok(text.includes("09:30–16:00 ET"), text);
  assert.ok(text.includes("A token price is not the share price"), text);
  assert.equal(text, LIST_MARKET_HOURS_NOTE);
});

/* ------------------------------------------------------------ the basis */

test("the basis is measured from two observed prices and its sign says which side is dearer", () => {
  const pct = wrapperBasisPct(124.2, 124.59);
  assert.ok(pct !== null);
  assert.ok(Math.abs(pct! - -0.31303) < 1e-4, `expected about -0.31%, got ${pct}`);
  assert.equal(wrapperBasisSentence(nvdaxQuote, nvdaonQuote), "NVDAx trades 0.31% below NVDAon");
  assert.equal(wrapperBasisSentence(nvdaonQuote, nvdaxQuote), "NVDAon trades 0.31% above NVDAx");
  assert.equal(
    wrapperBasisSentence({ symbol: "A", priceUsd: 100 }, { symbol: "B", priceUsd: 100 }),
    "A trades level with B",
  );
  assert.equal(wrapperBasisPct(100, 0), null, "a zero denominator states no basis");
});

test("the basis note calls the gap a wrapper basis, not an equity price", () => {
  const note = wrapperBasisNote(nvdaxQuote, nvdaonQuote, "NVDA");
  assert.match(note, /both wrap NVDA shares/);
  assert.match(note, /wrapper basis/);
  assert.match(note, /neither figure is the NVDA share price/);
  assert.match(note, /09:30–16:00 ET/);
});

test("a wrapper with no sibling produces no comparison", () => {
  assert.equal(buildWrapperComparison("NVDA", [nvdaxQuote], "NVDAx"), null);
  const comparison = buildWrapperComparison("NVDA", [nvdaxQuote, nvdaonQuote], "NVDAx");
  assert.ok(comparison);
  assert.equal(comparison.self.symbol, "NVDAx");
  assert.deepEqual(comparison.siblings.map((s) => s.symbol), ["NVDAon"]);
});

test("the comparison renders both prices, the signed gap and the attribution", () => {
  const comparison = buildWrapperComparison("NVDA", [nvdaxQuote, nvdaonQuote], "NVDAx");
  assert.ok(comparison);
  const { html, text } = render(h(EquityWrapperCompare, { comparison }));

  assert.ok(text.includes("Same equity, two wrappers"), text);
  assert.ok(text.includes("$124.20"), "the page's own wrapper price");
  assert.ok(text.includes("$124.59"), "the sibling's price");
  assert.ok(text.includes("NVDAx trades 0.31% below NVDAon"), text);
  assert.ok(text.includes("wrapper basis"));
  assert.ok(text.includes("Data provided by CoinGecko"), "market data carries its attribution");
  assert.match(html, /href="https:\/\/www\.coingecko\.com\/"/);

  // It must not imply the two are the same price, nor that either is the equity.
  assert.doesNotMatch(text, /equal to/i);
  assert.doesNotMatch(text, /\bthe NVDA price is\b/i);
  assert.ok(text.includes("neither figure is the NVDA share price"), text);
});

/* --------------------------------------------------------------- wiring */

/**
 * The rendered tests above prove what the components say. These read the wiring,
 * so deleting a mount fails here: a correct sentence nobody mounts is a
 * disclosure the reader never gets.
 */
/**
 * The token page was rebuilt onto the ceramic shell, so the note and the labelled
 * change now come from the page's view model and its renderer rather than from
 * the old inline JSX. The three requirements are unchanged: the equity's two
 * clocks are disclosed, the day change states which clock it is on, and the
 * wrapper comparison is reachable when a sibling exists.
 */
test("the token page states the two clocks and labels the change with its own", () => {
  const view = fs.readFileSync(path.join(process.cwd(), "lib", "token-page.ts"), "utf8");
  assert.match(view, /dailyChangeLabel\(token, "24h"\)/, "the 24h figure must state its clock");
  assert.match(view, /US_MARKET_SESSION/, "the note must name the session the shares trade in");
  assert.match(view, /sessionsNote/, "the view model must carry the note for an equity");

  const body = fs.readFileSync(
    path.join(process.cwd(), "components", "ceramic", "token-page-view.tsx"),
    "utf8",
  );
  assert.match(body, /view\.market\.sessionsNote/, "the renderer must print the note");
  assert.match(body, /view\.wrapper \? <WrapperSection/, "the wrapper basis must be reachable");

  const route = fs.readFileSync(
    path.join(process.cwd(), "app/(app)/token/[network]/[address]/page.tsx"),
    "utf8",
  );
  assert.match(route, /wrapperComparisonForToken\(token\)/, "the route must read the sibling wrappers");
});

test("the home list mounts the mixed-class note", () => {
  const page = fs.readFileSync(path.join(process.cwd(), "app/(app)/tokens/page.tsx"), "utf8");
  assert.match(page, /<MarketHoursListNote\s*\/>/, "the list must disclose the two clocks");
});

test("the feed's daily row discloses the clock on a stock token", () => {
  const feed = fs.readFileSync(path.join(process.cwd(), "components/token-feed-surface.tsx"), "utf8");
  assert.match(feed, /onchainCloseNote\(/, "the market-day row must carry the on-chain close wording");
  assert.match(feed, /data-market-hours="row"/, "and it must be findable in the markup");
});
