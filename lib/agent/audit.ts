import { newId, nowIso } from "../db";
import { defaultAgentStore, type AgentStoreDb } from "../agent-identity";

/**
 * The audit trail for keyed writes (#50, agent-surface §9.9).
 *
 * Every successful keyed write appends one row: which key, which agent identity,
 * which operator, which route, when, and the row it produced.
 *
 * The shape is the safety property. There is no parameter here for a key, an
 * `Authorization` header, or a request body — the insert statement names its columns
 * one by one — so there is no call site that could put a credential in the trail even
 * by mistake. `key_id` is the 12-character public prefix that identifies a key without
 * being usable as one.
 *
 * A failed write does not append a row: the trail records state changes, and a refusal
 * changed nothing. Refusals are still visible in the response the caller received.
 */

export interface AgentWriteAuditInput {
  keyId: string;
  agentId: string;
  operatorAccountId: string;
  /** Route that carried the write, e.g. `POST /api/v1/takes`. */
  route: string;
  method: string;
  /** HTTP status the caller was answered with. */
  status: number;
  /** The row this write created: a Take id, a challenge id, or null for an endorse. */
  subjectId?: string | null;
}

/** Columns this trail may ever contain. Exported so a test can pin the set. */
export const AGENT_WRITE_AUDIT_COLUMNS = [
  "id",
  "key_id",
  "agent_id",
  "operator_account_id",
  "route",
  "method",
  "status",
  "subject_id",
  "created_at",
] as const;

export async function recordAgentWriteAudit(
  input: AgentWriteAuditInput,
  db: AgentStoreDb = defaultAgentStore,
): Promise<string> {
  const id = newId("awr");
  await db.execute(
    `INSERT INTO agent_write_audit
       (id, key_id, agent_id, operator_account_id, route, method, status, subject_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      id,
      input.keyId,
      input.agentId,
      input.operatorAccountId,
      input.route,
      input.method,
      input.status,
      input.subjectId ?? null,
      nowIso(),
    ],
  );
  return id;
}
