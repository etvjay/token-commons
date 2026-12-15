"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { abbreviateAddr } from "@/lib/format";
import {
  APP_WALLET_NETWORK,
  MOBILE_SESSION_NOTE,
  clearSessionFlag,
  connectPlan,
  describeConnectFailure,
  installUrl,
  runWalletConnect,
  sessionEndedHref,
  stageLabel,
  type ConnectFailure,
  type ConnectOutcome,
  type ConnectPlan,
  type ConnectStage,
  type SessionInfo,
} from "@/lib/wallet-connect";
import { browserConnectPorts, endSession, fetchSession, hasInjectedWallet } from "@/lib/wallet-client";
import { SESSION_MAX_AGE_DAYS } from "@/lib/identity";

/**
 * The wallet control and the full sign-in panel.
 *
 * Both are drawn from one hook so the header and the pages cannot disagree about
 * what happened. Three rules are encoded here rather than in prose:
 *
 *   * the connected state is built from the session the server returned, and a
 *     page that has not read a session shows nothing connected;
 *   * a failure keeps the words the wallet or the server used, so "no signature"
 *     is never softened into "something went wrong";
 *   * every state is announced (`role="status"`, `aria-live="polite"`), every
 *     control is a real button or link, and when a sign-in completes focus moves
 *     to the confirmed address so a keyboard reader lands on the result.
 */

type Phase = "reading" | "idle" | "working" | "connected" | "failed" | "ended";

interface WalletSignInState {
  phase: Phase;
  stage: ConnectStage;
  failure: ConnectFailure | null;
  session: SessionInfo | null;
  /** null while the page is still looking for an injected provider. */
  providerPresent: boolean | null;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  dismiss: () => void;
  busy: boolean;
}

/**
 * What this browser should offer when it has no provider.
 *
 * The device is read after mount, never during the server render: a page that
 * guessed "mobile" from a header would be wrong exactly where it mattered. Until
 * both the user agent and the target URL are known, the control keeps showing
 * its reading placeholder rather than a link it might have to take back.
 */
function useConnectPlan(providerPresent: boolean | null): ConnectPlan | null {
  const [target, setTarget] = useState<string | null>(null);
  const [userAgent, setUserAgent] = useState<string | null>(null);
  const [touchPoints, setTouchPoints] = useState<number | null>(null);

  useEffect(() => {
    setTarget(window.location.href);
    setUserAgent(navigator.userAgent);
    setTouchPoints(typeof navigator.maxTouchPoints === "number" ? navigator.maxTouchPoints : null);
  }, []);

  if (providerPresent !== false || !target) return null;
  return connectPlan({ hasProvider: false, userAgent, dappUrl: target, touchPoints });
}

/** The two wallet-browser links, as a row a phone can tap. */
function WalletBrowserLinks({ plan }: { plan: Extract<ConnectPlan, { kind: "wallet_browser" }> }) {
  return (
    <span className="cja-wallet-browse">
      <span className="cja-wallet-lead">Open in</span>
      {plan.links.map((link) => (
        <a
          key={link.id}
          className="cja-wallet-link"
          href={link.href}
          target="_blank"
          rel="noreferrer noopener"
          title={`Open Token Commons inside ${link.label}, where the wallet can sign you in`}
        >
          {link.label}
        </a>
      ))}
    </span>
  );
}

/** Does this browser expose a wallet? Re-checked once, for late injection. */
function useProviderPresence(): boolean | null {
  const [present, setPresent] = useState<boolean | null>(null);

  useEffect(() => {
    if (hasInjectedWallet()) {
      setPresent(true);
      return;
    }
    // Extensions inject at document_end, which can land after the first paint.
    const timer = setTimeout(() => setPresent(hasInjectedWallet()), 700);
    return () => clearTimeout(timer);
  }, []);

  return present;
}

function useWalletSignIn(options: {
  onSignedIn?: (outcome: Extract<ConnectOutcome, { ok: true }>) => void;
  refreshOnChange?: boolean;
}): WalletSignInState {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("reading");
  const [stage, setStage] = useState<ConnectStage>("idle");
  const [failure, setFailure] = useState<ConnectFailure | null>(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const providerPresent = useProviderPresence();

  useEffect(() => {
    let live = true;
    fetchSession()
      .then((s) => {
        if (!live) return;
        setSession(s);
        setPhase(s.signedIn ? "connected" : "idle");
      })
      .catch(() => {
        if (!live) return;
        setSession({ signedIn: false });
        setPhase("failed");
        setFailure({
          ok: false,
          problem: "server_error",
          stage: "idle",
          detail: "the session check did not answer",
        });
      });
    return () => {
      live = false;
    };
  }, []);

  // A cookie can expire or be cleared in another tab. When the page is looked at
  // again after being hidden, ask the server rather than trusting what was drawn.
  const signedIn = useRef(false);
  signedIn.current = session?.signedIn === true;

  useEffect(() => {
    function onVisible() {
      if (document.visibilityState !== "visible" || !signedIn.current) return;
      fetchSession()
        .then((fresh) => {
          if (fresh.signedIn) return;
          setSession(fresh);
          setFailure(null);
          setPhase("ended");
          // The page around this control was rendered from the session that has
          // just gone. A client refresh can leave that render in place, and a page
          // describing an account nobody is signed into is the exact claim this
          // build refuses to make, so the document is reloaded and the reloaded
          // page is told what happened.
          if (options.refreshOnChange) {
            const here = `${window.location.pathname}${window.location.search}`;
            window.location.assign(sessionEndedHref(here));
          }
        })
        .catch(() => {
          /* A failed re-check leaves the last confirmed state alone. */
        });
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [options.refreshOnChange, router]);

  const connect = useCallback(async () => {
    setFailure(null);
    setStage("connecting");
    setPhase("working");
    const outcome = await runWalletConnect(browserConnectPorts(setStage));
    if (outcome.ok) {
      setSession(outcome.session);
      setPhase("connected");
      setStage("idle");
      options.onSignedIn?.(outcome);
      if (options.refreshOnChange) {
        router.refresh();
        // A session exists again, so the flag that said it had ended is no
        // longer news. Leaving it in the URL would make the next reload claim a
        // session ended that did not.
        const here = `${window.location.pathname}${window.location.search}`;
        const clean = clearSessionFlag(here);
        if (clean !== here) router.replace(clean);
      }
      return;
    }
    setFailure(outcome);
    setPhase("failed");
    setStage(outcome.stage);
  }, [options, router]);

  const disconnect = useCallback(async () => {
    setFailure(null);
    setPhase("working");
    setStage("idle");
    try {
      await endSession();
      setSession({ signedIn: false });
      setPhase("ended");
      if (options.refreshOnChange) router.refresh();
    } catch (err) {
      setPhase("failed");
      setFailure({
        ok: false,
        problem: "server_error",
        stage: "idle",
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }, [options, router]);

  const dismiss = useCallback(() => {
    setFailure(null);
    setPhase(session?.signedIn ? "connected" : "idle");
  }, [session]);

  return {
    phase,
    stage,
    failure,
    session,
    providerPresent,
    connect,
    disconnect,
    dismiss,
    busy: phase === "working",
  };
}

/* ------------------------------------------------------------------ header */

/**
 * The header control.
 *
 * It is deliberately quiet: one control and one status line. The full sentences
 * live in `ConnectPanel`, which the wallet page and the composer's gate render.
 */
export function WalletControl() {
  const router = useRouter();
  const confirmed = useRef<HTMLSpanElement | null>(null);
  const [firstRun, setFirstRun] = useState(false);

  const state = useWalletSignIn({
    // The page behind the header is a server render, so it has to be asked again
    // after a session starts or ends. Without this a disconnect left the wallet
    // page describing an account the header had just ended.
    refreshOnChange: true,
    onSignedIn: (outcome) => {
      setFirstRun(outcome.firstRun);
      // A brand new account gets the first run: a handle, what is public, and
      // then either a first Take or the feed. It never blocks: every step of it
      // can be left with one click.
      if (outcome.firstRun) router.push("/onboarding");
    },
  });

  const { phase, stage, failure, session, providerPresent } = state;
  const plan = useConnectPlan(providerPresent);

  useEffect(() => {
    if (phase === "connected" && !firstRun) confirmed.current?.focus({ preventScroll: true });
  }, [phase, firstRun]);

  if (phase === "reading") {
    return <span className="cja-wallet cja-wallet-idle" aria-hidden="true" />;
  }

  if (phase === "connected" && session?.signedIn) {
    const address = session.walletAddress ?? "";
    return (
      <div className="cja-wallet">
        <span
          ref={confirmed}
          className="cja-wallet-addr cja-mono"
          tabIndex={-1}
          title={address || undefined}
        >
          {address ? abbreviateAddr(address) : "connected"}
        </span>
        <button
          type="button"
          className="cja-wallet-link"
          onClick={state.disconnect}
          disabled={state.busy}
          aria-label={address ? `Disconnect ${abbreviateAddr(address)}` : "Disconnect wallet"}
        >
          {state.busy ? "Ending" : "Disconnect"}
        </button>
      </div>
    );
  }

  const copy = failure ? describeConnectFailure(failure) : null;
  // Below 900px the note is not drawn (the bar has no room for a sentence), so
  // the control's own label carries the state and its accessible name carries the
  // whole sentence. A header that silently offered "Connect wallet" after a
  // refused signature would be the lie this page exists to avoid.
  const label = (() => {
    if (state.busy) return stageLabel(stage);
    if (copy) return copy.label;
    if (phase === "ended") return "Session ended";
    return "Connect wallet";
  })();

  return (
    <div className="cja-wallet">
      {copy ? (
        <span className="cja-wallet-note" role="status" aria-live="polite">
          {copy.label}: {failure?.detail}
        </span>
      ) : null}

      {plan?.kind === "wallet_browser" ? (
        <WalletBrowserLinks plan={plan} />
      ) : copy?.action === "install" || (providerPresent === false && !failure) ? (
        <a
          className="cja-wallet-link"
          href={installUrl()}
          target="_blank"
          rel="noreferrer noopener"
          title="Token Commons signs you in with a Solana wallet. Phantom is the one this build is tested against."
        >
          Get a wallet
        </a>
      ) : (
        <button
          type="button"
          className="cj-btn cj-btn-primary cja-btn-sm"
          onClick={state.connect}
          disabled={state.busy}
          aria-label={copy ? `${copy.label}: ${copy.headline} ${copy.body} Try again.` : undefined}
          title={
            copy
              ? copy.headline
              : "Signing in asks your wallet to sign a plain-text message. It proves you control the address and moves no funds."
          }
        >
          {label}
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------- panel */

/**
 * The control: the button, the stage it is in, and the words for a failure.
 *
 * It carries no heading and no policy list. The gate on the page states what a
 * signature is for before it offers one; a panel that printed its own heading
 * gave the page two, and a panel that printed its own list said the same three
 * sentences the gate above it had already said. So the policy moved to
 * `SignInPolicy` and the gate above it, and this renders the control alone.
 *
 * `onConfirmed` lets a page react to a confirmed session (the composer's gate
 * refreshes so the form appears). Nothing here is drawn from a signature alone:
 * the confirmed block renders `state.session`, which came from the server.
 */
export function ConnectPanel({
  onConfirmed,
  label = "Connect wallet",
}: {
  onConfirmed?: () => void;
  label?: string;
}) {
  const confirmed = useRef<HTMLParagraphElement | null>(null);
  const state = useWalletSignIn({
    onSignedIn: () => onConfirmed?.(),
    refreshOnChange: !onConfirmed,
  });
  const { phase, stage, failure, session, providerPresent, busy } = state;
  const copy = failure ? describeConnectFailure(failure) : null;
  const plan = useConnectPlan(providerPresent);

  useEffect(() => {
    if (phase === "connected") confirmed.current?.focus({ preventScroll: true });
  }, [phase]);

  return (
    <div className="cjc">
      <div className="cjc-actions">
        {phase === "connected" && session?.signedIn ? (
          <button type="button" className="cj-btn cj-btn-ghost cja-btn-sm" onClick={state.disconnect} disabled={busy}>
            {busy ? "Ending the session" : "End the session"}
          </button>
        ) : plan?.kind === "wallet_browser" ? (
          <>
            {plan.links.map((link) => (
              <a
                key={link.id}
                className="cj-btn cj-btn-primary cja-btn-sm"
                href={link.href}
                target="_blank"
                rel="noreferrer noopener"
              >
                Open in {link.label}
              </a>
            ))}
          </>
        ) : copy?.action === "install" || (providerPresent === false && !copy) ? (
          <a className="cj-btn cj-btn-primary cja-btn-sm" href={installUrl()} target="_blank" rel="noreferrer noopener">
            Install Phantom
          </a>
        ) : (
          <button
            type="button"
            className="cj-btn cj-btn-primary cja-btn-sm"
            onClick={state.connect}
            disabled={busy}
          >
            {busy ? stageLabel(stage) : phase === "failed" || phase === "ended" ? "Try again" : label}
          </button>
        )}
        {failure ? (
          <button type="button" className="cja-wallet-link" onClick={state.dismiss}>
            Clear this message
          </button>
        ) : null}
      </div>

      {/* One polite live region for every stage and every failure. */}
      <div role="status" aria-live="polite" className="cjc-status">
        {phase === "reading" ? "Checking for a session." : null}
        {busy ? stageLabel(stage) : null}
        {phase === "ended" ? "The session ended. This page is signed out until a wallet signs again." : null}
        {copy ? (
          <>
            <p className="cjc-status-h">{copy.headline}</p>
            <p className="cjc-status-b">{copy.body}</p>
            <p className="cjc-status-d cja-mono">reported: {failure?.detail}</p>
          </>
        ) : null}
        {phase === "connected" && session?.signedIn ? (
          <p ref={confirmed} className="cjc-confirmed" tabIndex={-1}>
            Signed in as <span className="cja-mono">{session.walletAddress}</span>
            {session.displayName ? ` as ${session.displayName}` : ", no handle set"}.
          </p>
        ) : null}
      </div>

      {phase !== "connected" && plan?.kind === "wallet_browser" ? (
        <p className="cjc-foot">
          A phone browser cannot see a wallet extension, so this build offers the wallet&apos;s own browser
          instead. {MOBILE_SESSION_NOTE}
        </p>
      ) : null}

      {phase !== "connected" && plan?.kind !== "wallet_browser" && (providerPresent === false || copy?.action === "install") ? (
        <p className="cjc-foot">
          No wallet installed? Phantom is at{" "}
          <a href={installUrl()} target="_blank" rel="noreferrer noopener">
            phantom.app/download
          </a>
          .
        </p>
      ) : null}
    </div>
  );
}

/**
 * What a signature does, in full, for a gate's disclosure.
 *
 * One source for the four gates that offer the same signature. The same facts
 * are printed on `/wallet` from its own model, so this is not a second policy:
 * it is the sentence set a gate has to show before it asks for a key.
 */
export function SignInPolicy() {
  return (
    <>
      <p>
        You sign a plain-text login message, and the app never sees a private key. The signature is
        verified on this server and discarded.
      </p>
      <p>
        The session is a cookie holding your account id for {SESSION_MAX_AGE_DAYS} days. Ending it from
        the header clears it.
      </p>
      <p>
        Identities are recorded on {APP_WALLET_NETWORK}. The same key controls the same address on every
        Solana cluster.
      </p>
      <p>
        A signature approves no transaction, moves no funds and publishes no portfolio, balance or trade
        history.
      </p>
    </>
  );
}
