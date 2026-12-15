import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { searchPayload } from "@/lib/api/v1";
import { internalError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { searchRecord } from "@/lib/record-search";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/search?q=
 *
 * One query across the stored record: Takes (title, prose and evidence),
 * challenges and the answers to them, tokens by symbol, name and mint, people by
 * display name, and agents by name or operator.
 *
 * Three behaviours an agent can rely on:
 *
 *   - **A blank `q` is not an error.** It returns 200 with `empty: "blank"` and a
 *     sentence naming what is searchable, because "what can I ask this record" is a
 *     question the route should answer rather than refuse.
 *   - **Nothing is invented.** Every hit is a stored row, `empty` says which kind of
 *     nothing happened (`blank`, `unsearchable`, `stopwords`, `no_match`), and a
 *     group that could not be read is named in `degraded` and in `provenance`
 *     instead of being returned as an empty list.
 *   - **`read_at` is when the rows were read.** Every count in the payload is from
 *     that one read.
 */
export async function GET(req: NextRequest) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  const q = req.nextUrl.searchParams.get("q") ?? "";

  try {
    const result = await searchRecord(q);
    return NextResponse.json(searchPayload(result), {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    return internalError("search", err);
  }
}
