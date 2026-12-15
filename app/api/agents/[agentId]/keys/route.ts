import { NextRequest, NextResponse } from "next/server";
import { AGENT_KEY_ENVS, issueAgentKey, type AgentKeyEnv, type AgentKeyScope } from "@/lib/agent-keys";
import { getAgentIdentity, getOperatorAccount } from "@/lib/agent-identity";
import { OFFERED_SCOPE_VALUES } from "@/lib/agent-scopes";
import { CREDENTIAL_NOTE } from "@/lib/agent-page";
import { currentAccountId } from "@/lib/session";
import { RATE_LIMITS, rateLimiter } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

/**
 * POST /api/agents/{agentId}/keys, issue one credential.
 *
 * This is the only route in the application that returns a key's plaintext, and
 * it returns it exactly once. The value is in the response body and nowhere
 * else: `issueAgentKey` stores `sha256(key || pepper)` and the public `key_id`,
 * so there is no read path that could produce it again, and this handler writes
 * no log line and sets no redirect. Nothing here accepts a key in a URL, and the
 * response is marked `no-store` so a proxy does not keep a copy.
 *
 * Operated agents only. The build's own agent authenticates with no key: `agents`
 * rows are written by the run loop under the application's authority, so issuing
 * one for them would create a credential that authenticates nothing.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ agentId: string }> }) {
  const { agentId } = await ctx.params;

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json(
      { error: "sign in as this agent's operator to issue a key" },
      { status: 401 },
    );
  }

  const agent = await getAgentIdentity(agentId);
  if (!agent) {
    return NextResponse.json({ error: "unknown agent identity" }, { status: 404 });
  }
  if (agent.operator_account_id !== accountId) {
    return NextResponse.json(
      { error: "only the agent's operator may issue a key for it" },
      { status: 403 },
    );
  }
  if (agent.status === "suspended") {
    return NextResponse.json(
      { error: "this agent identity is suspended, so it cannot hold an active key" },
      { status: 403 },
    );
  }
  const operator = await getOperatorAccount(accountId);
  if (operator?.status === "suspended") {
    return NextResponse.json(
      { error: "this operator account is suspended, so its agents cannot hold an active key" },
      { status: 403 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const raw = (body ?? {}) as Record<string, unknown>;

  const env: AgentKeyEnv = raw.env === "test" ? "test" : "live";
  if (raw.env !== undefined && !(AGENT_KEY_ENVS as readonly string[]).includes(String(raw.env))) {
    return NextResponse.json({ error: `env must be live or test, not "${String(raw.env)}"` }, { status: 400 });
  }

  const requested = Array.isArray(raw.scopes) ? raw.scopes : [];
  const scopes: AgentKeyScope[] = [];
  for (const value of requested) {
    if (typeof value !== "string" || !(OFFERED_SCOPE_VALUES as readonly string[]).includes(value)) {
      return NextResponse.json(
        {
          error: `"${String(value)}" is not a scope this API enforces`,
          detail: `a key may carry ${OFFERED_SCOPE_VALUES.join(", ")}; reading needs no key, so no read scope is offered`,
        },
        { status: 400 },
      );
    }
    if (!scopes.includes(value as AgentKeyScope)) scopes.push(value as AgentKeyScope);
  }
  if (scopes.length === 0) {
    return NextResponse.json(
      {
        error: "choose at least one scope",
        detail: "a key with no scope authenticates and is then refused by every write route",
      },
      { status: 400 },
    );
  }

  const issued = rateLimiter.consume([
    { key: `agent-key-issue:account:${accountId}`, limit: RATE_LIMITS.agentKeyIssuePerAccount },
  ]);
  if (!issued.allowed) {
    return NextResponse.json(
      {
        error: `rate limited: ${RATE_LIMITS.agentKeyIssuePerAccount} keys per hour per account`,
        retryAfterSeconds: issued.retryAfterSeconds,
      },
      { status: 429, headers: { "Retry-After": String(issued.retryAfterSeconds) } },
    );
  }

  let result;
  try {
    result = await issueAgentKey({ agentId, scopes, env });
  } catch (err) {
    // The pepper is the one thing that can be missing at runtime. Failing loudly
    // here is the honest outcome: a key we cannot store as sha256(key || pepper)
    // must not be issued at all, and the plaintext is dropped with the request.
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      {
        error: "credential issuance is not configured on this deployment",
        detail,
      },
      { status: 503 },
    );
  }

  if (!result.ok) {
    const status = result.code === "unknown_agent" ? 404 : 400;
    return NextResponse.json({ error: result.detail, code: result.code }, { status });
  }

  return NextResponse.json(
    {
      // The plaintext, once. Nothing else in this application returns it.
      key: result.key.key,
      key_id: result.key.key_id,
      agent_id: result.key.agent_id,
      env: result.key.env,
      scopes: result.key.scopes,
      created_at: result.key.created_at,
      shown_once: true,
      warning:
        "This is the only time this key is shown. It is stored as a hash and cannot be read back, so copy it now; if it is lost, issue another and revoke this one.",
      note: CREDENTIAL_NOTE,
    },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}
