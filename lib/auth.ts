import nacl from "tweetnacl";
import bs58 from "bs58";
import { randomBytes } from "crypto";

/**
 * Wallet-ownership verification.
 *
 * The flow proves control of an address without ever seeing a private key:
 *   1. Server issues a single-use nonce bound to the address and an expiry.
 *   2. Client asks the wallet to sign the exact message text.
 *   3. Server verifies the ed25519 signature and consumes the nonce.
 *
 * A nonce is consumed on every attempt, so a captured signature cannot be
 * replayed against a fresh challenge.
 */

const NONCE_TTL_MS = 5 * 60 * 1000;

type NonceRecord = { nonce: string; message: string; issuedAt: number };

const nonceStore = new Map<string, NonceRecord>();

function pruneExpired(now: number) {
  for (const [key, rec] of nonceStore) {
    if (now - rec.issuedAt > NONCE_TTL_MS) nonceStore.delete(key);
  }
}

export function buildMessage(address: string, nonce: string): string {
  return [
    "Token Commons — sign in to prove wallet ownership.",
    "",
    `Address: ${address}`,
    `Nonce: ${nonce}`,
    "",
    "This signature authorises a login only. It does not approve a transaction or move funds.",
  ].join("\n");
}

export function issueNonce(address: string): { nonce: string; message: string } {
  if (!isPlausibleAddress(address)) throw new Error("invalid wallet address");
  pruneExpired(Date.now());
  const nonce = bs58.encode(randomBytes(16));
  const message = buildMessage(address, nonce);
  nonceStore.set(address, { nonce, message, issuedAt: Date.now() });
  return { nonce, message };
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export function verifySignature(
  address: string,
  signature: string,
  nonce: string,
): VerifyResult {
  const record = nonceStore.get(address);
  if (!record) return { ok: false, reason: "no_nonce" };
  if (record.nonce !== nonce) return { ok: false, reason: "nonce_mismatch" };
  if (Date.now() - record.issuedAt > NONCE_TTL_MS) {
    nonceStore.delete(address);
    return { ok: false, reason: "expired" };
  }

  let verified = false;
  try {
    const pubkeyBytes = bs58.decode(address);
    const sigBytes = bs58.decode(signature);
    const msgBytes = new TextEncoder().encode(record.message);
    verified =
      pubkeyBytes.length === 32 &&
      sigBytes.length === 64 &&
      nacl.sign.detached.verify(msgBytes, sigBytes, pubkeyBytes);
  } catch {
    verified = false;
  }

  nonceStore.delete(address);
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
