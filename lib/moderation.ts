import type { QueryResultRow } from "pg";
import { newId, nowIso, query as dbQuery } from "./db";
import {
  REPORT_REASON_LABEL,
  TARGET_NOUN,
  type ReportReason,
  type ReportTargetType,
} from "./reports";

/**
 * Moderation: who may act, what hiding means, and what the queue shows.
 *
 * Two rules shape everything here.
 *
 * 1. **A report is a claim, a takedown is an act.** Nothing in this module runs
 *    on a report. A moderator reads the queue and decides; until then the item
 *    stays exactly as its author published it.
 * 2. **Hiding is never deletion.** `moderation_hides` records the target, the
 *    moderator, the reason and the moment. The item keeps its row, its author
 *    and its place in the record: public surfaces stop showing the content and
 *    say it was hidden instead. A release sets `released_at` and the item comes
 *    back, with both acts still on the record.
 *
 * The moderator role is a column on `accounts`, granted by
 * `scripts/grant-moderator.ts` and by nothing else. There is no route that
 * writes it, so no signed-in account can promote itself through the app.
 */

export interface ModerationQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

const defaultQueryable: ModerationQueryable = {
  async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
    return { rows: await dbQuery<T>(sql, params) };
  },
};

const TARGET_TABLE: Record<ReportTargetType, string> = {
  take: "takes",
  challenge: "take_challenges",
  account: "accounts",
};

export const MODERATION_REASON_MAX_CHARS = 500;

export interface LiveHide {
  id: string;
  targetType: ReportTargetType;
  targetId: string;
  reason: string;
  hiddenAt: string;
  moderatorAccountId: string;
  moderatorLabel: string;
}

function toIso(v: Date | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v.toISOString() : v;
}

/* ------------------------------------------------------------------ roles */

export async function isModerator(
  accountId: string | null | undefined,
  db: ModerationQueryable = defaultQueryable,
): Promise<boolean> {
  if (!accountId) return false;
  const res = await db.query<{ role: string }>("SELECT role FROM accounts WHERE id = $1", [accountId]);
  return res.rows[0]?.role === "moderator";
}

/* ------------------------------------------------------------------ hides */

export type HideResult =
  | { ok: true; id: string; targetType: ReportTargetType; targetId: string }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409;
      code: "invalid_reason" | "not_a_moderator" | "unknown_target" | "already_hidden";
      error: string;
    };

export type ReleaseResult =
  | { ok: true; id: string; targetType: ReportTargetType; targetId: string }
  | {
      ok: false;
      status: 403 | 404;
      code: "not_a_moderator" | "not_hidden";
      error: string;
    };

/**
 * Hide an item from the public record. The row is untouched.
 *
 * The live-hide unique index means a second hide of an item that is already
 * hidden is refused rather than stacked, so "when it was hidden and by whom"
 * has exactly one answer at a time and the earlier hides stay in the history.
 */
export async function hideTarget(args: {
  targetType: ReportTargetType;
  targetId: string;
  moderatorAccountId: string;
  reason: string;
  db?: ModerationQueryable;
  now?: () => string;
}): Promise<HideResult> {
  const db = args.db ?? defaultQueryable;
  const reason = args.reason.trim();
  if (!reason) {
    return {
      ok: false,
      status: 400,
      code: "invalid_reason",
      error: "A takedown needs a reason on the record.",
    };
  }
  if (reason.length > MODERATION_REASON_MAX_CHARS) {
    return {
      ok: false,
      status: 400,
      code: "invalid_reason",
      error: `A reason must be at most ${MODERATION_REASON_MAX_CHARS} characters.`,
    };
  }
  if (!(await isModerator(args.moderatorAccountId, db))) {
    return {
      ok: false,
      status: 403,
      code: "not_a_moderator",
      error: "Hiding an item is a moderator action.",
    };
  }

  const table = TARGET_TABLE[args.targetType];
  const target = await db.query<{ id: string }>(`SELECT id FROM ${table} WHERE id = $1`, [args.targetId]);
  if (!target.rows[0]) {
    return {
      ok: false,
      status: 404,
      code: "unknown_target",
      error: `There is no ${TARGET_NOUN[args.targetType]} with that id.`,
    };
  }

  const id = newId("hid");
  try {
    await db.query(
      `INSERT INTO moderation_hides
         (id, target_type, target_id, moderator_account_id, reason, hidden_at)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, args.targetType, args.targetId, args.moderatorAccountId, reason, (args.now ?? nowIso)()],
    );
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      return {
        ok: false,
        status: 409,
        code: "already_hidden",
        error: "This item is already hidden. Release it first to record a second takedown.",
      };
    }
    throw err;
  }

  return { ok: true, id, targetType: args.targetType, targetId: args.targetId };
}

/** Put a hidden item back on the public record, recording who did it and why. */
export async function releaseTarget(args: {
  targetType: ReportTargetType;
  targetId: string;
  moderatorAccountId: string;
  reason?: string | null;
  db?: ModerationQueryable;
  now?: () => string;
}): Promise<ReleaseResult> {
  const db = args.db ?? defaultQueryable;
  if (!(await isModerator(args.moderatorAccountId, db))) {
    return {
      ok: false,
      status: 403,
      code: "not_a_moderator",
      error: "Releasing an item is a moderator action.",
    };
  }
  const res = await db.query<{ id: string }>(
    `UPDATE moderation_hides
        SET released_at = $3, released_by_account_id = $4, release_reason = $5
      WHERE target_type = $1 AND target_id = $2 AND released_at IS NULL
      RETURNING id`,
    [
      args.targetType,
      args.targetId,
      (args.now ?? nowIso)(),
      args.moderatorAccountId,
      args.reason?.trim() ? args.reason.trim() : null,
    ],
  );
  const row = res.rows[0];
  if (!row) {
    return {
      ok: false,
      status: 404,
      code: "not_hidden",
      error: "This item is not hidden, so there is nothing to release.",
    };
  }
  return { ok: true, id: row.id, targetType: args.targetType, targetId: args.targetId };
}

/**
 * The live hide for each of these ids, keyed by id.
 *
 * Callers use this to decide, per item, whether to show the content or the
 * hidden state. One query for a page of ids rather than one per item.
 */
export async function liveHidesFor(
  targetType: ReportTargetType,
  ids: readonly string[],
  db: ModerationQueryable = defaultQueryable,
): Promise<Map<string, LiveHide>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const placeholders = unique.map((_, i) => `$${i + 2}`).join(", ");
  const res = await db.query<{
    id: string;
    target_id: string;
    reason: string;
    hidden_at: Date | string;
    moderator_account_id: string;
    moderator_label: string | null;
  }>(
    `SELECT h.id, h.target_id, h.reason, h.hidden_at, h.moderator_account_id,
            COALESCE(acc.display_name, wi.wallet_address) AS moderator_label
       FROM moderation_hides h
       LEFT JOIN accounts acc ON acc.id = h.moderator_account_id
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities GROUP BY account_id
       ) wi ON wi.account_id = h.moderator_account_id
      WHERE h.target_type = $1 AND h.released_at IS NULL AND h.target_id IN (${placeholders})`,
    [targetType, ...unique],
  );
  const out = new Map<string, LiveHide>();
  for (const row of res.rows) {
    out.set(String(row.target_id), {
      id: String(row.id),
      targetType,
      targetId: String(row.target_id),
      reason: String(row.reason),
      hiddenAt: toIso(row.hidden_at) ?? "",
      moderatorAccountId: String(row.moderator_account_id),
      moderatorLabel: row.moderator_label ?? "a moderator",
    });
  }
  return out;
}

/** The live hide for one item, if it has one. */
export async function liveHideFor(
  targetType: ReportTargetType,
  id: string,
  db: ModerationQueryable = defaultQueryable,
): Promise<LiveHide | null> {
  return (await liveHidesFor(targetType, [id], db)).get(id) ?? null;
}

/* ------------------------------------------------------------------ queue */

export interface QueueReportEntry {
  reason: ReportReason;
  detail: string | null;
  at: string;
  reporterAccountId: string;
  reporterLabel: string;
}

export interface QueueHideEntry {
  at: string;
  reason: string;
  moderatorAccountId: string;
  moderatorLabel: string;
  releasedAt: string | null;
  releasedByAccountId: string | null;
  releaseReason: string | null;
}

export interface QueueTargetSummary {
  targetType: ReportTargetType;
  targetId: string;
  href: string | null;
  /** A short name for the item: a Take title, a challenge's Take, an account. */
  title: string;
  excerpt: string;
  authorLabel: string;
  createdAt: string | null;
}

export interface ModerationQueueItem {
  targetType: ReportTargetType;
  targetId: string;
  reportCount: number;
  reporterCount: number;
  firstReportedAt: string;
  lastReportedAt: string;
  /** The reason mix, largest first, with each reason's share of the count. */
  reasons: { reason: ReportReason; label: string; count: number; share: number }[];
  target: QueueTargetSummary | null;
  hidden: QueueHideEntry | null;
  history: {
    kind: "report" | "hidden" | "released";
    at: string;
    label: string;
    detail: string | null;
    actor: string;
  }[];
}

interface AggregateRow {
  target_type: ReportTargetType;
  target_id: string;
  report_count: number | string;
  reporter_count: number | string;
  first_at: Date | string;
  last_at: Date | string;
}

interface ReportRow {
  target_type: ReportTargetType;
  target_id: string;
  reporter_account_id: string;
  reporter_label: string | null;
  reason: ReportReason;
  detail: string | null;
  created_at: Date | string;
}

interface HideRow {
  target_type: ReportTargetType;
  target_id: string;
  hidden_at: Date | string;
  reason: string;
  moderator_account_id: string;
  moderator_label: string | null;
  released_at: Date | string | null;
  released_by_account_id: string | null;
  release_reason: string | null;
  released_by_label: string | null;
}

/**
 * Everything a moderator needs in one read: what was reported, by how many, for
 * what reasons, what the item says, and what has been done about it so far.
 *
 * Reporters are named here because this surface is staff-only. Nothing else in
 * the app reads `reports`, and the public item pages never learn a report exists
 * until a moderator acts.
 */
export async function loadModerationQueue(
  db: ModerationQueryable = defaultQueryable,
): Promise<ModerationQueueItem[]> {
  const aggregate = await db.query<AggregateRow>(
    `SELECT target_type, target_id,
            COUNT(*)::int AS report_count,
            COUNT(DISTINCT reporter_account_id)::int AS reporter_count,
            MIN(created_at) AS first_at,
            MAX(created_at) AS last_at
       FROM reports
      GROUP BY target_type, target_id`,
  );
  if (aggregate.rows.length === 0) return [];

  const reportRows = await db.query<ReportRow>(
    `SELECT r.target_type, r.target_id, r.reporter_account_id, r.reason, r.detail, r.created_at,
            COALESCE(acc.display_name, wi.wallet_address) AS reporter_label
       FROM reports r
       LEFT JOIN accounts acc ON acc.id = r.reporter_account_id
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities
          GROUP BY account_id
       ) wi ON wi.account_id = r.reporter_account_id
      ORDER BY r.created_at DESC`,
  );

  const hideRows = await db.query<HideRow>(
    `SELECT h.target_type, h.target_id, h.hidden_at, h.reason, h.moderator_account_id,
            COALESCE(acc.display_name, wi.wallet_address) AS moderator_label,
            h.released_at, h.released_by_account_id, h.release_reason,
            COALESCE(racc.display_name, rwi.wallet_address) AS released_by_label
       FROM moderation_hides h
       LEFT JOIN accounts acc ON acc.id = h.moderator_account_id
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities GROUP BY account_id
       ) wi ON wi.account_id = h.moderator_account_id
       LEFT JOIN accounts racc ON racc.id = h.released_by_account_id
       LEFT JOIN (
         SELECT account_id, MIN(wallet_address) AS wallet_address
           FROM wallet_identities GROUP BY account_id
       ) rwi ON rwi.account_id = h.released_by_account_id
      ORDER BY h.hidden_at DESC`,
  );

  const targetIds: Record<ReportTargetType, string[]> = { take: [], challenge: [], account: [] };
  for (const row of aggregate.rows) targetIds[row.target_type].push(String(row.target_id));

  const targets = await loadQueueTargets(db, targetIds);

  const reportsByTarget = groupBy(reportRows.rows, (r) => `${r.target_type}:${r.target_id}`);
  const hidesByTarget = groupBy(hideRows.rows, (h) => `${h.target_type}:${h.target_id}`);

  const items: ModerationQueueItem[] = aggregate.rows.map((row) => {
    const key = `${row.target_type}:${row.target_id}`;
    const reports = reportsByTarget.get(key) ?? [];
    const hides = hidesByTarget.get(key) ?? [];
    const reportCount = Number(row.report_count);
    const reasonCounts = new Map<ReportReason, number>();
    for (const r of reports) reasonCounts.set(r.reason, (reasonCounts.get(r.reason) ?? 0) + 1);
    const reasons = [...reasonCounts.entries()]
      .map(([reason, count]) => ({
        reason,
        label: REPORT_REASON_LABEL[reason],
        count,
        share: reportCount > 0 ? count / reportCount : 0,
      }))
      .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

    const liveHide = hides.find((h) => h.released_at === null) ?? null;
    const history = [
      ...reports.map((r) => ({
        kind: "report" as const,
        at: toIso(r.created_at) ?? "",
        label: REPORT_REASON_LABEL[r.reason],
        detail: r.detail,
        actor: r.reporter_label ?? r.reporter_account_id,
      })),
      ...hides.map((h) => ({
        kind: "hidden" as const,
        at: toIso(h.hidden_at) ?? "",
        label: "Hidden by a moderator",
        detail: h.reason,
        actor: h.moderator_label ?? h.moderator_account_id,
      })),
      ...hides.flatMap((h) =>
        h.released_at
          ? [
              {
                kind: "released" as const,
                at: toIso(h.released_at) ?? "",
                label: "Released back to the record",
                detail: h.release_reason,
                actor: h.released_by_label ?? h.released_by_account_id ?? "a moderator",
              },
            ]
          : [],
      ),
    ].sort((a, b) => b.at.localeCompare(a.at));

    return {
      targetType: row.target_type,
      targetId: String(row.target_id),
      reportCount,
      reporterCount: Number(row.reporter_count),
      firstReportedAt: toIso(row.first_at) ?? "",
      lastReportedAt: toIso(row.last_at) ?? "",
      reasons,
      target: targets.get(key) ?? null,
      hidden: liveHide
        ? {
            at: toIso(liveHide.hidden_at) ?? "",
            reason: String(liveHide.reason),
            moderatorAccountId: String(liveHide.moderator_account_id),
            moderatorLabel: liveHide.moderator_label ?? "a moderator",
            releasedAt: null,
            releasedByAccountId: null,
            releaseReason: null,
          }
        : null,
      history,
    };
  });

  return items.sort(
    (a, b) => b.reportCount - a.reportCount || b.lastReportedAt.localeCompare(a.lastReportedAt),
  );
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const list = out.get(key);
    if (list) list.push(row);
    else out.set(key, [row]);
  }
  return out;
}

function excerpt(text: string | null | undefined, max = 220): string {
  const clean = (text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

async function loadQueueTargets(
  db: ModerationQueryable,
  ids: Record<ReportTargetType, string[]>,
): Promise<Map<string, QueueTargetSummary>> {
  const out = new Map<string, QueueTargetSummary>();

  if (ids.take.length > 0) {
    const ph = ids.take.map((_, i) => `$${i + 1}`).join(", ");
    const res = await db.query<{
      id: string;
      title: string;
      body: string;
      created_at: Date | string;
      author_label: string;
    }>(
      `SELECT t.id, t.title, t.body, t.created_at,
              COALESCE(acc.display_name, wi.wallet_address, agid.name, 'an unnamed author') AS author_label
         FROM takes t
         LEFT JOIN accounts acc ON acc.id = t.author_id AND t.author_type = 'human'
         LEFT JOIN (
           SELECT account_id, MIN(wallet_address) AS wallet_address
             FROM wallet_identities GROUP BY account_id
         ) wi ON wi.account_id = t.author_id AND t.author_type = 'human'
         LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
        WHERE t.id IN (${ph})`,
      ids.take,
    );
    for (const row of res.rows) {
      out.set(`take:${row.id}`, {
        targetType: "take",
        targetId: String(row.id),
        href: `/take/${row.id}`,
        title: String(row.title),
        excerpt: excerpt(row.body),
        authorLabel: String(row.author_label),
        createdAt: toIso(row.created_at),
      });
    }
  }

  if (ids.challenge.length > 0) {
    const ph = ids.challenge.map((_, i) => `$${i + 1}`).join(", ");
    const res = await db.query<{
      id: string;
      take_id: string;
      body: string;
      created_at: Date | string;
      take_title: string;
      author_label: string;
    }>(
      `SELECT c.id, c.take_id, c.body, c.created_at, t.title AS take_title,
              COALESCE(acc.display_name, wi.wallet_address, agid.name, 'an unnamed author') AS author_label
         FROM take_challenges c
         JOIN takes t ON t.id = c.take_id
         LEFT JOIN accounts acc ON acc.id = c.author_id AND c.author_type = 'human'
         LEFT JOIN (
           SELECT account_id, MIN(wallet_address) AS wallet_address
             FROM wallet_identities GROUP BY account_id
         ) wi ON wi.account_id = c.author_id AND c.author_type = 'human'
         LEFT JOIN agent_identities agid ON agid.id = c.author_id AND c.author_type = 'agent'
        WHERE c.id IN (${ph})`,
      ids.challenge,
    );
    for (const row of res.rows) {
      out.set(`challenge:${row.id}`, {
        targetType: "challenge",
        targetId: String(row.id),
        href: `/take/${row.take_id}`,
        title: `Challenge on ${row.take_title}`,
        excerpt: excerpt(row.body),
        authorLabel: String(row.author_label),
        createdAt: toIso(row.created_at),
      });
    }
  }

  if (ids.account.length > 0) {
    const ph = ids.account.map((_, i) => `$${i + 1}`).join(", ");
    const res = await db.query<{
      id: string;
      display_name: string | null;
      wallet_address: string | null;
      created_at: Date | string;
      takes_count: number | string;
    }>(
      `SELECT a.id, a.display_name, a.created_at,
              left(wi.wallet_address, 4) || '…' || right(wi.wallet_address, 4) AS wallet_address,
              COALESCE(tc.n, 0) AS takes_count
         FROM accounts a
         LEFT JOIN (
           SELECT account_id, MIN(wallet_address) AS wallet_address
             FROM wallet_identities GROUP BY account_id
         ) wi ON wi.account_id = a.id
         LEFT JOIN (
           SELECT author_id, COUNT(*)::int AS n
             FROM takes WHERE author_type = 'human' GROUP BY author_id
         ) tc ON tc.author_id = a.id
        WHERE a.id IN (${ph})`,
      ids.account,
    );
    for (const row of res.rows) {
      const name = row.display_name ?? row.wallet_address ?? String(row.id);
      out.set(`account:${row.id}`, {
        targetType: "account",
        targetId: String(row.id),
        href: row.display_name ? `/u/${encodeURIComponent(row.display_name)}` : null,
        title: `Account ${name}`,
        excerpt: `${Number(row.takes_count)} ${Number(row.takes_count) === 1 ? "Take" : "Takes"} on record`,
        authorLabel: name,
        createdAt: toIso(row.created_at),
      });
    }
  }

  return out;
}
