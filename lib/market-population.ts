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

/* ------------------------------------------------ what a token's own days are */

export interface PopulationDay {
  /** `YYYY-MM-DD`, the UTC day the observation belongs to. */
  day: string;
  provider: string | null;
  endpoint: string | null;
  /** `COALESCE(observed_at, retrieved_at)`, the instant the day's close is taken at. */
  at: string;
  id: string;
}

export interface TimelinePopulations {
  /** UTC days whose close came from a provider read. */
  readDays: number;
  /** UTC days whose close came from a fixture, a backfill or a synthetic row. */
  fixtureDays: number;
}

/**
 * How many of a token's days are each record, counted the way the timeline draws
 * them: by the day's *close*, which is the row the timeline prints.
 *
 * This exists because the JUP timeline printed a fixture close ($0.8319) directly
 * above a provider read ($0.1860) as consecutive days. The seam rule withheld the
 * change percentage between them, which is right, and left two rows that read as
 * one series falling 78% overnight. A percentage was the smaller lie.
 *
 * Pure, so the rule that decides which days are drawn is testable without a page:
 * the last observation of a day decides that day's population, because that is the
 * observation the row prints.
 */
export function timelinePopulations(rows: PopulationDay[]): TimelinePopulations {
  const closes = new Map<string, PopulationDay>();
  for (const row of rows) {
    const current = closes.get(row.day);
    if (!current || row.at > current.at || (row.at === current.at && row.id > current.id)) {
      closes.set(row.day, row);
    }
  }
  let readDays = 0;
  let fixtureDays = 0;
  for (const row of closes.values()) {
    if (marketPopulation({ provider: row.provider, endpoint: row.endpoint }) === "fixture") fixtureDays += 1;
    else readDays += 1;
  }
  return { readDays, fixtureDays };
}

/** The shape `pg` and the harnesses both answer with. */
export interface PopulationQueryable {
  (sql: string, params?: unknown[]): Promise<readonly Record<string, unknown>[]>;
}

/**
 * A token's stored days, counted from the record rather than from a page.
 *
 * The figure the timeline prints about what it left out comes from here, not from
 * the rows it happened to fetch, so it cannot be the length of an array already
 * sliced for display.
 */
export async function readTimelinePopulations(
  db: PopulationQueryable,
  tokenId: string,
): Promise<TimelinePopulations> {
  const rows = await db(
    `SELECT to_char(timezone('UTC', COALESCE(observed_at, retrieved_at)), 'YYYY-MM-DD') AS day,
            provider,
            source_endpoint AS endpoint,
            COALESCE(observed_at, retrieved_at) AS at,
            id
       FROM market_snapshots
      WHERE token_id = $1`,
    [tokenId],
  );
  return timelinePopulations(
    rows.map((row) => ({
      day: String(row.day),
      provider: row.provider === null || row.provider === undefined ? null : String(row.provider),
      endpoint: row.endpoint === null || row.endpoint === undefined ? null : String(row.endpoint),
      at: row.at instanceof Date ? row.at.toISOString() : String(row.at),
      id: String(row.id),
    })),
  );
}
