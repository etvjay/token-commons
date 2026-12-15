/**
 * Fixed-window, in-process rate limiter (ARCHITECTURE §8).
 *
 * Dependency-free by design: the app runs as a single Next.js process, so a
 * Map of counters is enough and Redis would be infrastructure for a problem we
 * do not have yet. If the app is ever scaled horizontally this must move to a
 * shared store; the `consume` contract can stay the same.
 *
 * Fixed windows are cheap and predictable. The tradeoff is a burst of up to
 * 2×limit across a window boundary; acceptable for these endpoints, which are
 * not the adversary's main surface.
 *
 * Windows start at the first request seen for a key, not on wall-clock
 * boundaries, so a retry always waits at most one window.
 */

export interface RateLimitRule {
  /** Counter this request belongs to, e.g. `account:<id>` or `global`. */
  key: string;
  /** Requests allowed per window for this counter. */
  limit: number;
  /** Optional per-rule override of the limiter's default window. */
  windowMs?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Rule key that blocked the request; null when allowed. */
  scope: string | null;
  /** Tightest remaining allowance after this request. */
  remaining: number;
  /** Seconds until the tightest consumed rule resets; 0 when allowed. */
  retryAfterSeconds: number;
  /** Epoch ms when the tightest consumed rule resets. */
  resetAt: number;
}

type Bucket = { count: number; resetAt: number };

const DEFAULT_WINDOW_MS = 60 * 60 * 1000;
const PRUNE_AT = 5_000;

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly now: () => number;

  constructor(private readonly options: { windowMs?: number; now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Check every rule and, only if all admit one more request, consume from all
   * of them. All-or-nothing so a request rejected by one counter (say the
   * global ceiling) never burns the caller's own allowance in another.
   */
  consume(rules: readonly RateLimitRule[]): RateLimitDecision {
    if (rules.length === 0) {
      return { allowed: true, scope: null, remaining: 0, retryAfterSeconds: 0, resetAt: 0 };
    }

    const now = this.now();
    const defaultWindow = this.options.windowMs ?? DEFAULT_WINDOW_MS;
    const live = rules.map((rule) => {
      const bucket = this.buckets.get(rule.key);
      const windowMs = rule.windowMs ?? defaultWindow;
      const current =
        bucket && now < bucket.resetAt
          ? bucket
          : { count: 0, resetAt: now + windowMs };
      return { rule, bucket: current };
    });

    const blocked = live.find(({ rule, bucket }) => bucket.count >= rule.limit);
    if (blocked) {
      return {
        allowed: false,
        scope: blocked.rule.key,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((blocked.bucket.resetAt - now) / 1000)),
        resetAt: blocked.bucket.resetAt,
      };
    }

    let remaining = Number.POSITIVE_INFINITY;
    let resetAt = Number.POSITIVE_INFINITY;
    for (const { rule, bucket } of live) {
      const next: Bucket = { count: bucket.count + 1, resetAt: bucket.resetAt };
      this.buckets.set(rule.key, next);
      remaining = Math.min(remaining, rule.limit - next.count);
      resetAt = Math.min(resetAt, next.resetAt);
    }

    if (this.buckets.size > PRUNE_AT) this.prune();

    return { allowed: true, scope: null, remaining, retryAfterSeconds: 0, resetAt };
  }

  /** Drop expired buckets so a caller cycling keys cannot grow the map. */
  prune(): void {
    const now = this.now();
    for (const [key, bucket] of this.buckets) {
      if (now >= bucket.resetAt) this.buckets.delete(key);
    }
  }

  /** Test hook: how many counters are held. */
  get size(): number {
    return this.buckets.size;
  }

  /** Test hook: forget every bucket. */
  reset(): void {
    this.buckets.clear();
  }
}

/**
 * Chosen limits and why (ARCHITECTURE §8: "Rate-limit agent runs and Take
 * creation").
 *
 * Agent runs spend real model tokens, so they are capped twice:
 *  - per account: 20 / hour. An operator debugging or curating a handful of
 *    tokens stays well inside this; a script fanning out across tokens stops.
 *  - global: 120 / hour. The ceiling that protects the model budget even when
 *    several accounts act together (wallet sign-in is free to create).
 * The existing per-token DB guard (1 run / 20s, 8 / token / hour) is unchanged
 * and still covers same-token hammering.
 *
 * Take creation writes to the feed and DB but costs no model spend:
 *  - per account: 10 / hour. Publishing ten researched Takes in an hour is the
 *    plausible ceiling for a human; a flood is cut off long before that.
 *
 * Limits are per server process. A multi-instance deployment needs a shared
 * counter store; until then this bounds one node and the spend behind it.
 */
export const RATE_LIMITS = {
  windowMs: 60 * 60 * 1000,
  agentRunPerAccount: 20,
  agentRunGlobal: 120,
  takePerAccount: 10,
  /** Registrations and key issuances are rare acts; ten an hour is generous. */
  agentRegisterPerAccount: 10,
  agentKeyIssuePerAccount: 10,
  /**
   * Reports. A reader who spots ten abusive items in an hour is diligent; a
   * script that files hundreds is what this stops. One report per item is
   * already a constraint, so this only bounds the breadth of a flood.
   */
  reportPerAccount: 10,
  reportGlobal: 120,
} as const;

/** One process-wide limiter; routes add their own keys. */
export const rateLimiter = new RateLimiter();
