/**
 * Signing in with a Solana wallet, as a state machine that can be tested.
 *
 * PRODUCT §6: a person proves control of an address by signing a nonce, and
 * nothing about their portfolio or history becomes public because of it. D-005:
 * wallet connection is not trade delegation. The app never sees a private key:
 * the wallet signs a plain-text login message and the server verifies the
 * signature against the public key.
 *
 * The flow has more states than a button has room for, and three of them are the
 * ones that get lied about elsewhere: no wallet installed, a signature the
 * person refused, and a signature the server would not accept. So the states live
 * here as data, with the copy that describes each one, and the browser wiring is
 * a set of ports (see `browserConnectPorts` in `lib/wallet-client.ts`). Every
 * branch below is exercised in `lib/wallet-connect.test.ts` with fakes.
 *
 * One invariant, held by the last step rather than by a comment: a connected
 * state is only ever produced from a session the server returned. A signature
 * that the server accepted is not enough. `confirm` reads the session and the
 * address in it, and anything short of that comes back as `unconfirmed`.
 */

import type { Transaction } from "@solana/web3.js";

export type SolanaProvider = {
  publicKey?: { toString(): string } | null;
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: { toString(): string } }>;
  signMessage: (msg: Uint8Array, display?: string) => Promise<{ signature: Uint8Array }>;
  /**
   * Present on wallet adapters that can sign a transaction. Signing is the only
   * thing asked of it: the server builds the transaction, the wallet approves
   * or refuses it, and nothing is signed on the user's behalf.
   */
  signTransaction?: (transaction: Transaction) => Promise<Transaction>;
  /** Adapters that report their cluster do so here, never in the signature. */
  network?: string;
  cluster?: string;
  request?: (args: { method: string; params?: unknown }) => Promise<unknown>;
  isPhantom?: boolean;
};

export type SessionInfo = {
  signedIn: boolean;
  accountId?: string;
  displayName?: string | null;
  walletAddress?: string | null;
  network?: string | null;
};

/** The network the app records an identity on (see `app/api/auth/verify`). */
export const APP_WALLET_NETWORK = "solana-mainnet-beta";

export type ConnectStage = "idle" | "connecting" | "signing" | "verifying" | "confirming";

/**
 * Every way the flow can stop short. A problem names what happened, not what the
 * person might infer from it: `signature_refused` is the server disagreeing with
 * a signature that was returned, and `rejected_signature` is no signature at all.
 */
export type ConnectProblem =
  | "no_provider"
  | "connection_failed"
  | "wrong_network"
  | "challenge_failed"
  | "rejected_signature"
  | "signature_refused"
  | "server_error"
  | "unconfirmed";

export interface ConnectFailure {
  ok: false;
  problem: ConnectProblem;
  /** The stage the flow stopped in, so the UI can leave the earlier steps settled. */
  stage: ConnectStage;
  /** What the wallet or the server actually said. Never replaced with a guess. */
  detail: string;
}

export interface ConnectSuccess {
  ok: true;
  session: SessionInfo;
  /** True when the server created the account on this signature. */
  firstRun: boolean;
  /**
   * The cluster the provider reported, or null when it reported none. A null here
   * is disclosed on the wallet page; the address is the same key on every cluster.
   */
  reportedNetwork: string | null;
}

export type ConnectOutcome = ConnectSuccess | ConnectFailure;

/* --------------------------------------------------------------- clusters */

export type WalletCluster = "mainnet" | "devnet" | "testnet" | "unknown";

/** A cluster name from a provider, classified without assuming it speaks our spelling. */
export function classifyCluster(value: string | null | undefined): WalletCluster {
  if (typeof value !== "string") return "unknown";
  const v = value.trim().toLowerCase();
  if (v === "") return "unknown";
  if (/^(mainnet|mainnet-beta|solana-mainnet|solana-mainnet-beta|mainnet_beta)$/.test(v)) {
    return "mainnet";
  }
  if (v.includes("devnet")) return "devnet";
  if (v.includes("testnet")) return "testnet";
  return "unknown";
}

/* ------------------------------------------------------------------ ports */

/** A step that either produced a value or failed in a way we can describe. */
export type Failure = { ok: false; kind: "refused" | "server"; detail: string };
export type Attempt<T> = { ok: true; value: T } | Failure;

/**
 * Everything the flow needs from the outside world.
 *
 * The runner never touches `window`, `fetch` or `bs58`; the browser wiring passes
 * those in. That is what lets every branch above be tested without a wallet, a
 * server or a network.
 */
export interface ConnectPorts {
  provider: () => SolanaProvider | null;
  connect: (provider: SolanaProvider) => Promise<Attempt<string>>;
  /** The provider's cluster, or null when it reports none. Never throws. */
  network: (provider: SolanaProvider) => Promise<string | null>;
  challenge: (address: string) => Promise<Attempt<{ nonce: string; message: string }>>;
  sign: (provider: SolanaProvider, message: string) => Promise<Attempt<string>>;
  verify: (args: {
    address: string;
    signature: string;
    nonce: string;
  }) => Promise<Attempt<{ firstRun: boolean; accountId?: string }>>;
  session: () => Promise<Attempt<SessionInfo>>;
  onStage?: (stage: ConnectStage) => void;
}

const failure = (
  problem: ConnectProblem,
  stage: ConnectStage,
  detail: string,
): ConnectFailure => ({ ok: false, problem, stage, detail });

/**
 * Run the sign-in once.
 *
 * Order matters: the cluster is read before the challenge is requested, so a
 * wallet on the wrong cluster is never asked to sign anything, and a refusal
 * cannot consume a nonce that is then wasted.
 */
export async function runWalletConnect(ports: ConnectPorts): Promise<ConnectOutcome> {
  const stage = (s: ConnectStage) => ports.onStage?.(s);

  stage("connecting");
  const provider = ports.provider();
  if (!provider) {
    return failure(
      "no_provider",
      "idle",
      "no injected Solana wallet was found on this page",
    );
  }

  const connected = await ports.connect(provider);
  if (!connected.ok) {
    return failure("connection_failed", "connecting", connected.detail);
  }
  const address = connected.value.trim();
  if (!address) {
    return failure("connection_failed", "connecting", "the wallet returned no public key");
  }

  const reportedNetwork = await ports.network(provider);
  const cluster = classifyCluster(reportedNetwork);
  if (cluster !== "mainnet" && cluster !== "unknown") {
    return failure(
      "wrong_network",
      "connecting",
      `the wallet reports ${reportedNetwork}; this app records identities on ${APP_WALLET_NETWORK}`,
    );
  }

  const challenge = await ports.challenge(address);
  if (!challenge.ok) {
    return failure("challenge_failed", "connecting", challenge.detail);
  }

  stage("signing");
  const signed = await ports.sign(provider, challenge.value.message);
  if (!signed.ok) {
    return failure("rejected_signature", "signing", signed.detail);
  }

  stage("verifying");
  const verified = await ports.verify({
    address,
    signature: signed.value,
    nonce: challenge.value.nonce,
  });
  if (!verified.ok) {
    return failure(
      verified.kind === "refused" ? "signature_refused" : "server_error",
      "verifying",
      verified.detail,
    );
  }

  // The confirmation step. A connected state is drawn from a server read of the
  // session, matched to the address that was just proved, and from nothing else.
  stage("confirming");
  const session = await ports.session();
  if (!session.ok) {
    return failure("server_error", "confirming", session.detail);
  }
  if (!session.value.signedIn) {
    return failure(
      "unconfirmed",
      "confirming",
      "the server accepted the signature but the session check returned a signed-out account",
    );
  }
  if (session.value.walletAddress !== address) {
    return failure(
      "unconfirmed",
      "confirming",
      session.value.walletAddress
        ? `the session belongs to ${session.value.walletAddress}, not ${address}`
        : "the session carries no wallet address to match",
    );
  }

  return {
    ok: true,
    session: session.value,
    firstRun: verified.value.firstRun,
    reportedNetwork,
  };
}

/* ------------------------------------------------------------------- copy */

/** Where a problem's action takes the person, or that there is nothing to click. */
export type ConnectAction = "install" | "switch_network" | "retry" | "reload" | "none";

export interface ConnectCopy {
  /** Two or three words for a header row. */
  label: string;
  headline: string;
  body: string;
  action: ConnectAction;
}

const INSTALL_URL = "https://phantom.app/download";

export function installUrl(): string {
  return INSTALL_URL;
}

/* ------------------------------------------------------- mobile wallets */

/**
 * What a browser can offer a person who wants to sign in.
 *
 * A phone in a normal browser has no injected provider and never will, because
 * there is no extension to install. Telling that reader to install one is a
 * dead end dressed as an action, so the control offers the wallet's own in-app
 * browser through a universal link instead: the app opens inside Phantom or
 * Solflare, where a provider already exists. Desktop keeps the behaviour it had.
 */

export type DeviceKind = "mobile" | "desktop";

/**
 * A phone, from the user agent alone.
 *
 * iPadOS 13 and later report a desktop Macintosh user agent, so the touch point
 * count is the second signal. It is optional because a caller without a browser
 * (a test, a server render) has none, and guessing from the agent alone is the
 * honest fallback: a recent iPad gets the desktop path, where the install link
 * still leads somewhere real.
 */
export function deviceKind(
  userAgent: string | null | undefined,
  touchPoints: number | null | undefined = null,
): DeviceKind {
  const ua = typeof userAgent === "string" ? userAgent : "";
  if (/android|iphone|ipod|ipad|windows phone|iemobile|opera mini|mobile safari|mobile\b/i.test(ua)) {
    return "mobile";
  }
  if (/macintosh/i.test(ua) && typeof touchPoints === "number" && touchPoints > 1) {
    return "mobile";
  }
  return "desktop";
}

export type WalletBrowserId = "phantom" | "solflare";

export interface WalletBrowserLink {
  id: WalletBrowserId;
  label: string;
  href: string;
}

/**
 * The dapp URL to hand a wallet browser.
 *
 * Query is kept, because `/new?token=…` must survive the hop. The hash is not:
 * it addresses a section of a page, and a wallet browser that reloads the app
 * would land on an anchor instead of the page.
 */
export function walletBrowserTarget(href: string): string {
  const url = new URL(href);
  url.hash = "";
  return url.toString();
}

/**
 * A universal link that opens the app inside a wallet's own browser.
 *
 * Both wallets take the dapp URL URL-encoded in the path and a `ref` (the app's
 * origin) as an encoded parameter. Phantom's is `phantom.app/ul/browse/<url>`;
 * Solflare's is `solflare.com/ul/v1/browse/<url>`. Every browser that does not
 * have the app installed falls back to the store page, which is why this is a
 * link rather than a custom scheme.
 */
export function walletBrowserUrl(id: WalletBrowserId, dappUrl: string): string {
  const target = new URL(dappUrl);
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new Error(`a wallet browser can only open an http(s) page, not ${target.protocol}`);
  }
  const encoded = encodeURIComponent(walletBrowserTarget(dappUrl));
  const ref = encodeURIComponent(target.origin);
  switch (id) {
    case "phantom":
      return `https://phantom.app/ul/browse/${encoded}?ref=${ref}`;
    case "solflare":
      return `https://solflare.com/ul/v1/browse/${encoded}?ref=${ref}`;
  }
}

export const WALLET_BROWSER_LABELS: Record<WalletBrowserId, string> = {
  phantom: "Phantom",
  solflare: "Solflare",
};

export function walletBrowserLinks(dappUrl: string): WalletBrowserLink[] {
  return (["phantom", "solflare"] as const).map((id) => ({
    id,
    label: WALLET_BROWSER_LABELS[id],
    href: walletBrowserUrl(id, dappUrl),
  }));
}

/**
 * The state the connect control is in, decided from facts it can see.
 *
 * `injected` is always preferred: a provider on the page can sign now. Only when
 * there is none does the device decide between the wallet-browser links and the
 * install link, and those two are never shown together, because they answer
 * different questions: "where can this phone sign" and "what does this desktop
 * need".
 */
export type ConnectPlan =
  | { kind: "injected" }
  | { kind: "wallet_browser"; links: WalletBrowserLink[] }
  | { kind: "install"; url: string };

export function connectPlan(input: {
  hasProvider: boolean;
  userAgent: string | null | undefined;
  dappUrl: string;
  touchPoints?: number | null;
}): ConnectPlan {
  if (input.hasProvider) return { kind: "injected" };
  if (deviceKind(input.userAgent, input.touchPoints ?? null) === "mobile") {
    return { kind: "wallet_browser", links: walletBrowserLinks(input.dappUrl) };
  }
  return { kind: "install", url: INSTALL_URL };
}

/**
 * What session continuity on a phone actually is.
 *
 * A wallet browser is a separate cookie jar from Safari or Chrome. Signing in
 * inside Phantom's browser creates a session there, valid for 30 days, and that
 * is where it stays: the normal browser still has none and will ask again. The
 * interface states this rather than implying a hand-off that cannot happen.
 */
export const MOBILE_SESSION_NOTE =
  "Signing in inside a wallet browser keeps the session in that browser for 30 days. Your phone's normal browser is a separate cookie jar, so it will still ask you to sign in; use the wallet browser as your reading browser on mobile.";

/**
 * The words for a state. The `detail` the wallet or server gave is appended by
 * the caller (see `failureSentence`), never paraphrased away.
 */
export function describeConnectFailure(f: ConnectFailure): ConnectCopy {
  switch (f.problem) {
    case "no_provider":
      return {
        label: "No wallet",
        headline: "No Solana wallet is present in this browser.",
        body:
          "Signing in asks a wallet to sign a plain-text message, so without one there is nothing to ask. Install Phantom and reload this page, or open it inside a wallet's own browser.",
        action: "install",
      };
    case "connection_failed":
      return {
        label: "Not connected",
        headline: "The wallet did not return an address.",
        body: "Nothing was signed and no session was created. The connection can be tried again.",
        action: "retry",
      };
    case "wrong_network":
      return {
        label: "Wrong network",
        headline: "The wallet is on a different cluster.",
        body:
          "Switch the wallet to Solana mainnet beta and try again. Nothing was signed, so no challenge was used.",
        action: "switch_network",
      };
    case "challenge_failed":
      return {
        label: "No challenge",
        headline: "The login challenge did not arrive.",
        body:
          "The server did not issue a challenge, so the wallet was not asked to sign anything and no session exists.",
        action: "retry",
      };
    case "rejected_signature":
      return {
        label: "No signature",
        headline: "No signature was returned.",
        body:
          "The signature request was dismissed or failed in the wallet. A session needs that signature, so nothing was signed in.",
        action: "retry",
      };
    case "signature_refused":
      return {
        label: "Refused",
        headline: "The server refused the signature.",
        body:
          "A challenge is single use and expires five minutes after it is issued. Sign in again for a fresh one; nothing was signed in.",
        action: "retry",
      };
    case "server_error":
      return {
        label: "Server error",
        headline:
          f.stage === "confirming"
            ? "The session could not be confirmed."
            : "The server could not answer.",
        body:
          f.stage === "confirming"
            ? "The signature was accepted but the session check did not answer, so this page cannot say a session exists. Reload to ask again; nothing is shown as connected until the server confirms it."
            : "The request failed before the server confirmed anything, so no session is shown. Try again.",
        action: f.stage === "confirming" ? "reload" : "retry",
      };
    case "unconfirmed":
      return {
        label: "Not confirmed",
        headline: "The signature was accepted, but no session came back.",
        body:
          "This page does not draw a connected state the server has not confirmed. Reload to ask again; if it still reads as signed out, sign in again.",
        action: "reload",
      };
  }
}

/** The one line shown beside a control: the copy's headline plus what was said. */
export function failureSentence(f: ConnectFailure): string {
  const copy = describeConnectFailure(f);
  return `${copy.headline} ${f.detail}`;
}

export function stageLabel(stage: ConnectStage): string {
  switch (stage) {
    case "connecting":
      return "Waiting for the wallet";
    case "signing":
      return "Waiting for a signature";
    case "verifying":
      return "Checking the signature";
    case "confirming":
      return "Confirming the session";
    case "idle":
      return "Not connected";
  }
}

/**
 * Where a page reloads to when a session vanished under it.
 *
 * A page's account block is a server render, so a session that ends in another
 * tab can only be told truthfully by asking the server again. The flag is carried
 * in the URL so the reloaded page can say what happened instead of silently
 * looking signed out.
 */
export function sessionEndedHref(pathWithSearch: string): string {
  const [path, search = ""] = pathWithSearch.split("?");
  const params = new URLSearchParams(search);
  params.set("session", "ended");
  const query = params.toString();
  return query ? `${path}?${query}` : `${path}?session=ended`;
}

/** The same URL without the reload flag, once the flag has been read. */
export function clearSessionFlag(pathWithSearch: string): string {
  const [path, search = ""] = pathWithSearch.split("?");
  const params = new URLSearchParams(search);
  params.delete("session");
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

/** True when a wallet dismissed the request, which is refusal rather than failure. */
export function isUserRejection(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown; name?: unknown } | null;
  if (!e) return false;
  if (e.code === 4001) return true;
  const text = `${typeof e.message === "string" ? e.message : ""} ${typeof e.name === "string" ? e.name : ""}`;
  return /user rejected|rejected the request|user denied|denied the request|request rejected|user cancel/i.test(
    text,
  );
}

/** A short, honest reason from an unknown thrown value. */
export function errorText(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  const e = error as { message?: unknown } | null;
  if (e && typeof e.message === "string" && e.message) return e.message;
  return "no reason was given";
}
