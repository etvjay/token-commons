"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { fetchSession, signInWithWallet, type SessionInfo } from "@/lib/wallet-client";

/**
 * The Take page's own actions: endorse, challenge, and the way to the next step.
 *
 * Endorsement is free, records support for reading the Take, and never triggers a
 * payment or a trade (D-015). A challenge is a one-level objection, not a vote:
 * posting one does not lower the Take's standing and does not touch its
 * evaluation.
 *
 * Signing in asks the wallet to sign a plain-text login message. Nothing here
 * signs a transaction, and this surface cannot act for a reader who has no
 * wallet: when none is present the control prints the exact refusal it got
 * rather than claiming success.
 */
export function TakeParticipation({
  takeId,
  endorsementCount,
  initialEndorsed,
  signedInInitially,
  forkHref,
  tokenHref,
  tokenLabel,
}: {
  takeId: string;
  endorsementCount: number;
  initialEndorsed: boolean;
  signedInInitially: boolean;
  forkHref: string;
  tokenHref: string;
  tokenLabel: string;
}) {
  const router = useRouter();
  const [session, setSession] = useState<SessionInfo>({ signedIn: signedInInitially });
  const [endorsed, setEndorsed] = useState(initialEndorsed);
  const [count, setCount] = useState(endorsementCount);
  const [busy, setBusy] = useState<null | "signin" | "endorse" | "challenge">(null);
  const [error, setError] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const [posted, setPosted] = useState(false);

  useEffect(() => {
    fetchSession().then(setSession).catch(() => setSession({ signedIn: false }));
  }, []);

  const signIn = useCallback(async () => {
    setError(null);
    setBusy("signin");
    try {
      const s = await signInWithWallet();
      setSession(s);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [router]);

  async function endorseNow() {
    setError(null);
    setBusy("endorse");
    try {
      const res = await fetch(`/api/takes/${takeId}/endorse`, {
        method: "POST",
        headers: { "content-type": "application/json" },
      });
      if (res.status === 401) {
        setSession({ signedIn: false });
        setError("Your session expired. Sign in again to endorse.");
        return;
      }
      const json = (await res.json()) as { ok?: boolean; alreadyEndorsed?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? `endorse failed (${res.status})`);
        return;
      }
      if (!json.alreadyEndorsed && !endorsed) setCount((c) => c + 1);
      setEndorsed(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function postChallenge() {
    setError(null);
    const trimmed = comment.trim();
    if (trimmed.length < 2) {
      setError("Write at least a couple of characters.");
      return;
    }
    setBusy("challenge");
    try {
      const res = await fetch(`/api/takes/${takeId}/challenges`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: trimmed }),
      });
      if (res.status === 401) {
        setSession({ signedIn: false });
        setError("Your session expired. Sign in again to post a challenge.");
        return;
      }
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? `could not post (${res.status})`);
        return;
      }
      setComment("");
      setPosted(true);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="cjtk-actions">
      <div className="cjtk-actions-row">
        {session.signedIn ? (
          <button
            type="button"
            className={endorsed ? "cj-btn cja-btn-sm cjtk-on" : "cj-btn cj-btn-primary cja-btn-sm"}
            onClick={endorseNow}
            disabled={endorsed || busy === "endorse"}
          >
            {endorsed ? `Endorsed (${count})` : busy === "endorse" ? "Endorsing" : `Endorse (${count})`}
          </button>
        ) : (
          <button
            type="button"
            className="cj-btn cj-btn-primary cja-btn-sm"
            onClick={signIn}
            disabled={busy === "signin"}
          >
            {busy === "signin" ? "Waiting for wallet" : "Sign in to endorse"}
          </button>
        )}

        <a className="cj-btn cj-btn-ghost cja-btn-sm" href="#challenge">
          Challenge
        </a>
        <a className="cj-btn cj-btn-ghost cja-btn-sm" href={forkHref}>
          Fork into a new Take
        </a>
        <a className="cj-btn cj-btn-ghost cja-btn-sm" href="#record">
          Notional pool
        </a>
        <a className="cj-btn cj-btn-ghost cja-btn-sm" href={tokenHref}>
          Open {tokenLabel}
        </a>
      </div>

      <p className="cjtk-actions-note">
        Endorsing is support for reading this argument. It is not evidence that the Take is right, it
        costs nothing, and it changes no outcome. Endorsing and depositing are separate actions.
      </p>

      <div className="cjtk-challenge" id="challenge">
        <p className="cjtk-challenge-k">Challenge this reasoning</p>
        {session.signedIn ? (
          <>
            <label className="cja-sr" htmlFor="cjtk-challenge-body">
              Your objection to this Take
            </label>
            <textarea
              id="cjtk-challenge-body"
              className="cjtk-input"
              rows={3}
              value={comment}
              maxLength={4000}
              onChange={(e) => setComment(e.target.value.slice(0, 4000))}
              placeholder="Name the specific objection, counterclaim or contradictory evidence. A challenge is one level deep; to argue a different thesis, fork the Take instead."
            />
            <div className="cjtk-challenge-foot">
              <span className="cjtk-mono-note">
                {posted ? "Posted. It appears in the record below." : `${comment.trim().length}/4000`}
              </span>
              <button
                type="button"
                className="cj-btn cj-btn-primary cja-btn-sm"
                onClick={postChallenge}
                disabled={busy === "challenge" || comment.trim().length < 2}
              >
                {busy === "challenge" ? "Posting" : "Post challenge"}
              </button>
            </div>
          </>
        ) : (
          <p className="cjtk-challenge-gate">
            Writing a challenge needs a wallet signature, because an objection is attributed to an
            account. Signing proves you control the address and approves no transaction.{" "}
            {busy === "signin" ? null : (
              <button type="button" className="cjtk-inline-link" onClick={signIn}>
                Sign in with a Solana wallet
              </button>
            )}
          </p>
        )}
        {error ? <p className="cjtk-error">{error}</p> : null}
      </div>
    </div>
  );
}
