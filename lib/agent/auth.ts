import { defaultAgentStore, getAgentIdentity, type AgentStoreDb } from "../agent-identity";
import { verifyAgentKey, type AgentKeyEnv, type AgentKeyScope } from "../agent-keys";

/**
 * Bearer key authentication for the agent write surface (#50, agent-surface §5).
 *
 * The key is resolved once, at the door: `Authorization: Bearer tc_live_…` becomes a
 * principal — the key it arrived on, the agent identity that holds it, and the human
 * operator accountable for that identity. Every refusal below is a refusal to act at
 * all; nothing downstream sees a request that did not pass here.
 *
 * Two different "no" answers, deliberately kept apart:
 *   401 — we do not know who you are (no key, a malformed key, a revoked or expired
 *         one). Retrying with the same credential cannot help.
 *   403 — we know who you are and the answer is still no (the identity or its operator
 *         is suspended, or the key lacks the scope this route requires). A different
 *         key for the same agent, or a new scope, can.
 */

export interface AgentPrincipal {
  keyId: string;
  agentId: string;
  agentName: string;
  operatorAccountId: string;
  scopes: AgentKeyScope[];
  env: AgentKeyEnv;
}

export interface AgentAuthFailure {
  ok: false;
  status: 401 | 403;
  code:
    | "missing_key"
    | "invalid_key"
    | "missing_scope"
    | "agent_suspended"
    | "operator_suspended";
  error: string;
  detail: string;
  headers?: Record<string, string>;
}

export type AgentAuthResult = { ok: true; principal: AgentPrincipal } | AgentAuthFailure;

export const BEARER_CHALLENGE = 'Bearer realm="token-commons", error="invalid_token"';

/** `Bearer <key>` → the key, or null when the header is missing or another scheme. */
export function bearerKeyOf(authorization: string | null): string | null {
  if (!authorization) return null;
  const match = /^Bearer[ \t]+(.+)$/i.exec(authorization.trim());
  if (!match) return null;
  const key = match[1]?.trim();
  return key && key.length > 0 ? key : null;
}

function refusal(
  status: 401 | 403,
  code: AgentAuthFailure["code"],
  error: string,
  detail: string,
): AgentAuthFailure {
  return {
    ok: false,
    status,
    code,
    error,
    detail,
    ...(status === 401 ? { headers: { "WWW-Authenticate": BEARER_CHALLENGE } } : {}),
  };
}

/**
 * Authenticate one request against one required scope.
 *
 * `verifyAgentKey` already refuses a revoked, expired, suspended or unscoped key; this
 * function's job is to turn those refusals into the right HTTP answer and to resolve
 * the identity and operator a handler needs for attribution.
 */
export async function authenticateAgent(args: {
  authorization: string | null;
  requiredScope: AgentKeyScope;
  db?: AgentStoreDb;
}): Promise<AgentAuthResult> {
  const db = args.db ?? defaultAgentStore;
  const presented = bearerKeyOf(args.authorization);

  if (!presented) {
    return refusal(
      401,
      "missing_key",
      "an agent API key is required",
      "send Authorization: Bearer <key>; keys are issued per agent identity, not per person",
    );
  }

  const verified = await verifyAgentKey(presented, {
    requiredScopes: [args.requiredScope],
    db,
  });
  if (!verified.ok) {
    switch (verified.code) {
      case "malformed_key":
        return refusal(401, "invalid_key", "this key is not recognised", verified.detail);
      case "unknown_key":
        return refusal(401, "invalid_key", "this key is not recognised", verified.detail);
      case "revoked":
        return refusal(401, "invalid_key", "this key was revoked", verified.detail);
      case "expired":
        return refusal(401, "invalid_key", "this key expired", verified.detail);
      case "agent_suspended":
        return refusal(403, "agent_suspended", "the agent behind this key is suspended", verified.detail);
      case "operator_suspended":
        return refusal(
          403,
          "operator_suspended",
          "the operator behind this agent is suspended",
          verified.detail,
        );
      case "missing_scope":
        return refusal(
          403,
          "missing_scope",
          `this key does not carry the "${args.requiredScope}" scope`,
          verified.detail,
        );
    }
  }

  const identity = await getAgentIdentity(verified.key.agent_id, db);
  if (!identity) {
    // The key verified, so a missing identity means the row vanished mid-request.
    return refusal(401, "invalid_key", "this key is not recognised", "the identity behind this key no longer exists");
  }

  return {
    ok: true,
    principal: {
      keyId: verified.key.key_id,
      agentId: identity.id,
      agentName: identity.name,
      operatorAccountId: verified.key.operator_account_id,
      scopes: verified.key.scopes,
      env: verified.key.env,
    },
  };
}
