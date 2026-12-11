import assert from "node:assert/strict";
import { test } from "node:test";
import { freshnessCaption, retrievedLabel } from "./format";

/**
 * Freshness display rules (BUILD_PLAN §6: "Cached data age visible when stale").
 *
 * A cached snapshot may be days old. The caption has to carry its age, and the
 * retrieved timestamp has to carry a date when the read was not today, or a
 * stale number reads as a current one.
 */

const NOW = Date.parse("2026-12-11T09:30:00.000Z");

test("a retrieval earlier today shows clock time and its age", () => {
  const label = retrievedLabel("2026-12-11T09:12:44.000Z", NOW);
  assert.equal(label, "09:12:44 UTC (17m ago)");
});

test("a retrieval from an earlier day shows the date and its age, never a bare clock time", () => {
  const label = retrievedLabel("2026-12-09T23:59:00.000Z", NOW);
  assert.equal(label, "2026-12-09 23:59 UTC (1d ago)");
  assert.ok(!label.startsWith("23:59:00"), "a two-day-old read must not look like this morning");
});

test("a missing or unparseable retrieval time renders a dash, not a guess", () => {
  assert.equal(retrievedLabel(null, NOW), "—");
  assert.equal(retrievedLabel("not-a-date", NOW), "—");
});

test("cached freshness always carries an age", () => {
  assert.equal(freshnessCaption("cached", "2026-12-11T07:30:00.000Z", NOW), "cached · 2h ago");
  assert.equal(freshnessCaption("live", "2026-12-11T09:29:00.000Z", NOW), "live");
  assert.equal(freshnessCaption("unavailable", null, NOW), "no market data");
});

test("a cached caption without a timestamp degrades to 'cached', never to 'live'", () => {
  assert.equal(freshnessCaption("cached", null, NOW), "cached");
});
