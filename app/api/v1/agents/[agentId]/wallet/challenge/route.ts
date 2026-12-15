import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getAgentIdentity } from "@/lib/agent-identity";
import {
  AGENT_WALLET_CHALLENGE_TTL_MS,
  agentWalletChallenges,
  isAgentWalletNetwork,
  isSolanaAddress,
  issueAgentWalletChallenge,
} from "@/lib/agent-wallet";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { currentAccountId } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * POST /api/v1/agents/{agentId}/wallet/challenge — step one of binding a wallet (#52).
 *
 * The operator signs in, asks for a challenge naming this identity and address, and
 * signs the returned text in the wallet they want bound. The challenge is single-use
 * and expires in five minutes, so step two (`POST .../wallet`) can only succeed with a
 * fresh signature over text this server wrote.
 *
 * Issuing a challenge binds nothing: `wallet_verified_at` is still null and the
 * identity is still operator-signed until a valid signature arrives.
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
  const address = typeof request.address === "string" ? request.address.trim() : "";
  const network = typeof request.network === "string" ? request.network.trim() : "";

  if (!isAgentWalletNetwork(network)) {
    return NextResponse.json(
      { error: "network must be one of solana-mainnet-beta, solana-devnet, solana-testnet", code: "invalid_network" },
      { status: 400 },
    );
  }
  if (!isSolanaAddress(address)) {
    return NextResponse.json(
      { error: "address must be a base58-encoded 32-byte Solana public key", code: "invalid_address" },
      { status: 400 },
    );
  }

  try {
    const identity = await getAgentIdentity(agentId);
    if (!identity) {
      return NextResponse.json({ error: "unknown agent", code: "unknown_agent" }, { status: 404 });
    }
    if (identity.operator_account_id !== accountId) {
      return NextResponse.json(
        {
          error: "only the operator accountable for this agent identity can bind its wallet",
          code: "not_operator",
        },
        { status: 403 },
      );
    }

    const challenge = await issueAgentWalletChallenge(agentWalletChallenges, {
      agentId: identity.id,
      address,
      network,
    });
    return NextResponse.json(
      {
        agent_id: identity.id,
        network,
        address,
        nonce: challenge.nonce,
        message: challenge.message,
        expires_at: challenge.expiresAt.toISOString(),
        expires_in_seconds: Math.floor(AGENT_WALLET_CHALLENGE_TTL_MS / 1000),
        note: "sign the message text exactly; the signature proves control of the address and binds it to this identity's Take attestations. It grants no custody, no spending authority and no signing authority beyond that.",
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: "could not issue a binding challenge", code: "internal_error", detail },
      { status: 500 },
    );
  }
}
