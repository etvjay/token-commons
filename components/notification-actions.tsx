"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { NOTIFICATIONS_CHANGED } from "./notification-bell";

/**
 * Mark one notification read.
 *
 * Optimistic is deliberately avoided: the button reports the server's answer,
 * so a row never shows as read when the write did not land.
 */
export function MarkReadButton({ notificationId }: { notificationId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function markRead() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/notifications/${notificationId}/read`, { method: "POST" });
      if (!res.ok) throw new Error(`mark read failed (${res.status})`);
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={markRead}
        disabled={busy}
        className="rounded-md border border-ink-700 px-2 py-0.5 text-[11px] text-ink-300 transition hover:border-ink-600 hover:text-ink-100 disabled:opacity-50"
      >
        {busy ? "Marking…" : "Mark read"}
      </button>
      {error ? <span className="text-[10.5px] text-rose-400">{error}</span> : null}
    </span>
  );
}
