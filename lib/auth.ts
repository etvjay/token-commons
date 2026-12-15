import nacl from "tweetnacl";
import bs58 from "bs58";
import { challenges } from "./challenge-store";

/**
 * Wallet-ownership verification.
 *
 * The flow proves control of an address without ever seeing a private key:
 *   1. Server issues a single-use nonce bound to the address and an expiry.
 *   2. Client asks the wallet to sign the exact message text.
 *   3. Server verifies the ed25519 signature and consumes the nonce.
 *
 * A nonce is consumed on every attempt, so a captured signature cannot be
 * replayed against a fresh challenge. The nonce itself is kept in PostgreSQL by
 * `lib/challenge-store.ts`, because a challenge issued by one process has to be
 * verifiable by another: on a serverless platform the next request is often a
 * different process, and a `Map` in one of them would fail every sign-in that
 * crossed instances.
 */

export function buildMessage(address: string, nonce: string): string {
  return [
    "Token Commons: sign in to prove wallet ownership.",
    "",
    `Address: ${address}`,
    `Nonce: ${nonce}`,
    "",
    "This signature authorises a login only. It does not approve a transaction or move funds.",
  ].join("\n");
}

export async function issueNonce(address: string): Promise<{ nonce: string; message: string }> {
  if (!isPlausibleAddress(address)) throw new Error("invalid wallet address");
  const issued = await challenges.issue({
    address,
    agentId: null,
    buildMessage: (nonce) => buildMessage(address, nonce),
  });
  return { nonce: issued.nonce, message: issued.message };
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export async function verifySignature(
  address: string,
  signature: string,
  nonce: string,
): Promise<VerifyResult> {
  const consumed = await challenges.consume({ address, agentId: null, nonce });
  if (!consumed.ok) {
    // The store names four refusals; a caller that only knows "start again" and
    // "that signature is wrong" needs them sorted into its own words.
    return {
      ok: false,
      reason:
        consumed.code === "no_challenge"
          ? "no_nonce"
          : consumed.code === "used"
            ? "nonce_used"
            : consumed.code === "expired"
              ? "expired"
              : "nonce_mismatch",
    };
  }

  let verified = false;
  try {
    const pubkeyBytes = bs58.decode(address);
    const sigBytes = bs58.decode(signature);
    const msgBytes = new TextEncoder().encode(consumed.message);
    verified =
      pubkeyBytes.length === 32 &&
      sigBytes.length === 64 &&
      nacl.sign.detached.verify(msgBytes, sigBytes, pubkeyBytes);
  } catch {
    verified = false;
  }

  return verified ? { ok: true } : { ok: false, reason: "bad_signature" };
}

/** Solana addresses are 32-byte ed25519 public keys in base58. */
export function isPlausibleAddress(address: string): boolean {
  if (typeof address !== "string" || address.length < 32 || address.length > 44) {
    return false;
  }
  try {
    return bs58.decode(address).length === 32;
  } catch {
    return false;
  }
}
