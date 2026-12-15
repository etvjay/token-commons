"use client";

import { useEffect } from "react";
import { fetchSession } from "@/lib/wallet-client";
import { sessionEndedHref } from "@/lib/wallet-connect";

/**
 * Watches for a session that ends underneath a server-rendered page.
 *
 * The wallet page's account block is read on the server, so a cookie cleared in
 * another tab (or one that simply expired) leaves that block describing a session
 * nobody holds. The connect control notices this on its own, but it is unmounted
 * the moment the page renders signed in, which is exactly when the watcher is
 * needed.
 *
 * When the session is gone the document is reloaded with a flag, so the page that
 * comes back is a fresh server read that says why it was reloaded. Nothing is
 * patched in place: a client-side refresh can keep the previous render, and a
 * stale "session active" is the claim this page must never make.
 */
export function SessionWatch() {
  useEffect(() => {
    let checking = false;

    async function check() {
      if (document.visibilityState !== "visible" || checking) return;
      checking = true;
      try {
        const session = await fetchSession();
        if (!session.signedIn) {
          window.location.assign(sessionEndedHref(`${window.location.pathname}${window.location.search}`));
        }
      } catch {
        // A failed check cannot prove the session ended, so nothing is changed.
      } finally {
        checking = false;
      }
    }

    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);

  return null;
}
