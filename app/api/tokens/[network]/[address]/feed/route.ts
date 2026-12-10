import { NextRequest, NextResponse } from "next/server";
import { buildTokenFeed, type FeedSort } from "@/lib/feed";
import { resolveTokenForPage } from "@/lib/search";

export const dynamic = "force-dynamic";

/**
 * GET /api/tokens/{network}/{address}/feed?sort=latest|active
 *
 * One payload: provider-stamped market updates, sourced token events, and
 * every root Take for the token. Challenge and fork counts travel as display
 * metadata; they are not a truth score, and competing Takes are never merged
 * into a canonical one (D-011).
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ network: string; address: string }> },
) {
  const { network, address } = await ctx.params;
  const rawSort = req.nextUrl.searchParams.get("sort") ?? "latest";
  if (rawSort !== "latest" && rawSort !== "active") {
    return NextResponse.json(
      { error: "sort must be 'latest' or 'active'" },
      { status: 400 },
    );
  }

  const token = await resolveTokenForPage(
    decodeURIComponent(network),
    decodeURIComponent(address),
  );
  if (!token) return NextResponse.json({ error: "unknown token" }, { status: 404 });

  const feed = await buildTokenFeed(token.network, token.address, rawSort as FeedSort);
  if (!feed) return NextResponse.json({ error: "unknown token" }, { status: 404 });

  return NextResponse.json(feed, { headers: { "cache-control": "no-store" } });
}
