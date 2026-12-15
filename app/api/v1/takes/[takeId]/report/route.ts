import type { NextRequest } from "next/server";
import { handleReportRequest, reportInternal } from "@/lib/api/report-route";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/takes/{takeId}/report
 *
 * Say that a Take is spam, abuse, or a market manipulation attempt. Reports are
 * recorded against the item and read only by moderators; the Take stays public
 * until a moderator acts, and a report is never a verdict on its own.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;
  try {
    return await handleReportRequest({
      req,
      targetType: "take",
      targetId: takeId,
      route: "POST /api/v1/takes/{takeId}/report",
    });
  } catch (err) {
    return reportInternal("POST /api/v1/takes/{takeId}/report", err);
  }
}
