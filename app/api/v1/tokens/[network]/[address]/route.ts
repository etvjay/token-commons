import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { marketForToken } from "@/lib/market";
import { getToken, latestSnapshotForToken } from "@/lib/repo";
import { getCachedTokenProfile } from "@/lib/token-profile";
import { API_ERROR_CODES, internalError, jsonError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { tokenDetailPayload } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/tokens/{network}/{address}
 *
 * The token, its latest stored market snapshot, the live/cached market read,
 * and its cached profile. Composition, not a second query layer: the same
 * `marketForToken`, `latestSnapshotForToken` and `getCachedTokenProfile` calls
 * the token page makes.
 *
 * Resolution reads the registry directly (`getToken`) instead of the page's
 * `resolveTokenForPage`, which registers an unknown mint on first visit. An
 * unauthenticated GET must not write: on this surface an unregistered mint is a
 * 404, and registration stays a consequence of someone opening the token page.
 *
 * A provider failure is not a 500. The route answers with what is stored and
 * marks `market.freshness` `cached` or `unavailable` with the reason.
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

    const [market, stored, profile] = await Promise.all([
      marketForToken(token.id),
      latestSnapshotForToken(token.id),
      getCachedTokenProfile(token),
    ]);

    return NextResponse.json(
      tokenDetailPayload({ token, market, stored, profile, nowIso: new Date().toISOString() }),
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return internalError("token", err);
  }
}
