import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { listLinkedEventsForTake } from "@/lib/event-links";
import { getEvaluation, getTake, listEvidence } from "@/lib/repo";
import { API_ERROR_CODES, internalError, jsonError } from "@/lib/api/errors";
import { v1ReadGuard } from "@/lib/api/read-limit";
import { liveHideFor } from "@/lib/moderation";
import { takeDetailPayload } from "@/lib/api/v1";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/takes/{takeId}
 *
 * One Take in full: the prose, the compiled predicate it settles against, the
 * evidence rows it cites (each with its own provider stamp), the sourced events
 * it links, and its evaluation when one exists. The compiled predicate is
 * resolved by `resolveTakePredicateRead`, so a Take written before the compiler
 * landed is compiled on read rather than reported as having none.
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

    // A hidden Take is still a row with an author and a reason. The public read
    // surface says so instead of vanishing it: 410 with the reason, no content.
    const hide = await liveHideFor("take", take.id);
    if (hide) {
      return jsonError(410, {
        code: API_ERROR_CODES.hidden,
        error: "this Take was hidden by a moderator",
        detail: `hidden at ${hide.hiddenAt}: ${hide.reason}`,
        source: "take",
      });
    }

    const [evidence, linkedEvents, evaluation] = await Promise.all([
      listEvidence(take.id),
      listLinkedEventsForTake(take.id),
      getEvaluation(take.id),
    ]);

    return NextResponse.json(
      takeDetailPayload({
        take,
        evidence,
        linkedEvents,
        evaluation,
        nowIso: new Date().toISOString(),
      }),
      { headers: { "cache-control": "no-store" } },
    );
  } catch (err) {
    return internalError("take", err);
  }
}
