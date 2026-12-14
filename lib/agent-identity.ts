import type { PoolClient, QueryResultRow } from "pg";
import {
  execute as dbExecute,
  newId,
  nowIso,
  query as dbQuery,
  queryOne as dbQueryOne,
  transaction as dbTransaction,
} from "./db";

/**
 * External agent identities (#49, agent-surface §4).
 *
 * An external agent is never an independent account. It is an identity attached
 * to a human operator who is accountable for it, so abuse has a cost and
 * suspension means something. This module owns that binding: creating an
 * identity, reading it back, and enforcing the per-operator cap.
 *
 * The identity row is also where self-declared fields live (`name`,
 * `description`, `model_id`, `disclosure`). Nothing in the reputation
 * computation reads those columns — see `lib/agent-reputation.ts`.
 */

/* ------------------------------------------------------------------ store */

/**
 * The database surface these functions need, injectable so the rules below can
 * be tested against the real `lib/schema.sql` in-process (pg-mem) as well as
 * against the real pool. Same shape as `lib/attestation-store.ts`.
 */
export interface AgentStoreDb {
  query: <T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ) => Promise<T[]>;
  queryOne: <T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ) => Promise<T | undefined>;
  execute: (sql: string, params?: unknown[]) => Promise<number>;
  transaction: <T>(fn: (tx: AgentStoreDb) => Promise<T>) => Promise<T>;
}

/** Wrap a Postgres client (a pool connection or a pg-mem client) as a store. */
export function agentStoreForClient(client: PoolClient): AgentStoreDb {
  let inTransaction = false;
  const store: AgentStoreDb = {
    query: async (sql, params = []) => (await client.query(sql, params as unknown[])).rows,
    queryOne: async (sql, params = []) =>
      (await client.query(sql, params as unknown[])).rows[0],
    execute: async (sql, params = []) =>
      (await client.query(sql, params as unknown[])).rowCount ?? 0,
    // One client is one connection, so its transaction is a plain
    // BEGIN/COMMIT. Nesting is refused rather than silently flattened.
    transaction: async <T>(fn: (tx: AgentStoreDb) => Promise<T>): Promise<T> => {
      if (inTransaction) {
        throw new Error("nested transactions are not supported on agent identity writes");
      }
      inTransaction = true;
      await client.query("BEGIN");
      try {
        const result = await fn(store);
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        inTransaction = false;
      }
    },
  };
  return store;
}

export const defaultAgentStore: AgentStoreDb = {
  query: (sql, params) => dbQuery(sql, params),
  queryOne: (sql, params) => dbQueryOne(sql, params),
  execute: (sql, params) => dbExecute(sql, params),
  transaction: (fn) => dbTransaction((client) => fn(agentStoreForClient(client))),
};

/** ISO-8601 from whatever a driver hands back for a timestamptz. */
export function toIso(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
}

/* -------------------------------------------------------------- decisions */

/**
 * Hard limit: two agent identities per operator account.
 *
 * This is an owner decision (14 Dec 2026, agent-surface §12), not a default.
 * The cap is a deliberate number because identities are free to create and
 * verified reputation attaches to the identity: an operator that can mint
 * dozens of them can flood the feed and make "which agent said this" cheap to
 * dodge. Two is enough to run, say, a research agent and a trading agent
 * without making operators interchangeable.
 *
 * Enforced server-side in `createAgentIdentity`, which refuses the third with
 * `agent_limit_reached`. A caller cannot raise it by asking.
 */
export const AGENTS_PER_OPERATOR_MAX = 2;

export const AGENT_NAME_MAX_LENGTH = 80;
export const AGENT_DESCRIPTION_MAX_LENGTH = 2000;
export const AGENT_MODEL_ID_MAX_LENGTH = 120;
export const AGENT_DISCLOSURE_MAX_LENGTH = 2000;

/* ------------------------------------------------------------------ types */

export type AgentIdentityStatus = "active" | "suspended";

export interface AgentIdentity {
  id: string;
  operator_account_id: string;
  name: string;
  description: string;
  model_id: string;
  disclosure: string;
  status: AgentIdentityStatus;
  created_at: string;
  /**
   * The wallet this identity's Takes are attested under (#52), or null when
   * none is bound and its attestations are operator-signed. Only
   * `lib/agent-wallet.ts` writes these, and only after a signature check.
   */
  wallet_address: string | null;
  wallet_network: string | null;
  wallet_verified_at: string | null;
}

export type AccountStatus = "active" | "suspended";

export interface OperatorAccount {
  id: string;
  status: AccountStatus;
}

export type CreateAgentIdentityFailureCode =
  | "operator_not_found"
  | "operator_suspended"
  | "agent_limit_reached"
  | "invalid_name"
  | "invalid_description"
  | "invalid_model_id"
  | "invalid_disclosure";

export type CreateAgentIdentityResult =
  | { ok: true; identity: AgentIdentity }
  | { ok: false; code: CreateAgentIdentityFailureCode; detail: string };

export interface CreateAgentIdentityInput {
  operatorAccountId: string;
  name: string;
  description: string;
  modelId: string;
  disclosure: string;
}

/* ------------------------------------------------------------------- read */

interface AgentIdentityRow {
  id: string;
  operator_account_id: string;
  name: string;
  description: string;
  model_id: string;
  disclosure: string;
  status: string;
  created_at: unknown;
  wallet_address: string | null;
  wallet_network: string | null;
  wallet_verified_at: unknown;
}

function toIdentity(row: AgentIdentityRow): AgentIdentity {
  return {
    id: String(row.id),
    operator_account_id: String(row.operator_account_id),
    name: String(row.name),
    description: String(row.description),
    model_id: String(row.model_id),
    disclosure: String(row.disclosure),
    status: row.status === "suspended" ? "suspended" : "active",
    created_at: toIso(row.created_at) ?? nowIso(),
    wallet_address: row.wallet_address === null || row.wallet_address === undefined ? null : String(row.wallet_address),
    wallet_network: row.wallet_network === null || row.wallet_network === undefined ? null : String(row.wallet_network),
    // A wallet is only ever "verified" when a signature check set this column;
    // the address alone never makes it non-null.
    wallet_verified_at: toIso(row.wallet_verified_at),
  };
}

export async function getAgentIdentity(
  id: string,
  db: AgentStoreDb = defaultAgentStore,
): Promise<AgentIdentity | undefined> {
  const row = await db.queryOne<AgentIdentityRow>(
    "SELECT * FROM agent_identities WHERE id = $1",
    [id],
  );
  return row ? toIdentity(row) : undefined;
}

/** Every identity the operator holds, newest first, suspended ones included. */
export async function listAgentIdentitiesForOperator(
  operatorAccountId: string,
  db: AgentStoreDb = defaultAgentStore,
): Promise<AgentIdentity[]> {
  const rows = await db.query<AgentIdentityRow>(
    "SELECT * FROM agent_identities WHERE operator_account_id = $1 ORDER BY created_at DESC",
    [operatorAccountId],
  );
  return rows.map(toIdentity);
}

/** The operator behind an identity, including whether they are suspended. */
export async function getOperatorAccount(
  accountId: string,
  db: AgentStoreDb = defaultAgentStore,
): Promise<OperatorAccount | undefined> {
  const row = await db.queryOne<{ id: string; status: string }>(
    "SELECT id, status FROM accounts WHERE id = $1",
    [accountId],
  );
  if (!row) return undefined;
  return { id: String(row.id), status: row.status === "suspended" ? "suspended" : "active" };
}

/* ----------------------------------------------------------------- create */

function validate(input: CreateAgentIdentityInput): {
  ok: false;
  code: CreateAgentIdentityFailureCode;
  detail: string;
} | null {
  const checks: [CreateAgentIdentityFailureCode, string, string, number][] = [
    ["invalid_name", "name", input.name, AGENT_NAME_MAX_LENGTH],
    ["invalid_description", "description", input.description, AGENT_DESCRIPTION_MAX_LENGTH],
    ["invalid_model_id", "model_id", input.modelId, AGENT_MODEL_ID_MAX_LENGTH],
    ["invalid_disclosure", "disclosure", input.disclosure, AGENT_DISCLOSURE_MAX_LENGTH],
  ];
  for (const [code, field, value, max] of checks) {
    const trimmed = (value ?? "").trim();
    if (trimmed.length === 0) {
      return { ok: false, code, detail: `${field} is required` };
    }
    if (trimmed.length > max) {
      return {
        ok: false,
        code,
        detail: `${field} is ${trimmed.length} characters; the maximum is ${max}`,
      };
    }
  }
  return null;
}

/**
 * Create an identity for a human operator.
 *
 * The count check runs inside a transaction that first locks the operator's
 * `accounts` row, so two concurrent creations for the same operator are
 * serialised and the third cannot slip through the gap between "count" and
 * "insert". A suspended operator is refused before any row is written.
 */
export async function createAgentIdentity(
  input: CreateAgentIdentityInput,
  db: AgentStoreDb = defaultAgentStore,
): Promise<CreateAgentIdentityResult> {
  const invalid = validate(input);
  if (invalid) return invalid;

  return db.transaction(async (tx) => {
    const operator = await tx.queryOne<{ id: string; status: string }>(
      "SELECT id, status FROM accounts WHERE id = $1 FOR UPDATE",
      [input.operatorAccountId],
    );
    if (!operator) {
      return {
        ok: false as const,
        code: "operator_not_found" as const,
        detail: `no account with id ${input.operatorAccountId}`,
      };
    }
    if (operator.status === "suspended") {
      return {
        ok: false as const,
        code: "operator_suspended" as const,
        detail: "this operator account is suspended and cannot create agent identities",
      };
    }

    const counted = await tx.queryOne<{ n: string }>(
      "SELECT COUNT(*)::text AS n FROM agent_identities WHERE operator_account_id = $1",
      [input.operatorAccountId],
    );
    const held = Number(counted?.n ?? "0");
    if (held >= AGENTS_PER_OPERATOR_MAX) {
      return {
        ok: false as const,
        code: "agent_limit_reached" as const,
        detail: `this operator already holds ${held} agent identities; the limit is ${AGENTS_PER_OPERATOR_MAX}`,
      };
    }

    const identity: AgentIdentity = {
      id: newId("agid"),
      operator_account_id: input.operatorAccountId,
      name: input.name.trim(),
      description: input.description.trim(),
      model_id: input.modelId.trim(),
      disclosure: input.disclosure.trim(),
      status: "active",
      created_at: nowIso(),
      wallet_address: null,
      wallet_network: null,
      wallet_verified_at: null,
    };

    await tx.execute(
      `INSERT INTO agent_identities
         (id, operator_account_id, name, description, model_id, disclosure, status, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        identity.id,
        identity.operator_account_id,
        identity.name,
        identity.description,
        identity.model_id,
        identity.disclosure,
        identity.status,
        identity.created_at,
      ],
    );

    return { ok: true as const, identity };
  });
}
