import type { QueryResultRow } from "pg";
import { z } from "zod";
import { newId, nowIso, query as dbQuery, transaction as dbTransaction } from "./db";

/**
 * Reporting an item to a moderator (public network trust, no delete button).
 *
 * A report is a claim, not a verdict: it records that someone said an item is
 * spam, abuse or a market manipulation attempt, and it changes nothing about the
 * item's visibility. Only a moderator can hide something, and hiding is recorded
 * and reversible (see `lib/moderation.ts`).
 *
 * What is recorded: who reported, what they reported, when, and why (a fixed
 * reason plus optional detail). What is never shown publicly: the reporter. The
 * moderation queue is the only surface that can read these rows at all.
 *
 * One report per account per item is a UNIQUE constraint, so a range request or
 * a retry cannot inflate an item's report count, and a second report from the
 * same account is refused rather than silently dropped.
 */

export const REPORT_REASONS = [
  "spam",
  "abuse",
  "market_manipulation",
  "impersonation",
  "other",
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_REASON_LABEL: Record<ReportReason, string> = {
  spam: "Spam or repeated unwanted content",
  abuse: "Abuse or harassment",
  market_manipulation: "Market manipulation attempt",
  impersonation: "Impersonation",
  other: "Something else",
};

export const REPORT_TARGET_TYPES = ["take", "challenge", "account"] as const;
export type ReportTargetType = (typeof REPORT_TARGET_TYPES)[number];

export const MAX_REPORT_DETAIL_CHARS = 1000;

export const ReportSchema = z.object({
  reason: z.enum(REPORT_REASONS, {
    message: `reason must be one of: ${REPORT_REASONS.join(", ")}`,
  }),
  detail: z
    .string()
    .trim()
    .max(MAX_REPORT_DETAIL_CHARS, `detail must be at most ${MAX_REPORT_DETAIL_CHARS} characters`)
    .optional(),
});

export interface ReportQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

const defaultQueryable: ReportQueryable = {
  async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
    return { rows: await dbQuery<T>(sql, params) };
  },
};

const TARGET_TABLE: Record<ReportTargetType, string> = {
  take: "takes",
  challenge: "take_challenges",
  account: "accounts",
};

export const TARGET_NOUN: Record<ReportTargetType, string> = {
  take: "Take",
  challenge: "challenge",
  account: "account",
};

export type SubmitReportResult =
  | { ok: true; id: string; targetType: ReportTargetType; targetId: string; reason: ReportReason }
  | {
      ok: false;
      status: 400 | 404 | 409;
      code: "unknown_target" | "already_reported";
      error: string;
    };

function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string }).code === "23505";
}

/**
 * Record one report.
 *
 * The target is looked up and the report inserted in one transaction, so a
 * report cannot land against an id that does not exist. A duplicate raises the
 * UNIQUE constraint on `(target_type, target_id, reporter_account_id)` and comes
 * back as a 409, which is how a second report from the same account is refused
 * instead of being counted twice.
 */
export async function submitReport(args: {
  targetType: ReportTargetType;
  targetId: string;
  reporterAccountId: string;
  reason: ReportReason;
  detail?: string | null;
  db?: ReportQueryable;
  now?: () => string;
}): Promise<SubmitReportResult> {
  const db = args.db ?? defaultQueryable;
  const id = newId("rep");
  const timestamp = (args.now ?? nowIso)();
  const detail = args.detail?.trim() ? args.detail.trim() : null;

  const run = async (q: ReportQueryable): Promise<SubmitReportResult> => {
    const table = TARGET_TABLE[args.targetType];
    const target = await q.query<{ id: string }>(
      `SELECT id FROM ${table} WHERE id = $1`,
      [args.targetId],
    );
    if (!target.rows[0]) {
      return {
        ok: false,
        status: 404,
        code: "unknown_target",
        error: `There is no ${TARGET_NOUN[args.targetType]} with that id.`,
      };
    }

    await q.query(
      `INSERT INTO reports (id, target_type, target_id, reporter_account_id, reason, detail, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [id, args.targetType, args.targetId, args.reporterAccountId, args.reason, detail, timestamp],
    );

    return {
      ok: true,
      id,
      targetType: args.targetType,
      targetId: args.targetId,
      reason: args.reason,
    };
  };

  if (!args.db) {
    try {
      return await dbTransaction((client) => run(client));
    } catch (err) {
      if (isUniqueViolation(err)) return alreadyReported();
      throw err;
    }
  }

  await db.query("BEGIN");
  try {
    const result = await run(db);
    await db.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await db.query("ROLLBACK");
    } catch {
      // Nothing left to release.
    }
    if (isUniqueViolation(err)) return alreadyReported();
    throw err;
  }
}

function alreadyReported(): SubmitReportResult {
  return {
    ok: false,
    status: 409,
    code: "already_reported",
    error:
      "You already reported this item. One report per account per item is recorded, and it is waiting for a moderator.",
  };
}
