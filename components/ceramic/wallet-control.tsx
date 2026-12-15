"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { abbreviateAddr } from "@/lib/format";
import { fetchSession, signInWithWallet, type SessionInfo } from "@/lib/wallet-client";

/**
 * The wallet control in the ceramic header.
 *
 * It is the app's own flow, unchanged: the button asks the browser's Solana
 * wallet to sign a plain-text login challenge, `POST /api/auth/verify` checks the
 * signature, and the session cookie is what the header then reads. Nothing here
 * moves funds, and no connected state is ever drawn before the server says there
 * is a session: the placeholder while the read is in flight is empty on purpose,
 * so a reader never sees an address that is not really connected.
 */
export function WalletControl() {
  const router = useRouter();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchSession()
      .then((s) => {
        if (live) setSession(s);
      })
      .catch(() => {
        if (live) setSession({ signedIn: false });
      });
    return () => {
      live = false;
    };
  }, []);

  const connect = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      setSession(await signInWithWallet());
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [router]);

  const disconnect = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/session", { method: "DELETE" });
      if (!res.ok) throw new Error(`could not disconnect (${res.status})`);
      setSession({ signedIn: false });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [router]);

  if (session === null) {
    return <span className="cja-wallet cja-wallet-idle" aria-hidden="true" />;
  }

  if (session.signedIn) {
    const address = session.walletAddress ?? "";
    return (
      <div className="cja-wallet">
        <span className="cja-wallet-addr cja-mono" title={address || undefined}>
          {address ? abbreviateAddr(address) : "connected"}
        </span>
        <button
          type="button"
          className="cja-wallet-link"
          onClick={disconnect}
          disabled={busy}
          aria-label={address ? `Disconnect ${abbreviateAddr(address)}` : "Disconnect wallet"}
        >
          {busy ? "Disconnecting" : "Disconnect"}
        </button>
        {error ? (
          <span className="cja-wallet-error" role="status">
            {error}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div className="cja-wallet">
      <button
        type="button"
        className="cj-btn cj-btn-primary cja-btn-sm"
        onClick={connect}
        disabled={busy}
        title="Connecting asks your wallet to sign a login message. It proves you control the address and moves no funds."
      >
        {busy ? "Connecting" : "Connect wallet"}
      </button>
      {error ? (
        <span className="cja-wallet-error" role="status">
          {error}
        </span>
      ) : null}
    </div>
  );
}
