import { NextRequest, NextResponse } from "next/server";
import { currentAccountId } from "@/lib/session";
import { endorse, getTake, hasEndorsed } from "@/lib/repo";

export const dynamic = "force-dynamic";

/**
 * Endorse a Take.
 *
 * Endorsement is a signal that a Take is worth reading, and nothing more. It is
 * free, idempotent per account, and deliberately carries no weight in outcome
 * evaluation: a Take is scored against its own declared forecast, never against
 * how many people agreed with it.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;

  const take = await getTake(takeId);
  if (!take) return NextResponse.json({ error: "unknown take" }, { status: 404 });

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const created = await endorse(takeId, accountId);
  const raw = req.headers.get("content-type") ?? "";

  if (raw.includes("application/json")) {
    return NextResponse.json({ ok: true, alreadyEndorsed: !created, takeId });
  }
  return NextResponse.redirect(new URL(`/take/${takeId}`, req.url), { status: 303 });
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;
  const accountId = await currentAccountId();
  return NextResponse.json({
    endorsed: accountId ? await hasEndorsed(takeId, accountId) : false,
  });
}
