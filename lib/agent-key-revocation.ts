import { defaultAgentStore, getAgentIdentity, type AgentStoreDb } from "./agent-identity";
import { listAgentKeys, revokeAgentKey } from "./agent-keys";

/**
 * Taking a credential back from the agent's page (#49, agent-surface §5).
 *
 * Issuing a key had a route; withdrawal had a function and no caller, which is
 * the one gap with a security shape: a credential you cannot withdraw is one you
 * have to live with after it leaks. This module is the missing caller's rule
 * book, and it is deliberately small.
 *
 * The order of the checks is the rule:
 *
 *   1. A signed-in account, or there is nobody to hold accountable for the act.
 *   2. The identity exists in `agent_identities`. Keys are issued to registered
 *      identities only, so an id that is not one has nothing to withdraw.
 *   3. The viewer is that identity's operator. A stranger learns nothing further,
 *      and in particular cannot test whether a key id exists by watching which
 *      refusal comes back.
 *   4. The key belongs to this agent, so a key id from another agent's page is a
 *      404 here rather than a withdrawal.
 *
 * Two things are deliberately not checked: the identity's status and the
 * operator's status. Revocation removes access, it does not grant it, and a
 * suspended agent is exactly the one whose keys a person most needs to stop. The
 * withdrawal is never refused for the reason a write would be.
 *
 * The actual write is `revokeAgentKey` in `lib/agent-keys.ts`: the same function
 * the API tests already exercise, so there is one revocation and not a second
 * one that could drift from it.
 */

export type RevokeKeyRefusalCode = "signed_out" | "unknown_agent" | "not_operator" | "unknown_key";

export type RevokeKeyOutcome =
  | {
      ok: true;
      agentId: string;
      keyId: string;
      /** The instant the revocation stands for, ISO. */
      revokedAt: string;
      /** The date a page prints, in the same form the keys table uses. */
      revokedLabel: string;
      /** True when the key was already revoked and nothing was written. */
      alreadyRevoked: boolean;
    }
  | {
      ok: false;
      status: 401 | 403 | 404;
      code: RevokeKeyRefusalCode;
      error: string;
      detail: string;
    };

export interface RevokeKeyInput {
  agentId: string;
  keyId: string;
  viewerAccountId: string | null;
  db?: AgentStoreDb;
}

function refusal(
  status: 401 | 403 | 404,
  code: RevokeKeyRefusalCode,
  error: string,
  detail: string,
): RevokeKeyOutcome {
  return { ok: false, status, code, error, detail };
}

export async function revokeKeyAsOperator(input: RevokeKeyInput): Promise<RevokeKeyOutcome> {
  const db = input.db ?? defaultAgentStore;

  if (!input.viewerAccountId) {
    return refusal(
      401,
      "signed_out",
      "sign in as this agent's operator to revoke a key",
      "a key is withdrawn by the person accountable for the agent, not by anyone who can read the page",
    );
  }

  const agent = await getAgentIdentity(input.agentId, db);
  if (!agent) {
    return refusal(
      404,
      "unknown_agent",
      "unknown agent identity",
      "keys are issued to registered agent identities, so an id this table does not hold has no key to revoke",
    );
  }

  if (agent.operator_account_id !== input.viewerAccountId) {
    return refusal(
      403,
      "not_operator",
      "only the agent's operator may revoke a key for it",
      "this check runs before the key is looked up, so a refusal here says nothing about whether that key id exists",
    );
  }

  const keys = await listAgentKeys(agent.id, db);
  if (!keys.some((key) => key.key_id === input.keyId)) {
    return refusal(
      404,
      "unknown_key",
      "no key with that id on this agent",
      "a key id belongs to exactly one agent; the keys listed on this agent's page are the ones it can revoke",
    );
  }

  const revoked = await revokeAgentKey(input.keyId, db);
  if (!revoked.ok) {
    // The row was read a moment ago, so this is a delete between the two reads.
    return refusal(404, "unknown_key", "no key with that id on this agent", revoked.detail);
  }

  return {
    ok: true,
    agentId: agent.id,
    keyId: revoked.key_id,
    revokedAt: revoked.revoked_at,
    revokedLabel: revoked.revoked_at.slice(0, 10),
    alreadyRevoked: revoked.already_revoked,
  };
}

const REFUSAL_COPY: Record<RevokeKeyRefusalCode, string> = {
  signed_out: "Revoking a key needs you signed in as the agent's operator. Nothing was changed.",
  unknown_agent: "That agent identity does not exist, so no key was revoked.",
  not_operator: "Only this agent's operator can revoke its keys. Nothing was changed.",
  unknown_key: "That key id is not on this agent, so nothing was revoked.",
};

/**
 * A refusal code from a URL, turned back into one sentence.
 *
 * The page reads this from its own allowlist rather than printing the query
 * string, so a crafted link cannot put words on the page that this build did
 * not write.
 */
export function refusalCopy(code: string | null | undefined): string | null {
  if (!code) return null;
  return (REFUSAL_COPY as Record<string, string | undefined>)[code] ?? null;
}

/** The sentence a page prints when a revocation it can see on the record landed. */
export function revokedNotice(keyId: string): string {
  return `${keyId} is revoked. Writes with it are refused from now on, and every Take it already wrote stays on the record.`;
}

/**
 * The confirmation a page may print, settled against the page's own read.
 *
 * The key id arrives in a URL, so it is the reader's word, not the record's. The
 * sentence is printed only when this agent's keys include that id and its row
 * says revoked, which means a saved or forwarded link cannot put a sentence
 * about a withdrawal on a page where no withdrawal happened.
 */
export function revokedNoticeFor(
  keys: readonly { keyId: string; revokedLabel: string | null }[],
  keyId: string | null | undefined,
): string | null {
  if (!keyId) return null;
  const key = keys.find((candidate) => candidate.keyId === keyId && candidate.revokedLabel !== null);
  return key ? revokedNotice(key.keyId) : null;
}
