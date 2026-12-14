import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { listNewsSourceHealth } from "@/lib/news";
import { getToken, listMatchedNewsEventsForToken } from "@/lib/repo";
import { API_ERROR_CODES, internalError, jsonError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { newsPayload, parseLimitParam } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

const DEFAULT_NEWS_LIMIT = 50;
const MAX_NEWS_LIMIT = 100;

/**
 * GET /api/v1/tokens/{network}/{address}/news?limit=50
 *
 * Headlines the RSS router matched to this token (`token_events.matched_by` is
 * set), with the publisher, the timestamp and the URL so a claim can be traced
 * to what was actually printed. Events without `matched_by` are direct source
 * observations, not news, and are excluded.
 *
 * An empty list is labelled rather than left to speak for itself: `provenance`
 * distinguishes "ingestion ran and matched nothing" from "the news layer has
 * never run here / every feed is erroring", using the stored source-health rows.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ network: string; address: string }> },
) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  const { network, address } = await ctx.params;
  const limit = parseLimitParam(req.nextUrl.searchParams, DEFAULT_NEWS_LIMIT, MAX_NEWS_LIMIT);
  if (!limit.ok) {
    return jsonError(400, {
      code: API_ERROR_CODES.invalidQuery,
      error: limit.error,
      detail: null,
      source: "news",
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

    const [events, health] = await Promise.all([
      listMatchedNewsEventsForToken(token.id, limit.limit),
      listNewsSourceHealth(),
    ]);

    return NextResponse.json(newsPayload({ token, events, health }), {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    return internalError("news", err);
  }
}
