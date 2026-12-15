import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ATTRIBUTION_PROVIDERS,
  DataAttribution,
  attributionText,
} from "../components/data-attribution";
import { FreshnessNote } from "../components/ui";
import { TokenAboutPanel } from "../components/token-about-panel";
import { TokenLiquidityPanel } from "../components/token-liquidity-panel";
import { ConvictionChart } from "../components/conviction-chart";
import { POOL_PROVIDER, poolProviderLabel, type PoolContextView } from "./pools";
import type { ConvictionChartModel } from "./conviction";
import type { TokenProfileView } from "./token-profile";

/**
 * Data attribution tests.
 *
 * CoinGecko's attribution guide requires a visible, hyperlinked sentence next to
 * the data, and has a separate section for on-chain data that must name
 * GeckoTerminal rather than CoinGecko. Those are compliance requirements, so
 * they are tested by rendering the surfaces and reading the markup a browser
 * would get — not by trusting that a string still exists somewhere in the tree.
 *
 * Two failure modes have to be caught:
 *   1. the sentence or the link changes in the shared component, and
 *   2. a surface silently stops mounting it. Rendered surfaces cover (1); the
 *      wiring table at the end covers the surfaces that hold client state and
 *      cannot be server-rendered here.
 */

const h = createElement;

/** Markup as a reader sees it: tags removed, entities decoded, whitespace collapsed. */
function textOf(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .replace(/\s+([.,])/g, "$1")
    .trim();
}

function render(element: ReactElement): { html: string; text: string } {
  const html = renderToStaticMarkup(element);
  return { html, text: textOf(html) };
}

const NOW = "2026-12-14T21:00:00.000Z";

function pools(overrides: Partial<PoolContextView> = {}): PoolContextView {
  const deepest = {
    poolAddress: "pool_meteora_jup_sol",
    poolName: "JUP / SOL",
    dex: "Meteora",
    reserveInUsd: 1_370_321.42,
    volume24hUsd: 812_004.1,
    observedAt: NOW,
  };
  return {
    provider: POOL_PROVIDER,
    sourceEndpoint: "/onchain/networks/solana/tokens/JUPyiwr/pools",
    freshness: "live",
    retrievedAt: NOW,
    deepestPool: deepest,
    pools: [deepest],
    error: null,
    ...overrides,
  };
}

function profile(overrides: Partial<TokenProfileView> = {}): TokenProfileView {
  return {
    tokenId: "tok_jup",
    provider: "CoinGecko",
    sourceEndpoint: "/coins/jupiter-exchange-solana",
    observedAt: NOW,
    retrievedAt: NOW,
    description: "Jupiter is a liquidity aggregator on Solana.",
    descriptionPreview: "Jupiter is a liquidity aggregator on Solana.",
    descriptionTruncated: false,
    categories: ["Decentralized Exchange (DEX)"],
    links: {
      homepage: ["https://jup.ag"],
      twitterHandle: "JupiterExchange",
      twitterUrl: "https://x.com/JupiterExchange",
      explorers: [],
      chat: [],
      coingeckoUrl: "https://www.coingecko.com/en/coins/jupiter-exchange-solana",
    },
    genesisDate: "2024-01-31",
    athUsd: 2.0,
    athDate: "2024-01-31",
    atlUsd: 0.2,
    atlDate: "2024-02-01",
    circulatingSupply: 1_350_000_000,
    totalSupply: 6_900_000_000,
    maxSupply: 10_000_000_000,
    marketCapRank: 68,
    sentimentVotesUpPct: 71,
    watchlistUsers: 120_000,
    ...overrides,
  };
}

function convictionModel(withPrice: boolean): ConvictionChartModel {
  const start = Date.parse("2026-12-07T00:00:00.000Z");
  const end = Date.parse("2026-12-14T00:00:00.000Z");
  return {
    window: {
      kind: 7,
      label: "7d",
      startIso: "2026-12-07T00:00:00.000Z",
      endIso: "2026-12-14T00:00:00.000Z",
      days: 7,
      truncatedToHistory: false,
    },
    empty: false,
    emptyReason: null,
    daily: [
      { day: "2026-12-07", takes: 1, endorsements: 0, challenges: 0, forks: 0, total: 1 },
      { day: "2026-12-08", takes: 0, endorsements: 0, challenges: 0, forks: 0, total: 0 },
    ],
    counts: { takes: 1, endorsements: 0, challenges: 0, forks: 0 },
    price: withPrice
      ? {
          points: [
            { t: start, index: 100 },
            { t: end, index: 112 },
          ],
          segments: [
            [
              { t: start, index: 100 },
              { t: end, index: 112 },
            ],
          ],
          breaks: 0,
        }
      : null,
    engagement: {
      mode: "rolling",
      spanDays: 7,
      points: [{ t: end, index: 100, value: 1 }],
      base: 1,
      leadInDays: 0,
    },
    omitted: withPrice ? [] : [{ series: "price", reason: "no price snapshot in this window" }],
  };
}

/* ------------------------------------------------------------------ the component */

test("the market attribution is one of the guide's sentences, hyperlinked to CoinGecko", () => {
  const { html, text } = render(h(DataAttribution, { source: "market" }));
  assert.equal(text, "Data provided by CoinGecko.");
  assert.match(html, /<a href="https:\/\/www\.coingecko\.com\/"/);
  assert.match(html, /target="_blank"/);
  assert.match(html, /rel="noreferrer noopener"/);
});

test("the on-chain attribution names GeckoTerminal and links to geckoterminal.com", () => {
  const { html, text } = render(h(DataAttribution, { source: "onchain" }));
  assert.equal(text, "On-chain data provided by GeckoTerminal.");
  assert.match(html, /<a href="https:\/\/www\.geckoterminal\.com\/"/);
  assert.doesNotMatch(html, /coingecko\.com\/"/, "on-chain data is never attributed to CoinGecko");
});

test("the attribution is text and a link only: no logo asset, no partnership claim", () => {
  for (const source of ["market", "onchain", "news"] as const) {
    const { html } = render(h(DataAttribution, { source }));
    assert.doesNotMatch(html, /<img|<svg|<picture/i, `${source}: ships no logo asset`);
    const words = textOf(html).toLowerCase();
    for (const banned of [
      "partner",
      "collaborat",
      "sponsor",
      "endorse",
      "recommend",
      "official",
      "powered by",
      "in association with",
    ]) {
      assert.ok(
        !words.includes(banned),
        `${source}: "${banned}" would imply a relationship that does not exist`,
      );
    }
    assert.equal(words, attributionText(source).toLowerCase(), `${source}: one sentence, nothing more`);
  }
});

test("the two providers are the ones the policy names", () => {
  assert.equal(ATTRIBUTION_PROVIDERS.market.name, "CoinGecko");
  assert.equal(ATTRIBUTION_PROVIDERS.market.href, "https://www.coingecko.com/");
  assert.equal(ATTRIBUTION_PROVIDERS.onchain.name, "GeckoTerminal");
  assert.equal(ATTRIBUTION_PROVIDERS.onchain.href, "https://www.geckoterminal.com/");
});

/* --------------------------------------------------------------- pool provider */

test("pool data is labelled GeckoTerminal, never CoinGecko Onchain", () => {
  assert.equal(POOL_PROVIDER, "GeckoTerminal");
  assert.equal(poolProviderLabel("CoinGecko Onchain"), "GeckoTerminal");
  assert.equal(poolProviderLabel("  coingecko onchain "), "GeckoTerminal");
  assert.equal(poolProviderLabel("GeckoTerminal"), "GeckoTerminal");
  assert.equal(poolProviderLabel("some-other-venue"), "some-other-venue");
});

/* ----------------------------------------------------------------- the surfaces */

test("the liquidity panel attributes pool data to GeckoTerminal and nowhere to CoinGecko", () => {
  const { html, text } = render(h(TokenLiquidityPanel, { pools: pools(), symbol: "JUP" }));
  assert.ok(text.includes("On-chain data provided by GeckoTerminal"), text);
  assert.match(html, /href="https:\/\/www\.geckoterminal\.com\/"/);
  assert.ok(text.includes("Liquidity & pools"), "the panel still renders its own region");
  assert.ok(html.includes(POOL_PROVIDER), "the panel prints the same provider the API returns");
  assert.doesNotMatch(html, /CoinGecko Onchain/);
  assert.doesNotMatch(text, /Data provided by CoinGecko/);
});

test("the liquidity panel keeps the on-chain attribution when no pool data exists", () => {
  const { text } = render(
    h(TokenLiquidityPanel, {
      pools: pools({
        provider: POOL_PROVIDER,
        freshness: "unavailable",
        retrievedAt: null,
        deepestPool: null,
        pools: [],
        error: "onchain pool liquidity is only tracked for Solana mainnet tokens",
      }),
      symbol: "JUP",
    }),
  );
  assert.ok(text.includes("On-chain data provided by GeckoTerminal"));
  assert.doesNotMatch(text, /\$0\b/, "an unavailable pool figure is never rendered as zero");
});

test("the market freshness note carries the market attribution, not a bare provider label", () => {
  const live = render(
    h(FreshnessNote, { freshness: "live", retrievedAt: NOW, error: null }),
  );
  assert.ok(live.text.includes("Data provided by CoinGecko"), live.text);
  assert.match(live.html, /href="https:\/\/www\.coingecko\.com\/"/);
  assert.ok(live.text.includes("Live"), "freshness itself is still stated");

  const cached = render(
    h(FreshnessNote, { freshness: "cached", retrievedAt: NOW, error: "provider 429" }),
  );
  assert.ok(cached.text.includes("Data provided by CoinGecko"));
  assert.ok(cached.text.includes("refresh failed"), "a degraded read still says so");
});

test("the About panel attributes profile data to CoinGecko", () => {
  const { text } = render(h(TokenAboutPanel, { profile: profile(), symbol: "JUP" }));
  assert.ok(text.includes("Data provided by CoinGecko"), text);
  assert.ok(text.includes("All-time high"), "the panel still renders its figures");
  assert.doesNotMatch(text, /GeckoTerminal/, "profile metadata is not on-chain data");
});

test("the conviction chart attributes its price line, and only when a price line is drawn", () => {
  const withPrice = render(h(ConvictionChart, { model: convictionModel(true) }));
  assert.ok(withPrice.text.includes("Data provided by CoinGecko"), withPrice.text);

  const noPrice = render(h(ConvictionChart, { model: convictionModel(false) }));
  assert.doesNotMatch(noPrice.text, /Data provided by CoinGecko/);
  assert.ok(noPrice.text.includes("price line not drawn"), "the absence is still explained");
});

/* ------------------------------------------------------------------- wiring */

/**
 * Surfaces that hold client state (hooks, fetches) cannot be server-rendered
 * here, so their wiring is read from the source: if the mount is deleted, this
 * fails. The rendered tests above prove what the mount produces.
 */
const WIRED: Array<{ surface: string; file: string; source: "market" | "onchain" | "news" }> = [
  { surface: "token page (deepest-pool figure)", file: "components/ceramic/token-page-view.tsx", source: "onchain" },
  { surface: "token page (every market figure)", file: "components/ceramic/token-page-view.tsx", source: "market" },
  { surface: "token page price card via the freshness note", file: "components/ui.tsx", source: "market" },
  { surface: "token list", file: "app/(app)/tokens/page.tsx", source: "market" },
  { surface: "feed timeline market updates", file: "components/token-feed-surface.tsx", source: "market" },
  { surface: "paper-positions mark-to-market", file: "components/paper-positions.tsx", source: "market" },
  { surface: "about panel", file: "components/token-about-panel.tsx", source: "market" },
  { surface: "conviction chart", file: "components/conviction-chart.tsx", source: "market" },
  { surface: "liquidity panel", file: "components/token-liquidity-panel.tsx", source: "onchain" },
  { surface: "token page news brief", file: "components/ceramic/news-brief-strip.tsx", source: "news" },
  { surface: "feed news briefs", file: "components/ceramic/news-brief-feed.tsx", source: "news" },
];

test("every surface that shows provider data mounts its attribution", () => {
  for (const { surface, file, source } of WIRED) {
    const src = fs.readFileSync(path.join(process.cwd(), file), "utf8");
    const mounted = new RegExp(`<DataAttribution\\s[^>]*source="${source}"`).test(src);
    assert.ok(mounted, `${surface} (${file}) must mount the ${source} attribution`);
  }
});

/**
 * `lib/pools.ts` is deliberately absent: it holds the legacy label as a lookup
 * key so a batch fetched before the rename still reads back as GeckoTerminal.
 * That translation is the only place the old string may survive, and it never
 * leaves as a label — the panel tests above read the rendered markup.
 */
test("no surface still names the wrong brand for on-chain data", () => {
  const files = [
    "lib/coingecko.ts",
    "lib/api/provenance.ts",
    "lib/agent/context.ts",
    "components/token-liquidity-panel.tsx",
    "app/(app)/token/[network]/[address]/page.tsx",
  ];
  for (const file of files) {
    const src = fs.readFileSync(path.join(process.cwd(), file), "utf8");
    assert.doesNotMatch(src, /CoinGecko Onchain/, `${file} must not label pool data CoinGecko Onchain`);
  }
});
