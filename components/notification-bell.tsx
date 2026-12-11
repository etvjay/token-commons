"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";

/** Fired after a notification is marked read, so the header count follows. */
export const NOTIFICATIONS_CHANGED = "tc:notifications-changed";

/**
 * Header notification indicator.
 *
 * A count, not a live stream: it reads the same `/api/notifications` the page
 * reads and refreshes on navigation. Signed-out visitors see nothing, because
 * there is nothing that belongs to them.
 */
export function NotificationBell() {
  const pathname = usePathname();
  const [state, setState] = useState<{ signedIn: boolean; unread: number } | null>(null);

  useEffect(() => {
    let cancelled = false;

    function load() {
      fetch("/api/notifications")
        .then(async (res) => {
          if (cancelled) return;
          if (!res.ok) {
            setState({ signedIn: false, unread: 0 });
            return;
          }
          const data = (await res.json()) as { unreadCount?: unknown };
          const unread = typeof data.unreadCount === "number" ? data.unreadCount : 0;
          setState({ signedIn: true, unread });
        })
        .catch(() => {
          if (!cancelled) setState({ signedIn: false, unread: 0 });
        });
    }

    load();
    window.addEventListener(NOTIFICATIONS_CHANGED, load);
    return () => {
      cancelled = true;
      window.removeEventListener(NOTIFICATIONS_CHANGED, load);
    };
  }, [pathname]);

  if (!state?.signedIn) return null;

  const { unread } = state;
  return (
    <Link
      href="/notifications"
      aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
      title={unread > 0 ? `${unread} unread notification${unread === 1 ? "" : "s"}` : "Notifications"}
      className="relative rounded-md px-2 py-1.5 text-ink-300 transition hover:bg-ink-800 hover:text-ink-50"
    >
      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M18 9a6 6 0 1 0-12 0c0 4-1.5 5.5-1.5 5.5h15S18 13 18 9Z" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M10.3 18.5a2 2 0 0 0 3.4 0" strokeLinecap="round" />
      </svg>
      {unread > 0 ? (
        <span className="tnum absolute -right-0.5 -top-0.5 min-w-[15px] rounded-full bg-violet-500 px-1 text-center text-[9.5px] font-semibold leading-[15px] text-white">
          {unread > 99 ? "99+" : unread}
        </span>
      ) : null}
    </Link>
  );
}
