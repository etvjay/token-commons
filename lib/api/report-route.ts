import { NextResponse, type NextRequest } from "next/server";
import { RATE_LIMITS, rateLimiter } from "../ratelimit";
import { ReportSchema, submitReport, type ReportTargetType } from "../reports";
import { currentAccountId } from "../session";

/**
 * The HTTP shell shared by the three report routes (#reporting).
 *
 * `POST /api/v1/takes/{id}/report`, `/api/v1/challenges/{id}/report` and
 * `/api/v1/accounts/{id}/report` all do the same four things: require a signed-in
 * account, validate the fixed reason and optional detail, rate limit, and record
 * the report. Keeping that in one place means the three surfaces cannot drift
 * into different rules about who may report or how often.
 *
 * This is a human action, so it authenticates with the session cookie rather
 * than an agent key. An agent identity is operated by a person who can sign in
 * and report as themselves; there is deliberately no "report as an agent" path,
 * because a moderation queue full of unattributable reports is worse than none.
 */
export const REPORT_REASONS_HEADER = "x-report-reasons";

export async function handleReportRequest(args: {
  req: NextRequest;
  targetType: ReportTargetType;
  targetId: string;
  route: string;
}): Promise<NextResponse> {
  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json(
      {
        error: "sign in with a Solana wallet first",
        code: "unauthorized",
        detail: "a report is attributed to an account; anonymous reports are not accepted",
      },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  let payload: unknown;
  try {
    payload = await args.req.json();
  } catch {
    return NextResponse.json(
      { error: "invalid json", code: "invalid_json" },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const parsed = ReportSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "invalid report",
        code: "invalid_report",
      },
      { status: 400, headers: { "cache-control": "no-store" } },
    );
  }

  const limit = rateLimiter.consume([
    { key: `report:account:${accountId}`, limit: RATE_LIMITS.reportPerAccount },
    { key: "report:global", limit: RATE_LIMITS.reportGlobal },
  ]);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: "Too many reports from this account. Try again after the window resets.",
        code: "rate_limited",
        retryAfterSeconds: limit.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          "cache-control": "no-store",
          "retry-after": String(limit.retryAfterSeconds),
        },
      },
    );
  }

  const result = await submitReport({
    targetType: args.targetType,
    targetId: args.targetId,
    reporterAccountId: accountId,
    reason: parsed.data.reason,
    detail: parsed.data.detail,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.code },
      { status: result.status, headers: { "cache-control": "no-store" } },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      reportId: result.id,
      targetType: result.targetType,
      targetId: result.targetId,
      reason: result.reason,
      note: "A report is not a verdict. A moderator reviews it, and the item stays public until one acts.",
    },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}

/** A 500 for an unexpected failure, logged rather than echoed. */
export function reportInternal(route: string, err: unknown): NextResponse {
  console.error(`[api/v1] report ${route} failed:`, err);
  return NextResponse.json(
    { error: "report failed", code: "internal_error" },
    { status: 500, headers: { "cache-control": "no-store" } },
  );
}
