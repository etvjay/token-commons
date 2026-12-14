import { NextRequest, NextResponse } from "next/server";
import { currentAccountId } from "@/lib/session";
import { getTake } from "@/lib/repo";
import { ledgerForTake } from "@/lib/pool-ledger";
import { requestDeposit } from "@/lib/pool-deposit";
import { takePoolView } from "@/lib/pool-view";

export const dynamic = "force-dynamic";

/**
 * The notional pool on one Take (#64, economics-v2 §5).
 *
 * `GET` is the same view the Take page renders, so a reader and the page can never
 * disagree about a total. `POST` records a deposit through `lib/pool-ledger.ts` and
 * answers 409 with the instant deposits closed once the cutoff has passed — the refusal
 * exists in the API, not only in a hidden button.
 *
 * A deposit is its own deliberate action: nothing here is reachable from endorsing or
 * challenging a Take, and this route writes no endorsement. There is no branch that can
 * hold a key or move a unit, because there is nothing to move.
 */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;
  const take = await getTake(takeId);
  if (!take) return NextResponse.json({ error: "unknown take" }, { status: 404 });

  const viewerAccountId = await currentAccountId();
  const ledger = await ledgerForTake(takeId);
  const view = takePoolView({ ledger, take, viewerAccountId, nowMs: Date.now() });
  return NextResponse.json({ ok: true, view });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;

  const take = await getTake(takeId);
  if (!take) return NextResponse.json({ error: "unknown take" }, { status: 404 });

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, code: "invalid_request", error: "expected a JSON body" },
      { status: 400 },
    );
  }

  const result = await requestDeposit({ takeId, accountId, body });
  return NextResponse.json(result.body, { status: result.status });
}
