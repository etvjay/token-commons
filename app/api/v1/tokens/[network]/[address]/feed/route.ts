import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getToken } from "@/lib/repo";
import { buildTokenFeed, parseFeedQueryParams } from "@/lib/feed";
import { API_ERROR_CODES, internalError, jsonError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { feedPayload } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/tokens/{network}/{address}/feed?sort=latest|active&limit=25&cursor=...&kind=take,fork
 *
 * The timeline exactly as the token page builds it: market updates, sourced
 * events, root Takes, forks and challenges, each item already carrying its own
 * `provenance`. This route adds the page-level per-source summary (`market`,
 * `takes`, one entry per news publisher) and changes nothing else, so the API
 * cannot show a different feed from the UI.
 *
 * `kind` (repeatable or comma-separated) narrows the stream in SQL before the
 * page is cut; omitting it returns the full timeline.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ network: string; address: string }> },
) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  const { network, address } = await ctx.params;
  const parsed = parseFeedQueryParams(req.nextUrl.searchParams);
  if (!parsed.ok) {
    return jsonError(400, {
      code: API_ERROR_CODES.invalidQuery,
      error: parsed.error,
      detail: "see /api/v1/openapi.json for the accepted feed parameters",
      source: "feed",
    });
  }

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

    const feed = await buildTokenFeed(token.network, token.address, parsed.sort, {
      limit: parsed.limit,
      cursor: parsed.cursor,
      rawCursor: parsed.rawCursor,
      kinds: parsed.kinds,
    });
    if (!feed) {
      return jsonError(404, {
        code: API_ERROR_CODES.unknownToken,
        error: "unknown token",
        detail: "the feed builder could not resolve this token",
        source: "feed",
      });
    }

    return NextResponse.json(feedPayload(feed, new Date().toISOString()), {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    return internalError("feed", err);
  }
}
