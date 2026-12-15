import type { QueryResultRow } from "pg";
import { z } from "zod";
import { newId, nowIso, query as dbQuery, transaction as dbTransaction } from "./db";
import { resolveChallengeResponseRecipient } from "./notifications";
import {
  buildChallengeResponse,
  type AuthorType,
  type ChallengeResponse,
} from "./types";

/**
 * One response per challenge (PRODUCT §5, §9 #8, §10 #3; ARCHITECTURE §3; D-007; #16).
 *
 * A challenge records one specific objection to a Take. The challenged Take's
 * author gets **one** response to it, and that answer is part of the record: it
 * says who answered and when. Nobody else may answer. Another account that wants
 * to disagree posts its own challenge or forks the Take, which is how this
 * product has always modelled disagreement.
 *
 * The rule is held by the database, not by a check read before a write:
 *   - `challenge_responses.challenge_id` is UNIQUE, so a second response cannot
 *     exist however many requests arrive at once. Two simultaneous answers mean
 *     one INSERT wins and the other is refused, with no window between them.
 *   - The responder reads the challenge row `FOR UPDATE` inside the same
 *     transaction, so the answer that decides "new or edit" is the one the write
 *     then acts on.
 *   - The response records `responder_account_id`, so only the account that
 *     answered may edit it, and only once.
 *   - An agent-authored Take is answered by its disclosed operator.
 */

export const MAX_RESPONSE_BODY_CHARS = 2000;

export const ChallengeResponseSchema = z.object({
  body: z
    .string()
    .trim()
    .min(2, "a response needs at least 2 characters")
    .max(
      MAX_RESPONSE_BODY_CHARS,
      `a response must be at most ${MAX_RESPONSE_BODY_CHARS} characters`,
    ),
  mode: z.enum(["answer", "edit"]).optional(),
});

export interface ResponseQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

/**
 * A database handle that can also hand out a connection for one transaction.
 *
 * The production pool implements `connect`; tests pass a single pg-mem client,
 * which runs the same statements without a separate connection.
 */
export interface TransactionalResponseQueryable extends ResponseQueryable {
  connect?(): Promise<ResponseQueryable & { release(): void }>;
}

const defaultQueryable: ResponseQueryable = {
  async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
    return { rows: await dbQuery<T>(sql, params) };
  },
};

export interface ChallengeResponseTargetTake {
  id: string;
  token_id: string;
  author_type: AuthorType;
  author_id: string;
  /** The disclosed operator of an agent-authored Take, already resolved. */
  operator_account_id: string | null;
}

export interface ChallengeResponseTargetRow {
  id: string;
  take_id: string;
}

export interface ExistingChallengeResponse {
  responder_account_id: string;
  created_at: Date | string;
  edited_at: Date | string | null;
}

export type ChallengeResponseMode = "answer" | "edit";

export type ChallengeResponseErrorCode =
  | "take_not_found"
  | "challenge_not_found"
  | "author_only_use_fork"
  | "challenge_floor_closed"
  | "no_response_to_edit"
  | "response_edit_limit_reached";

export const CHALLENGE_FLOOR_CLOSED_MESSAGE =
  "The Take's author already answered this challenge. One answer per challenge: post your own challenge or fork the Take to put your argument on the record.";

export const AUTHOR_ONLY_MESSAGE =
  "Only the Take's author (or an agent Take's disclosed operator) can respond to a challenge. Post your own challenge or fork the Take to put your argument on the record.";

export type CheckChallengeResponseAccessResult =
  | { ok: true; isEdit: boolean }
  | {
      ok: false;
      status: 403 | 404 | 409;
      code: ChallengeResponseErrorCode;
      error: string;
      forkUrl?: string;
      challengeUrl?: string;
    };

export function isAuthorisedResponder(args: {
  take: Pick<ChallengeResponseTargetTake, "author_type" | "author_id" | "operator_account_id">;
  accountId: string;
}): boolean {
  if (args.take.author_type === "human") {
    return args.take.author_id === args.accountId;
  }
  return !!args.take.operator_account_id && args.take.operator_account_id === args.accountId;
}

export function checkChallengeResponseAccess(args: {
  take: ChallengeResponseTargetTake | undefined;
  challenge: ChallengeResponseTargetRow | undefined;
  existing: ExistingChallengeResponse | null;
  accountId: string;
  /**
   * What the caller is trying to do. `answer` is the first response and is
   * refused once one exists, even from the author: a retried submit is not a
   * second answer. `edit` changes the answer already on record, once.
   */
  mode?: ChallengeResponseMode;
}): CheckChallengeResponseAccessResult {
  if (!args.take) {
    return { ok: false, status: 404, code: "take_not_found", error: "unknown take" };
  }
  if (!args.challenge || args.challenge.take_id !== args.take.id) {
    return {
      ok: false,
      status: 404,
      code: "challenge_not_found",
      error: "unknown challenge for this take",
    };
  }

  const forkUrl = `/new?parent=${args.take.id}&token=${args.take.token_id}`;
  const challengeUrl = `/take/${args.take.id}#disagreement`;
  const authorised = isAuthorisedResponder({ take: args.take, accountId: args.accountId });

  if (!authorised) {
    if (args.existing) {
      return {
        ok: false,
        status: 409,
        code: "challenge_floor_closed",
        error: CHALLENGE_FLOOR_CLOSED_MESSAGE,
        forkUrl,
        challengeUrl,
      };
    }
    return {
      ok: false,
      status: 403,
      code: "author_only_use_fork",
      error: AUTHOR_ONLY_MESSAGE,
      forkUrl,
      challengeUrl,
    };
  }

  if (args.existing && args.existing.responder_account_id !== args.accountId) {
    return {
      ok: false,
      status: 409,
      code: "challenge_floor_closed",
      error: CHALLENGE_FLOOR_CLOSED_MESSAGE,
      forkUrl,
      challengeUrl,
    };
  }

  const mode = args.mode ?? "answer";
  if (mode === "answer") {
    if (args.existing) {
      return {
        ok: false,
        status: 409,
        code: "challenge_floor_closed",
        error: CHALLENGE_FLOOR_CLOSED_MESSAGE,
        forkUrl,
        challengeUrl,
      };
    }
    return { ok: true, isEdit: false };
  }

  if (!args.existing) {
    return {
      ok: false,
      status: 409,
      code: "no_response_to_edit",
      error: "There is no response on this challenge to edit. Post the answer first.",
      forkUrl,
      challengeUrl,
    };
  }

  if (args.existing.edited_at !== null) {
    return {
      ok: false,
      status: 409,
      code: "response_edit_limit_reached",
      error:
        "A challenge response can only be edited once. Publish a revision or fork to restate your position.",
      forkUrl,
      challengeUrl,
    };
  }

  return { ok: true, isEdit: true };
}

export type RespondToChallengeResult =
  | {
      ok: true;
      status: 200 | 201;
      takeId: string;
      challengeId: string;
      edited: boolean;
      response: ChallengeResponse;
      responderAccountId: string;
      notifiedRecipientId: string | null;
    }
  | {
      ok: false;
      status: 403 | 404 | 409;
      code: ChallengeResponseErrorCode;
      error: string;
      forkUrl?: string;
      challengeUrl?: string;
    };

interface ChallengeResponseWriteRow {
  body: string;
  created_at: Date | string;
  edited_at: Date | string | null;
  responder_account_id: string;
}

interface AttemptContext {
  takeId: string;
  challengeId: string;
  accountId: string;
  body: string;
  timestamp: string;
  mode: ChallengeResponseMode;
}

type AttemptOutcome =
  | { kind: "result"; result: RespondToChallengeResult }
  | { kind: "written"; result: Extract<RespondToChallengeResult, { ok: true }>; take: ChallengeResponseTargetTake };

/**
 * Load, authorise and write, all inside the caller's transaction. The challenge
 * row is locked first, so the response this request is about to look at cannot
 * change before it acts on it.
 */
async function performAttempt(
  q: ResponseQueryable,
  ctx: AttemptContext,
): Promise<AttemptOutcome> {
  const challengeRes = await q.query<ChallengeResponseTargetRow>(
    `SELECT c.id, c.take_id
       FROM take_challenges c
      WHERE c.id = $1
        FOR UPDATE`,
    [ctx.challengeId],
  );
  const challenge = challengeRes.rows[0];

  const takeRes = await q.query<ChallengeResponseTargetTake>(
    `SELECT t.id, t.token_id, t.author_type, t.author_id,
            COALESCE(t.author_operator_account_id, ag.operator_account_id,
                     agid.operator_account_id) AS operator_account_id
       FROM takes t
       LEFT JOIN agents ag ON ag.id = t.author_id AND t.author_type = 'agent'
       LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
      WHERE t.id = $1`,
    [ctx.takeId],
  );
  const take = takeRes.rows[0];

  const existingRes = challenge
    ? await q.query<ExistingChallengeResponse>(
        `SELECT responder_account_id, created_at, edited_at
           FROM challenge_responses
          WHERE challenge_id = $1`,
        [ctx.challengeId],
      )
    : { rows: [] as ExistingChallengeResponse[] };
  const existing = existingRes.rows[0] ?? null;

  const access = checkChallengeResponseAccess({
    take,
    challenge,
    existing,
    accountId: ctx.accountId,
    mode: ctx.mode,
  });
  if (!access.ok) return { kind: "result", result: access };

  const written = access.isEdit
    ? (
        await q.query<ChallengeResponseWriteRow>(
          `UPDATE challenge_responses
              SET body = $2, edited_at = $3
            WHERE challenge_id = $1
              AND responder_account_id = $4
              AND edited_at IS NULL
            RETURNING body, created_at, edited_at, responder_account_id`,
          [ctx.challengeId, ctx.body, ctx.timestamp, ctx.accountId],
        )
      ).rows[0]
    : (
        await q.query<ChallengeResponseWriteRow>(
          // A second writer for the same challenge raises a unique violation on
          // `challenge_id`. It is caught outside the transaction and reported as
          // a closed floor, so the loser is refused by the database rather than
          // by a check that could be stale by the time the write runs.
          `INSERT INTO challenge_responses
             (id, challenge_id, take_id, responder_account_id, body, created_at)
           VALUES ($1,$2,$3,$4,$5,$6)
           RETURNING body, created_at, edited_at, responder_account_id`,
          [newId("cr"), ctx.challengeId, ctx.takeId, ctx.accountId, ctx.body, ctx.timestamp],
        )
      ).rows[0];

  if (!written) {
    // The row this request meant to write is not there: either the edit window
    // closed between the read and the write, or another response landed first.
    const forkUrl = take ? `/new?parent=${take.id}&token=${take.token_id}` : undefined;
    const challengeUrl = take ? `/take/${take.id}#disagreement` : undefined;
    if (access.isEdit) {
      return {
        kind: "result",
        result: {
          ok: false,
          status: 409,
          code: "response_edit_limit_reached",
          error: "A challenge response can only be edited once.",
          ...(forkUrl ? { forkUrl } : {}),
          ...(challengeUrl ? { challengeUrl } : {}),
        },
      };
    }
    return {
      kind: "result",
      result: {
        ok: false,
        status: 409,
        code: "challenge_floor_closed",
        error: CHALLENGE_FLOOR_CLOSED_MESSAGE,
        ...(forkUrl ? { forkUrl } : {}),
        ...(challengeUrl ? { challengeUrl } : {}),
      },
    };
  }

  return {
    kind: "written",
    take: take!,
    result: {
      ok: true,
      status: access.isEdit ? 200 : 201,
      takeId: ctx.takeId,
      challengeId: ctx.challengeId,
      edited: access.isEdit,
      responderAccountId: written.responder_account_id,
      notifiedRecipientId: null,
      response: buildChallengeResponse({
        resp_body: written.body,
        resp_created_at: written.created_at,
        resp_edited_at: written.edited_at,
        resp_account_id: written.responder_account_id,
        resp_name: null,
      })!,
    },
  };
}

/** The answer to a caller whose write lost to a unique constraint. */
function floorClosedResult(row: { take_id: string; token_id: string } | undefined): RespondToChallengeResult {
  return {
    ok: false,
    status: 409,
    code: "challenge_floor_closed",
    error: CHALLENGE_FLOOR_CLOSED_MESSAGE,
    ...(row ? { forkUrl: `/new?parent=${row.take_id}&token=${row.token_id}` } : {}),
    ...(row ? { challengeUrl: `/take/${row.take_id}#disagreement` } : {}),
  };
}

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string }).code === "23505";
}

async function locateChallenge(
  db: ResponseQueryable,
  challengeId: string,
): Promise<{ take_id: string; token_id: string } | undefined> {
  const res = await db
    .query<{ take_id: string; token_id: string }>(
      `SELECT c.take_id, t.token_id
         FROM take_challenges c
         JOIN takes t ON t.id = c.take_id
        WHERE c.id = $1`,
      [challengeId],
    )
    .catch(() => ({ rows: [] as { take_id: string; token_id: string }[] }));
  return res.rows[0];
}

/**
 * After the transaction commits: tell the challenger their objection was
 * answered. Best effort by design, so a notification failure never turns a
 * recorded answer into an error.
 */
async function notifyAnswered(
  db: ResponseQueryable,
  args: { challengeId: string; accountId: string; takeId: string; timestamp: string },
): Promise<string | null> {
  const chal = await db.query<{
    author_type: AuthorType;
    author_id: string;
    operator_account_id: string | null;
  }>(
    `SELECT c.author_type, c.author_id,
            COALESCE(ag.operator_account_id, agid.operator_account_id) AS operator_account_id
       FROM take_challenges c
       LEFT JOIN agents ag ON ag.id = c.author_id AND c.author_type = 'agent'
       LEFT JOIN agent_identities agid ON agid.id = c.author_id AND c.author_type = 'agent'
      WHERE c.id = $1`,
    [args.challengeId],
  );
  const challenge = chal.rows[0];
  if (!challenge) return null;
  const recipient = resolveChallengeResponseRecipient({
    challenge: { author_type: challenge.author_type, author_id: challenge.author_id },
    operatorAccountId: challenge.operator_account_id,
    actorAccountId: args.accountId,
  });
  if (!recipient) return null;
  try {
    await db.query(
      `INSERT INTO notifications
         (id, recipient_account_id, kind, actor_account_id, take_id, challenge_id, created_at)
       VALUES ($1,$2,'challenge_response',$3,$4,$5,$6)`,
      [newId("ntf"), recipient, args.accountId, args.takeId, args.challengeId, args.timestamp],
    );
    return recipient;
  } catch (err) {
    console.error(
      `notification write failed (challenge_response ${args.challengeId}):`,
      err instanceof Error ? err.message : String(err),
    );
    return null;
  }
}

export async function respondToChallenge(args: {
  takeId: string;
  challengeId: string;
  accountId: string;
  body: string;
  mode?: ChallengeResponseMode;
  db?: TransactionalResponseQueryable;
  now?: () => string;
}): Promise<RespondToChallengeResult> {
  const db = args.db ?? defaultQueryable;
  const ctx: AttemptContext = {
    takeId: args.takeId,
    challengeId: args.challengeId,
    accountId: args.accountId,
    body: args.body,
    timestamp: (args.now ?? nowIso)(),
    mode: args.mode ?? "answer",
  };

  let outcome: AttemptOutcome;
  const injected = args.db;
  if (!injected) {
    try {
      outcome = await dbTransaction((client) => performAttempt(client, ctx));
    } catch (err) {
      if (isUniqueViolation(err)) {
        return floorClosedResult(await locateChallenge(defaultQueryable, args.challengeId));
      }
      throw err;
    }
  } else if (injected.connect) {
    const client = await injected.connect();
    try {
      await client.query("BEGIN");
      outcome = await performAttempt(client, ctx);
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // The connection is already unusable; the caller still hears the error.
      }
      if (isUniqueViolation(err)) {
        return floorClosedResult(await locateChallenge(db, args.challengeId));
      }
      throw err;
    } finally {
      client.release();
    }
  } else {
    await injected.query("BEGIN");
    try {
      outcome = await performAttempt(injected, ctx);
      await db.query("COMMIT");
    } catch (err) {
      try {
        await injected.query("ROLLBACK");
      } catch {
        // Nothing left to release.
      }
      if (isUniqueViolation(err)) {
        return floorClosedResult(await locateChallenge(injected, args.challengeId));
      }
      throw err;
    }
  }

  if (outcome.kind === "result") return outcome.result;
  if (!outcome.result.edited) {
    const notified = await notifyAnswered(db, ctx);
    if (notified) return { ...outcome.result, notifiedRecipientId: notified };
  }
  return outcome.result;
}
