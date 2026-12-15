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
import { LandingNav } from "../components/ceramic/landing-nav";
import { ClaimCard } from "../components/ceramic/claim-card";
import { InstrumentCard } from "../components/ceramic/instrument-card";
import { IndexEntryCard } from "../components/ceramic/index-entry";
import { DossierCard } from "../components/ceramic/dossier-card";
import { SettlementLedger } from "../components/ceramic/settlement-ledger";
import { NOTIONAL_LABEL } from "./pool-view";
import { assembleLanding, settlementView, type LandingInput } from "./landing";
import type { RecordCounts } from "./counts";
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

/** The record's size as `lib/counts.ts` would read it for this fixture. */
function counts(over: Partial<RecordCounts> = {}): RecordCounts {
  return {
    instruments: {
      stored: 2,
      devnet: 0,
      market: 2,
      equities: 2,
      crypto: 0,
      unreadable: 0,
      withRead: 2,
      withPoolRead: 1,
    },
    takes: {
      roots: 2,
      forks: 0,
      revisions: 0,
      onRecord: 2,
      open: 2,
      openRoots: 2,
      resolved: 0,
      withdrawn: 0,
      superseded: 0,
      challenges: 0,
      replies: 0,
    },
    ...over,
  };
}

const ZERO_TAKES = {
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
};

function fullInput(): LandingInput {
  const nvdax = token("NVDAx");
  const nvdaon = token("NVDAon");
  return {
    snapshots: [
      { token: nvdax, payload: payload(), observedAt: "2026-12-15T03:34:40Z", retrievedAt: "2026-12-15T03:35:56Z", provider: "CoinGecko" },
      { token: nvdaon, payload: payload({ current_price: 124.59 }), observedAt: "2026-12-15T03:34:40Z", retrievedAt: "2026-12-15T03:35:56Z", provider: "CoinGecko" },
    ],
    takes: [take("t1"), take("t2", { title: "NVDAon is the dearer wrapper on the thinner market", stance: "bearish" })],
    counts: counts(),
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
    counts: counts({
      instruments: { stored: 0, devnet: 0, market: 0, equities: 0, crypto: 0, unreadable: 0, withRead: 0, withPoolRead: 0 },
      takes: ZERO_TAKES,
    }),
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
  assert.match(html, /no forecast declared/);
  assert.doesNotMatch(html, /not_evaluable/, "the chip carries the verdict, not its enum value");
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

/* ---------------------------------------------------------------------------
 * What the QA pass measured, held here so it cannot come back.
 *
 * Every one of these was a read of the running page at 1440, 1280, 390, and
 * against a database with one token, a database with none, and one carrying a
 * token with no stored read. The assertion is the same read in markup form.
 * ------------------------------------------------------------------------- */

test("the footer counts Take rows, not the cards the feed printed", () => {
  const many = Array.from({ length: 10 }, (_, i) =>
    take(`t${i}`, { title: `Take number ${i} about the on-chain day`, created_at: `2026-12-1${i % 9}T03:35:56Z` }),
  );
  const view = assembleLanding({
    ...fullInput(),
    takes: many,
    counts: counts({ takes: { ...ZERO_TAKES, roots: 16, onRecord: 16, open: 14, openRoots: 14 } }),
  });
  assert.equal(view.feed.length, 7, "the model still reads seven; the section prints four");
  const html = render(view);

  // Four cards: one lead and three peers. A fifth would be a card a reader
  // scrolls past to reach the action under them, and seven made the section a
  // page of prose inside a page.
  const lead = html.match(/class="cj-card cj-claim cj-lift cj-c7"/g) ?? [];
  const peers = html.match(/cj-claim-narrow/g) ?? [];
  assert.equal(lead.length, 1, "the feed prints one lead card");
  assert.equal(peers.length, 3, `the feed prints three peer cards, found ${peers.length}`);
  assert.match(html, /Open the full feed/);

  // The footer names the record, and how many cards this section printed.
  assert.match(html, /14 open of 16 on record/);
  assert.match(html, /4 shown above/);
  // The defect: the footer printed the feed's own length as the record count.
  assert.doesNotMatch(html, /7 Takes on record/);
  assert.doesNotMatch(html, /7 open of/);
  // And the feed's lede says how many of the total it is showing.
  assert.match(html, /4 of 16 Takes/);
});

test("an instrument whose read could not be used is named, not silently dropped", () => {
  const unreadableToken = token("VOID", { address: "addr_VOID" });
  const view = assembleLanding({
    ...fullInput(),
    snapshots: [
      ...fullInput().snapshots,
      { token: unreadableToken, payload: null, observedAt: null, retrievedAt: null, provider: "CoinGecko" },
    ],
  });
  const withUnreadable = assembleLanding({
    ...fullInput(),
    snapshots: [
      ...fullInput().snapshots,
      { token: unreadableToken, payload: null, observedAt: null, retrievedAt: null, provider: "CoinGecko" },
    ],
    counts: counts({
      instruments: {
        stored: 3,
        devnet: 0,
        market: 3,
        equities: 3,
        crypto: 0,
        unreadable: 1,
        withRead: 2,
        withPoolRead: 1,
      },
    }),
  });
  assert.equal(view.facts.instruments?.market, 2);
  assert.equal(withUnreadable.facts.instruments?.market, 3);
  assert.equal(withUnreadable.facts.instruments?.unreadable, 1);
  const html = render(withUnreadable);
  // The token is named as an absence. It is not dropped and it is not a zero.
  assert.match(html, /1 of them has no readable market read/);
  // The split still accounts for the total it is introduced by, and the
  // unreadable count is a subset rather than a third bucket.
  const observed = withUnreadable.facts.instruments!;
  assert.equal(observed.equities + observed.crypto, observed.market);
});

test("a count read that failed is said in words, never printed as zero", () => {
  const view = assembleLanding({ ...fullInput(), counts: null });
  const html = render(view);
  assert.match(html, /The stored instrument count could not be read/);
  assert.match(html, /The Take count could not be read/);
  assert.match(html, /this line names no figure/);
  assert.doesNotMatch(html, /0 market instruments/);
  assert.doesNotMatch(html, /0 of 0/);
});

test("with no claim to feature, the rail does not deny a market read the ticker is showing", () => {
  const view = assembleLanding({
    ...fullInput(),
    takes: [],
    counts: counts({ takes: ZERO_TAKES }),
  });
  const html = render(view);
  assert.equal(view.quotes.length, 2, "the fixture still has stored reads");
  assert.doesNotMatch(html, /no market read stored/);
  assert.match(html, /no claim to pin a market read to: 2 stored reads/);
});

test("with no stored read at all, the rail says so", () => {
  const html = render(assembleLanding({ ...emptyInput() }));
  assert.match(html, /no market read stored/);
});

test("every 'Data provided by' on the page carries its hyperlink", () => {
  const html = render(assembleLanding(fullInput()));
  const attributions = [...html.matchAll(/Data provided by/g)];
  assert.ok(attributions.length >= 3, `expected several attributions, found ${attributions.length}`);
  for (const match of attributions) {
    const after = html.slice(match.index, match.index + 260);
    assert.match(after, /<a[^>]+href="https:\/\/www\.coingecko\.com"/, `attribution without a link: ${after.slice(0, 80)}`);
  }
  const onchain = [...html.matchAll(/On-chain data provided by/gi)];
  for (const match of onchain) {
    const after = html.slice(match.index, match.index + 260);
    assert.match(after, /<a[^>]+href="https:\/\/www\.geckoterminal\.com"/, `on-chain attribution without a link: ${after.slice(0, 80)}`);
  }
});

test("the page is one landmark tree with a skip link and no heading below the h1 it skipped", () => {
  const html = render(assembleLanding(fullInput()));
  assert.match(html, /<a class="cj-skip" href="#main">/);
  assert.match(html, /<main id="main">/);
  assert.match(html, /<\/main>/);
  // The hero miniature is a picture of the app: it used to contribute an `h4`
  // ("The feed") before the page's first `h2`, and its rows repeated six Take
  // titles as headings.
  assert.doesNotMatch(html, /<h4/);
  assert.match(html, /<div class="cj-shell" aria-hidden="true">/);
  const levels = [...html.matchAll(/<h([1-6])[\s>]/g)].map((m) => Number(m[1]));
  assert.equal(levels[0], 1, "the first heading is the h1");
  for (let i = 1; i < levels.length; i++) {
    assert.ok(levels[i] - levels[i - 1] <= 1, `heading order jumps from h${levels[i - 1]} to h${levels[i]}`);
  }
});

/* ---------------------------------------------------------------------------
 * The page has to explain itself.
 *
 * The owner's report was "the sections aren't explained properly and they are
 * confusing", and the specific question was what "wrapper basis" is even for.
 * Three properties are held here because they are what made it confusing:
 * the nav named sections the page does not have, in an order it does not
 * present them; a section opened with a heading and a leap straight into
 * cards; and the wrapper section used its own term before defining it.
 * ------------------------------------------------------------------------- */

const plainText = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

test("the nav names the sections the page has, in the order the page presents them", () => {
  const html = render(assembleLanding(fullInput()));
  const nav = renderToStaticMarkup(createElement(LandingNav));

  const sectionIds = [...html.matchAll(/<section[^>]*id="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(sectionIds, ["product", "universes", "feed", "basis", "settlement", "method"]);

  const links = [...nav.matchAll(/<a href="#([^"]+)">([^<]+)<\/a>/g)].map((m) => ({ id: m[1], label: m[2] }));
  assert.deepEqual(
    links.map((l) => l.id),
    sectionIds,
    "a nav that lists the sections in another order sends a reader to a section they have already passed",
  );

  // The old bar read "Feed · Instruments · Wrapper basis · Settlement · Method":
  // "Instruments" went to the archetype exhibit and "Wrapper basis" was a term
  // no reader has met on the page. A label may use a technical word only when
  // the section it names is where that word gets defined, which for the basis is
  // not the nav.
  const labels = links.map((l) => l.label.toLowerCase()).join(" | ");
  assert.doesNotMatch(labels, /archetype|wrapper basis|instruments|system|method/);
  for (const l of links) assert.ok(l.label.length <= 22, `"${l.label}" is too long for the bar`);
});

test("every section opens with a sentence before its first card or figure", () => {
  const html = render(assembleLanding(fullInput()));
  const starts = [...html.matchAll(/<section[^>]*id="([^"]+)"/g)].map((m) => ({ id: m[1], at: m.index ?? 0 }));
  for (const [i, s] of starts.entries()) {
    const end = i + 1 < starts.length ? starts[i + 1].at : html.length;
    const chunk = html.slice(s.at, end);
    // Everything before the section's first card, figure block or rail.
    const marks = [
      chunk.indexOf('class="cj-card'),
      chunk.indexOf('class="cj-bfig'),
      chunk.indexOf('class="cj-rail'),
    ].filter((n) => n > 0);
    const firstFigure = marks.length === 0 ? chunk.length : Math.min(...marks);
    const head = chunk.slice(0, firstFigure);
    assert.match(head, /class="cj-lede"/, `section ${s.id} leaps from its heading to its figures`);
    const lede = plainText(head.slice(head.indexOf('class="cj-lede"')));
    assert.ok(lede.length > 90, `section ${s.id}'s opening sentence says too little: "${lede.slice(0, 60)}"`);
  }
});

test("the wrapper section defines its own term and prints both prices and the signed gap", () => {
  const html = render(assembleLanding(fullInput()));
  const start = html.indexOf('id="basis"');
  const text = plainText(html.slice(start, html.indexOf('id="settlement"')));

  // What the term means, in the reader's language, before it is used as a label.
  assert.match(text, /come from two different issuers/);
  assert.match(text, /holds NVDA shares in custody/);
  assert.match(text, /They should trade at the same price/);
  assert.match(text, /The gap between them is the basis/);

  // Both prices as stored, and the gap signed rather than described only.
  assert.match(text, /\$124\.20/);
  assert.match(text, /\$124\.59/);
  assert.match(text, /−0\.31% against NVDAon/);
  assert.match(text, /NVDAx trades 0\.31% below NVDAon/);

  // Why anyone should care: the gap is checkable, and the argument about it is
  // the product. Both are stated, and the share-price rail still holds.
  assert.match(text, /check with nothing more than the two prices above/);
  assert.match(text, /A basis is not a share price/);
  assert.match(text, /neither figure is the NVDA share price/);
});

test("no section copy reaches for the words that would fit any other product", () => {
  const text = plainText(render(assembleLanding(fullInput()))).toLowerCase();
  for (const word of [
    "leverage",
    "delve",
    "seamless",
    "robust",
    "cutting-edge",
    "empower",
    "unlock",
    "revolutionary",
    "world-class",
    "best-in-class",
  ]) {
    assert.ok(!text.includes(word), `"${word}" is not doing any work here`);
  }
});

/* ---------------------------------------------------------------------------
 * No em dash on the page.
 *
 * The owner asked for this twice, and it is crew rule 9: an em dash in delivered
 * copy is a defect, not a preference. Copy is where one comes back, so the guard
 * reads the page as a reader gets it, with a full database and with an empty one
 * (the absence branches are the ones nothing else exercises), and then reads the
 * landing page's own source so copy in a branch neither view reaches cannot
 * return either.
 * ------------------------------------------------------------------------- */

const EM_DASH = /\u2014/;

test("the page a reader gets carries no em dash, with a database and without one", () => {
  assert.match("a claim - a dash", /-/, "sanity: the fixture string is not empty");
  assert.match("a claim \u2014 a dash", EM_DASH, "the detector has to see one, or a clean page proves nothing");

  const views = [
    ["with stored rows", assembleLanding(fullInput())],
    ["with an empty database", assembleLanding(emptyInput())],
  ] as const;

  for (const [name, view] of views) {
    const html = render(view);
    // The floor catches a page that failed to render, not a page that was cut:
    // the empty state is the smallest this page gets, and it is still every
    // section, the nav and the footer.
    assert.ok(html.length > 11_000, `the ${name} page rendered ${html.length} characters, which is not a page`);
    assert.match(html, /Every token keeps the arguments about it on the record/, name);
    const hits = [...html.matchAll(/.{0,32}\u2014.{0,32}/g)].map((m) => m[0].trim());
    assert.deepEqual(hits, [], `em dash on the page ${name}: ${hits.join(" | ")}`);
  }
});

test("the landing page's source carries no em dash, including copy no fixture reaches", () => {
  const dir = "components/ceramic";
  const files = readdirSync(dir)
    .filter((name) => /\.(tsx?|css)$/.test(name))
    .map((name) => join(dir, name));
  files.push("app/page.tsx", "app/layout.tsx");

  assert.ok(files.length > 15, `expected the whole landing surface, scanned ${files.length} files`);
  assert.ok(files.includes(join(dir, "landing-page.tsx")));

  const offenders = files
    .map((f) => {
      const text = readFileSync(f, "utf8");
      const line = text.split("\n").findIndex((l) => EM_DASH.test(l));
      return line === -1 ? null : `${f}:${line + 1}`;
    })
    .filter((x): x is string => x !== null);

  assert.deepEqual(offenders, [], `em dash in: ${offenders.join(", ")}`);
});
