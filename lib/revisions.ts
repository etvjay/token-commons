import type { ForecastSpec, Stance, TakeStatus } from "./types";

/**
 * Revision rules (PRODUCT §4).
 *
 * A revision is a new Take linked to the version it supersedes through
 * `version_of_take_id`. The prior published version is never edited: only its
 * status moves to `superseded`, so the argument that was actually made stays
 * readable exactly as it was made.
 *
 * A fork is a different thing — a new independent Take linked through
 * `parent_take_id`. The two links are kept separate because a fork disagrees
 * with its parent while a revision restates it.
 */

/** The fields the rules actually read, so callers can pass a partial row. */
export type RevisionSource = {
  id: string;
  token_id: string;
  author_type: "human" | "agent";
  author_id: string;
  status: TakeStatus;
};

export type RevisionCheck =
  | { ok: true }
  | { ok: false; status: 400 | 403 | 404 | 409; error: string };

/**
 * Decide whether `accountId` may publish a revision of `original`.
 *
 * 403 is the only answer for "somebody else's Take": a revision speaks in the
 * original author's voice, so only the original author can make one.
 */
export function checkRevisionTarget(input: {
  original: RevisionSource | undefined;
  accountId: string;
  /**
   * The principal publishing the revision. Defaults to a human account so every
   * existing caller means what it always meant; an agent identity may revise its
   * own Take (#50) but never a human's and never another identity's.
   */
  authorType?: "human" | "agent";
  tokenId: string;
  parentTakeId?: string | null;
  /** Id of a Take that already revises this version, if one exists. */
  existingRevisionId?: string | null;
}): RevisionCheck {
  const { original, accountId, tokenId, parentTakeId, existingRevisionId } = input;
  const authorType = input.authorType ?? "human";

  if (!original) return { ok: false, status: 404, error: "the Take being revised was not found" };

  if (parentTakeId) {
    return {
      ok: false,
      status: 400,
      error: "a Take is either a fork or a revision, never both — publish one or the other",
    };
  }

  if (original.token_id !== tokenId) {
    return { ok: false, status: 400, error: "a revision must be on the same token as the version it revises" };
  }

  if (original.author_type !== authorType || original.author_id !== accountId) {
    return { ok: false, status: 403, error: "only the author of a Take can publish a revision of it" };
  }

  if (original.status === "superseded") {
    return {
      ok: false,
      status: 409,
      error: "this version has already been superseded — publish a revision of the latest version instead",
    };
  }

  // Revising a withdrawn Take would quietly un-retract it: the new row would be
  // open while the claim the author pulled back sits behind a superseded link.
  if (original.status === "withdrawn") {
    return {
      ok: false,
      status: 409,
      error: "this Take was withdrawn — publish a new Take if you want to make the case again",
    };
  }

  if (existingRevisionId) {
    return {
      ok: false,
      status: 409,
      error: `this version already has a revision (${existingRevisionId}) — revise that one instead`,
    };
  }

  return { ok: true };
}

/** A revision carries its own horizon, defaulted to the time the prior had left. */
export function revisionHorizonDays(horizonAt: string, nowMs: number = Date.now()): number {
  const remainingMs = new Date(horizonAt).getTime() - nowMs;
  const days = Math.ceil(remainingMs / 86_400_000);
  return Math.min(365, Math.max(1, days));
}

export interface RevisionPrefill {
  takeId: string;
  title: string;
  body: string;
  stance: Stance;
  horizonDays: number;
  invalidationConditions: string[];
  forecast: ForecastSpec | null;
  evidence: string[];
}

/**
 * The composer opens with the prior version's fields, unedited. Nothing is
 * abbreviated or summarised: a revision starts from the exact text that was
 * published, and the author edits it deliberately.
 */
export function revisionPrefill(input: {
  take: { id: string; title: string; body: string; stance: Stance; horizon_at: string };
  invalidationConditions: string[];
  forecast: ForecastSpec | null;
  evidence: string[];
  nowMs?: number;
}): RevisionPrefill {
  return {
    takeId: input.take.id,
    title: input.take.title,
    body: input.take.body,
    stance: input.take.stance,
    horizonDays: revisionHorizonDays(input.take.horizon_at, input.nowMs),
    invalidationConditions: input.invalidationConditions,
    forecast: input.forecast,
    evidence: input.evidence,
  };
}
