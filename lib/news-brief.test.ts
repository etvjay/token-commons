/**
 * What a model may assert, checked mechanically.
 *
 * The refusal paths are fixtures here rather than a live model's mood: an id
 * that was never supplied, a sentence with no source, a number that is not in
 * the sources it cites, a fourth sentence. Each must produce a named refusal,
 * because a brief that fails a check has to be visible as a refusal.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  BRIEF_LABEL,
  MAX_BRIEF_SENTENCES,
  MARKET_READ_MAX_AGE_MINUTES,
  MARKET_SOURCE_ID,
  buildBriefPrompt,
  marketReadAgeOk,
  marketSourceText,
  normalizeBriefPunctuation,
  verifyBriefOutput,
  type BriefSource,
} from "./news-brief";
import { renderedEmDashes } from "./copy-guard";

const SOURCES: BriefSource[] = [
  {
    id: "news_1",
    publisher: "The Block",
    title: "Nvidia gives Amazon 364 days to pay for AI chips",
    body: "Nvidia extended payment terms to Amazon on a large order of accelerators.",
    url: "https://example.com/nvidia-amazon",
    publishedAt: "2026-12-15T09:00:00.000Z",
    term: "NVIDIA",
  },
  {
    id: "news_2",
    publisher: "Cointelegraph",
    title: "Strategy adds to its preferred share programme",
    body: "The company said the programme raised 500 million dollars.",
    url: "https://example.com/strategy-preferred",
    publishedAt: "2026-12-15T10:00:00.000Z",
    term: "Strategy",
  },
];

const MARKET = {
  symbol: "NVDAx",
  priceUsd: 178.42,
  change24hPct: -1.25,
  retrievedAt: "2026-12-15T14:00:00.000Z",
};

function corpi(): Map<string, string> {
  const byId = new Map<string, string>();
  for (const s of SOURCES) byId.set(s.id, `${s.title}. ${s.body}`);
  byId.set(MARKET_SOURCE_ID, marketSourceText(MARKET));
  return byId;
}

function check(raw: unknown) {
  return verifyBriefOutput(JSON.stringify(raw), (id) => corpi().get(id) ?? null);
}

test("a brief that cites the items it was given is accepted", () => {
  const result = check({
    sentences: [
      {
        text: "Nvidia gave Amazon 364 days to pay for AI chips, an unusually long window.",
        cites: ["news_1"],
      },
      {
        text: "The token read at 178.42 USD on-chain while the shares were closed.",
        cites: [MARKET_SOURCE_ID],
      },
    ],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.citedIds, ["news_1", MARKET_SOURCE_ID]);
  assert.equal(result.sentences, 2);
  assert.ok(result.body.startsWith("Nvidia gave Amazon 364 days"));
});

test("an id the model was not given is rejected, and the reason names it", () => {
  const result = check({
    sentences: [{ text: "Nvidia gave Amazon 364 days to pay.", cites: ["news_1", "news_99"] }],
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.status, "rejected");
  assert.match(result.reason, /news_99/);
  assert.match(result.reason, /not among the sources/);
});

test("a sentence with no source is unsupported, not published", () => {
  const result = check({
    sentences: [{ text: "Analysts expect the trend to continue.", cites: [] }],
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.status, "unsupported");
  assert.match(result.reason, /cites no source/);
});

test("a number that is not in the cited source is unsupported", () => {
  const result = check({
    sentences: [{ text: "Nvidia gave Amazon 700 days to pay for AI chips.", cites: ["news_1"] }],
  });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.status, "unsupported");
  assert.match(result.reason, /700/);
});

test("a number is allowed when the cited source carries it", () => {
  const result = check({
    sentences: [{ text: "The programme raised 500 million dollars.", cites: ["news_2"] }],
  });
  assert.equal(result.ok, true);
});

test("a fourth sentence is rejected by the ceiling", () => {
  const sentence = { text: "Strategy said the programme raised 500 million dollars.", cites: ["news_2"] };
  const result = check({ sentences: [sentence, sentence, sentence, sentence] });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.status, "rejected");
  assert.match(result.reason, new RegExp(String(MAX_BRIEF_SENTENCES)));
});

test("an empty sentences array is a decision, not a brief", () => {
  const result = check({ sentences: [] });
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.status, "unsupported");
});

test("output that is not JSON is rejected rather than guessed at", () => {
  const result = verifyBriefOutput("I could not find anything worth saying.", () => null);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.status, "rejected");
});

test("em dashes are normalised away before a brief is published", () => {
  assert.equal(normalizeBriefPunctuation("Nvidia won \u2014 and Amazon paid"), "Nvidia won, and Amazon paid");
  const result = check({
    sentences: [{ text: "Nvidia won \u2014 Amazon pays over 364 days.", cites: ["news_1"] }],
  });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(renderedEmDashes(result.body), 0);
});

test("the prompt carries the ids, the window and the no-invention rules", () => {
  const { system, prompt } = buildBriefPrompt({
    token: { symbol: "NVDAx", name: "NVIDIA xStock", underlying: "NVDA" },
    windowStart: "2026-12-15T00:00:00.000Z",
    windowEnd: "2026-12-15T15:00:00.000Z",
    sources: SOURCES,
    market: MARKET,
  });
  assert.match(prompt, /### id: news_1/);
  assert.match(prompt, /### id: news_2/);
  assert.match(prompt, new RegExp(`### id: ${MARKET_SOURCE_ID}`));
  assert.match(prompt, /2026-12-15T00:00:00.000Z to 2026-12-15T15:00:00.000Z/);
  assert.match(system, /Never add an event/);
  assert.match(system, /at most three sentences/i);
  assert.match(system, /copied exactly as given/);
  assert.equal(renderedEmDashes(system), 0);
  assert.equal(renderedEmDashes(prompt), 0);
});

test("the market sentence is rounded and dated, never a raw float", () => {
  const text = marketSourceText({
    symbol: "NVDAx",
    priceUsd: 121.00927240284612,
    change24hPct: -2.54417,
    retrievedAt: "2026-12-15T14:00:00.000Z",
  });
  assert.equal(
    text,
    "NVDAx on-chain market read, price 121.01 USD, 24h change -2.54%, read at 2026-12-15 14:00 UTC.",
  );
  assert.doesNotMatch(text, /\d{6,}/, "no long float survives into the prompt");
});

test("a stored read older than the ceiling is not offered to the model", () => {
  const now = Date.parse("2026-12-15T15:00:00Z");
  assert.equal(marketReadAgeOk("2026-12-15T14:30:00Z", now), true);
  assert.equal(
    marketReadAgeOk(new Date(now - (MARKET_READ_MAX_AGE_MINUTES + 1) * 60_000).toISOString(), now),
    false,
    "twelve-hour-old prices must not be printed beside today's news",
  );
  assert.equal(marketReadAgeOk(null, now), false);
  assert.equal(marketReadAgeOk("not a date", now), false);
});

test("the label says what a brief is, plainly", () => {
  assert.match(BRIEF_LABEL, /Summarised by a model from the sources listed/);
  assert.match(BRIEF_LABEL, /not a report by a person/);
  assert.equal(renderedEmDashes(BRIEF_LABEL), 0);
});
