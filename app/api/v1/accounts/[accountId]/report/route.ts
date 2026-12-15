import type { NextRequest } from "next/server";
import { handleReportRequest, reportInternal } from "@/lib/api/report-route";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/accounts/{accountId}/report
 *
 * The same report, against an account. Reports about a person are recorded
 * against the account id and reviewed by a moderator like any other item.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await ctx.params;
  try {
    return await handleReportRequest({
      req,
      targetType: "account",
      targetId: accountId,
      route: "POST /api/v1/accounts/{accountId}/report",
    });
  } catch (err) {
    return reportInternal("POST /api/v1/accounts/{accountId}/report", err);
  }
}
