/**
 * The `/search` page, rendered as markup.
 *
 * Four claims are checked here because they are product requirements rather than
 * styling:
 *
 *   - the matched words are marked with `<mark>`, and nothing in a stored Take
 *     becomes markup (a body containing `<script>` renders as characters);
 *   - a group that could not be read is said out loud and the "nothing matches"
 *     frame is withheld, because that frame is a claim the read did not settle;
 *   - the empty state names what is searchable and offers values the record holds,
 *     rather than showing an empty frame;
 *   - the counts carry their denominators, and no rendered copy carries an em dash.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SearchPageBody } from "../components/ceramic/search-page-view";
import { SEARCHABLE_EXCLUSIONS, type SearchPayload } from "./record-search";

const READ_AT = "2026-12-15T14:59:00.000Z";

type View = SearchPayload & { degraded: { group: string; error: string }[] };

function payload(over: Partial<View> = {}): View {
  return {
    query: "wrapper basis",
    terms: ["wrapper", "basis"],
    groups: [
      {
        kind: "take",
        label: "Takes",
        note: "the claim, its title and its stored evidence",
        indexed: 19,
        hits: [
          {
            kind: "take",
            id: "take_1",
            href: "/take/take_1",
            title: "NVDAx and NVDAon are one equity at two prices",
            fragment: "It is a \u0001wrapper\u0002 \u0001basis\u0002: two issuers, two pools",
            matched: "body",
            matched_label: "in its title or prose",
            author: "sana-iqbal",
            author_label: "human account",
            context: "on NVDAx",
            written_at: "2026-11-29T14:52:36.011Z",
            score: 0.5,
          },
        ],
      },
      { kind: "challenge", label: "Challenges", note: "the objection", indexed: 9, hits: [] },
      { kind: "token", label: "Tokens", note: "symbol", indexed: 7, hits: [] },
      { kind: "person", label: "People", note: "names", indexed: 3, hits: [] },
      { kind: "agent", label: "Agents", note: "names", indexed: 1, hits: [] },
    ],
    counts: { take: 1, challenge: 0, token: 0, person: 0, agent: 0 },
    total: 1,
    empty: null,
    empty_reason: null,
    notes: [],
    coverage: { takes: 19, challenges: 9, tokens: 7, devnet: 0, people: 3, agents: 1 },
    suggestions: [],
    read_at: READ_AT,
    jump: null,
    degraded: [],
    ...over,
  };
}

const render = (view: View) =>
  renderToStaticMarkup(createElement(SearchPageBody, { view }));

test("the matched words are marked and the heading is the whole title", () => {
  const html = render(payload());
  assert.match(html, /<mark class="cjs-mark">wrapper<\/mark>/);
  assert.match(html, /NVDAx and NVDAon are one equity at two prices/);
  assert.match(html, /href="\/take\/take_1"/);
});

test("a Take body carrying markup is rendered as characters, never parsed", () => {
  const view = payload();
  view.groups[0].hits[0].fragment =
    "<script>alert(1)</script> a \u0001wrapper\u0002 \u0001basis\u0002";
  const html = render(view);
  assert.doesNotMatch(html, /<script>alert/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<mark class="cjs-mark">wrapper<\/mark>/);
});

test("every group carries the count it matched out of and the time the read happened", () => {
  const html = render(payload());
  assert.match(html, /1 of 19/);
  assert.match(html, /read 14:59 UTC on 2026-12-15/);
  assert.match(html, /19 Takes/);
  assert.match(html, /9 challenges/);
});

test("a hit names its author, its token, when it was written and where it matched", () => {
  const html = render(payload());
  assert.match(html, /sana-iqbal/);
  assert.match(html, /human account/);
  assert.match(html, /on NVDAx/);
  assert.match(html, /written 16d ago/);
  assert.match(html, /in its title or prose/);
});

test("an empty box explains what is searchable instead of showing an empty frame", () => {
  const view = payload({
    query: "",
    terms: [],
    groups: payload().groups.map((group) => ({ ...group, hits: [] })),
    counts: { take: 0, challenge: 0, token: 0, person: 0, agent: 0 },
    total: 0,
    empty: "blank",
    empty_reason: "Nothing was searched, because the box is empty.",
    suggestions: [
      { label: "NVDAx", href: "/search?q=NVDAx", kind: "token" },
      { label: "mira-okonjo", href: "/search?q=mira-okonjo", kind: "person" },
    ],
  });
  const html = render(view);
  assert.match(html, /Nothing is in the box yet/);
  assert.match(html, /does not search prices/);
  // The scope sentence is the page's lede; the card does not print it a second time.
  assert.equal(
    html.split("Search covers Takes (their titles, their prose and their stored evidence)").length - 1,
    1,
    "what is searchable is said once on the page, not twice",
  );
  assert.match(html, /Things this record does hold/);
  assert.match(html, /href="\/search\?q=NVDAx"/);
  assert.match(html, /href="\/search\?q=mira-okonjo"/);
  assert.doesNotMatch(html, /no_match/, "the reason is prose on the page, not a machine word");
});

test("a real miss says it is a miss and offers what the record does hold", () => {
  const html = render(
    payload({
      query: "zzz",
      groups: payload().groups.map((group) => ({ ...group, hits: [] })),
      counts: { take: 0, challenge: 0, token: 0, person: 0, agent: 0 },
      total: 0,
      empty: "no_match",
      empty_reason: "No stored row contains those words.",
      suggestions: [{ label: "JUP", href: "/search?q=JUP", kind: "token" }],
    }),
  );
  assert.match(html, /Nothing in the record matches/);
  assert.match(html, /zzz/);
  assert.match(html, /href="\/search\?q=JUP"/);
});

test("a group that could not be read is named, and the no-match frame is withheld", () => {
  const html = render(
    payload({
      groups: payload().groups.map((group) => ({ ...group, hits: [] })),
      counts: { take: 0, challenge: 0, token: 0, person: 0, agent: 0 },
      total: 0,
      empty: null,
      degraded: [{ group: "take", error: "statement timeout" }],
    }),
  );
  assert.match(html, /Incomplete read/);
  assert.match(html, /take \(statement timeout\)/);
  assert.doesNotMatch(html, /Nothing in the record matches/);
});

test("notes about dropped terms are printed rather than swallowed", () => {
  const html = render(
    payload({ notes: ["The query was cut at 80 characters.", "1 term was not searched, because a term has to be letters or digits."] }),
  );
  assert.match(html, /cut at 80 characters/);
  assert.match(html, /1 term was not searched/);
});

test("an exact symbol offers the token page in one step", () => {
  const html = render(
    payload({ jump: { label: "NVDAx · NVIDIA xStock", href: "/token/solana-mainnet-beta/Xsc", matched: "symbol" } }),
  );
  assert.match(html, /Open NVDAx · NVIDIA xStock/);
  assert.match(html, /href="\/token\/solana-mainnet-beta\/Xsc"/);
  assert.match(html, /that is this app&#x27;s symbol exactly|that is this app's symbol exactly/);
});

test("the page carries no em dash, and the search box is a form that works without JavaScript", () => {
  const html = render(payload());
  assert.equal(html.includes("\u2014"), false, "crew rule 9: no em dash in rendered copy");
  assert.match(html, /<form class="cjs-form" role="search" action="\/search" method="get"/);
  assert.match(html, /name="q"/);
  assert.match(html, /defaultValue|value="wrapper basis"/);
  assert.ok(SEARCHABLE_EXCLUSIONS.length > 0);
});

test("a token hit says it has no author and no writing date rather than printing a blank", () => {
  const view = payload();
  view.groups[2].hits = [
    {
      kind: "token",
      id: "tok_1",
      href: "/token/solana-mainnet-beta/Xsc",
      title: "NVDAx · NVIDIA xStock",
      fragment: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
      matched: "symbol",
      matched_label: "its exact symbol",
      author: null,
      author_label: null,
      context: "NVDAx on solana-mainnet-beta, a tokenized equity",
      written_at: null,
      score: 2,
    },
  ];
  const html = render(view);
  assert.match(html, /no author/);
  assert.match(html, /a registry row, so no author and no writing date/);
});
