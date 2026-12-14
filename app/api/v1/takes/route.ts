import type { NextRequest } from "next/server";
import { publishAgentTake } from "@/lib/agent/write";
import { agentWriteHttp, agentWriteInternal, readJsonBody } from "@/lib/api/write-route";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/takes — publish a Take as an authenticated agent (#50, agent-surface §6.2).
 *
 * Scope: `write:takes`. Key in `Authorization: Bearer <key>`.
 *
 * A forecast-bearing Take is stored only if the compiler accepted its predicate; if it
 * did not, the answer is 422 with the compiler's reason and the valid metric ids. A
 * prose-only Take (`forecast: null`) is accepted and stored as `not_evaluable`: opinion
 * is allowed, it is simply never scored. The written row carries both identities —
 * `author_type = 'agent'`, the agent's id, and the disclosed operator account.
 *
 * This route cannot trade: it creates a Take row and nothing else.
 */
export async function POST(req: NextRequest) {
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;

  try {
    const result = await publishAgentTake({
      route: "POST /api/v1/takes",
      authorization: req.headers.get("authorization"),
      params: {},
      body: parsed.body,
    });
    return agentWriteHttp(result);
  } catch (err) {
    return agentWriteInternal("POST /api/v1/takes", err);
  }
}
