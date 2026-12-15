/**
 * The two brief surfaces, rendered.
 *
 * A brief is the one place the product prints model-written prose, so the
 * rendering rules are asserted rather than assumed: the label that says what it
 * is, a real link per cited source, the window it covers, and an honest empty
 * state where there is no brief at all.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NewsBriefStrip } from "../components/ceramic/news-brief-strip";
import { NewsBriefFeed } from "../components/ceramic/news-brief-feed";
import { visibleText } from "../eval/visible-text.mjs";
import { renderedEmDashes } from "./copy-guard";
import { BRIEF_ABSENCE, BRIEF_LABEL } from "./news-brief";
import { buildBriefView, windowLabel } from "./news-view";
import type { FeedBrief } from "./news-read";

const NOW = Date.parse("2026-12-15T15:30:00Z");

const BRIEF_ROW = {
  id: "brief_1",
  body: "Nvidia gave Amazon 364 days to pay for AI chips. The token read at 178.42 USD on-chain while the shares were closed.",
  model: "openai-compatible:test-model",
  window_start: "2026-12-15T00:00:00.000Z",
  window_end: "2026-12-15T15:00:00.000Z",
  written_at: "2026-12-15T15:00:00.000Z",
  cited_item_ids: ["news_1", "news_2"],
};

const ITEMS = [
  {
    id: "news_1",
    title: "Nvidia gives Amazon 364 days to pay for AI chips",
    publisher: "The Block",
    url: "https://example.com/nvidia-amazon",
    publishedAt: "2026-12-15T09:00:00.000Z",
    match: { tokenId: "tok_nvdax", symbol: "NVDAx", term: "NVIDIA", field: "title" as const },
  },
  {
    id: "news_2",
    title: "Nvidia guides to a stronger quarter",
    publisher: "Decrypt",
    url: "https://example.com/nvidia-guide",
    publishedAt: "2026-12-15T11:00:00.000Z",
    match: null,
  },
];

const VIEW = buildBriefView(BRIEF_ROW, ITEMS, NOW);

test("the token strip carries the brief, the label and a link per source", () => {
  const html = renderToStaticMarkup(createElement(NewsBriefStrip, { symbol: "NVDAx", brief: VIEW }));
  const text = visibleText(html);

  assert.match(text, /Nvidia gave Amazon 364 days/);
  assert.ok(text.includes(BRIEF_LABEL), "the label saying what a brief is must render");
  assert.match(text, /Summarised by a model from the sources listed/);
  assert.match(text, /over 2026-12-15 00:00 UTC to 2026-12-15 15:00 UTC/);
  assert.match(text, /Written 2026-12-15 15:00 UTC/);
  assert.equal(renderedEmDashes(text), 0);

  assert.match(html, /href="https:\/\/example\.com\/nvidia-amazon"/);
  assert.match(html, /href="https:\/\/example\.com\/nvidia-guide"/);
  assert.match(text, /Attached because "NVIDIA" appears in the headline/);
  assert.match(text, /The Block/);
});

test("a cited id with no stored item is counted, not silently dropped", () => {
  const view = buildBriefView(
    { ...BRIEF_ROW, cited_item_ids: ["news_1", "news_gone"] },
    ITEMS,
    NOW,
  );
  assert.equal(view.sources.length, 1);
  assert.equal(view.sourcesMissing, 1);
  const html = renderToStaticMarkup(createElement(NewsBriefStrip, { symbol: "NVDAx", brief: view }));
  assert.match(visibleText(html), /1 cited source is no longer stored/);
});

test("a token with no brief says so instead of rendering an empty card", () => {
  const html = renderToStaticMarkup(createElement(NewsBriefStrip, { symbol: "NVDAx", brief: null }));
  const text = visibleText(html);
  assert.ok(text.includes("No brief has been written for NVDAx yet."));
  assert.ok(text.includes(BRIEF_ABSENCE("NVDAx").slice(0, 40)));
  assert.equal(text.split("No brief has been written for NVDAx yet.").length - 1, 1, "the absence is said once, not twice");
  assert.equal(renderedEmDashes(text), 0);
  assert.doesNotMatch(text, /Summarised by a model/);
});

test("the feed lists each brief on one line: its token, its first sentence and its source", () => {
  const briefs: FeedBrief[] = [
    {
      brief: VIEW,
      token: {
        symbol: "NVDAx",
        name: "NVIDIA xStock",
        network: "solana-mainnet-beta",
        address: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
      },
    },
  ];
  const html = renderToStaticMarkup(createElement(NewsBriefFeed, { briefs }));
  const text = visibleText(html);

  assert.match(html, /href="\/token\/solana-mainnet-beta\/Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"/);
  assert.match(text, /NVDAx/);
  // The headline is the model's own first sentence, not a title the card wrote.
  assert.ok(text.includes("Nvidia gave Amazon 364 days to pay for AI chips."));
  assert.ok(!text.includes("The token read at 178.42 USD"), "the second sentence is on the token page");
  // The badge is the source, and it opens the item.
  assert.match(text, /The Block/);
  assert.match(html, /href="https:\/\/example\.com\/nvidia-amazon"/);
  // What a brief is, said once under the heading rather than under every card.
  assert.ok(text.includes(BRIEF_LABEL));
  assert.equal(text.split(BRIEF_LABEL).length - 1, 1);
  // The window is kept on the element a reader lands on, and is not invented.
  assert.match(html, /title="covers 2026-12-15 00:00 UTC/);
});

test("an empty feed says there is no brief yet, and does not invent one", () => {
  const html = renderToStaticMarkup(createElement(NewsBriefFeed, { briefs: [] }));
  const text = visibleText(html);
  assert.match(text, /No brief has been written yet/);
  assert.match(text, /empty rather than filled/);
  assert.equal(renderedEmDashes(text), 0);
});

test("the window label names both ends of the window", () => {
  assert.equal(
    windowLabel("2026-12-15T00:00:00.000Z", "2026-12-15T15:00:00.000Z"),
    "2026-12-15 00:00 UTC to 2026-12-15 15:00 UTC",
  );
});
