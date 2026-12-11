import assert from "node:assert/strict";
import { test } from "node:test";
import { RateLimiter } from "./ratelimit";

/** A clock the test moves by hand, so window edges are exact. */
function testClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance(ms: number) {
      now += ms;
    },
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test("admits exactly `limit` requests per window, then blocks", () => {
  const clock = testClock();
  const limiter = new RateLimiter({ windowMs: MINUTE, now: clock.now });

  for (let i = 0; i < 3; i += 1) {
    const decision = limiter.consume([{ key: "account:a", limit: 3 }]);
    assert.equal(decision.allowed, true);
    assert.equal(decision.remaining, 2 - i);
  }

  const blocked = limiter.consume([{ key: "account:a", limit: 3 }]);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.scope, "account:a");
  assert.equal(blocked.retryAfterSeconds, 60);
});

test("retryAfterSeconds shrinks as the window elapses", () => {
  const clock = testClock();
  const limiter = new RateLimiter({ windowMs: MINUTE, now: clock.now });

  limiter.consume([{ key: "k", limit: 1 }]);
  clock.advance(45_000);

  const blocked = limiter.consume([{ key: "k", limit: 1 }]);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 15);
});

test("a new window admits requests again", () => {
  const clock = testClock();
  const limiter = new RateLimiter({ windowMs: MINUTE, now: clock.now });

  limiter.consume([{ key: "k", limit: 1 }]);
  assert.equal(limiter.consume([{ key: "k", limit: 1 }]).allowed, false);

  clock.advance(MINUTE);

  const decision = limiter.consume([{ key: "k", limit: 1 }]);
  assert.equal(decision.allowed, true);
  assert.equal(decision.remaining, 0);
});

test("separate keys have independent allowances", () => {
  const clock = testClock();
  const limiter = new RateLimiter({ windowMs: MINUTE, now: clock.now });

  limiter.consume([{ key: "account:a", limit: 1 }]);
  assert.equal(limiter.consume([{ key: "account:a", limit: 1 }]).allowed, false);

  const other = limiter.consume([{ key: "account:b", limit: 1 }]);
  assert.equal(other.allowed, true);
  assert.equal(other.remaining, 0);
});

test("a rejection consumes no allowance in the other rules (all-or-nothing)", () => {
  const clock = testClock();
  const limiter = new RateLimiter({ windowMs: MINUTE, now: clock.now });

  const group = [
    { key: "account:a", limit: 2 },
    { key: "global", limit: 1 },
  ];

  assert.equal(limiter.consume(group).allowed, true);

  // The global ceiling blocks this one. If the rejection had partially
  // consumed, the account counter would now stand at 2 and the next call would
  // be refused too.
  assert.equal(limiter.consume(group).allowed, false);

  const accountOnly = limiter.consume([{ key: "account:a", limit: 2 }]);
  assert.equal(accountOnly.allowed, true);
  assert.equal(accountOnly.remaining, 0);
});

test("the global ceiling blocks a fresh account even when its own key is unused", () => {
  const clock = testClock();
  const limiter = new RateLimiter({ windowMs: HOUR, now: clock.now });

  for (let i = 0; i < 3; i += 1) {
    const decision = limiter.consume([
      { key: `account:user-${i}`, limit: 1 },
      { key: "global", limit: 3 },
    ]);
    assert.equal(decision.allowed, true);
  }

  const blocked = limiter.consume([
    { key: "account:user-fresh", limit: 1 },
    { key: "global", limit: 3 },
  ]);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.scope, "global");
  assert.equal(blocked.retryAfterSeconds, 3600);

  // The fresh account keeps its full allowance for after the global window.
  clock.advance(HOUR);
  const afterReset = limiter.consume([
    { key: "account:user-fresh", limit: 1 },
    { key: "global", limit: 3 },
  ]);
  assert.equal(afterReset.allowed, true);
});

test("a per-rule window overrides the default", () => {
  const clock = testClock();
  const limiter = new RateLimiter({ windowMs: HOUR, now: clock.now });

  const rule = [{ key: "short", limit: 1, windowMs: MINUTE }];
  assert.equal(limiter.consume(rule).allowed, true);
  clock.advance(MINUTE);
  assert.equal(limiter.consume(rule).allowed, true);
});

test("prune drops expired counters so cycling keys cannot grow the map", () => {
  const clock = testClock();
  const limiter = new RateLimiter({ windowMs: MINUTE, now: clock.now });

  limiter.consume([{ key: "a", limit: 1 }]);
  limiter.consume([{ key: "b", limit: 1 }]);
  assert.equal(limiter.size, 2);

  clock.advance(MINUTE);
  limiter.consume([{ key: "c", limit: 1 }]);
  limiter.prune();

  assert.equal(limiter.size, 1);
});
