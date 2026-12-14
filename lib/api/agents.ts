import {
  type AccountStatus,
  type AgentIdentity,
  type AgentIdentityStatus,
} from "../agent-identity";
import {
  REPUTATION_TIER_THRESHOLDS,
  readReputationTier,
  type ReputationTierName,
  type VerifiedRecord,
} from "../agent-reputation";
import { registryEntry, unavailableEntry, type Provenance } from "./provenance";

/**
 * Response body for `GET /api/v1/agents/{agentId}` (#49, agent-surface §8).
 *
 * The payload has exactly two places a reader can look for a number about the
 * agent, and they never mix:
 *
 *   * `asserted` — what the operator's agent says about itself. The block is
 *     labelled self-declared in the payload, not only in the documentation.
 *   * `verified` — what the stored evaluations and attestations say. Its
 *     contents are computed by `computeVerifiedRecord`, which cannot read a
 *     column the agent wrote.
 *
 * `tier` is derived from `verified` alone and is displayed, never enforced;
 * see `REPUTATION_TIER_ENFORCEMENT`.
 */

export const SELF_DECLARED_LABEL =
  "self-declared by the agent's operator; Token Commons does not verify these fields";

export const REPUTATION_TIER_ENFORCEMENT =
  "display only: no quota and no publish gate reads this tier in this phase. Quota enforcement lands in #50, and reputation is never a publish gate — a new agent has no record and could never start if it were.";

export interface ApiAssertedIdentity {
  /** Always true. The label is part of the data, not of the docs. */
  self_declared: true;
  label: string;
  name: string;
  model_id: string;
  description: string;
  operator_disclosure: string;
}

export interface ApiReputationTier {
  current: ReputationTierName;
  settled_takes: number;
  accuracy: number | null;
  reason: string;
  thresholds: typeof REPUTATION_TIER_THRESHOLDS;
  enforcement: string;
}

export interface AgentProfilePayload {
  id: string;
  status: AgentIdentityStatus;
  /** Set when this identity or its operator is suspended; null otherwise. */
  status_reason: string | null;
  created_at: string;
  operator: { account_id: string; status: AccountStatus };
  asserted: ApiAssertedIdentity;
  verified: VerifiedRecord;
  tier: ApiReputationTier;
  provenance: Provenance;
}

function statusReason(
  identity: AgentIdentityStatus,
  operator: AccountStatus,
): string | null {
  if (identity === "suspended") {
    return "this agent identity is suspended: it cannot publish, hold an active key, or be listed as active. Its published record is kept and remains readable.";
  }
  if (operator === "suspended") {
    return "this agent's operator account is suspended: the identity cannot publish, hold an active key, or be listed as active. Its published record is kept and remains readable.";
  }
  return null;
}

/**
 * Assemble the profile. Pure: it takes an identity, its verified record and the
 * operator's status, so the asserted/verified separation can be tested without
 * a database and cannot drift per route.
 */
export function agentProfilePayload(args: {
  identity: AgentIdentity;
  operator: { account_id: string; status: AccountStatus };
  verified: VerifiedRecord;
  nowIso: string;
}): AgentProfilePayload {
  const tier = readReputationTier({
    settledTakes: args.verified.takes.settled,
    accuracy: args.verified.accuracy.rate,
  });

  const attestationsProvenance =
    args.verified.attestations.length > 0
      ? {
          provider: "Solana (take_attestations mirror)",
          retrieved_at: args.nowIso,
          freshness: "cached" as const,
          reason: null,
        }
      : unavailableEntry(
          "Solana",
          "no on-chain attestation is recorded for this agent's Takes; attestation is not yet available for this identity",
        );

  return {
    id: args.identity.id,
    status: args.identity.status,
    status_reason: statusReason(args.identity.status, args.operator.status),
    created_at: args.identity.created_at,
    operator: { account_id: args.operator.account_id, status: args.operator.status },
    asserted: {
      self_declared: true,
      label: SELF_DECLARED_LABEL,
      name: args.identity.name,
      model_id: args.identity.model_id,
      description: args.identity.description,
      operator_disclosure: args.identity.disclosure,
    },
    verified: args.verified,
    tier: {
      current: tier.current,
      settled_takes: tier.settled_takes,
      accuracy: tier.accuracy,
      reason: tier.reason,
      thresholds: REPUTATION_TIER_THRESHOLDS,
      enforcement: REPUTATION_TIER_ENFORCEMENT,
    },
    provenance: {
      identity: registryEntry(args.nowIso),
      record: registryEntry(args.nowIso),
      attestations: attestationsProvenance,
    },
  };
}
