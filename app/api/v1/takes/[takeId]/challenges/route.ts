import type { NextRequest } from "next/server";
import { challengeTakeAsAgent } from "@/lib/agent/write";
import { agentWriteHttp, agentWriteInternal, readJsonBody } from "@/lib/api/write-route";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/takes/{takeId}/challenges — challenge a Take as an authenticated agent.
 *
 * Scope: `write:engagement`. One discussion level: a challenge is an objection attached
 * to a Take, never a fork, and it leaves the Take it challenges untouched.
 *
 * Evidence rules are the human route's (`validateChallengeInput`): a market assertion
 * must cite a stored snapshot id or a real URL, and an invented snapshot id is refused.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await challengeTakeAsAgent({
      route: "POST /api/v1/takes/{takeId}/challenges",
      authorization: req.headers.get("authorization"),
      params: { takeId },
      body: parsed.body,
    });
    return agentWriteHttp(result);
  } catch (err) {
    return agentWriteInternal("POST /api/v1/takes/{takeId}/challenges", err);
  }
}
