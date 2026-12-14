import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "@/lib/repo";
import { poolsForToken } from "@/lib/pools";
import { API_ERROR_CODES, internalError, jsonError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { liquidityPayload } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/tokens/{network}/{address}/liquidity
 *
 * Solana onchain pool depth via `poolsForToken` (the same reader the token page
 * uses). When the provider cannot answer — a non-mainnet token, no pools
 * reported, or a failed refresh with no cache — the response is 200 with
 * `freshness: "unavailable"` and an explicit `reason`. It is never a fabricated
 * `$0` and never an empty array pretending to be a measurement.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ network: string; address: string }> },
) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  const { network, address } = await ctx.params;

  try {
    const token = await getToken(
      decodeURIComponent(network),
      decodeURIComponent(address),
    );
    if (!token) {
      return jsonError(404, {
        code: API_ERROR_CODES.unknownToken,
        error: "unknown token",
        detail: `no registered token for ${decodeURIComponent(network)}/${decodeURIComponent(address)}`,
        source: "token",
      });
    }

    const liquidity = await poolsForToken(token.id);
    return NextResponse.json(liquidityPayload(token, liquidity), {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    return internalError("liquidity", err);
  }
}
