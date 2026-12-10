"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { fetchSession, signInWithWallet, type SessionInfo } from "@/lib/wallet-client";

/**
 * Header sign-in state.
 *
 * A brand-new wallet is registered on first sign-in by `POST /api/auth/verify`,
 * so "sign in" and "register" are the same action here — there is no password,
 * no email, and no separate account record to create.
 */
export function AuthButton() {
  const router = useRouter();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchSession()
      .then(setSession)
      .catch(() => setSession({ signedIn: false }));
  }, []);

  const signIn = useCallback(async () => {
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

  async function signOut() {
    setBusy(true);
    setError(null);
    try {
      await fetch("/api/auth/session", { method: "DELETE" });
      setSession({ signedIn: false });
      router.refresh();
    } catch {
      setError("could not sign out");
    } finally {
      setBusy(false);
    }
  }

  // Reserve the space while the session read is in flight so the header does
  // not jump between first paint and hydration.
  if (session === null) {
    return <div className="h-7 w-[110px]" aria-hidden />;
  }

  if (session.signedIn) {
    const addr = session.walletAddress ?? "";
    const label = session.displayName || `${addr.slice(0, 4)}…${addr.slice(-4)}`;
    return (
      <div className="flex items-center gap-2">
        <span className="tnum rounded-md border border-jade-500/30 bg-jade-500/10 px-2 py-1 text-[11px] font-medium text-jade-400">
          {label}
        </span>
        <button
          type="button"
          onClick={signOut}
          disabled={busy}
          className="rounded-md px-2 py-1 text-[11px] text-ink-400 transition hover:text-ink-200 disabled:opacity-50"
        >
          Sign out
        </button>
        {error ? <span className="text-[10.5px] text-rose-400">{error}</span> : null}
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={signIn}
        disabled={busy}
        className="rounded-md border border-violet-500/40 bg-violet-500/10 px-2.5 py-1 text-[11.5px] font-medium text-violet-300 transition hover:bg-violet-500/20 disabled:opacity-50"
        title={error ?? "Sign in proves you control a Solana address. It does not move funds."}
      >
        {busy ? "Connecting…" : "Sign in"}
      </button>
      {error ? (
        <span className="max-w-[220px] text-[10.5px] leading-tight text-rose-400">{error}</span>
      ) : null}
    </div>
  );
}
