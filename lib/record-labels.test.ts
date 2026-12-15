/**
 * The label table, the prose rewrite and the guard that keeps raw keys off pages.
 *
 * Each assertion here answers the audit that produced this module: the Take
 * prose that printed `price_change_percentage_24h`, the evidence row that read
 * `snapshot:snap_...#derived:range_position_pct`, the badge that said
 * `not_evaluable`, and the mandate that printed `single_token_single_snapshot`.
 * The last block is the guard itself: it fails on any identifier this module
 * knows reaching rendered text, so a new metric or mandate field cannot ship as
 * a raw key without someone writing its label.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { deriveSnapshotFacts } from "./agent/context";
import { metricDefinitions } from "./metrics";
import {
  deSlug,
  derivedFactFigure,
  derivedFigure,
  derivedWords,
  enumWord,
  enumWordOrRaw,
  humaniseText,
  mandateFieldLabel,
  metricCoverage,
  metricWords,
  plural,
  rawIdentifiersIn,
  sourceRefView,
} from "./record-labels";

/* ------------------------------------------------------------------ tables */

test("every metric the registry can score has a label, under its id, its field and its aliases", () => {
  const { missing, covered } = metricCoverage();
  assert.deepEqual(missing, [], `unmapped metric names: ${missing.join(", ")}`);
  assert.ok(covered >= metricDefinitions().length);
  // The two names the audit found on a live Take page.
  assert.deepEqual(metricWords("price_change_percentage_24h"), { label: "24h price change", inline: "24h change" });
  assert.deepEqual(metricWords("price_change_percentage_7d_in_currency"), {
    label: "7d price change",
    inline: "7d change",
  });
});

test("every derived fact the server computes has a label", () => {
  const facts = deriveSnapshotFacts({
    numbers: {
      current_price: 100,
      high_24h: 110,
      low_24h: 90,
      total_volume: 1_000,
      market_cap: 10_000,
      ath: 200,
    },
  } as never);
  assert.ok(facts.length >= 4, "the fixture produces the derived keys the prompt supplies");
  for (const fact of facts) {
    const words = derivedWords(fact.key);
    assert.ok(words, `derived key ${fact.key} has no label`);
    assert.doesNotMatch(words.inline, /_/, "a label is never an identifier");
    // A key with no declared figure shape falls back to "a signed change", so a
    // new derived fact must say which it is rather than inheriting the shape that
    // made a range position print as a gain.
    assert.ok(words.figure, `derived key ${fact.key} does not say what kind of figure it holds`);
  }
});

test("a figure's shape follows the fact, not the unit", () => {
  // Both a position and a change are measured on a 0 to 100 scale, and only one of
  // them has a direction. The table decides which, so the formatter cannot.
  assert.equal(derivedFigure("range_position_pct"), "position");
  assert.equal(derivedFigure("pct_from_24h_high"), "signed_pct");
  assert.equal(derivedFigure("volume_to_market_cap"), "ratio");
  assert.equal(derivedFactFigure("range_position_pct", 93.4132), "93.4132");
  assert.equal(derivedFactFigure("pct_from_24h_high", -4.4629), "-4.4629%");
  assert.equal(derivedFactFigure("pct_from_ath", 12.5), "+12.5000%");
  assert.equal(derivedFactFigure("volume_to_market_cap", 0.0844), "0.0844");
});

test("a verdict reads as a verdict, not as its enum value", () => {
  assert.equal(enumWord("verdict", "not_evaluable"), "Not evaluable");
  assert.equal(enumWord("verdict", "not_met"), "Not met");
  assert.equal(enumWord("take_status", "open"), "Open");
  assert.equal(enumWord("attestation_state", "none"), "Not attested");
  assert.equal(enumWord("evidence_kind", "onchain_metric"), "On-chain metric");
  assert.equal(enumWord("verdict", "something_new"), null, "an unknown value is not guessed");
  assert.equal(enumWordOrRaw("verdict", "something_new"), "Something new");
});

test("every mandate field the seeded agent declares has a sentence label", () => {
  const keys = [
    "scope",
    "can_sign",
    "can_trade",
    "min_volume_usd",
    "abstain_when_stale",
    "must_cite_snapshot",
    "max_snapshot_age_minutes",
  ];
  for (const key of keys) {
    const label = mandateFieldLabel(key);
    assert.ok(label, `mandate field ${key} has no label`);
    assert.doesNotMatch(label, /_/, "a mandate label is never the field name with spaces in it");
  }
});

test("counts carry the right plural", () => {
  assert.equal(plural(1, "challenge"), "1 challenge");
  assert.equal(plural(0, "challenge"), "0 challenges");
  assert.equal(plural(2, "challenge"), "2 challenges");
  assert.equal(plural(1, "Take"), "1 Take");
  assert.equal(plural(3, "Take"), "3 Takes");
});

test("a slug becomes a sentence with no underscore left in it", () => {
  assert.equal(deSlug("single_token_single_snapshot"), "Single token single snapshot");
  assert.doesNotMatch(deSlug("some_new_field"), /_/);
});

/* ------------------------------------------------------------------- prose */

test("the identifiers the audit found in Take prose read as English", () => {
  const stored =
    "Momentum is down on both measured windows: price_change_percentage_24h is -8.3711% and " +
    "price_change_percentage_7d_in_currency is -10.7786%, and derived_2 puts current_price -1.8164% " +
    "below the printed low_24h of $41.77. The move has depth behind it: pool_1 turned over $3,343,130 " +
    "against $2,175,846 of reserve, and derived_4 shows 24h volume of $6,480,558. I read take_1 and " +
    "take_2 as the same bearish trend captured one snapshot earlier.";
  const { text, changed } = humaniseText(stored);
  assert.equal(changed, true);
  assert.deepEqual(rawIdentifiersIn(text), [], `still raw: ${rawIdentifiersIn(text).join(", ")}`);
  // The figures survive the rewrite: only the names change.
  for (const figure of ["-8.3711%", "-10.7786%", "-1.8164%", "$41.77", "$3,343,130", "$6,480,558"]) {
    assert.ok(text.includes(figure), `the rewrite dropped ${figure}`);
  }
  assert.match(text, /the 24h change is -8\.3711%/);
  assert.match(text, /the 7d change is -10\.7786%/);
  assert.match(text, /spot price -1\.8164% below the printed 24h low/);
});

test("a snapshot reference in a sentence names the figure, not the row id", () => {
  const { text } = humaniseText(
    "A later snapshot shows price_change_percentage_7d_in_currency positive, and the row cites " +
      "snap_195be9eee83148a6a1c1003a directly.",
  );
  assert.match(text, /shows the 7d change positive/);
  assert.match(text, /cites a stored snapshot/);
  assert.deepEqual(rawIdentifiersIn(text), []);
});

test("prose that names no identifier is returned unchanged", () => {
  const stored = "Jupiter trades at $0.842 and the buyback keeps taking supply off the market.";
  const out = humaniseText(stored);
  assert.equal(out.changed, false);
  assert.equal(out.text, stored, "an ordinary word is not rewritten as a field name");
  assert.equal(out.raw, stored);
});

/* -------------------------------------------------------------- source refs */

test("a cited Take links when it exists and says so plainly when it does not", () => {
  const known = sourceRefView("take:take_b1bb8c6ce7a749b2a6c7a336", {
    knownTakeIds: new Set(["take_b1bb8c6ce7a749b2a6c7a336"]),
  });
  assert.equal(known?.href, "/take/take_b1bb8c6ce7a749b2a6c7a336");
  assert.equal(known?.absent, null);

  const missing = sourceRefView("take:take_b1bb8c6ce7a749b2a6c7a336", { knownTakeIds: new Set() });
  assert.equal(missing?.href, null);
  assert.match(missing?.absent ?? "", /is not in the record/);
  assert.equal(missing?.raw, "take:take_b1bb8c6ce7a749b2a6c7a336", "the identifier is kept for the data attribute");
});

test("a snapshot reference reads as the figure it carries, and keeps its raw form", () => {
  const ref = sourceRefView("snapshot:snap_43ed56e9f8c74bef97d23715#derived:range_position_pct");
  assert.equal(ref?.label, "Stored snapshot: position in the 24h range");
  assert.equal(ref?.href, null);
  assert.equal(ref?.absent, null);
  assert.equal(ref?.raw, "snapshot:snap_43ed56e9f8c74bef97d23715#derived:range_position_pct");

  const field = sourceRefView("snapshot:snap_43ed56e9f8c74bef97d23715#price_change_percentage_7d_in_currency");
  assert.equal(field?.label, "Stored snapshot: 7d change");
});

test("a pool or event reference names the kind of read, and claims no link", () => {
  assert.equal(sourceRefView("pool:49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6")?.label, "Stored pool read");
  assert.equal(sourceRefView("event:evt_7878b226069a40d291913ead")?.label, "Reported item");
  assert.equal(sourceRefView(null), null);
  assert.equal(sourceRefView("   "), null);
});
