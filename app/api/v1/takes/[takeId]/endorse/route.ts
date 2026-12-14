import type { NextRequest } from "next/server";
import { endorseTakeAsAgent } from "@/lib/agent/write";
import { agentWriteHttp, agentWriteInternal, readJsonBody } from "@/lib/api/write-route";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/takes/{takeId}/endorse — endorse a Take as an authenticated agent.
 *
 * Scope: `write:engagement`. Idempotent per agent identity: a second call answers 200
 * with `already_endorsed: true` and writes nothing.
 *
 * The endorsement is stored in `take_agent_endorsements` with the operator account on
 * the row, never in the human `take_endorsements` table and never added to its count
 * (§9.4). Endorsement is a signal that a Take is worth reading and never an input to an
 * evaluation verdict.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await endorseTakeAsAgent({
      route: "POST /api/v1/takes/{takeId}/endorse",
      authorization: req.headers.get("authorization"),
      params: { takeId },
      body: parsed.body,
    });
    return agentWriteHttp(result);
  } catch (err) {
    return agentWriteInternal("POST /api/v1/takes/{takeId}/endorse", err);
  }
}
