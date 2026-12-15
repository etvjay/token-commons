/**
 * Which record an observation belongs to.
 *
 * The seed writes two kinds of `market_snapshots` row: a demo fixture whose
 * numbers were generated (the backdated daily series a fresh seed needs so the
 * chart is not blank), and a read the provider actually published. Both are
 * honest rows with an honest `provider`, and both belong on a page. What is not
 * honest is arithmetic across the seam between them.
 *
 * A change percentage may only be printed across two observations of the same
 * population. The JUP page once showed a 77.82% one-day fall that was a fixture
 * close ($0.83, scaled from an offline anchor) beside a live read ($0.1845):
 * nothing fell, two records were compared. This module is the one definition of
 * that seam, so the feed, the token page, the Take page and the chart all draw
 * the same line in the same place.
 *
 * The marker is the row's own `provider` and `source_endpoint`, which are stored
 * per row already: no new column, and an existing database needs no migration to
 * be told the truth about the rows it holds.
 */

export type MarketPopulation = "fixture" | "read";

export interface SnapshotProvenance {
  provider?: string | null;
  /** `market_snapshots.source_endpoint`; the backfill suffix is part of the marker. */
  endpoint?: string | null;
}

/**
 * Anything whose provider or endpoint names a demo, a fixture, or a backfill is
 * a generated observation. Everything else is a provider read.
 */
const FIXTURE_MARKER = /\b(demo|fixture|backfill|synthetic)\b/i;

export function marketPopulation(row: SnapshotProvenance): MarketPopulation {
  const text = `${row.provider ?? ""} ${row.endpoint ?? ""}`;
  return FIXTURE_MARKER.test(text) ? "fixture" : "read";
}

/** True when a change between two observations measures a move and not a seam. */
export function samePopulation(a: SnapshotProvenance, b: SnapshotProvenance): boolean {
  return marketPopulation(a) === marketPopulation(b);
}

/** How a population is named in a sentence a reader can act on. */
export const POPULATION_WORD: Record<MarketPopulation, string> = {
  fixture: "a demo fixture",
  read: "a provider read",
};

/**
 * The sentence printed where a figure would have been measured across the seam.
 * It names both sides, because "not comparable" without saying why is a puzzle.
 */
export function seamSentence(a: SnapshotProvenance, b: SnapshotProvenance): string {
  const from = POPULATION_WORD[marketPopulation(a)];
  const to = POPULATION_WORD[marketPopulation(b)];
  return from === to
    ? "no change is measured between these two observations"
    : `one observation is ${from} and the other is ${to}, so no change is measured across that seam`;
}
