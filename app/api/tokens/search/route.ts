import { NextRequest, NextResponse } from "next/server";
import { searchTokens } from "@/lib/search";

export const dynamic = "force-dynamic";

/**
 * GET /api/tokens/search?q=
 *
 * Resolve a query to token identities — a network and a mint address, never a
 * ticker alone (§11). Identity only: prices belong to the token and feed
 * endpoints, where they carry their provider and retrieval time.
 *
 * A partial result is returned with `degraded` set when CoinGecko is
 * unreachable, so the caller knows the registry is all it is seeing.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams.get("q") ?? "";
  if (!q.trim()) {
    return NextResponse.json(
      { error: "q is required", hint: "try a symbol, a name, or a mint address" },
      { status: 400 },
    );
  }

  try {
    const payload = await searchTokens(q);
    return NextResponse.json(payload, {
      status: 200,
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: "search failed",
        detail: err instanceof Error ? err.message.slice(0, 200) : String(err),
      },
      { status: 503 },
    );
  }
}
