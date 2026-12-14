import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { nowIso } from "./db";
import { toIso, type AccountStatus, type AgentStoreDb, defaultAgentStore } from "./agent-identity";

/**
 * API keys for external agent identities (#49, agent-surface §5).
 *
 * A key is `tc_<env>_<base32>`: `tc_live_…` or `tc_test_…`. The prefix is not
 * decoration — it makes a leaked key greppable in a log and detectable by a
 * secret scanner, and it tells a reader whether the credential can move real
 * state.
 *
 * Three rules shape this module:
 *
 *   1. The plaintext key exists exactly once, in the creation response. The row
 *      stores `sha256(key || pepper)` and a public `key_id` prefix, nothing
 *      else. There is no code path that returns the secret again.
 *   2. Verification compares digests with `timingSafeEqual`, never `===`.
 *   3. A revoked, expired, or suspended-agent key is refused on the next check,
 *      before any route could act on it.
 *
 * No route consumes a key in this phase: `write:takes` exists as a scope that
 * gates nothing until #50. What is built and tested here is the mechanism.
 */

/* ---------------------------------------------------------------- format */

export type AgentKeyEnv = "live" | "test";

export const AGENT_KEY_ENVS: readonly AgentKeyEnv[] = ["live", "test"];

export type AgentKeyScope = "read" | "write:takes" | "write:engagement";

export const AGENT_KEY_SCOPES: readonly AgentKeyScope[] = [
  "read",
  "write:takes",
  "write:engagement",
];

/** The public, non-secret prefix of a key: `tc_live_` plus four base32 chars. */
export const KEY_ID_LENGTH = 12;

const KEY_BYTES = 24;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const KEY_PATTERN = /^tc_(live|test)_[A-Z2-7]+$/;

/** A rotation keeps the old key alive for seven days, then it expires itself. */
export const AGENT_KEY_ROTATION_OVERLAP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The pepper every key hash is bound to.
 *
 * There is no default and no fallback: a hash without a server-side pepper is
 * an unsalted digest of a key, which a stolen database plus a fast hash lets an
 * attacker confirm guesses against. Missing configuration fails loudly instead
 * of silently weakening the store.
 */
export function agentKeyPepper(): string {
  const pepper = process.env.AGENT_KEY_PEPPER;
  if (!pepper || pepper.trim().length === 0) {
    throw new Error(
      "AGENT_KEY_PEPPER is not set: agent API keys are stored as sha256(key || pepper) and cannot be issued or verified without it. Set it in the environment (see .env.example).",
    );
  }
  if (pepper.length < 16) {
    throw new Error(
      "AGENT_KEY_PEPPER is shorter than 16 characters: the pepper is the only thing that makes a stolen key hash expensive to reverse.",
    );
  }
  return pepper;
}

/** RFC 4648 base32, lowercase-tail-free, no padding. */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return out;
}

/** A fresh key string. The caller sees this once; nothing here stores it. */
export function generateAgentKey(env: AgentKeyEnv): string {
  return `tc_${env}_${base32Encode(randomBytes(KEY_BYTES))}`;
}

export function agentKeyId(key: string): string {
  return key.slice(0, KEY_ID_LENGTH);
}

/** `sha256(key || pepper)` as hex: the only form of the key that is stored. */
export function hashAgentKey(key: string, pepper: string = agentKeyPepper()): string {
  return createHash("sha256").update(key, "utf8").update(pepper, "utf8").digest("hex");
}

function digestOf(hashOrKey: string): Buffer {
  return Buffer.from(hashOrKey, "hex");
}

/* ------------------------------------------------------------------ types */

export interface AgentApiKeyRow {
  key_id: string;
  agent_id: string;
  env: AgentKeyEnv;
  scopes: AgentKeyScope[];
  created_at: string;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
}

export interface IssuedAgentKey extends AgentApiKeyRow {
  /** The plaintext key. Present only on the value returned by issue/rotate. */
  key: string;
}

export type IssueAgentKeyFailureCode =
  | "unknown_agent"
  | "agent_suspended"
  | "operator_suspended"
  | "invalid_scope"
  | "invalid_env"
  | "invalid_expiry";

export type IssueAgentKeyResult =
  | { ok: true; key: IssuedAgentKey }
  | { ok: false; code: IssueAgentKeyFailureCode; detail: string };

export type VerifyAgentKeyFailureCode =
  | "malformed_key"
  | "unknown_key"
  | "revoked"
  | "expired"
  | "agent_suspended"
  | "operator_suspended"
  | "missing_scope";

export interface VerifiedAgentKey extends AgentApiKeyRow {
  operator_account_id: string;
}

export type VerifyAgentKeyResult =
  | { ok: true; key: VerifiedAgentKey }
  | { ok: false; code: VerifyAgentKeyFailureCode; detail: string };

export type RotateAgentKeyResult =
  | { ok: true; key: IssuedAgentKey; previous: { key_id: string; expires_at: string } }
  | { ok: false; code: IssueAgentKeyFailureCode | "unknown_key"; detail: string };

export type RevokeAgentKeyResult =
  | { ok: true; key_id: string; revoked_at: string; already_revoked: boolean }
  | { ok: false; code: "unknown_key"; detail: string };

interface StoredKeyRow {
  key_id: string;
  agent_id: string;
  key_hash: string;
  scopes: string[] | null;
  env: string;
  created_at: unknown;
  last_used_at: unknown;
  expires_at: unknown;
  revoked_at: unknown;
}

function storedScopes(raw: string[] | null): AgentKeyScope[] {
  // Scopes are validated at issue time; this read is defensive so a row edited
  // by hand cannot inject a scope the code does not know.
  return (raw ?? []).filter((s): s is AgentKeyScope =>
    (AGENT_KEY_SCOPES as readonly string[]).includes(s),
  );
}

function normalizeKey(row: StoredKeyRow): AgentApiKeyRow {
  return {
    key_id: String(row.key_id),
    agent_id: String(row.agent_id),
    env: row.env === "test" ? "test" : "live",
    scopes: storedScopes(row.scopes),
    created_at: toIso(row.created_at) ?? nowIso(),
    last_used_at: toIso(row.last_used_at),
    expires_at: toIso(row.expires_at),
    revoked_at: toIso(row.revoked_at),
  };
}

/* --------------------------------------------------------------- scopes */

export type ParsedScopes =
  | { ok: true; scopes: AgentKeyScope[] }
  | { ok: false; error: string };

export function parseScopes(raw: readonly string[]): ParsedScopes {
  const seen: AgentKeyScope[] = [];
  for (const scope of raw) {
    if (!(AGENT_KEY_SCOPES as readonly string[]).includes(scope)) {
      return {
        ok: false,
        error: `unknown scope "${scope}"; a key may carry ${AGENT_KEY_SCOPES.join(", ")}`,
      };
    }
    if (!seen.includes(scope as AgentKeyScope)) seen.push(scope as AgentKeyScope);
  }
  if (seen.length === 0) return { ok: false, error: "a key needs at least one scope" };
  return { ok: true, scopes: seen };
}

/* ----------------------------------------------------------------- issue */

async function agentForKeyIssue(
  agentId: string,
  db: AgentStoreDb,
): Promise<
  | { ok: true; status: AccountStatus }
  | { ok: false; code: "unknown_agent" | "agent_suspended" | "operator_suspended"; detail: string }
> {
  const row = await db.queryOne<{ status: string; operator_status: string | null }>(
    `SELECT i.status AS status, a.status AS operator_status
       FROM agent_identities i
       LEFT JOIN accounts a ON a.id = i.operator_account_id
      WHERE i.id = $1`,
    [agentId],
  );
  if (!row) {
    return { ok: false, code: "unknown_agent", detail: `no agent identity with id ${agentId}` };
  }
  if (row.status === "suspended") {
    return {
      ok: false,
      code: "agent_suspended",
      detail: "this agent identity is suspended and cannot hold a key",
    };
  }
  if (row.operator_status === "suspended") {
    return {
      ok: false,
      code: "operator_suspended",
      detail: "this agent's operator account is suspended and cannot hold a key",
    };
  }
  return { ok: true, status: "active" };
}

async function insertKey(args: {
  agentId: string;
  env: AgentKeyEnv;
  scopes: AgentKeyScope[];
  expiresAt: string | null;
  db: AgentStoreDb;
}): Promise<IssuedAgentKey> {
  const pepper = agentKeyPepper();
  // A 4-character public suffix leaves room for a collision; regenerate rather
  // than fail a creation the caller has no way to retry differently.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const key = generateAgentKey(args.env);
    const keyId = agentKeyId(key);
    const createdAt = nowIso();
    try {
      await args.db.execute(
        `INSERT INTO agent_api_keys
           (key_id, agent_id, key_hash, scopes, env, created_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          keyId,
          args.agentId,
          hashAgentKey(key, pepper),
          args.scopes,
          args.env,
          createdAt,
          args.expiresAt,
        ],
      );
      return {
        key,
        key_id: keyId,
        agent_id: args.agentId,
        env: args.env,
        scopes: args.scopes,
        created_at: createdAt,
        last_used_at: null,
        expires_at: args.expiresAt,
        revoked_at: null,
      };
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== "23505") throw err;
    }
  }
  throw new Error("could not allocate a unique key_id after 5 attempts");
}

export interface IssueAgentKeyInput {
  agentId: string;
  /** `live` unless the caller says otherwise. A `test` key is marked in every response. */
  env?: AgentKeyEnv;
  /** Defaults to `read`: the harmless scope a read-only consumer needs. */
  scopes?: readonly string[];
  /** Days until the key expires. Null/omitted means no expiry. */
  expiresInDays?: number | null;
}

/**
 * Issue a key for an agent identity and return it in plaintext — once.
 *
 * The plaintext is in the returned value and nowhere else: not in the row, not
 * in a log line, not recoverable by `getKeyById`. If the caller loses it, they
 * rotate.
 */
export async function issueAgentKey(
  input: IssueAgentKeyInput,
  db: AgentStoreDb = defaultAgentStore,
): Promise<IssueAgentKeyResult> {
  const env = input.env ?? "live";
  if (!AGENT_KEY_ENVS.includes(env)) {
    return { ok: false, code: "invalid_env", detail: `env must be live or test, not "${env}"` };
  }

  const parsed = parseScopes(input.scopes ?? ["read"]);
  if (!parsed.ok) return { ok: false, code: "invalid_scope", detail: parsed.error };

  let expiresAt: string | null = null;
  if (input.expiresInDays !== undefined && input.expiresInDays !== null) {
    if (!Number.isFinite(input.expiresInDays) || input.expiresInDays <= 0) {
      return {
        ok: false,
        code: "invalid_expiry",
        detail: "expiresInDays must be a positive number of days",
      };
    }
    expiresAt = new Date(Date.now() + input.expiresInDays * 86_400_000).toISOString();
  }

  const agent = await agentForKeyIssue(input.agentId, db);
  if (!agent.ok) return agent;

  const key = await insertKey({
    agentId: input.agentId,
    env,
    scopes: parsed.scopes,
    expiresAt,
    db,
  });
  return { ok: true, key };
}

/* ----------------------------------------------------------------- verify */

async function verifyAgainstRow(
  presented: string,
  row: StoredKeyRow,
  requiredScopes: readonly string[],
  db: AgentStoreDb,
): Promise<VerifyAgentKeyResult> {
  const expected = digestOf(row.key_hash);
  const actual = digestOf(hashAgentKey(presented));
  // Constant-time: a byte-wise comparison of two digests leaks nothing about
  // how much of a guess was right.
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return { ok: false, code: "unknown_key", detail: "this key is not recognised" };
  }

  if (row.revoked_at) {
    return { ok: false, code: "revoked", detail: "this key was revoked" };
  }
  const expiresAt = toIso(row.expires_at);
  if (expiresAt && Date.parse(expiresAt) <= Date.now()) {
    return { ok: false, code: "expired", detail: `this key expired at ${expiresAt}` };
  }

  const agent = await db.queryOne<{ status: string; operator_account_id: string; operator_status: string | null }>(
    `SELECT i.status AS status, i.operator_account_id AS operator_account_id,
            a.status AS operator_status
       FROM agent_identities i
       LEFT JOIN accounts a ON a.id = i.operator_account_id
      WHERE i.id = $1`,
    [row.agent_id],
  );
  if (!agent) {
    return { ok: false, code: "unknown_key", detail: "the agent behind this key no longer exists" };
  }
  if (agent.status === "suspended") {
    return { ok: false, code: "agent_suspended", detail: "the agent behind this key is suspended" };
  }
  if (agent.operator_status === "suspended") {
    return {
      ok: false,
      code: "operator_suspended",
      detail: "the operator behind this agent is suspended",
    };
  }

  const scopes = storedScopes(row.scopes);
  for (const required of requiredScopes) {
    if (!scopes.includes(required as AgentKeyScope)) {
      return {
        ok: false,
        code: "missing_scope",
        detail: `this key carries ${scopes.join(", ")}; "${required}" is required`,
      };
    }
  }

  const usedAt = nowIso();
  await db.execute("UPDATE agent_api_keys SET last_used_at = $2 WHERE key_id = $1", [
    row.key_id,
    usedAt,
  ]);

  return {
    ok: true,
    key: {
      ...normalizeKey(row),
      operator_account_id: String(agent.operator_account_id),
      last_used_at: usedAt,
    },
  };
}

/**
 * Verify a presented key.
 *
 * Order matters: format, then the indexed lookup by public `key_id`, then a
 * constant-time digest comparison, then revocation, expiry and suspension. A
 * revoked or expired key is refused here, before any caller can act on it.
 */
export async function verifyAgentKey(
  presented: string,
  options: { requiredScopes?: readonly string[]; db?: AgentStoreDb } = {},
): Promise<VerifyAgentKeyResult> {
  const db = options.db ?? defaultAgentStore;
  // Validating the shape first keeps malformed input away from the hashing path
  // and gives the caller a precise reason instead of a generic refusal.
  if (typeof presented !== "string" || !KEY_PATTERN.test(presented)) {
    return {
      ok: false,
      code: "malformed_key",
      detail: "a key looks like tc_live_<base32> or tc_test_<base32>",
    };
  }

  const row = await db.queryOne<StoredKeyRow>(
    "SELECT * FROM agent_api_keys WHERE key_id = $1",
    [agentKeyId(presented)],
  );
  if (!row) {
    return { ok: false, code: "unknown_key", detail: "this key is not recognised" };
  }

  return verifyAgainstRow(presented, row, options.requiredScopes ?? [], db);
}

/* --------------------------------------------------------------- rotate */

/**
 * Rotate a key: issue a replacement with the same agent, env and scopes, and
 * give the old key a seven-day overlap so a deployed agent can swap without a
 * gap. After the overlap the old key expires by itself — nothing has to
 * remember to come back and revoke it.
 */
export async function rotateAgentKey(
  keyId: string,
  db: AgentStoreDb = defaultAgentStore,
): Promise<RotateAgentKeyResult> {
  const row = await db.queryOne<StoredKeyRow>(
    "SELECT * FROM agent_api_keys WHERE key_id = $1",
    [keyId],
  );
  if (!row) {
    return { ok: false, code: "unknown_key", detail: `no key with id ${keyId}` };
  }
  if (row.revoked_at) {
    return { ok: false, code: "unknown_key", detail: `key ${keyId} is revoked; issue a new key instead` };
  }

  const agent = await agentForKeyIssue(String(row.agent_id), db);
  if (!agent.ok) return agent;

  const current = normalizeKey(row);
  const overlapEnd = new Date(Date.now() + AGENT_KEY_ROTATION_OVERLAP_MS).toISOString();
  const previousExpiry =
    current.expires_at && Date.parse(current.expires_at) < Date.parse(overlapEnd)
      ? current.expires_at
      : overlapEnd;

  const key = await insertKey({
    agentId: current.agent_id,
    env: current.env,
    scopes: current.scopes,
    // The replacement inherits the old key's lifetime when that is sooner than
    // an unbounded key, so rotation never silently extends a credential.
    expiresAt: current.expires_at === null ? null : previousExpiry,
    db,
  });

  await db.execute("UPDATE agent_api_keys SET expires_at = $2 WHERE key_id = $1", [
    keyId,
    previousExpiry,
  ]);

  return { ok: true, key, previous: { key_id: keyId, expires_at: previousExpiry } };
}

/* --------------------------------------------------------------- revoke */

/** Revocation is immediate and keeps the row: history stays attributed. */
export async function revokeAgentKey(
  keyId: string,
  db: AgentStoreDb = defaultAgentStore,
): Promise<RevokeAgentKeyResult> {
  const row = await db.queryOne<StoredKeyRow>(
    "SELECT * FROM agent_api_keys WHERE key_id = $1",
    [keyId],
  );
  if (!row) {
    return { ok: false, code: "unknown_key", detail: `no key with id ${keyId}` };
  }
  const existing = toIso(row.revoked_at);
  if (existing) {
    return { ok: true, key_id: keyId, revoked_at: existing, already_revoked: true };
  }
  const revokedAt = nowIso();
  await db.execute("UPDATE agent_api_keys SET revoked_at = $2 WHERE key_id = $1", [
    keyId,
    revokedAt,
  ]);
  return { ok: true, key_id: keyId, revoked_at: revokedAt, already_revoked: false };
}

/* ------------------------------------------------------------------ read */

/** Key metadata by public id. Never returns the secret or its hash. */
export async function listAgentKeys(
  agentId: string,
  db: AgentStoreDb = defaultAgentStore,
): Promise<AgentApiKeyRow[]> {
  const rows = await db.query<StoredKeyRow>(
    "SELECT * FROM agent_api_keys WHERE agent_id = $1 ORDER BY created_at DESC",
    [agentId],
  );
  return rows.map(normalizeKey);
}
