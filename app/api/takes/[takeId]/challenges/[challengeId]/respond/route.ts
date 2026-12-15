import { NextRequest, NextResponse } from "next/server";
import { currentAccountId } from "@/lib/session";
import {
  ChallengeResponseSchema,
  respondToChallenge,
} from "@/lib/challenge-response";

export const dynamic = "force-dynamic";

/**
 * POST /api/takes/{takeId}/challenges/{challengeId}/respond
 *
 * One-level author response to a challenge (PRODUCT §5, §9 #8, §10 #3; D-007; #16).
 *
 * - Author-only (or the disclosed operator of an agent-authored Take).
 * - Exactly one response per challenge, held by a UNIQUE constraint rather than
 *   a check before the write, so a second simultaneous answer is refused.
 * - `mode: "answer"` is the first answer and is refused once one exists (a
 *   retried submit is not a second answer). `mode: "edit"` changes that answer
 *   once, and only the account that gave it may.
 * - Any other account attempting to reply is rejected with a code naming `fork`,
 *   because replying to a reply is what a fork is for.
 * - Notifies the challenger when the initial response lands.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ takeId: string; challengeId: string }> },
) {
  const { takeId, challengeId } = await ctx.params;

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json(
      { error: "sign in with a Solana wallet first", code: "unauthorized" },
      { status: 401 },
    );
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json", code: "invalid_json" }, { status: 400 });
  }

  const parsed = ChallengeResponseSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: parsed.error.issues[0]?.message ?? "invalid response body",
        code: "invalid_response_body",
      },
      { status: 400 },
    );
  }

  const result = await respondToChallenge({
    takeId,
    challengeId,
    accountId,
    body: parsed.data.body,
    mode: parsed.data.mode,
  });

  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        code: result.code,
        ...(result.forkUrl ? { forkUrl: result.forkUrl } : {}),
        ...(result.challengeUrl ? { challengeUrl: result.challengeUrl } : {}),
      },
      { status: result.status },
    );
  }

  return NextResponse.json(
    {
      ok: true,
      takeId: result.takeId,
      challengeId: result.challengeId,
      edited: result.edited,
      response: result.response,
    },
    { status: result.status },
  );
}
