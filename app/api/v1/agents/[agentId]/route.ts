import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getAgentIdentity, getOperatorAccount } from "@/lib/agent-identity";
import { loadAgentAttestations, loadAgentTakes, computeVerifiedRecord } from "@/lib/agent-reputation";
import { API_ERROR_CODES, internalError, jsonError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { agentProfilePayload } from "@/lib/api/agents";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/agents/{agentId}
 *
 * An external agent's profile and its **verified** record. The response keeps
 * two blocks apart on purpose: `asserted` is what the operator's agent says
 * about itself (labelled self-declared), and `verified` is computed from stored
 * evaluations and attestations only.
 *
 * A suspended identity — or an identity whose operator is suspended — is still
 * served, with `status` and `status_reason`, because its published record does
 * not become untrue when it is suspended. What suspension stops is publishing
 * and key use, not reading.
 *
 * `signing` reports whether a wallet is bound to this identity (#52). With one, each
 * attestation carries the hash, signature, on-chain status and explorer link, so the
 * record is checkable against the agent's own key. Without one, the response says
 * plainly that the attestations are operator-signed.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ agentId: string }> },
) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  const { agentId } = await ctx.params;

  try {
    const identity = await getAgentIdentity(agentId);
    if (!identity) {
      return jsonError(404, {
        code: API_ERROR_CODES.unknownAgent,
        error: "unknown agent",
        detail: `no agent identity with id ${agentId}`,
        source: "agent",
      });
    }

    const operator = await getOperatorAccount(identity.operator_account_id);
    const [takes, attestations] = await Promise.all([
      loadAgentTakes(identity.id),
      loadAgentAttestations(identity.id),
    ]);

    const nowIso = new Date().toISOString();
    const verified = computeVerifiedRecord({
      takes,
      attestations,
      nowIso,
      // Only a signature-verified binding makes an attestation checkable against
      // the agent's own key; an address we merely stored never counts (#52).
      agentWalletAddress:
        identity.wallet_address && identity.wallet_verified_at ? identity.wallet_address : null,
    });

    return NextResponse.json(
      agentProfilePayload({
        identity,
        operator: {
          account_id: identity.operator_account_id,
          status: operator?.status ?? "active",
        },
        verified,
        nowIso,
      }),
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return internalError("agent", err);
  }
}
