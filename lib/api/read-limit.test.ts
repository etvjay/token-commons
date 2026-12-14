import assert from "node:assert/strict";
import { test } from "node:test";
import { RateLimiter } from "../ratelimit";
import {
  V1_READ_LIMIT_PER_IP,
  V1_READ_WINDOW_MS,
  clientIpOf,
  consumeV1Read,
  v1ReadGuard,
  v1ReadKey,
} from "./read-limit";

/**
 * The one budget for the public read surface (#48).
 *
 * 60 requests per minute per IP, counted per process. The tests below pin the
 * budget, the shared key (fanning out across routes must not buy extra
 * requests), and the `Retry-After` header a caller needs to back off correctly.
 */

function testClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

test("the documented budget is 60 per minute per IP", () => {
  assert.equal(V1_READ_LIMIT_PER_IP, 60);
  assert.equal(V1_READ_WINDOW_MS, 60_000);
  assert.equal(v1ReadKey("1.2.3.4"), "v1:read:ip:1.2.3.4");
});

test("a caller gets exactly the budget, then a retry delay", () => {
  const clock = testClock();
  const limiter = new RateLimiter({ now: clock.now });

  for (let i = 0; i < V1_READ_LIMIT_PER_IP; i += 1) {
    assert.equal(consumeV1Read("9.9.9.9", limiter).allowed, true, `request ${i + 1}`);
  }

  const blocked = consumeV1Read("9.9.9.9", limiter);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.scope, "v1:read:ip:9.9.9.9");
  assert.equal(blocked.retryAfterSeconds, 60);

  // A different IP has its own budget.
  assert.equal(consumeV1Read("8.8.8.8", limiter).allowed, true);

  clock.advance(V1_READ_WINDOW_MS);
  assert.equal(consumeV1Read("9.9.9.9", limiter).allowed, true);
});

test("client IP comes from the proxy headers, and a missing one shares a bucket", () => {
  assert.equal(clientIpOf(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })), "203.0.113.7");
  assert.equal(clientIpOf(new Headers({ "x-real-ip": "203.0.113.9" })), "203.0.113.9");
  assert.equal(clientIpOf(new Headers()), "unknown");
});

test("the guard answers 429 with Retry-After once the shared budget is spent", async () => {
  // The guard uses the process-wide limiter, so this walks a unique IP to its
  // limit exactly as a client would.
  const headers = new Headers({ "x-forwarded-for": "198.51.100.77" });
  for (let i = 0; i < V1_READ_LIMIT_PER_IP; i += 1) {
    assert.equal(v1ReadGuard(headers), null, `request ${i + 1}`);
  }

  const limited = v1ReadGuard(headers);
  assert.ok(limited, "the 61st request must be refused");
  assert.equal(limited!.status, 429);
  const retryAfter = Number(limited!.headers.get("retry-after"));
  assert.ok(Number.isFinite(retryAfter) && retryAfter > 0 && retryAfter <= 60);

  const body = (await limited!.json()) as {
    error: string;
    code: string;
    detail: string | null;
    provenance: Record<string, { freshness: string; reason: string | null }>;
  };
  assert.equal(body.code, "rate_limited");
  assert.match(body.error, /60 requests per minute/);
  assert.equal(body.provenance.rate_limit.freshness, "unavailable");
});
