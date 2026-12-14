import type { NextResponse } from "next/server";
import { rateLimiter, type RateLimitDecision, type RateLimiter } from "../ratelimit";
import { jsonError } from "./errors";

/**
 * One budget for the whole public read surface: 60 requests per minute per IP,
 * counted across every `/api/v1` route, reusing the process-wide limiter in
 * `lib/ratelimit.ts` (#48, agent surface §9 item 8).
 *
 * The counter is in process memory. It bounds one Next.js process and must not
 * be read as a distributed quota: two instances behind a load balancer each
 * admit 60/min, so a horizontally scaled deployment needs a shared counter
 * store before this number means anything globally.
 *
 * The key is the IP alone, not the route, so fanning out across routes does not
 * buy extra requests.
 */
export const V1_READ_LIMIT_PER_IP = 60;
export const V1_READ_WINDOW_MS = 60_000;

export function v1ReadKey(ip: string): string {
  return `v1:read:ip:${ip}`;
}

/**
 * Best-effort client IP. `x-forwarded-for` is a proxy-written header and can be
 * absent in local development; a missing IP shares one bucket, which is the
 * conservative direction (it throttles, never exempts).
 */
export function clientIpOf(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  return "unknown";
}

export function consumeV1Read(
  ip: string,
  limiter: RateLimiter = rateLimiter,
): RateLimitDecision {
  return limiter.consume([
    { key: v1ReadKey(ip), limit: V1_READ_LIMIT_PER_IP, windowMs: V1_READ_WINDOW_MS },
  ]);
}

/** 429 with `Retry-After` when the caller is over budget; null to proceed. */
export function v1ReadGuard(headers: Headers): NextResponse | null {
  const decision = consumeV1Read(clientIpOf(headers));
  if (decision.allowed) return null;
  return jsonError(429, {
    code: "rate_limited",
    error: `rate limited: ${V1_READ_LIMIT_PER_IP} requests per minute per IP across /api/v1`,
    detail: `retry after ${decision.retryAfterSeconds}s`,
    source: "rate_limit",
    headers: { "retry-after": String(decision.retryAfterSeconds) },
  });
}
