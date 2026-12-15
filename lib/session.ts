import { cookies } from "next/headers";
import { queryOne } from "./db";
import { createHmac, timingSafeEqual } from "node:crypto";
import { SESSION_MAX_AGE_DAYS } from "./identity";

/**
 * Session cookie: an opaque account id, HMAC-SHA256 signed.
 * No wallet address, no signature, no token material in the cookie itself.
 */

export const SESSION_COOKIE = "tc_session";
const MAX_AGE_S = 60 * 60 * 24 * SESSION_MAX_AGE_DAYS;

function secret(): string {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) {
    throw new Error("SESSION_SECRET must be set to 16+ chars; see .env.example");
  }
  return s;
}

function hmac(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export function signToken(accountId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ a: accountId, t: Date.now() }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${hmac(payload)}`;
}

export function verifyToken(token: string | undefined | null): string | null {
  if (!token) return null;
  const idx = token.lastIndexOf(".");
  if (idx <= 0) return null;
  const payload = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  if (!safeEqual(sig, hmac(payload))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      a?: string;
    };
    if (!parsed.a || typeof parsed.a !== "string") return null;
    return parsed.a;
  } catch {
    return null;
  }
}

/** Read the current request's account id, if the cookie is valid. */
export async function currentAccountId(): Promise<string | null> {
  const jar = await cookies();
  return verifyToken(jar.get(SESSION_COOKIE)?.value);
}

export async function setSessionCookie(accountId: string): Promise<void> {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, signToken(accountId), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE_S,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
}

/**
 * The session's account and the address it proved, in one read.
 *
 * A server page that has to name the signed-in address (the composer, the wallet
 * page) needs both, and reading the cookie twice would let the two answers drift
 * within one render.
 */
export async function getSessionIdentity(): Promise<{
  accountId: string;
  walletAddress: string | null;
} | null> {
  const accountId = await currentAccountId();
  if (!accountId) return null;
  const wallet = await queryOne<{ wallet_address: string }>(
    `SELECT wallet_address FROM wallet_identities
      WHERE account_id = $1 ORDER BY verified_at ASC LIMIT 1`,
    [accountId],
  );
  return { accountId, walletAddress: wallet?.wallet_address ?? null };
}
