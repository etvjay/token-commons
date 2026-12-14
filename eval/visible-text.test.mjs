/**
 * The eval runner's page read, tested the way the bug it fixes showed up:
 * fixtures that carry React's real output shape, and mutations that must go red.
 *
 * A read that can only pass is not a read, so every region here has a companion
 * assertion that removes or renames the thing it looks for and gets false.
 *
 * Run: npm test    (or: npx tsx --test eval/visible-text.test.mjs)
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  visibleText,
  tokenPageRegions,
  takePageRegions,
  timelineKinds,
} from "./visible-text.mjs";

/** A token page shaped like the real one: React's comment separators, the flight
 *  payload in a script tag, kind badges laid out after each row's timestamp. */
const TOKEN_PAGE = `<!doctype html><html><head><title>JUP</title>
<script>self.__next_f.push([1,"About \\",\\"JUP\\"]}]])</script></head>
<body><header><span>Market cap</span><span>$620.87M</span></header>
<section class="card"><h2 class="text-[13px]">About <!-- -->JUP</h2>
<span class="badge">profile unavailable</span></section>
<section class="card"><h2>Liquidity &amp; pools</h2><span>GeckoTerminal</span></section>
<section><h2>Timeline</h2><span>3 takes · 2 events · 29 snapshots</span>
<article><span class="tnum">just now</span><span class="badge">market</span><span>$0.1872</span></article>
<article><span class="tnum">1m ago</span><span class="badge">take</span><a href="/take/x">A Take title</a></article>
<article><span class="tnum">2m ago</span><span class="badge">event</span><span>Mint authority is revoked</span></article>
<article><span class="tnum">3m ago</span><span class="badge">fork</span></article>
<article><span class="tnum">4m ago</span><span class="badge">challenge</span></article>
<p>Load more Challenge, fork, and endorsement counts are display metadata.
Market snapshots older than 15 minutes are labelled stale.</p></section>
<aside><h2>Discussion</h2><p>One-level objections and author responses.</p>
<h2>Spot trade</h2></aside></body></html>`;

test("visibleText rejoins text React split with a comment", () => {
  assert.match(visibleText("<h2>About <!-- -->JUP</h2>"), /^About JUP$/);
  assert.match(visibleText("<span>Endorse <!-- -->(<!-- -->3<!-- -->)</span>"), /Endorse \(3\)/);
  assert.match(
    visibleText('<h3>Challenges <span class="text-ink-500">(<!-- -->2<!-- -->)</span></h3>'),
    /^Challenges \(2\)$/,
  );
});

test("visibleText drops scripts, styles and markup, keeping the words", () => {
  const text = visibleText(
    '<script>self.__next_f.push([1,"About JUP"])</script><style>.take{color:red}</style><p>About</p><p>JUP</p>',
  );
  assert.equal(text, "About JUP");
});

test("visibleText decodes character references", () => {
  assert.equal(visibleText("<span>Liquidity &amp; pools</span>"), "Liquidity & pools");
  assert.equal(visibleText("<p>it&#x27;s &ldquo;quoted&rdquo;</p>"), "it's \u201cquoted\u201d");
  assert.equal(visibleText("<p>&#8212;</p>"), "\u2014");
});

test("visibleText collapses whitespace between inline elements", () => {
  assert.equal(visibleText("<div>\n  <span>just</span>  <span>now</span>\n</div>"), "just now");
});

test("H2 passes on a token page that renders all four regions", () => {
  const regions = tokenPageRegions(TOKEN_PAGE, "JUP");
  assert.deepEqual(
    { about: regions.about, timeline: regions.timeline, multiKind: regions.multiKind, discussion: regions.discussion, trade: regions.trade },
    { about: true, timeline: true, multiKind: true, discussion: true, trade: true },
  );
  assert.deepEqual(regions.kinds, ["challenge", "event", "fork", "market", "take"]);
});

test("H2 fails when the About panel is renamed", () => {
  const renamed = TOKEN_PAGE.replace("About <!-- -->JUP", "Overview <!-- -->JUP");
  assert.equal(tokenPageRegions(renamed, "JUP").about, false);
});

test("H2 fails when the About panel is removed", () => {
  const removed = TOKEN_PAGE.replace(/<section class="card"><h2[^>]*>About[\s\S]*?<\/section>/, "");
  assert.equal(tokenPageRegions(removed, "JUP").about, false);
});

test("H2 fails when the About heading is for a different token", () => {
  assert.equal(tokenPageRegions(TOKEN_PAGE, "SOL").about, false);
});

test("H2 does not read a heading out of the flight payload", () => {
  const payloadOnly = TOKEN_PAGE.replace(/<section class="card"><h2[^>]*>About[\s\S]*?<\/section>/, "");
  assert.equal(tokenPageRegions(payloadOnly, "JUP").about, false);
  assert.match(payloadOnly, /About \\",\\"JUP/);
});

test("H2 does not read regions out of class names", () => {
  const classesOnly = `<div class="timeline take-row market event"><span class="discussion-rail"></span><span class="spot-trade"></span></div>`;
  const regions = tokenPageRegions(classesOnly, "JUP");
  assert.deepEqual(
    { about: regions.about, timeline: regions.timeline, multiKind: regions.multiKind, discussion: regions.discussion, trade: regions.trade },
    { about: false, timeline: false, multiKind: false, discussion: false, trade: false },
  );
});

test("H2 multiKind needs rendered rows of each kind, not the words in copy", () => {
  const copyOnly = `<section><h2>Timeline</h2><p>No items in this stream yet.</p>
    <p>Load more Market snapshots older than 15 minutes are labelled stale.
    Takes, forks and challenges are attributed claims.</p></section>`;
  const regions = tokenPageRegions(copyOnly, "JUP");
  assert.equal(regions.timeline, true);
  assert.equal(regions.multiKind, false);
});

test("H2 multiKind fails when one kind stops rendering rows", () => {
  const noEvents = TOKEN_PAGE.replace(
    /<article><span class="tnum">2m ago<\/span><span class="badge">event<\/span>[\s\S]*?<\/article>/,
    "",
  );
  assert.deepEqual(timelineKinds(visibleText(noEvents)), ["challenge", "fork", "market", "take"]);
  assert.equal(tokenPageRegions(noEvents, "JUP").multiKind, false);
});

test("timelineKinds reads the row timestamp/badge pair in every form relativeTime emits", () => {
  const text = visibleText(
    '<article><span>just now</span><span>market</span></article>' +
      '<article><span>5s ago</span><span>take</span></article>' +
      '<article><span>2h ago</span><span>event</span></article>' +
      '<article><span>13d ago</span><span>fork</span></article>',
  );
  assert.deepEqual(timelineKinds(text), ["event", "fork", "market", "take"]);
});

const TAKE_PAGE = `<main><h1>JUP outperforms SOL</h1>
<h2>Observed since publication</h2><p>price 0.1868</p>
<div><h3>Evidence <span>(<!-- -->3<!-- -->)</span></h3></div>
<div><h3>Challenges <span>(<!-- -->2<!-- -->)</span></h3>
<h3>Forks <span>(<!-- -->1<!-- -->)</span></h3></div>
<h2>Invalidation</h2><ul><li>a disclosed buyback</li></ul>
<div><h2>Trade this Take</h2><span>devnet demo venue</span></div>
</main><footer><p>Endorsement is not accuracy.</p></footer>`;

test("H3 passes on a Take page that renders all six regions", () => {
  assert.deepEqual(takePageRegions(TAKE_PAGE), {
    thesis: true,
    evidence: true,
    invalidation: true,
    challenges: true,
    forks: true,
    trade: true,
  });
});

test("H3 fails when a region heading is renamed or removed", () => {
  for (const [heading, region] of [
    ["Evidence", "evidence"],
    ["Challenges", "challenges"],
    ["Forks", "forks"],
    ["Invalidation", "invalidation"],
  ]) {
    const mutated = TAKE_PAGE.replace(new RegExp(`>${heading}\\b`), ">Related");
    assert.equal(takePageRegions(mutated)[region], false, `${heading} should stop matching`);
  }
  const noTrade = TAKE_PAGE.replace("Trade this Take", "Trade");
  assert.equal(takePageRegions(noTrade).trade, false);
});

test("H3 thesis is the panel heading, not the word anywhere in the copy", () => {
  const thesisInBody = TAKE_PAGE.replace("Observed since publication", "Chart").replace(
    "<p>price 0.1868</p>",
    "<p>My thesis rests on one print.</p>",
  );
  assert.equal(takePageRegions(thesisInBody).thesis, false);
});
