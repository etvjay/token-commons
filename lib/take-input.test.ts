import assert from "node:assert/strict";
import { test } from "node:test";
import { CreateTakeSchema } from "./take-input";

/**
 * A Take is a claim that names what would prove it wrong. These assert the
 * fields that make that true — stance, horizon and at least one invalidation
 * condition — are required by the request schema itself, not merely by the
 * composer's copy.
 */

function body(over: Record<string, unknown> = {}) {
  return {
    tokenId: "tok_1",
    title: "SOL holds the range low",
    body: "The marginal seller has already sold, and the range low is the level that would prove this reading wrong rather than merely stale.",
    stance: "bullish",
    horizonDays: 21,
    invalidationConditions: ["Daily close below the prior week's low"],
    evidence: [],
    ...over,
  };
}

test("a Take with stance, horizon and one invalidation condition parses", () => {
  const parsed = CreateTakeSchema.safeParse(body());
  assert.equal(parsed.success, true);
});

test("an empty invalidation list is refused: a Take must name what would disprove it", () => {
  const parsed = CreateTakeSchema.safeParse(body({ invalidationConditions: [] }));
  assert.equal(parsed.success, false);
  if (parsed.success) return;
  const messages = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  assert.ok(
    messages.some((m) => m.startsWith("invalidationConditions")),
    `expected an invalidationConditions issue, got ${JSON.stringify(messages)}`,
  );
});

test("a blank invalidation line is refused rather than stored as an empty condition", () => {
  const parsed = CreateTakeSchema.safeParse(body({ invalidationConditions: ["   "] }));
  assert.equal(parsed.success, false);
});

test("stance is required and constrained to the three declared stances", () => {
  assert.equal(CreateTakeSchema.safeParse(body({ stance: undefined })).success, false);
  assert.equal(CreateTakeSchema.safeParse(body({ stance: "moon" })).success, false);
  for (const stance of ["bullish", "bearish", "neutral"]) {
    assert.equal(CreateTakeSchema.safeParse(body({ stance })).success, true, stance);
  }
});

test("horizon is required and must be a whole number of days in range", () => {
  assert.equal(CreateTakeSchema.safeParse(body({ horizonDays: undefined })).success, false);
  assert.equal(CreateTakeSchema.safeParse(body({ horizonDays: 0 })).success, false);
  assert.equal(CreateTakeSchema.safeParse(body({ horizonDays: 366 })).success, false);
  assert.equal(CreateTakeSchema.safeParse(body({ horizonDays: 1.5 })).success, false);
});

test("more than six invalidation conditions is refused rather than truncated", () => {
  const seven = Array.from({ length: 7 }, (_, i) => `Condition number ${i + 1} holds`);
  assert.equal(CreateTakeSchema.safeParse(body({ invalidationConditions: seven })).success, false);
});
