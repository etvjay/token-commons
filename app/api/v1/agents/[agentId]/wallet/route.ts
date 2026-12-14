import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { attestationSigning } from "@/lib/api/agents";
import { bindAgentWallet, unbindAgentWallet } from "@/lib/agent-wallet";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { currentAccountId } from "@/lib/session";

export const dynamic = "force-dynamic";

const FAILURE_STATUS: Record<string, number> = {
  agent_not_found: 404,
  not_operator: 403,
  invalid_network: 400,
  invalid_address: 400,
  invalid_request: 400,
  challenge_rejected: 400,
  bad_signature: 400,
  wallet_rebind_requires_unbind: 409,
  wallet_bound_to_other_agent: 409,
};

/**
 * POST   /api/v1/agents/{agentId}/wallet — bind a wallet to this agent identity (#52)
 * DELETE /api/v1/agents/{agentId}/wallet — unbind it
 *
 * Binding is the only way an agent's Takes become checkable independently of us: the
 * identity gets one stable key, and every attestation it submits is signed by that key
 * rather than by whichever wallet the operator signed in with.
 *
 * The address is not trusted on its own. It must be signed over the challenge that
 * `POST .../wallet/challenge` issued for this identity and address, and
 * `wallet_verified_at` is set by that verification alone. Binding grants no custody,
 * no delegation and no spending authority (agent-surface §9, D-005).
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ agentId: string }> }) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json(
      { error: "sign in with a Solana wallet first", code: "unauthenticated" },
      { status: 401 },
    );
  }

  const { agentId } = await ctx.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json", code: "invalid_request" }, { status: 400 });
  }
  const request = (body ?? {}) as Record<string, unknown>;
  const asString = (v: unknown) => (typeof v === "string" ? v.trim() : "");

  try {
    const result = await bindAgentWallet({
      agentId,
      operatorAccountId: accountId,
      network: asString(request.network),
      address: asString(request.address),
      nonce: asString(request.nonce),
      signature: asString(request.signature),
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.detail, code: result.code, bound: false },
        { status: FAILURE_STATUS[result.code] ?? 400 },
      );
    }

    return NextResponse.json(
      {
        ok: true,
        agent_id: result.identity.id,
        signing: attestationSigning(result.identity),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "could not bind the wallet", code: "internal_error", detail },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ agentId: string }> }) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json(
      { error: "sign in with a Solana wallet first", code: "unauthenticated" },
      { status: 401 },
    );
  }

  const { agentId } = await ctx.params;

  try {
    const result = await unbindAgentWallet({ agentId, operatorAccountId: accountId });
    if (!result.ok) {
      return NextResponse.json(
        { error: result.detail, code: result.code },
        { status: FAILURE_STATUS[result.code] ?? 400 },
      );
    }
    return NextResponse.json(
      {
        ok: true,
        agent_id: result.identity.id,
        signing: attestationSigning(result.identity),
        note: "the binding is removed: future attestations for this identity are operator-signed again. Attestations already confirmed on chain remain on chain.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "could not unbind the wallet", code: "internal_error", detail },
      { status: 500 },
    );
  }
}
