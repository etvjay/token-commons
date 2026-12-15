"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const MAX_CHARS = 2000;

/**
 * Post an objection to a Take.
 *
 * A challenge is the product's way to disagree with the argument: one level, on
 * the record, beside the Take it answers. It is deliberately separate from the
 * author's one response, because the two are different acts with different
 * authors. Nothing here forks, endorses or trades.
 */
export function ChallengeComposer({ takeId, forkHref }: { takeId: string; forkHref: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    const trimmed = body.trim();
    if (trimmed.length < 2) {
      setError("Write at least 2 characters.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/takes/${takeId}/challenges`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ body: trimmed }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? `could not post the challenge (${res.status})`);
        return;
      }
      setBody("");
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <div className="cjtk-challenge-actions">
        <button
          type="button"
          className="cjtk-ghost"
          onClick={() => setOpen(true)}
          id="challenge-composer"
        >
          Challenge this Take
        </button>
        <a className="cjtk-ghost-2" href={forkHref}>
          Fork it instead
        </a>
      </div>
    );
  }

  return (
    <div className="cjtk-challenge-form" id="challenge-composer">
      <label className="cjtk-challenge-label" htmlFor="challenge-body">
        Your objection (one level, kept beside this Take)
      </label>
      <textarea
        id="challenge-body"
        value={body}
        onChange={(e) => setBody(e.target.value.slice(0, MAX_CHARS))}
        rows={4}
        placeholder="Name the specific problem with the reasoning, and bring evidence if you have it."
      />
      <div className="cjtk-challenge-foot">
        <span>
          {body.trim().length}/{MAX_CHARS}
        </span>
        <div className="cjtk-challenge-foot-a">
          <button type="button" className="cjtk-ghost-2" onClick={() => setOpen(false)} disabled={busy}>
            Cancel
          </button>
          <button
            type="button"
            className="cjtk-primary"
            onClick={() => void submit()}
            disabled={busy || body.trim().length < 2}
          >
            {busy ? "Posting" : "Post challenge"}
          </button>
        </div>
      </div>
      {error ? <p className="cjtk-err">{error}</p> : null}
    </div>
  );
}
