"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { endSession } from "@/lib/wallet-client";

/**
 * Ending the session from the wallet page.
 *
 * It clears this app's cookie and nothing else: the wallet stays connected in the
 * browser, because that connection belongs to the browser and not to us. The
 * control says which session it ends and what it does not do, and it reports the
 * result it actually got rather than assuming one.
 */
export function SessionControl({ address }: { address: string | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);

  async function end() {
    setBusy(true);
    setError(null);
    try {
      await endSession();
      setEnded(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cjw-session-actions">
      <button type="button" className="cj-btn cj-btn-ghost cja-btn-sm" onClick={end} disabled={busy || ended}>
        {ended ? "Session ended" : busy ? "Ending the session" : "End this session"}
      </button>
      <div role="status" aria-live="polite">
        {ended ? (
          <p className="cjw-note">
            The cookie is cleared. The wallet is still connected in this browser{address ? ` as ${address}` : ""}
            ; that connection is the browser&apos;s, not this session.
          </p>
        ) : null}
        {error ? <p className="cjw-note cjw-note-bad">The session was not ended: {error}</p> : null}
      </div>
    </div>
  );
}
