"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { DISCLOSED_ITEMS, HANDLE_MAX, HANDLE_MIN, PRIVATE_ITEMS, validateHandle } from "@/lib/identity";
import { ConnectPanel } from "./connect-control";

/**
 * The first run, on one screen.
 *
 * A new account lands here once, after the signature that created it. Three
 * things in order, all optional: a handle, what a signature has already put on
 * the record, and the way on (a first Take, or the feed).
 *
 * It never blocks. Nothing here is required to publish, the skip is a real link
 * to the feed, and the page states that the address is on the record whether or
 * not a handle is chosen. Without a session it shows the sign-in instead, so a
 * shared link to this page does not dead-end.
 *
 * Focus is moved deliberately: saving a handle moves focus to the heading of the
 * disclosure that follows, and the save is announced in a live region, so a screen
 * reader hears the step complete rather than losing its place.
 */
export function OnboardingView({
  signedIn,
  initialHandle,
  address,
}: {
  signedIn: boolean;
  initialHandle: string | null;
  address: string | null;
}) {
  const router = useRouter();
  const disclosureHeading = useRef<HTMLHeadingElement | null>(null);
  const [handle, setHandle] = useState(initialHandle ?? "");
  const [savedHandle, setSavedHandle] = useState(initialHandle);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const check = validateHandle(handle);

  useEffect(() => {
    if (status && disclosureHeading.current) {
      disclosureHeading.current.focus({ preventScroll: false });
    }
  }, [status]);

  async function save() {
    setError(null);
    const checkNow = validateHandle(handle);
    if (!checkNow.ok) {
      setError(checkNow.message);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/account/handle", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ handle: checkNow.value }),
      });
      const json = (await res.json()) as { ok?: boolean; handle?: string; error?: string };
      if (res.status === 401) {
        setError("Your session expired before the handle was saved. Sign in again from the wallet page.");
        return;
      }
      if (!res.ok || !json.ok) {
        setError(json.error ?? `the handle was not saved (${res.status})`);
        return;
      }
      setSavedHandle(json.handle ?? checkNow.value);
      setStatus(`Handle saved as ${json.handle ?? checkNow.value}.`);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!signedIn) {
    return (
      <div className="cjo">
        <header className="cja-title">
          <p className="cj-eyebrow">First run</p>
          <h1>It starts with a signature.</h1>
          <p className="cj-lede">
            Onboarding is three optional steps: a handle, what that signature discloses, and the way to a
            first Take. None of it is possible without a wallet proving you control an address, so it
            begins there.
          </p>
        </header>
        <section className="cj-card cjw-connect">
          <ConnectPanel heading="Connect a Solana wallet" />
        </section>
        <p className="cjw-note">
          No wallet yet? Read <Link className="cjw-link" href="/tokens">the feed</Link> or the{" "}
          <Link className="cjw-link" href="/wallet">wallet page</Link> first. Neither needs a session.
        </p>
      </div>
    );
  }

  return (
    <div className="cjo">
      <header className="cja-title">
        <p className="cj-eyebrow">First run</p>
        <h1>You are in. Three steps, all of them optional.</h1>
        <p className="cj-lede">
          Signed in as <span className="cja-mono">{address ?? "an account with no stored address"}</span>.
          Choose how you are named, read exactly what that address has put on the record, then write
          something or go and read first.
        </p>
      </header>

      <section className="cj-card cjo-step" aria-labelledby="cjo-step-1">
        <p className="cj-eyebrow">Step one</p>
        <h2 id="cjo-step-1" className="cjw-h2">
          Choose a display handle
        </h2>
        <p className="cjw-note">
          Optional. It replaces the abbreviated address wherever an author is named. Two accounts may choose
          the same handle, so the address stays the identifier, and your handle is public from the moment it
          is saved.
        </p>

        <form
          className="cjo-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label className="cja-sr" htmlFor="cjo-handle">
            Display handle, {HANDLE_MIN} to {HANDLE_MAX} characters
          </label>
          <input
            id="cjo-handle"
            className="cjo-input"
            value={handle}
            onChange={(e) => {
              setHandle(e.target.value.slice(0, HANDLE_MAX + 8));
              setStatus(null);
            }}
            maxLength={HANDLE_MAX + 8}
            autoComplete="off"
            spellCheck={false}
            // A first run arrives here straight from the signature that created
            // the account, so the cursor belongs in the one field on the page.
            autoFocus={!savedHandle}
            aria-describedby="cjo-handle-help"
            aria-invalid={handle.length > 0 && !check.ok}
            placeholder={savedHandle ?? "e.g. market-scribe"}
          />
          <button
            type="submit"
            className="cj-btn cj-btn-primary cja-btn-sm"
            disabled={busy || !check.ok || check.value === savedHandle}
          >
            {busy ? "Saving" : savedHandle ? "Save handle" : "Save and continue"}
          </button>
        </form>
        <p id="cjo-handle-help" className="cjw-note">
          {HANDLE_MIN} to {HANDLE_MAX} characters: letters, numbers, hyphens and underscores.
        </p>
        <div role="status" aria-live="polite">
          {status ? <p className="cjo-ok">{status}</p> : null}
          {error ? (
            <p id="cjo-handle-error" className="cjo-error">
              {error}
            </p>
          ) : null}
          {!error && handle.length > 0 && !check.ok ? (
            <p id="cjo-handle-error" className="cjw-note">
              {check.message}
            </p>
          ) : null}
        </div>
      </section>

      <section className="cj-card cjo-step" aria-labelledby="cjo-step-2">
        <p className="cj-eyebrow">Step two</p>
        <h2 id="cjo-step-2" className="cjw-h2" ref={disclosureHeading} tabIndex={-1}>
          What this address has already put on the record
        </h2>
        <p className="cjw-note">
          Signing in published nothing. Publishing a Take is what puts your address and its words on the
          public record, and this is the whole list of what that means.
        </p>
        <div className="cjw-cols cjo-cols">
          <div>
            <p className="cjw-col-head">Public</p>
            <ul className="cjo-list">
              {DISCLOSED_ITEMS.map((item) => (
                <li key={item.key}>
                  <b>{item.label}</b>
                  <span>{item.detail}</span>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="cjw-col-head">Never disclosed</p>
            <ul className="cjo-list">
              {PRIVATE_ITEMS.map((item) => (
                <li key={item.key}>
                  <b>{item.label}</b>
                  <span>{item.detail}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <p className="cjw-note">
          <Link className="cjw-link" href="/wallet">
            The wallet page
          </Link>{" "}
          holds the same list beside your address, your session and the way to end it.
        </p>
      </section>

      <section className="cj-card cjo-step cjo-next" aria-labelledby="cjo-step-3">
        <p className="cj-eyebrow">Step three</p>
        <h2 id="cjo-step-3" className="cjw-h2">
          Write something, or read first
        </h2>
        <p className="cjw-note">
          A Take states a stance, a horizon and what would prove it wrong, and it is permanent. Reading a
          few first is a perfectly good way in.
        </p>
        <div className="cjo-actions">
          <Link className="cj-btn cj-btn-primary cja-btn-sm" href="/new">
            Write your first Take
          </Link>
          <Link className="cj-btn cj-btn-ghost cja-btn-sm" href="/tokens">
            Go to the feed
          </Link>
          <Link className="cjo-skip" href="/tokens">
            Skip for now
          </Link>
        </div>
        <p className="cjw-note">
          Skipping changes nothing: your address is on the record, your handle can be set later, and every
          Take you write starts from a form that asks for the same three things.
        </p>
      </section>
    </div>
  );
}
