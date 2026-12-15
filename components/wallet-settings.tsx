"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { signInWithWallet } from "@/lib/wallet-client";

/**
 * The signed-out prompt and the one setting that changes server state.
 *
 * The disclosure toggle stores an opt-in and nothing else.
 */

export function WalletSignIn() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const signIn = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      await signInWithWallet();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [router]);

  return (
    <div className="space-y-3">
      <button
        type="button"
        onClick={signIn}
        disabled={busy}
        className="rounded-md bg-violet-500 px-3.5 py-2 text-[13px] font-semibold text-white transition hover:bg-violet-400 disabled:opacity-50"
      >
        {busy ? "Waiting for your wallet…" : "Sign in with a Solana wallet"}
      </button>
      {error ? <p className="text-[12px] text-rose-400">{error}</p> : null}
    </div>
  );
}

export function DisclosureToggle({ initial }: { initial: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    const next = !value;
    setBusy(true);
    setError(null);
    // Optimistic, rolled back if the server refuses.
    setValue(next);
    try {
      const res = await fetch("/api/wallet/disclosure", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ publishActivity: next }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) throw new Error(json.error ?? "could not save the setting");
      router.refresh();
    } catch (err) {
      setValue(!next);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-[13px] font-medium text-ink-100">
            Allow a future public profile to show my activity
          </p>
          <p className="mt-1 max-w-xl text-[12px] leading-relaxed text-ink-400">
            Off by default. Nothing is published today, and this only records your choice so a
            public profile can never be switched on without it. Connecting a wallet never publishes
            a portfolio or trade history on its own.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={value}
          aria-label="Allow a future public profile to show my activity"
          onClick={toggle}
          disabled={busy}
          className={`relative mt-0.5 h-5 w-9 shrink-0 rounded-full border transition ${
            value ? "border-jade-500/50 bg-jade-500/40" : "border-ink-600 bg-ink-800"
          } disabled:opacity-50`}
        >
          <span
            className={`absolute top-0.5 h-3.5 w-3.5 rounded-full transition-all ${
              value ? "left-4.5 bg-jade-300" : "left-0.5 bg-ink-400"
            }`}
          />
        </button>
      </div>
      <p className="text-[11.5px] text-ink-500">
        Stored setting: <span className="text-ink-300">{value ? "on" : "off"}</span>
      </p>
      {error ? <p className="text-[12px] text-rose-400">{error}</p> : null}
    </div>
  );
}
