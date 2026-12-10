"use client";

import bs58 from "bs58";

/**
 * Browser-side wallet sign-in.
 *
 * Shared by the composer, the Take actions and the header so the nonce → sign →
 * verify dance exists in exactly one place. Nothing here touches a transaction:
 * the only thing the wallet is asked to do is sign a plain-text login message.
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
  isPhantom?: boolean;
};

export function solanaProvider(): SolanaProvider | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { phantom?: { solana?: SolanaProvider }; solana?: SolanaProvider };
  return w.phantom?.solana ?? w.solana ?? null;
}

export type SessionInfo = {
  signedIn: boolean;
  accountId?: string;
  displayName?: string | null;
  walletAddress?: string | null;
  network?: string | null;
};

export async function fetchSession(): Promise<SessionInfo> {
  const res = await fetch("/api/auth/session", { cache: "no-store" });
  if (!res.ok) return { signedIn: false };
  return (await res.json()) as SessionInfo;
}

export async function signInWithWallet(): Promise<SessionInfo> {
  const p = solanaProvider();
  if (!p) {
    throw new Error(
      "No Solana wallet found in this browser. Install Phantom, or open this page in a wallet browser.",
    );
  }

  const conn = await p.connect();
  const address = conn.publicKey.toString();

  const nonceRes = await fetch("/api/auth/nonce", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address }),
  });
  const nonceJson = (await nonceRes.json()) as { nonce?: string; message?: string; error?: string };
  if (!nonceRes.ok || !nonceJson.nonce || !nonceJson.message) {
    throw new Error(nonceJson.error ?? `could not request a login challenge (${nonceRes.status})`);
  }

  const { signature } = await p.signMessage(new TextEncoder().encode(nonceJson.message), "utf8");

  const verifyRes = await fetch("/api/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ address, signature: bs58.encode(signature), nonce: nonceJson.nonce }),
  });
  const verifyJson = (await verifyRes.json()) as { ok?: boolean; error?: string };
  if (!verifyRes.ok || !verifyJson.ok) {
    throw new Error(verifyJson.error ?? `sign-in failed (${verifyRes.status})`);
  }

  return fetchSession();
}
