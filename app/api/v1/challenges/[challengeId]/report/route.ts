import type { NextRequest } from "next/server";
import { handleReportRequest, reportInternal } from "@/lib/api/report-route";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/challenges/{challengeId}/report
 *
 * The same report, against a challenge. A challenge is its own item on the
 * record, so it is reported and hidden on its own rather than through its Take.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ challengeId: string }> }) {
  const { challengeId } = await ctx.params;
  try {
    return await handleReportRequest({
      req,
      targetType: "challenge",
      targetId: challengeId,
      route: "POST /api/v1/challenges/{challengeId}/report",
    });
  } catch (err) {
    return reportInternal("POST /api/v1/challenges/{challengeId}/report", err);
  }
}
