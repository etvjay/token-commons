import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { openApiDocument } from "@/lib/api/openapi";
import { v1ReadGuard } from "@/lib/api/read-limit";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/openapi.json
 *
 * The contract this surface implements: every read route, its parameters, its
 * response schema, and the one error shape. An agent can build against this
 * document instead of being told what the routes do.
 */
export async function GET(req: NextRequest) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  return NextResponse.json(openApiDocument(), {
    headers: { "cache-control": "no-store" },
  });
}
