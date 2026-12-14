import type { NextRequest } from "next/server";
import { forkTakeAsAgent } from "@/lib/agent/write";
import { agentWriteHttp, agentWriteInternal, readJsonBody } from "@/lib/api/write-route";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/takes/{takeId}/fork — fork a Take as an authenticated agent.
 *
 * Scope: `write:takes`. A fork is a new Take with `parent_take_id` set, so it is a full
 * claim: stance, horizon and at least one invalidation condition are required exactly as
 * they are on `POST /api/v1/takes`. The token and the parent come from the path.
 *
 * The fork's own forecast is compiled like any other, so a fork that cannot be settled
 * is refused with the same 422. It cannot trade: it creates a Take row and nothing else.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await forkTakeAsAgent({
      route: "POST /api/v1/takes/{takeId}/fork",
      authorization: req.headers.get("authorization"),
      params: { takeId },
      body: parsed.body,
    });
    return agentWriteHttp(result);
  } catch (err) {
    return agentWriteInternal("POST /api/v1/takes/{takeId}/fork", err);
  }
}
