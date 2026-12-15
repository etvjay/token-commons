"use client";

import { useState } from "react";
import { HANDLE_MAX, HANDLE_MIN, validateHandle } from "@/lib/identity";

/**
 * The one control this page owns.
 *
 * A handle is stored on the account (`accounts.display_name`) and saved through
 * the same route the first run uses, so the rules are identical in both places
 * and there is no second validator to drift. Everything else about identity is
 * on `/wallet`, and this page links there rather than restating it.
 */
export function ProfileHandleEditor({ initial }: { initial: string | null }) {
  const [handle, setHandle] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const check = validateHandle(handle);
  const unchanged = (initial ?? "") === handle.trim();

  async function save() {
    setError(null);
    setSaved(null);
    const now = validateHandle(handle);
    if (!now.ok) {
      setError(now.message);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/account/handle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: now.value }),
      });
      const json = (await res.json()) as { ok?: boolean; handle?: string; error?: string };
      if (res.status === 401) {
        setError("Your session ended before this saved. Sign in again from the wallet page.");
        return;
      }
      if (!res.ok || !json.ok) {
        setError(json.error ?? `the handle was not saved (${res.status})`);
        return;
      }
      const next = json.handle ?? now.value;
      setSaved(next);
      // A handle is the profile's address, so saving one navigates to the new
      // one. A client refresh would leave the reader on a URL that no longer
      // resolves, which is exactly the failure a rename invites.
      window.location.assign(`/u/${encodeURIComponent(next)}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cjp-editor">
      <label className="cjp-field" htmlFor="cjp-handle">
        <span className="cjp-field-k">Your handle</span>
        <input
          id="cjp-handle"
          className="cjp-input cja-mono"
          value={handle}
          maxLength={HANDLE_MAX}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setHandle(e.target.value)}
          aria-describedby="cjp-handle-note"
        />
      </label>
      <button
        type="button"
        className="cjp-action"
        onClick={save}
        disabled={busy || unchanged || !check.ok}
      >
        {busy ? "Saving" : "Save handle"}
      </button>
      <p id="cjp-handle-note" className="cjp-note cja-mono">
        {HANDLE_MIN} to {HANDLE_MAX} characters, starting and ending with a letter or a number. Handles are
        not unique, so the address stays the identifier. Changing yours changes the URL of this page.
      </p>
      {!check.ok && handle.trim().length > 0 ? <p className="cjp-error">{check.message}</p> : null}
      {saved ? <p className="cjp-saved" role="status">Handle saved as {saved}.</p> : null}
      {error ? <p className="cjp-error">{error}</p> : null}
    </div>
  );
}
