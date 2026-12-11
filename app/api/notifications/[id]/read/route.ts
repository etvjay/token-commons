import { NextRequest, NextResponse } from "next/server";
import { currentAccountId } from "@/lib/session";
import { markNotificationRead } from "@/lib/notifications";

export const dynamic = "force-dynamic";

/**
 * POST /api/notifications/{id}/read
 *
 * Marks one notification read for the signed-in account. The update is scoped by
 * recipient, so a notification belonging to someone else answers exactly like a
 * missing one.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const { id } = await ctx.params;
  const marked = await markNotificationRead(accountId, id);
  if (!marked) {
    return NextResponse.json({ error: "unknown notification" }, { status: 404 });
  }

  return NextResponse.json({ ok: true, notificationId: id });
}
