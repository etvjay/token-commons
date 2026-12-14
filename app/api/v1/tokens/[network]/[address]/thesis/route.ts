import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { marketForToken } from "@/lib/market";
import { getToken, listRootTakesForToken } from "@/lib/repo";
import { API_ERROR_CODES, internalError, jsonError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { thesisPayload } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/tokens/{network}/{address}/thesis
 *
 * Root Takes for the token — the claims someone has put their name to — each
 * with its stance, its compiled predicate (via `resolveTakePredicateRead`, the
 * same read the UI uses), the advisory stance-vs-predicate consistency check,
 * and endorsement/challenge/fork counts as display metadata only.
 *
 * Forks are not roots and do not appear here; they are in the feed with their
 * `parent_take_id`. The market read travels with the thesis so an agent can see
 * where the claim sits against the current price, and provenance is per source:
 * `takes` are our stored rows, `market` is the provider read.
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

    const [takes, market] = await Promise.all([
      listRootTakesForToken(token.id),
      marketForToken(token.id),
    ]);

    return NextResponse.json(
      thesisPayload({ token, takes, market, nowIso: new Date().toISOString() }),
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return internalError("thesis", err);
  }
}
