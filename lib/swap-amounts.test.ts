import assert from "node:assert/strict";
import { test } from "node:test";
import { formatAtoms, parseDecimalToAtoms } from "./swap-amounts";

test("parses whole and fractional amounts into atomic units", () => {
  assert.equal(parseDecimalToAtoms("0.01", 9), 10_000_000n);
  assert.equal(parseDecimalToAtoms("1", 9), 1_000_000_000n);
  assert.equal(parseDecimalToAtoms("750.5", 6), 750_500_000n);
  assert.equal(parseDecimalToAtoms("0.000000001", 9), 1n);
});

test("accepts grouping characters and rejects what it should", () => {
  assert.equal(parseDecimalToAtoms("1,000.25", 6), 1_000_250_000n);
  assert.equal(parseDecimalToAtoms("0", 9), null);
  assert.equal(parseDecimalToAtoms("", 9), null);
  assert.equal(parseDecimalToAtoms("abc", 9), null);
  assert.equal(parseDecimalToAtoms("-1", 9), null);
  // More decimal places than the mint has is an error, never a silent round.
  assert.equal(parseDecimalToAtoms("0.0000000001", 9), null);
});

test("keeps precision above the float-safe integer range", () => {
  const huge = "123456789012345678901";
  assert.equal(parseDecimalToAtoms(huge, 0), 123456789012345678901n);
});

test("formats atomic units without rounding up", () => {
  assert.equal(formatAtoms(10_000_000n, 9), "0.01");
  assert.equal(formatAtoms(749_949_526n, 6), "749.949526");
  assert.equal(formatAtoms(61_808_400_056n, 6), "61,808.400056");
  assert.equal(formatAtoms(0n, 9), "0");
  // 0.123456789 SOL is truncated to 6 places, never rounded to 0.123457.
  assert.equal(formatAtoms(123_456_789n, 9), "0.123456");
});

test("a formatted amount never exceeds the atomic amount", () => {
  for (const atoms of [1n, 999n, 1_234_567n, 749_949_526n, 61_808_400_056n]) {
    const shown = formatAtoms(atoms, 6, 6).replace(/,/g, "");
    assert.ok(parseDecimalToAtoms(shown, 6)! <= atoms, `${shown} must not exceed ${atoms}`);
  }
});
