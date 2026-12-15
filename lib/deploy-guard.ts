/**
 * Whether a deployment should seed the database.
 *
 * This is the guard that makes "seeded exactly once" a property of the code
 * rather than of the operator remembering: `scripts/db-init.ts` runs on every
 * deploy, and the only thing that lets it write a dataset is a database that is
 * both empty and unmarked.
 *
 * The third case is the one worth stating plainly. A populated database with no
 * marker was not seeded by this bundle (a restored backup, a database another
 * tool wrote). Seeding it would truncate someone's data as a side effect of a
 * deploy, so it is recorded and left alone.
 */

export type SeedDecision =
  | { seed: true; reason: "fresh" }
  | { seed: false; reason: "already-seeded" }
  | { seed: false; reason: "pre-existing" };

export interface SeedState {
  /** A `seeded_at` marker exists in `deploy_state`. */
  hasMarker: boolean;
  /** Rows in `tokens`, the dataset's own entry point. */
  tokenCount: number;
}

export function decideSeed(state: SeedState): SeedDecision {
  if (state.hasMarker) return { seed: false, reason: "already-seeded" };
  if (state.tokenCount > 0) return { seed: false, reason: "pre-existing" };
  return { seed: true, reason: "fresh" };
}

/** The sentence the deploy log prints for each decision. */
export function describeSeedDecision(decision: SeedDecision, tokenCount: number): string {
  switch (decision.reason) {
    case "fresh":
      return "database is empty and unmarked: seeding the captured dataset";
    case "already-seeded":
      return "seed marker present; nothing to seed, no row will change";
    case "pre-existing":
      return `${tokenCount} token row(s) already present without a seed marker; recorded as pre-existing and left untouched`;
  }
}
