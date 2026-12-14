import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { getEvaluation, getTake } from "@/lib/repo";
import { API_ERROR_CODES, internalError, jsonError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { evaluationPayload } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/takes/{takeId}/evaluation
 *
 * The stored verdict: result, metric, threshold, the value at the horizon, the
 * field path and endpoint that settled it, and the full `methodology_json`.
 *
 * A Take whose horizon has not been reached has no evaluation row. That is
 * answered with 200, `evaluation: null` and `provenance.evaluation` marked
 * `unavailable` with the reason — an explicit absence, not a silent zero. An
 * unknown Take is the only 404 here.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ takeId: string }> },
) {
  const limited = v1ReadGuard(req.headers);
  if (limited) return limited;

  const { takeId } = await ctx.params;

  try {
    const take = await getTake(takeId);
    if (!take) {
      return jsonError(404, {
        code: API_ERROR_CODES.unknownTake,
        error: "unknown take",
        detail: `no Take with id ${takeId}`,
        source: "take",
      });
    }

    const evaluation = await getEvaluation(take.id);
    return NextResponse.json(evaluationPayload({ takeId: take.id, evaluation }), {
      headers: { "cache-control": "no-store" },
    });
  } catch (err) {
    return internalError("evaluation", err);
  }
}
