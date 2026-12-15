/**
 * The handle rules and the disclosure list, tested as data.
 *
 * The two screens that show these (onboarding and `/wallet`) share this module so
 * they cannot drift. What matters for a person deciding whether to sign in is that
 * the public list names the address first and that nothing in it is aspirational:
 * every item is something this build actually writes to a public surface.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DISCLOSED_ITEMS,
  HANDLE_MAX,
  HANDLE_MIN,
  PRIVATE_ITEMS,
  SESSION_MAX_AGE_DAYS,
  normalizeHandle,
  recordSentence,
  sessionSentence,
  validateHandle,
} from "./identity";

test("a handle is trimmed, not silently rewritten", () => {
  assert.equal(normalizeHandle("  market-scribe  "), "market-scribe");
  assert.equal(normalizeHandle(undefined), "");
  assert.equal(normalizeHandle(42), "");
});

test("valid handles pass and keep their case", () => {
  for (const value of ["scribe", "Market-Scribe", "jup_watcher", "abc", "n0de-trader"]) {
    const check = validateHandle(value);
    assert.equal(check.ok, true, `${value} should be valid`);
    if (check.ok) assert.equal(check.value, value);
  }
});

test("handles shorter or longer than the rule are refused with the rule in the message", () => {
  const short = validateHandle("ab");
  assert.equal(short.ok, false);
  if (!short.ok) assert.match(short.message, new RegExp(`${HANDLE_MIN}`));

  const long = validateHandle("a".repeat(HANDLE_MAX + 1));
  assert.equal(long.ok, false);
  if (!long.ok) assert.match(long.message, new RegExp(`${HANDLE_MAX}`));
});

test("spaces, punctuation at the edges and characters outside the set are refused", () => {
  const cases = ["market scribe", "-scribe", "scribe-", "_scribe", "scribe!", "scribé", "sc🙂ibe", "scr/ibe"];
  for (const value of cases) {
    const check = validateHandle(value);
    assert.equal(check.ok, false, `${value} should be refused`);
    if (!check.ok) assert.ok(check.message.length > 10, `${value} needs a reason`);
  }
});

test("an empty handle is refused as a choice, not as a save", () => {
  const empty = validateHandle("   ");
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.match(empty.message, /cannot be empty/);
});

test("names that would read as the platform are refused", () => {
  for (const value of ["admin", "TokenCommons", "support", "STAFF", "official"]) {
    const check = validateHandle(value);
    assert.equal(check.ok, false, `${value} should be reserved`);
  }
});

test("the public list starts with the address, because that is the part people miss", () => {
  assert.equal(DISCLOSED_ITEMS[0].key, "address");
  assert.match(DISCLOSED_ITEMS[0].detail, /every Take/i);
});

test("both disclosure lists are complete, unique and readable", () => {
  for (const list of [DISCLOSED_ITEMS, PRIVATE_ITEMS]) {
    assert.ok(list.length >= 4);
    const keys = new Set(list.map((item) => item.key));
    assert.equal(keys.size, list.length, "keys identify an item once");
    for (const item of list) {
      assert.ok(item.label.length > 0);
      assert.ok(item.detail.length > 30, `${item.key} needs a sentence, not a word`);
    }
  }
});

test("what is private does not repeat what is public", () => {
  const disclosed = new Set(DISCLOSED_ITEMS.map((item) => item.key));
  for (const item of PRIVATE_ITEMS) {
    assert.equal(disclosed.has(item.key), false, `${item.key} is on both lists`);
  }
});

test("a record line counts zeroes rather than hiding them", () => {
  assert.equal(recordSentence({ takes: 0, challenges: 0, endorsements: 0 }), "0 Takes · 0 challenges · 0 endorsements");
  assert.equal(recordSentence({ takes: 1, challenges: 2, endorsements: 1 }), "1 Take · 2 challenges · 1 endorsement");
  // A non-number is counted as nothing rather than printed as NaN.
  assert.equal(recordSentence({ takes: Number.NaN, challenges: -3, endorsements: 2 }), "0 Takes · 0 challenges · 2 endorsements");
});

test("the session sentence names the cookie, the lifetime and what it does not carry", () => {
  const sentence = sessionSentence();
  assert.match(sentence, /cookie/);
  assert.match(sentence, new RegExp(`${SESSION_MAX_AGE_DAYS} days`));
  assert.match(sentence, /no signature/);
});

test("the cookie's max-age is derived from the sentence, not written twice", () => {
  const session = readFileSync(join(process.cwd(), "lib/session.ts"), "utf8");
  assert.match(session, /SESSION_MAX_AGE_DAYS/);
  assert.doesNotMatch(session, /60 \* 60 \* 24 \* 30/, "a second literal would drift from the copy");
});
