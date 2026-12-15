import assert from "node:assert/strict";
import { test } from "node:test";
import { decideSeed, describeSeedDecision } from "./deploy-guard";

/**
 * The seed guard is the only thing standing between "deploy twice" and "the
 * dataset was written twice", so each branch is asserted rather than assumed.
 */

test("an empty, unmarked database is seeded", () => {
  const d = decideSeed({ hasMarker: false, tokenCount: 0 });
  assert.deepEqual(d, { seed: true, reason: "fresh" });
});

test("a marked database is never seeded again, even if it holds no tokens", () => {
  // The marker is the record of a completed seed. Re-seeding because the row
  // count looks wrong would hide a truncation that already happened.
  const d = decideSeed({ hasMarker: true, tokenCount: 0 });
  assert.deepEqual(d, { seed: false, reason: "already-seeded" });
  assert.equal(decideSeed({ hasMarker: true, tokenCount: 7 }).seed, false);
});

test("a populated database without a marker is left untouched", () => {
  // A restore looks exactly like this, and a deploy must not truncate it.
  const d = decideSeed({ hasMarker: false, tokenCount: 1 });
  assert.deepEqual(d, { seed: false, reason: "pre-existing" });
  assert.equal(decideSeed({ hasMarker: false, tokenCount: 12_000 }).reason, "pre-existing");
});

test("the log line for each decision names the same fact the decision rested on", () => {
  assert.match(describeSeedDecision({ seed: true, reason: "fresh" }, 0), /seeding/);
  assert.match(describeSeedDecision({ seed: false, reason: "already-seeded" }, 0), /nothing to seed/);
  const pre = describeSeedDecision({ seed: false, reason: "pre-existing" }, 42);
  assert.match(pre, /42 token row\(s\)/);
  assert.match(pre, /left untouched/);
});
