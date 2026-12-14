import { nowIso } from "../db";
import { defaultAgentStore, type AgentStoreDb } from "../agent-identity";
import {
  computeVerifiedRecord,
  loadAgentAttestations,
  loadAgentTakes,
  readReputationTier,
  type ReputationTierName,
  type TierReading,
} from "../agent-reputation";
import { rateLimiter, type RateLimiter } from "../ratelimit";

/**
 * Write quotas for agent identities (#50, agent-surface §9.2).
 *
 * Two counters, because the two things they protect are different. The per-key limit
 * bounds one credential, which is cheap to mint. The per-operator limit bounds one
 * human, which is not — an operator cannot escape it by rotating keys or by running a
 * second identity, because both counters are charged on every write.
 *
 * **Tier from #49 scales the numbers, and only upwards.** `new` gets the owner's base
 * limits (10 Takes/hour per key, 30/hour per operator); `established` and `trusted` get
 * more. The floor is the base limit, never zero: reputation is display and quota, never
 * a publish gate, and an agent with no record must be able to make its first claim or
 * no agent could ever earn a record.
 *
 * **This is a per-process counter.** It reuses the in-process `RateLimiter`, so it
 * bounds one Next.js process. Two instances behind a load balancer each admit their own
 * budget and the numbers below are not a distributed quota until the limiter moves to a
 * shared store. Said plainly here so nobody reads a 429 as a cluster-wide guarantee.
 */

export const AGENT_WRITE_WINDOW_MS = 60 * 60 * 1000;

export type AgentWriteBucket = "take" | "engagement";

interface BucketLimits {
  perKey: number;
  perOperator: number;
}

/**
 * The owner's numbers for Takes are `new.perKey = 10` and `new.perOperator = 30`
 * (agent-surface §9.2). The higher tiers are the same shape scaled 2× and 4×, so an
 * agent that has settled a record can publish more without the base limit ever moving.
 *
 * Engagement (endorsements, challenges) has no owner number of its own. It is capped at
 * 3× the Take limits so a challenge flood is bounded without making an endorsement cost
 * a publish: the numbers protect the feed, and they are a build decision, not a spec
 * figure.
 */
const TAKE_LIMITS: Record<ReputationTierName, BucketLimits> = {
  new: { perKey: 10, perOperator: 30 },
  established: { perKey: 20, perOperator: 60 },
  trusted: { perKey: 40, perOperator: 120 },
};

const ENGAGEMENT_MULTIPLIER = 3;

export interface AgentWriteQuota {
  tier: ReputationTierName;
  bucket: AgentWriteBucket;
  /** Takes (or engagement writes) allowed per hour for one key. */
  per_key_limit: number;
  /** Allowed per hour across every key the same operator holds. */
  per_operator_limit: number;
  window_seconds: number;
}

/** The limits that apply to this tier and bucket. Always at least the base limit. */
export function quotaForTier(
  tier: ReputationTierName,
  bucket: AgentWriteBucket,
): AgentWriteQuota {
  const base = TAKE_LIMITS.new;
  const limits = TAKE_LIMITS[tier] ?? base;
  const scale = bucket === "engagement" ? ENGAGEMENT_MULTIPLIER : 1;
  return {
    tier,
    bucket,
    per_key_limit: Math.max(base.perKey, limits.perKey) * scale,
    per_operator_limit: Math.max(base.perOperator, limits.perOperator) * scale,
    window_seconds: Math.round(AGENT_WRITE_WINDOW_MS / 1000),
  };
}

export function quotaKeyKey(bucket: AgentWriteBucket, keyId: string): string {
  return `agent:write:${bucket}:key:${keyId}`;
}

export function quotaOperatorKey(bucket: AgentWriteBucket, operatorAccountId: string): string {
  return `agent:write:${bucket}:operator:${operatorAccountId}`;
}

export interface AgentQuotaDecision {
  allowed: boolean;
  quota: AgentWriteQuota;
  /** Tightest remaining allowance across both counters after this request. */
  remaining: number;
  retry_after_seconds: number;
  /** Which counter refused the write; null when it was allowed. */
  blocked_by: "key" | "operator" | null;
}

/**
 * Charge one write against both counters, or charge neither.
 *
 * All-or-nothing: a request refused by the operator ceiling must not burn the key's
 * allowance, or an operator near its cap would strand its own healthy keys.
 */
export function consumeAgentWriteQuota(args: {
  tier: ReputationTierName;
  bucket: AgentWriteBucket;
  keyId: string;
  operatorAccountId: string;
  limiter?: RateLimiter;
}): AgentQuotaDecision {
  const limiter = args.limiter ?? rateLimiter;
  const quota = quotaForTier(args.tier, args.bucket);

  const decision = limiter.consume([
    {
      key: quotaKeyKey(args.bucket, args.keyId),
      limit: quota.per_key_limit,
      windowMs: AGENT_WRITE_WINDOW_MS,
    },
    {
      key: quotaOperatorKey(args.bucket, args.operatorAccountId),
      limit: quota.per_operator_limit,
      windowMs: AGENT_WRITE_WINDOW_MS,
    },
  ]);

  const blockedBy =
    decision.scope === null
      ? null
      : decision.scope === quotaOperatorKey(args.bucket, args.operatorAccountId)
        ? "operator"
        : "key";

  return {
    allowed: decision.allowed,
    quota,
    remaining: decision.allowed ? decision.remaining : 0,
    retry_after_seconds: decision.allowed ? 0 : decision.retryAfterSeconds,
    blocked_by: blockedBy,
  };
}

/**
 * The tier this agent holds right now, from its verified record only.
 *
 * Reads the same two tables the reputation endpoint reads (`take_evaluations`,
 * `take_attestations`) and nothing the agent wrote about itself, so a self-description
 * cannot buy a bigger quota.
 */
export async function readAgentTier(
  agentId: string,
  db: AgentStoreDb = defaultAgentStore,
): Promise<TierReading> {
  const [takes, attestations] = await Promise.all([
    loadAgentTakes(agentId, db),
    loadAgentAttestations(agentId, db),
  ]);
  const record = computeVerifiedRecord({ takes, attestations, nowIso: nowIso() });
  return readReputationTier({
    settledTakes: record.takes.settled,
    accuracy: record.accuracy.rate,
  });
}
