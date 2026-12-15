/**
 * The landing page, rendered as markup.
 *
 * These read the page the way the guard and a reader do: the actual HTML a
 * request produces, built from a view model with fixtures. Three claims are
 * checked here because they are product requirements rather than styling:
 *
 *   - every notional amount carries the sentence that says no funds are held;
 *   - both provider attributions are present, as links;
 *   - the word the eval's S3 guard scans client bundles for appears nowhere.
 *
 * `npm test` runs this against the built page sources; the S3 guard then runs the
 * same regexp over the shipped bundles, which is why the guard test below reads
 * every file the new route can reach rather than only the page.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { LandingPageBody } from "../components/ceramic/landing-page";
import { ClaimCard } from "../components/ceramic/claim-card";
import { InstrumentCard } from "../components/ceramic/instrument-card";
import { IndexEntryCard } from "../components/ceramic/index-entry";
import { DossierCard } from "../components/ceramic/dossier-card";
import { SettlementLedger } from "../components/ceramic/settlement-ledger";
import { NOTIONAL_LABEL } from "./pool-view";
import { assembleLanding, settlementView, type LandingInput } from "./landing";
import type { MarketSnapshotPayload } from "./coingecko";
import type { TakeWithMeta, Token } from "./types";

const NOW = Date.parse("2026-12-15T05:00:00Z");
const GUARD = /\bshort(ing|ed|s)?\b(?!\w)/i;

function token(symbol: string, over: Partial<Token> = {}): Token {
  return {
    id: `tok_${symbol}`,
    network: "solana-mainnet-beta",
    address: `addr_${symbol}`,
    symbol,
    name: `${symbol} name`,
    coingecko_id: `${symbol.toLowerCase()}-id`,
    decimals: 8,
    metadata_source: "coingecko",
    is_demo: false,
    asset_class: "tokenized_equity",
    underlying_symbol: symbol.replace(/on$|x$/, ""),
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

function take(id: string, over: Partial<TakeWithMeta> = {}): TakeWithMeta {
  return {
    id,
    token_id: "tok_NVDAx",
    author_type: "human",
    author_id: "acc_1",
    title: "NVDAx reprices the US session after it closes, not during it",
    body: "NVDAx trades at $124.20 on the on-chain day. The claim is about timing rather than direction.",
    stance: "bullish",
    horizon_type: "duration",
    horizon_value: "28",
    horizon_at: "2027-01-12T03:35:56Z",
    invalidation_conditions_json: JSON.stringify(["a week of matching moves", "the basis closes to within 5bp"]),
    forecast_spec_json: JSON.stringify({ metric: "price_usd", operator: ">=", target: 134.14, quote_unit: "USD" }),
    forecast_compiled_json: null,
    baseline_snapshot_id: null,
    status: "open",
    parent_take_id: null,
    version_of_take_id: null,
    is_demo: false,
    created_at: "2026-12-15T03:35:56Z",
    author_name: null,
    author_wallet: null,
    token_symbol: "NVDAx",
    token_name: "NVIDIA xStock",
    token_address: "addr_NVDAx",
    token_network: "solana-mainnet-beta",
    coingecko_id: "nvidia-xstock",
    endorsement_count: 2,
    challenge_count: 1,
    fork_count: 1,
    baseline_price: 124.2,
    baseline_retrieved_at: "2026-12-15T03:35:56Z",
    last_activity_at: "2026-12-15T03:35:56Z",
    agent_name: null,
    agent_operator_name: null,
    ...over,
  };
}

function fullInput(): LandingInput {
  const nvdax = token("NVDAx");
  const nvdaon = token("NVDAon");
  return {
    snapshots: [
      { token: nvdax, payload: payload(), observedAt: "2026-12-15T03:34:40Z", retrievedAt: "2026-12-15T03:35:56Z", provider: "CoinGecko" },
      { token: nvdaon, payload: payload({ current_price: 124.59 }), observedAt: "2026-12-15T03:34:40Z", retrievedAt: "2026-12-15T03:35:56Z", provider: "CoinGecko" },
    ],
    takes: [take("t1"), take("t2", { title: "NVDAon is the dearer wrapper on the thinner market", stance: "bearish" })],
    openTakeCount: 14,
    pools: [
      { symbol: "NVDAx", poolName: "NVDAx / USDC", reserveUsd: 2_204_781, volume24hUsd: 1_874_914, provider: "GeckoTerminal", retrievedAt: "2026-12-15T03:35:56Z" },
    ],
    closes: new Map([
      [nvdax.id, [{ t: NOW - 86_400_000, p: 128 }, { t: NOW, p: 124.2 }]],
      [nvdaon.id, [{ t: NOW - 86_400_000, p: 128.2 }, { t: NOW, p: 124.59 }]],
    ]),
    recordedSettlement: null,
    pots: new Map([["t1", { total: 1000, yes: 620, no: 380 }]]),
    nowMs: NOW,
  };
}

function emptyInput(): LandingInput {
  return {
    snapshots: [],
    takes: [],
    openTakeCount: 0,
    pools: [],
    closes: new Map(),
    recordedSettlement: null,
    pots: new Map(),
    nowMs: NOW,
  };
}

const render = (view: ReturnType<typeof assembleLanding>) =>
  renderToStaticMarkup(createElement(LandingPageBody, { view }));

test("the page renders the notional sentence wherever a pool amount appears", () => {
  const html = render(assembleLanding(fullInput()));
  assert.ok(html.includes(NOTIONAL_LABEL), "the page must carry the notional sentence");
  // The amount and its sentence are on the same card: a pot is never printed
  // without the reader being told no funds are held or transferred.
  const card = renderToStaticMarkup(
    createElement(ClaimCard, {
      take: assembleLanding(fullInput()).featured!,
      layout: "lead",
    }),
  );
  assert.match(card, /1,000\.00 notional/);
  assert.ok(card.includes(NOTIONAL_LABEL));
});

test("a claim with no notional pool prints no amount at all", () => {
  const view = assembleLanding({ ...fullInput(), pots: new Map() });
  assert.equal(view.featured!.notionalPot, null);
  const card = renderToStaticMarkup(createElement(ClaimCard, { take: view.featured!, layout: "lead" }));
  assert.doesNotMatch(card, /notional/);
});

test("both provider attributions are on the page as hyperlinks", () => {
  const html = render(assembleLanding(fullInput()));
  assert.match(html, /Data provided by[\s\S]{0,200}CoinGecko/);
  assert.match(html, /On-chain data provided by[\s\S]{0,200}GeckoTerminal/);
  assert.ok(html.includes('href="https://www.coingecko.com"'));
  assert.ok(html.includes('href="https://www.geckoterminal.com"'));
});

test("an instrument card attributes its price to CoinGecko and carries the retrieval clock", () => {
  const view = assembleLanding(fullInput());
  const html = renderToStaticMarkup(
    createElement(InstrumentCard, {
      quote: view.quotes[0],
      series: [],
      capturedLabel: "15 Dec 2026, 03:35:56 UTC",
      sparkId: "t",
    }),
  );
  assert.match(html, /Data provided by/);
  assert.ok(html.includes("15 Dec 2026, 03:35:56 UTC"));
  assert.ok(html.includes("href=\"https://www.coingecko.com\""));
});

test("a fixture instrument says it is a fixture and does not claim a provider read", () => {
  const view = assembleLanding({
    ...fullInput(),
    snapshots: [
      { token: token("JUP", { asset_class: "crypto", underlying_symbol: null }), payload: payload({ current_price: 0.842 }), observedAt: null, retrievedAt: "2026-12-15T03:35:56Z", provider: "demo-fixture" },
    ],
  });
  const html = renderToStaticMarkup(
    createElement(InstrumentCard, { quote: view.quotes[0], series: [], capturedLabel: "15 Dec 2026", sparkId: "t" }),
  );
  assert.match(html, /embedded app fixture/);
  assert.doesNotMatch(html, /Data provided by/);
});

test("an index entry names the pool it belongs to and attributes on-chain data to GeckoTerminal", () => {
  const view = assembleLanding(fullInput());
  const html = renderToStaticMarkup(
    createElement(IndexEntryCard, { entry: view.depth!, layout: "rail", sparkId: "t" }),
  );
  assert.match(html, /NVDAx \/ USDC/);
  assert.match(html, /2,204,781/);
  assert.match(html, /on-chain data provided by/i);
  assert.ok(html.includes("https://www.geckoterminal.com"));
});

test("the settlement ledger always states that its amounts are notional", () => {
  const html = renderToStaticMarkup(
    createElement(SettlementLedger, { settlement: settlementView(null, NOW) }),
  );
  assert.ok(html.includes(NOTIONAL_LABEL));
  assert.match(html, /illustration/);
  assert.match(html, /1,000\.00/);
  assert.match(html, />0\.00</);
});

test("an empty database prints absences, never placeholder figures", () => {
  const html = render(assembleLanding(emptyInput()));
  assert.match(html, /No market read is stored/);
  assert.match(html, /No Take is stored/);
  assert.match(html, /No Take could be read/);
  assert.match(html, /no pool read stored/i);
  assert.doesNotMatch(html, /\$124\.20/);
  assert.doesNotMatch(html, /-2\.86%/);
  // The rule is still explained, and still labelled as an illustration.
  assert.match(html, /illustration/);
});

test("a root Take with no forecast shows the compiler's verdict, not a blank chip", () => {
  const view = assembleLanding({
    ...fullInput(),
    takes: [take("nof", { forecast_spec_json: null, title: "A claim with no numeric forecast" })],
  });
  const html = render(view);
  assert.match(html, /not_evaluable/);
});

test("the dossier card prints the Take's digest and never a verified badge", () => {
  const view = assembleLanding(fullInput());
  const html = renderToStaticMarkup(createElement(DossierCard, { take: view.featured, layout: "rail" }));
  assert.match(html, /content hash · sha-256/);
  assert.match(html, /[0-9a-f]{8}/);
  assert.doesNotMatch(html, /verified/i);
});

test("the word the bundle guard scans for appears nowhere the new route can reach", () => {
  const roots = ["components/ceramic", "app"];
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        walk(p);
      } else if (/\.(tsx?|css|mjs)$/.test(entry.name)) {
        files.push(p);
      }
    }
  };
  roots.forEach(walk);
  files.push("lib/landing.ts", "lib/ceramic-chart.ts");

  const offenders = files
    .map((f) => ({ f, hits: (readFileSync(f, "utf8").match(GUARD) || []).length }))
    .filter((x) => x.hits > 0);

  assert.deepEqual(offenders, [], `the guard regexp matches in: ${offenders.map((o) => o.f).join(", ")}`);
  assert.ok(files.length > 20, `expected to scan the whole route surface, scanned ${files.length} files`);
  assert.ok(files.includes("app/page.tsx"));
  assert.ok(files.includes("components/ceramic/landing-page.tsx"));
});

test("the rendered page itself is free of the guarded word", () => {
  const html = render(assembleLanding(fullInput()));
  assert.equal((html.match(GUARD) || []).length, 0);
});

test("no copy claims custody, management or held funds", () => {
  const html = render(assembleLanding(fullInput()));
  for (const phrase of [
    /\bwe hold\b/i,
    /\bwe manage\b/i,
    /\bheld on your behalf\b/i,
    /\binsured\b/i,
    /\bguaranteed\b/i,
  ]) {
    assert.doesNotMatch(html, phrase);
  }
  assert.match(html, /no funds are held or transferred/);
});

test("a tokenized stock's price is never called a share price", () => {
  const view = assembleLanding(fullInput());
  const html = render(view);
  assert.match(html, /not a share price|neither figure is the .* share price|No share prices/i);
  // The only mentions of a share price are the ones that deny it.
  const mentions = html.match(/share price/gi) || [];
  const denials = html.match(/not a share price|neither figure is the[\s\S]{0,40}share price|No share prices|not the share price/gi) || [];
  assert.ok(mentions.length <= denials.length);
});
