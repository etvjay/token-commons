import { NextResponse } from "next/server";
import { currentAccountId } from "@/lib/session";
import { listNotificationsFor, unreadNotificationCount } from "@/lib/notifications";

export const dynamic = "force-dynamic";

/**
 * GET /api/notifications
 *
 * The signed-in account's recent notifications and its unread count. There is no
 * cross-account read: an unsigned request is a 401, never a shared list.
 */
export async function GET() {
  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const [notifications, unreadCount] = await Promise.all([
    listNotificationsFor(accountId),
    unreadNotificationCount(accountId),
  ]);

  return NextResponse.json({ unreadCount, notifications });
}
