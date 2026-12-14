import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { listTokens } from "@/lib/repo";
import { internalError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { tokensPayload } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/tokens
 *
 * The tracked registry: symbol, name, network, mint address. This is the
 * entry point an agent uses to discover what Token Commons covers, so it is
 * read from the same `lib/repo.ts` list the token pages use. It is the whole
 * writable-free surface's index: every token-scoped route resolves against
 * this registry and 404s for anything not here.
 */
export async function GET(req: NextRequest) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  try {
    const tokens = await listTokens();
    return NextResponse.json(tokensPayload(tokens, new Date().toISOString()), {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    return internalError("tokens", err);
  }
}
