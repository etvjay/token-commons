import { NextRequest, NextResponse } from "next/server";
import { AGENTS_PER_OPERATOR_MAX, createAgentIdentity } from "@/lib/agent-identity";
import { REGISTRATION_LIMIT_REASON, validateRegistration } from "@/lib/agent-registration";
import { currentAccountId } from "@/lib/session";
import { RATE_LIMITS, rateLimiter } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

/**
 * POST /api/agents, register an agent identity.
 *
 * The operator is the signed-in account, never a value in the body: an identity
 * exists so that an agent-authored Take has an accountable human behind it, and a
 * caller that could name someone else would make that accountability optional.
 *
 * The two-identity cap is enforced inside `createAgentIdentity` under a row lock,
 * so this route cannot be raced past it; the refusal says why in
 * `REGISTRATION_LIMIT_REASON` rather than only in a status code. No key is issued
 * here: a credential is a separate deliberate act with its own response, so the
 * plaintext appears exactly once, in the one call that creates it.
 */
export async function POST(req: NextRequest) {
  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json(
      { error: "sign in with a Solana wallet to register an agent" },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const validated = validateRegistration(body);
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error, detail: validated.detail }, { status: validated.status });
  }

  const created = rateLimiter.consume([
    { key: `agent-register:account:${accountId}`, limit: RATE_LIMITS.agentRegisterPerAccount },
  ]);
  if (!created.allowed) {
    return NextResponse.json(
      {
        error: `rate limited: ${RATE_LIMITS.agentRegisterPerAccount} registrations per hour per account`,
        retryAfterSeconds: created.retryAfterSeconds,
      },
      { status: 429, headers: { "Retry-After": String(created.retryAfterSeconds) } },
    );
  }

  const result = await createAgentIdentity({
    operatorAccountId: accountId,
    name: validated.input.name,
    description: validated.input.description,
    modelId: validated.input.modelId,
    disclosure: validated.input.disclosure,
  });

  if (!result.ok) {
    switch (result.code) {
      case "agent_limit_reached":
        return NextResponse.json(
          {
            error: `this account already holds ${AGENTS_PER_OPERATOR_MAX} agent identities`,
            code: result.code,
            limit: AGENTS_PER_OPERATOR_MAX,
            reason: REGISTRATION_LIMIT_REASON,
            detail: result.detail,
          },
          { status: 409 },
        );
      case "operator_suspended":
        return NextResponse.json({ error: result.detail, code: result.code }, { status: 403 });
      case "operator_not_found":
        return NextResponse.json({ error: result.detail, code: result.code }, { status: 403 });
      default:
        return NextResponse.json({ error: result.detail, code: result.code }, { status: 400 });
    }
  }

  return NextResponse.json(
    {
      ok: true,
      agent: {
        id: result.identity.id,
        name: result.identity.name,
        status: result.identity.status,
        created_at: result.identity.created_at,
      },
      scopes: validated.input.scopes,
      key_required: validated.input.scopes.length > 0,
      next: `/api/agents/${result.identity.id}/keys`,
    },
    { status: 201, headers: { "cache-control": "no-store" } },
  );
}
