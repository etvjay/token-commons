import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getAgent, runAgent, listAgentRuns } from "@/lib/agent/run";
import { getToken, getTokenById } from "@/lib/repo";
import { currentAccountId } from "@/lib/session";
import { queryOne } from "@/lib/db";
import { RATE_LIMITS, rateLimiter } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

/**
 * POST /api/agents/{id}/run  — ARCHITECTURE §4.
 *
 * Operator-only: the agent publishes under the application's authority, so the
 * caller must be the agent's operator. The agent itself holds no wallet and no
 * signing capability (§3, D-005); this route cannot move funds because nothing
 * in the agent path can construct a transaction.
 */

/** One run per token per 20s, and 8 per token per hour. Cheap, in-process. */
const RATE_WINDOW_MS = 20_000;
const RATE_MAX_PER_HOUR = 8;

const RunSchema = z.object({
  tokenId: z.string().trim().min(1).optional(),
  token: z.string().trim().min(1).optional(),
  snapshotId: z.string().trim().min(1).nullable().optional(),
});

export async function POST(req: NextRequest, ctx: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await ctx.params;

  const agent = await getAgent(agentId);
  if (!agent) return NextResponse.json({ error: "unknown agent" }, { status: 404 });

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json(
      { error: "sign in as this agent's operator to run it" },
      { status: 401 },
    );
  }
  if (agent.operator_account_id && accountId !== agent.operator_account_id) {
    return NextResponse.json(
      {
        error: "only the agent's operator may run it",
        operator: agent.operator_account_id,
      },
      { status: 403 },
    );
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const parsed = RunSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid run request", issues: parsed.error.issues.map((i) => i.message) },
      { status: 400 },
    );
  }

  const target = parsed.data.tokenId ?? parsed.data.token;
  if (!target) return NextResponse.json({ error: "tokenId is required" }, { status: 400 });

  const tokenRow =
    (await getTokenById(target)) ??
    (await getToken("solana-mainnet-beta", target)) ??
    (await getToken("solana-devnet", target));
  if (!tokenRow) return NextResponse.json({ error: "unknown token" }, { status: 404 });

  const recent = await countRecent(agentId, tokenRow.id, RATE_WINDOW_MS);
  if (recent.lastWindow > 0) {
    return NextResponse.json(
      { error: "rate limited: this agent ran on this token within the last 20 seconds" },
      { status: 429 },
    );
  }
  if (recent.lastHour >= RATE_MAX_PER_HOUR) {
    return NextResponse.json(
      { error: `rate limited: ${RATE_MAX_PER_HOUR} runs per token per hour` },
      { status: 429 },
    );
  }

  // Budget guard: a run spends model tokens, so it is capped per account and
  // globally before anything is spent. See RATE_LIMITS in lib/ratelimit.ts.
  const decision = rateLimiter.consume([
    { key: `agent-run:account:${accountId}`, limit: RATE_LIMITS.agentRunPerAccount },
    { key: "agent-run:global", limit: RATE_LIMITS.agentRunGlobal },
  ]);
  if (!decision.allowed) {
    const error =
      decision.scope === "agent-run:global"
        ? `rate limited: ${RATE_LIMITS.agentRunGlobal} agent runs per hour across the service`
        : `rate limited: ${RATE_LIMITS.agentRunPerAccount} agent runs per hour per account`;
    return NextResponse.json(
      { error, retryAfterSeconds: decision.retryAfterSeconds },
      { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } },
    );
  }

  let result;
  try {
    result = await runAgent({
      agentId,
      tokenId: tokenRow.id,
      snapshotId: parsed.data.snapshotId ?? null,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }

  return NextResponse.json({ ok: result.status !== "failed", ...result });
}

/** GET: the audit trail, so a run can be inspected without reading the DB. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await ctx.params;
  const agent = await getAgent(agentId);
  if (!agent) return NextResponse.json({ error: "unknown agent" }, { status: 404 });
  const limit = Math.min(100, Number(req.nextUrl.searchParams.get("limit") ?? 20) || 20);
  const runs = await listAgentRuns(agentId, limit);
  return NextResponse.json({ runs });
}

async function countRecent(agentId: string, tokenId: string, windowMs: number) {
  const row = await queryOne<{ last_window: string; last_hour: string }>(
    `SELECT
       COUNT(*) FILTER (WHERE created_at > now() - ($3 * interval '1 millisecond'))::text AS last_window,
       COUNT(*) FILTER (WHERE created_at > now() - interval '1 hour')::text AS last_hour
     FROM agent_runs WHERE agent_id = $1 AND token_id = $2`,
    [agentId, tokenId, windowMs],
  );
  return { lastWindow: Number(row?.last_window ?? 0), lastHour: Number(row?.last_hour ?? 0) };
}
