/**
 * The entity map is the only thing that decides relevance, so it is tested as a
 * truth table: a headline in, the right tokens out, and nothing for an item
 * that names none of them.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  entityTermsFor,
  matchNewsToTokens,
  matchReasonSentence,
  termFires,
} from "./news-match";
import type { Token } from "./types";

function token(over: Partial<Token> & Pick<Token, "id" | "symbol">): Token {
  return {
    network: "solana-mainnet-beta",
    address: `mint-${over.id}`,
    name: over.symbol,
    coingecko_id: null,
    decimals: 6,
    metadata_source: "coingecko",
    is_demo: false,
    asset_class: "tokenized_equity",
    underlying_symbol: null,
    ...over,
  };
}

const TOKENS: Token[] = [
  token({ id: "tok_nvdax", symbol: "NVDAx", name: "NVIDIA xStock", underlying_symbol: "NVDA" }),
  token({
    id: "tok_nvdaon",
    symbol: "NVDAon",
    name: "NVIDIA (Ondo Tokenized)",
    underlying_symbol: "NVDA",
  }),
  token({ id: "tok_tslax", symbol: "TSLAx", name: "Tesla xStock", underlying_symbol: "TSLA" }),
  token({ id: "tok_googlx", symbol: "GOOGLx", name: "Alphabet xStock", underlying_symbol: "GOOGL" }),
  token({
    id: "tok_mstrx",
    symbol: "MSTRx",
    name: "MicroStrategy xStock",
    underlying_symbol: "MSTR",
  }),
  token({ id: "tok_crclx", symbol: "CRCLx", name: "Circle xStock", underlying_symbol: "CRCL" }),
  token({
    id: "tok_jup",
    symbol: "JUP",
    name: "Jupiter",
    asset_class: "crypto",
    underlying_symbol: null,
  }),
];

function symbolsFor(title: string, body = ""): string[] {
  return matchNewsToTokens({ title, body }, TOKENS).map((m) => m.symbol);
}

test("the NVIDIA headline attaches to both wrappers over the same equity", () => {
  const matches = matchNewsToTokens(
    { title: "Nvidia (NVDA) Gives Amazon 364 Days to Pay for AI Chips, Meta Gets 90", body: "" },
    TOKENS,
  );
  assert.deepEqual(
    matches.map((m) => m.symbol),
    ["NVDAon", "NVDAx"],
  );
  assert.ok(matches.every((m) => m.term === "NVIDIA" || m.term === "NVDA"));
  assert.ok(matches.every((m) => m.field === "title"));
});

test("each mapped company reaches exactly its own token", () => {
  assert.deepEqual(symbolsFor("Tesla stock splits again as retail piles in"), ["TSLAx"]);
  assert.deepEqual(symbolsFor("Google DeepMind ships a new model"), ["GOOGLx"]);
  assert.deepEqual(symbolsFor("MicroStrategy buys another 5,000 bitcoin"), ["MSTRx"]);
  assert.deepEqual(symbolsFor("Circle files for a national bank charter"), ["CRCLx"]);
  assert.deepEqual(symbolsFor("Jupiter token holders vote on fee switch"), ["JUP"]);
});

test("an item that names none of our tokens attaches to nothing", () => {
  assert.deepEqual(symbolsFor("Solana memecoin volume climbs as fees hit a record"), []);
  assert.deepEqual(symbolsFor("Ethereum staking yields slip after the upgrade"), []);
});

test("a plan called strategy is not the company called Strategy", () => {
  assert.deepEqual(symbolsFor("A Bitcoin Strategy for the Next Decade"), []);
  assert.deepEqual(symbolsFor("The best trading strategy right now"), []);
  assert.deepEqual(symbolsFor("Strategy Buys More Bitcoin, Files for a Preferred Share Sale"), [
    "MSTRx",
  ]);
});

test("the token is named when the term appears only in the article body", () => {
  const matches = matchNewsToTokens(
    { title: "Chip demand keeps climbing into the new year", body: "NVIDIA said orders rose." },
    TOKENS,
  );
  assert.deepEqual(
    matches.map((m) => ({ symbol: m.symbol, field: m.field })),
    [
      { symbol: "NVDAon", field: "body" },
      { symbol: "NVDAx", field: "body" },
    ],
  );
});

test("the headline wins over the body, and the longest term is the one recorded", () => {
  const [nvda] = matchNewsToTokens(
    { title: "NVIDIA guides higher", body: "NVDA shares rose after the call." },
    TOKENS,
  );
  assert.equal(nvda.term, "NVIDIA");
  assert.equal(nvda.field, "title");
});

test("matching is deterministic and order is by symbol", () => {
  const item = { title: "Tesla and NVIDIA both report this week", body: "" };
  const first = matchNewsToTokens(item, TOKENS);
  const second = matchNewsToTokens(item, [...TOKENS].reverse());
  assert.deepEqual(first, second);
  assert.deepEqual(
    first.map((m) => m.symbol),
    ["NVDAon", "NVDAx", "TSLAx"],
  );
});

test("whole words only: NVDA does not fire inside NVDAx or in a mint address", () => {
  assert.equal(termFires("NVDAx is trading at a premium", { term: "NVDA" }), null);
  assert.equal(
    termFires("mint 9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", { term: "MSTR" }),
    null,
  );
});

test("a token with no mapped entry still gets a name and a symbol", () => {
  const custom = token({
    id: "tok_new",
    symbol: "NEWx",
    name: "Newco xStock",
    underlying_symbol: "NEW",
  });
  const terms = entityTermsFor(custom).map((t) => t.term);
  assert.deepEqual(terms, ["NEW", "NEWx"]);
  assert.deepEqual(
    matchNewsToTokens({ title: "NEW guidance lifts the shares", body: "" }, [custom]).map((m) => m.term),
    ["NEW"],
  );
  // A name it was never given is not a match: "Newco" is not the whole word "NEW".
  assert.deepEqual(matchNewsToTokens({ title: "Newco raises guidance", body: "" }, [custom]), []);
});

test("the reason sentence names the term and where it fired", () => {
  const [match] = matchNewsToTokens({ title: "Tesla recalls vehicles", body: "" }, TOKENS);
  assert.equal(matchReasonSentence(match), 'Attached because "Tesla" appears in the headline.');
});
