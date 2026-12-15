"use client";

import bs58 from "bs58";
import {
  describeConnectFailure,
  errorText,
  isUserRejection,
  runWalletConnect,
  type Attempt,
  type ConnectOutcome,
  type ConnectStage,
  type SessionInfo,
  type SolanaProvider,
} from "./wallet-connect";

/**
 * Browser-side wallet sign-in.
 *
 * The state machine lives in `lib/wallet-connect.ts`; this module is the wiring
 * from that machine to the things only a browser has: the injected provider, the
 * login routes and the session cookie. Nothing here touches a transaction: the
 * only thing the wallet is asked to do is sign a plain-text login message.
 *
 * Shared by the composer, the Take actions, the header and the wallet page so the
 * nonce, sign, verify dance exists in exactly one place.
 */

export type { SessionInfo, SolanaProvider };

export function solanaProvider(): SolanaProvider | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    phantom?: { solana?: SolanaProvider };
    solana?: SolanaProvider;
    solflare?: SolanaProvider;
    backpack?: SolanaProvider;
  };
  return w.phantom?.solana ?? w.solana ?? w.solflare ?? w.backpack ?? null;
}

/** True in a browser that has some Solana wallet injected into the page. */
export function hasInjectedWallet(): boolean {
  return solanaProvider() !== null;
}

export async function fetchSession(): Promise<SessionInfo> {
  const res = await fetch("/api/auth/session", { cache: "no-store" });
  if (!res.ok) return { signedIn: false };
  return (await res.json()) as SessionInfo;
}

/** The cluster the provider reports. Adapters that report none return null. */
async function readNetwork(provider: SolanaProvider): Promise<string | null> {
  if (typeof provider.network === "string" && provider.network) return provider.network;
  if (typeof provider.cluster === "string" && provider.cluster) return provider.cluster;
  if (typeof provider.request !== "function") return null;
  try {
    const answer = await Promise.race([
      provider.request({ method: "getNetwork" }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    return typeof answer === "string" && answer ? answer : null;
  } catch {
    // An adapter that does not know the method is not an error, and it must not
    // stop a sign-in. The wallet page discloses the absence instead.
    return null;
  }
}

const toBytes = (message: string) => new TextEncoder().encode(message);

/** Read a JSON body without letting a malformed one throw past the port. */
async function jsonBody(res: Response): Promise<Record<string, unknown>> {
  try {
    const body = (await res.json()) as unknown;
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function browserConnectPorts(onStage?: (stage: ConnectStage) => void) {
  return {
    provider: solanaProvider,
    onStage,

    async connect(p: SolanaProvider): Promise<Attempt<string>> {
      try {
        // `onlyIfTrusted` is deliberately not set: a login is a moment where the
        // wallet should ask, not a silent reuse of an earlier connection.
        const conn = await p.connect();
        const address = conn?.publicKey?.toString?.() ?? p.publicKey?.toString?.() ?? "";
        return { ok: true, value: address };
      } catch (err) {
        return {
          ok: false,
          kind: "refused",
          detail: isUserRejection(err)
            ? "the connection request was dismissed"
            : errorText(err),
        };
      }
    },

    network: readNetwork,

    async challenge(address: string): Promise<Attempt<{ nonce: string; message: string }>> {
      try {
        const res = await fetch("/api/auth/nonce", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ address }),
        });
        const json = await jsonBody(res);
        const nonce = json.nonce;
        const message = json.message;
        if (!res.ok || typeof nonce !== "string" || typeof message !== "string") {
          const error = typeof json.error === "string" ? json.error : "no challenge was returned";
          return { ok: false, kind: "server", detail: `${error} (${res.status})` };
        }
        return { ok: true, value: { nonce, message } };
      } catch (err) {
        return { ok: false, kind: "server", detail: errorText(err) };
      }
    },

    async sign(p: SolanaProvider, message: string): Promise<Attempt<string>> {
      try {
        const signed = await p.signMessage(toBytes(message), "utf8");
        const signature = signed?.signature;
        if (!signature || signature.length === 0) {
          return { ok: false, kind: "refused", detail: "the wallet returned an empty signature" };
        }
        return { ok: true, value: bs58.encode(signature) };
      } catch (err) {
        return {
          ok: false,
          kind: isUserRejection(err) ? "refused" : "server",
          detail: isUserRejection(err)
            ? "the signature request was dismissed in the wallet"
            : errorText(err),
        };
      }
    },

    async verify(args: {
      address: string;
      signature: string;
      nonce: string;
    }): Promise<Attempt<{ firstRun: boolean; accountId?: string }>> {
      try {
        const res = await fetch("/api/auth/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(args),
        });
        const json = await jsonBody(res);
        if (!res.ok || json.ok !== true) {
          const error = typeof json.error === "string" ? json.error : "verification failed";
          return {
            ok: false,
            kind: res.status >= 500 ? "server" : "refused",
            detail: `${error} (${res.status})`,
          };
        }
        return {
          ok: true,
          value: {
            firstRun: json.firstRun === true,
            accountId: typeof json.accountId === "string" ? json.accountId : undefined,
          },
        };
      } catch (err) {
        return { ok: false, kind: "server", detail: errorText(err) };
      }
    },

    async session(): Promise<Attempt<SessionInfo>> {
      try {
        const res = await fetch("/api/auth/session", { cache: "no-store" });
        if (!res.ok) {
          return { ok: false, kind: "server", detail: `the session check returned ${res.status}` };
        }
        const json = (await res.json()) as SessionInfo;
        return { ok: true, value: json };
      } catch (err) {
        return { ok: false, kind: "server", detail: errorText(err) };
      }
    },
  };
}

/** A failed sign-in, carrying the state so a caller can render it honestly. */
export class WalletConnectError extends Error {
  readonly outcome: ConnectOutcome;

  constructor(outcome: ConnectOutcome) {
    super(outcome.ok ? "signed in" : `${describeConnectFailure(outcome).headline} ${outcome.detail}`);
    this.name = "WalletConnectError";
    this.outcome = outcome;
  }
}

/**
 * Sign in, or throw with the state that stopped it.
 *
 * Callers that only need "did it work" use this and show `error.message`. The
 * header and the wallet page drive `runWalletConnect` themselves so they can
 * render each stage and each failure with its own words.
 */
export async function signInWithWallet(onStage?: (stage: ConnectStage) => void): Promise<SessionInfo> {
  const outcome = await runWalletConnect(browserConnectPorts(onStage));
  if (!outcome.ok) throw new WalletConnectError(outcome);
  return outcome.session;
}

/** End the session cookie. The wallet stays connected in the browser. */
export async function endSession(): Promise<void> {
  const res = await fetch("/api/auth/session", { method: "DELETE" });
  if (!res.ok) throw new Error(`could not end the session (${res.status})`);
}
