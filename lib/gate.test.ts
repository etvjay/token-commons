/**
 * The gate: one shape on all five screens that explain a policy before they ask
 * for something.
 *
 * The defect this guards is the one the audit found: every one of these screens
 * was written as a memo, and a memo is what a reader meets before they have
 * decided whether they want the product at all. The shape that replaced it is
 * narrow on purpose, so the tests are about the shape:
 *
 *   1. one heading, and it is a line rather than a paragraph;
 *   2. one sentence of purpose;
 *   3. three or four single-line points, because the fifth is a policy detail;
 *   4. one action, in the markup before the disclosure;
 *   5. the rest behind a named `<details>`, so nothing was deleted, and a reader
 *      who never opens it still has the text in the page source.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Gate } from "../components/ceramic/gate";
import { emDashCount, renderedEmDashes } from "../lib/copy-guard";

/** Everything a reader sees, in document order, tags removed. */
function text(markup: string): string {
  return markup
    .replace(/<[^>]+>/g, "\n")
    .replace(/&[a-z]+;/g, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");
}

const SAMPLE = renderToStaticMarkup(
  createElement(Gate, {
    heading: "A heading that states the rule, not the page.",
    purpose: "One sentence saying what this screen is for.",
    points: ["The first thing a reader must know.", "The second.", "The third."],
    action: createElement("button", { type: "button" }, "Do the thing"),
    disclosure: createElement("p", null, "The policy, in full, behind the disclosure."),
  }),
);

test("the gate prints one heading, one purpose, and three to four points", () => {
  const lines = text(SAMPLE).split("\n");
  // heading, purpose, three points, the action, the summary, the count, the body
  assert.equal(lines[0], "A heading that states the rule, not the page.");
  assert.equal(lines[1], "One sentence saying what this screen is for.");
  assert.deepEqual(lines.slice(2, 5), [
    "The first thing a reader must know.",
    "The second.",
    "The third.",
  ]);
  assert.equal(lines[5], "Do the thing");

  const headings = SAMPLE.match(/<h[12] [^>]*>/g) ?? [];
  assert.equal(headings.length, 1, "a gate carries one heading and no eyebrow above it");
});

test("the heading and the purpose are a line each, and a point is never a paragraph", () => {
  const lines = text(SAMPLE).split("\n");
  assert.doesNotMatch(lines[0]!, /\. /, "the heading is one line, not two sentences");
  assert.doesNotMatch(lines[1]!, /\. \S/, "the purpose is one sentence");
  for (const point of lines.slice(2, 5)) {
    assert.doesNotMatch(point, /\. \S/, `a point is one line: "${point}"`);
    assert.ok(point.length <= 110, `a point stays inside one line: "${point}"`);
  }
});

test("the full policy is behind a disclosure that names what it holds", () => {
  assert.match(SAMPLE, /<details/);
  assert.ok(text(SAMPLE).includes("Read the full disclosure"));
  // Behind the toggle, so a reader who never opens it still has the text.
  assert.ok(text(SAMPLE).includes("The policy, in full, behind the disclosure."));
});

test("the action comes before the policy, so a reader meets the choice first", () => {
  assert.ok(SAMPLE.indexOf("Do the thing") < SAMPLE.indexOf("<details"));
});

test("a gate carries no em dash and no middot metadata chain", () => {
  assert.equal(renderedEmDashes(SAMPLE), 0);
  assert.equal(SAMPLE.includes("·"), false, "a middot chain is a density tell");
});

test("the five gated screens all render through this component, not their own shape", () => {
  // `ConnectPanel` reads the session through the app router, which a static
  // render does not mount, so the five pages are read rather than rendered: each
  // has to reach for `Gate`, supply its own heading, points and disclosure, and
  // must not print a second policy list of its own beside it.
  const pages = [
    "components/ceramic/vault-page-view.tsx",
    "components/ceramic/wallet-page-view.tsx",
    "components/ceramic/new-take-gate.tsx",
    "components/ceramic/agent-registration-view.tsx",
    "components/ceramic/notifications-page-view.tsx",
  ];
  for (const page of pages) {
    const source = readFileSync(join(process.cwd(), page), "utf8");
    assert.match(source, /import \{ Gate \} from "\.\/gate"/, `${page} uses the gate`);
    assert.match(source, /<Gate/, `${page} renders the gate`);
    assert.match(source, /heading=/, `${page} states the rule for itself`);
    assert.match(source, /points=\{/, `${page} prints its own three or four points`);
    assert.match(source, /disclosure=\{/, `${page} moves its policy into the disclosure`);
    assert.equal(emDashCount(source), 0, `${page} carries no em dash`);
    assert.equal(source.includes("·"), false, `${page} carries no middot chain`);
  }
});
