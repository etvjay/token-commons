import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { CreateTakeSchema } from "./take-input";
import { compileForecast } from "./compile-forecast";
import { EM_DASH, emDashCount } from "./copy-guard";
import {
  DEFAULT_MOVE_PCT,
  QUICK_METRIC,
  SENTENCE_MAX,
  SENTENCE_MIN,
  compileQuickTake,
  longDate,
  mirrorLevel,
  operatorFor,
  readHorizon,
  readStance,
  readTarget,
  roundPrice,
  type QuickTakeInput,
} from "./quick-take";

/**
 * The thirty second Take.
 *
 * A short composer is only an improvement if the record it produces is the same
 * record the long form produced. So the assertions here are not "the form has
 * three fields"; they are:
 *
 *   - the payload from three answers passes `CreateTakeSchema` and `compileForecast`
 *     untouched, which is the whole write path's contract;
 *   - the same draft submitted with advanced overrides equal to what was derived
 *     produces a byte-identical payload, which is what makes the two paths one path;
 *   - where the interface supplies a figure it says which figure and where it came
 *     from, and where it cannot it refuses rather than guessing;
 *   - no copy in either module carries an em dash.
 */

const NOW = Date.parse("2026-12-15T12:00:00Z");
const JUP_PRICE = 0.18;

function input(over: Partial<QuickTakeInput> = {}): QuickTakeInput {
  return {
    sentence: "JUP trades above $0.19 into the January unlock",
    tokenId: "tok_JUP",
    symbol: "JUP",
    priceUsd: JUP_PRICE,
    priceProvider: "CoinGecko",
    priceAt: "2026-12-15T09:00:00Z",
    horizonDays: 17,
    resolutionAt: "2027-01-01T12:00:00Z",
    falsifier: "",
    stanceOverride: null,
    forecastOverride: null,
    invalidationsOverride: null,
    parentTakeId: null,
    nowMs: NOW,
    ...over,
  };
}

/* ------------------------------------------------------------ the words */

test("a direction is only read when the sentence names exactly one", () => {
  assert.deepEqual(readStance("JUP trades above $0.19 by January"), {
    stance: "bullish",
    inferred: true,
    direction: "up",
  });
  assert.equal(readStance("NVDAx falls below $120 after the split").stance, "bearish");
  assert.equal(readStance("NVDAx falls below $120 after the split").inferred, true);

  // Both directions in one sentence is a real thing people write, and it is not
  // a stance: the writer is asked to pick with the chip instead of being assigned
  // one by a keyword counter.
  const both = readStance("Above today's price but below last month's high");
  assert.equal(both.inferred, false);
  assert.equal(both.direction, null);

  const none = readStance("Structural demand for the wrapper");
  assert.equal(none.inferred, false);
  assert.equal(none.direction, null);
});

test("the operator follows the direction, not the first comparator character", () => {
  assert.equal(operatorFor("bullish", "up"), ">=");
  assert.equal(operatorFor("bearish", "down"), "<=");
  assert.equal(operatorFor("bearish", null), "<=");
  assert.equal(operatorFor("bullish", null), ">=");
  assert.equal(operatorFor("neutral", null), ">=");
});

/* ---------------------------------------------------------- the target */

test("a figure in the sentence wins over one derived from the price", () => {
  const dollars = readTarget("JUP trades above $0.19 by January", "bullish", "up", JUP_PRICE);
  assert.equal(dollars.target, 0.19);
  assert.equal(dollars.source, "sentence_price");

  const percent = readTarget("JUP up 10% by January", "bullish", "up", JUP_PRICE);
  assert.equal(percent.source, "sentence_percent");
  assert.equal(percent.target, 0.198);

  const down = readTarget("JUP down 20% by January", "bearish", "down", JUP_PRICE);
  assert.equal(down.target, 0.144);

  const doubled = readTarget("JUP doubles by January", "bullish", "up", JUP_PRICE);
  assert.equal(doubled.source, "multiple");
  assert.equal(doubled.target, 0.36);
});

test("with no figure in the sentence the target is a disclosed default off the price", () => {
  const read = readTarget("JUP keeps climbing into the unlock", "bullish", "up", JUP_PRICE);
  assert.equal(read.source, "default");
  assert.equal(read.target, roundPrice(JUP_PRICE * (1 + DEFAULT_MOVE_PCT / 100)));
  assert.match(read.clause, /5% above the stored price/);
});

test("no price and no figure is a refusal, never a guessed target", () => {
  const read = readTarget("JUP keeps climbing", "bullish", "up", null);
  assert.equal(read.target, null);
  assert.equal(read.source, "none");
});

test("the falsifier is the same distance the other way, which is the shape the brief shows", () => {
  // A $0.19 target on a $0.18 token is disproved at $0.17.
  assert.equal(mirrorLevel(0.18, 0.19), 0.17);
  assert.equal(mirrorLevel(124.2, 130), 118.4);
  // A target more than double the price has no mirror above zero, so the line
  // falls back to half the price rather than to a negative number.
  assert.equal(mirrorLevel(0.18, 0.9), 0.09);
});

/* --------------------------------------------------------- the horizon */

test("a preset and an exact date both land on a date the preview can print", () => {
  assert.equal(readHorizon("week", "", NOW).horizonDays, 7);
  assert.equal(readHorizon("month", "", NOW).horizonDays, 30);
  assert.equal(readHorizon("quarter", "", NOW).horizonDays, 90);

  const exact = readHorizon("exact", "2027-01-01", NOW);
  assert.equal(exact.ok, true);
  assert.equal(exact.horizonDays, 17);
  assert.equal(exact.label, "1 January 2027");
});

test("a date in the past or past the year ceiling is refused in words", () => {
  const past = readHorizon("exact", "2026-12-01", NOW);
  assert.equal(past.ok, false);
  assert.match(past.error ?? "", /future/);

  const far = readHorizon("exact", "2028-06-01", NOW);
  assert.equal(far.ok, false);
  assert.match(far.error ?? "", /365/);
});

/* ------------------------------------------------- the compiled record */

test("three answers produce a payload the write path accepts unchanged", () => {
  const compiled = compileQuickTake(input());
  assert.equal(compiled.ok, true, compiled.blockers.join(" | "));
  const payload = compiled.payload;
  assert.ok(payload);

  const parsed = CreateTakeSchema.safeParse(payload);
  assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues));

  // The real write-path compiler, not a reimplementation of it: this is the check
  // that makes "the short path is still a valid Take" a fact rather than a claim.
  const forecast = compileForecast(payload.forecast ?? null, payload.horizonDays);
  assert.equal(forecast.ok, true, forecast.ok ? "" : forecast.reason);
  assert.equal(forecast.ok && forecast.predicate.metricId, QUICK_METRIC);
  assert.equal(payload.invalidationConditions.length, 1);
  assert.ok(payload.body.length >= 40);
});

test("the sentence is the title, so the feed prints the author's own words", () => {
  const compiled = compileQuickTake(input({ sentence: "  JUP holds above $0.19 through January  " }));
  assert.equal(compiled.payload?.title, "JUP holds above $0.19 through January");
});

test("the short path and the advanced path produce the same record", () => {
  const short = compileQuickTake(input());
  assert.ok(short.payload);

  // The advanced panel is the same draft with the derived values written into it
  // by hand, which is exactly what a writer who opened Advanced and changed
  // nothing would submit.
  const advanced = compileQuickTake(
    input({
      falsifier: short.preview.falsifier,
      stanceOverride: short.preview.stance,
      forecastOverride: {
        metric: QUICK_METRIC,
        operator: ">=",
        target: 0.19,
        quote_unit: "USD",
      },
      invalidationsOverride: [short.preview.falsifier],
    }),
  );

  assert.deepEqual(advanced.payload, short.payload);
});

test("the preview says what was inferred and what was supplied, and shows the sentence first", () => {
  const compiled = compileQuickTake(input());
  const p = compiled.preview;

  assert.equal(p.stance, "bullish");
  assert.equal(p.stanceInferred, true);
  assert.equal(p.claim, "JUP trades at or above $0.19 by 1 January 2027");
  assert.match(p.confirm, /^You claim JUP trades at or above \$0\.19 by 1 January 2027\./);
  assert.match(p.confirm, /Trading below \$0\.17 on that date would prove you wrong\.$/);
  assert.equal(p.falsifier, "JUP trades below $0.17 on 1 January 2027");

  const supplied = p.supplied.join("\n");
  assert.match(supplied, /the stance, bullish, read from the direction words/);
  assert.match(supplied, /the target, the price you named in your sentence/);
  assert.match(supplied, /the date, 1 January 2027, which is 17 days from today/);
  assert.match(supplied, /the third answer, drawn from the price because you left it blank/);
});

test("a stance the writer flipped is reported as theirs, not as inferred", () => {
  const flipped = compileQuickTake(input({ stanceOverride: "bearish" }));
  assert.equal(flipped.preview.stance, "bearish");
  assert.equal(flipped.preview.stanceInferred, false);
  assert.match(flipped.preview.supplied.join("\n"), /set by you to bearish/);
  // A bearish stance on a target above the price is a real mistake, and the
  // composer says so without blocking the write.
  assert.equal(flipped.cautions.length > 0, true);
});

test("a falsifier the writer typed is used verbatim and quoted back", () => {
  const typed = compileQuickTake(input({ falsifier: "JUP closes under $0.15 on any day before January" }));
  assert.equal(typed.preview.falsifier, "JUP closes under $0.15 on any day before January");
  assert.match(typed.preview.confirm, /You named a falsifier: JUP closes under/);
  assert.equal(typed.payload?.invalidationConditions[0], "JUP closes under $0.15 on any day before January");
});

test("nothing is published until the sentence is one", () => {
  const tiny = compileQuickTake(input({ sentence: "up" }));
  assert.equal(tiny.ok, false);
  assert.equal(tiny.payload, null);
  assert.match(tiny.blockers.join(" "), new RegExp(`at least ${SENTENCE_MIN}`));
});

test("a sentence is cut to the title ceiling rather than being refused at submit", () => {
  const long = "x".repeat(SENTENCE_MAX + 40);
  const compiled = compileQuickTake(input({ sentence: long }));
  assert.equal(compiled.payload?.title.length, SENTENCE_MAX);
});

test("with no stored price and no figure the composer refuses and says what to type", () => {
  const compiled = compileQuickTake(
    input({ sentence: "JUP keeps climbing into the unlock", priceUsd: null }),
  );
  assert.equal(compiled.ok, false);
  assert.equal(compiled.payload, null);
  assert.match(compiled.blockers.join(" "), /No price is stored for JUP/);
});

test("with no stored price the third answer has to come from the writer, and that is disclosed", () => {
  // Nothing can be derived without a price, so the falsifier stops being a
  // derived default and becomes a question the writer has to answer. It is one of
  // the three fields, so the short path still works; it just stops being silent.
  const blank = compileQuickTake(
    input({ sentence: "JUP trades at or above $0.25 by January", priceUsd: null }),
  );
  assert.equal(blank.ok, false);
  assert.equal(blank.preview.falsifierDefault, null);
  assert.match(blank.blockers.join(" "), /third question/);

  const answered = compileQuickTake(
    input({
      sentence: "JUP trades at or above $0.25 by January",
      priceUsd: null,
      falsifier: "JUP trades below $0.20 on that date",
    }),
  );
  assert.equal(answered.ok, true, answered.blockers.join(" | "));
  assert.equal(answered.preview.priceLabel, null);
  assert.match(answered.preview.priceAbsent ?? "", /No price is stored for JUP/);
  assert.match(answered.cautions.join(" "), /compiled from the level you typed/);
});

test("a revision keeps the words of the version it restates", () => {
  const prior = "The wrapper lags the underlying by a session and I expect that gap to close this month, which is the whole claim.";
  const compiled = compileQuickTake(
    input({ sentence: "NVDAx closes the session gap", symbol: "NVDAx", versionBody: prior }),
  );
  assert.equal(compiled.payload?.body, prior);
});

test("no em dash reaches the composer's copy", () => {
  for (const file of ["lib/quick-take.ts", "components/take-composer.tsx"]) {
    const source = fs.readFileSync(path.join(process.cwd(), file), "utf8");
    assert.equal(emDashCount(source.split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join("\n")), 0, file);
  }
  assert.equal(EM_DASH.length, 1);
});

test("the composer builds its payload from the compiler and not by hand", () => {
  const source = fs.readFileSync(path.join(process.cwd(), "components/take-composer.tsx"), "utf8");
  assert.match(source, /from "@\/lib\/quick-take"/);
  assert.match(
    source,
    /body: JSON\.stringify\(compiled\.payload\)/,
    "the POST body must be the compiled payload, or the two paths are two paths",
  );
  // The failure this guards against is a second payload built in the view, which
  // is how the two paths would drift into two different records.
  assert.doesNotMatch(source, /const payload = \{/);
  assert.doesNotMatch(source, /tokenId:\s*tokenId,/);
});
