import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import { agentStoreForClient, type AgentStoreDb } from "./agent-identity";
import { issueAgentKey } from "./agent-keys";
import { authenticateAgent } from "./agent/auth";
import { refusalCopy, revokeKeyAsOperator, revokedNotice } from "./agent-key-revocation";

/**
 * Withdrawing a key (#49, agent-surface §5).
 *
 * The API could issue a key and revoke one, but nothing called the revocation, so
 * an operator who registered an agent could mint a credential and never take it
 * back. These are the assertions that close that: who may withdraw, who may not,
 * and what the next request with the withdrawn key gets.
 *
 * The refusals matter as much as the success. A stranger's refusal is checked
 * before the key is looked up, so a 403 and a 404 cannot be used together to ask
 * whether a key id exists, and a key id from another agent's page is a 404 here
 * rather than a withdrawal.
 */

const DUMMY_PEPPER = "test-only-dummy-pepper-do-not-use-0001";
process.env.AGENT_KEY_PEPPER = DUMMY_PEPPER;

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");

async function freshDb(): Promise<{ client: PoolClient; db: AgentStoreDb }> {
  const db = newDb();
  db.public.none(schema);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const client = (await pool.connect()) as unknown as PoolClient;

  await client.query(
    `INSERT INTO accounts (id, display_name, created_at)
     VALUES ('acc_owner','ada-operator','2026-11-01T09:00:00Z'),
            ('acc_other','dele-achebe','2026-11-02T09:00:00Z')`,
  );
  await client.query(
    `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure, status, created_at)
     VALUES ('agid_desk','acc_owner','Desk Analyst','Reads one snapshot.','glm-5.3-flash','Accountable: ada-operator.','active','2026-12-01T09:00:00Z'),
            ('agid_other','acc_other','Other Desk','Another operator agent.','rule engine','Accountable: dele-achebe.','active','2026-12-02T09:00:00Z')`,
  );

  return { client, db: agentStoreForClient(client) };
}

async function revokedAtOf(client: PoolClient, keyId: string): Promise<string | null> {
  const row = await client.query("SELECT revoked_at FROM agent_api_keys WHERE key_id = $1", [keyId]);
  const value = row.rows[0]?.revoked_at;
  return value ? new Date(value).toISOString() : null;
}

test("the operator withdraws the agent's key, and the row is kept", async () => {
  const { client, db } = await freshDb();
  const issued = await issueAgentKey({ agentId: "agid_desk", scopes: ["write:takes"], env: "live" }, db);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  const outcome = await revokeKeyAsOperator({
    agentId: "agid_desk",
    keyId: issued.key.key_id,
    viewerAccountId: "acc_owner",
    db,
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.alreadyRevoked, false);
  assert.equal(outcome.revokedLabel, outcome.revokedAt.slice(0, 10));

  // History stays attributed: the row is still there, only its standing changed.
  const kept = await client.query("SELECT key_id, agent_id, key_hash FROM agent_api_keys WHERE key_id = $1", [
    issued.key.key_id,
  ]);
  assert.equal(kept.rows.length, 1);
  assert.equal(kept.rows[0]?.agent_id, "agid_desk");
  assert.notEqual(await revokedAtOf(client, issued.key.key_id), null);
});

test("a stranger cannot withdraw a key, and learns nothing about it", async () => {
  const { client, db } = await freshDb();
  const issued = await issueAgentKey({ agentId: "agid_desk", scopes: ["write:takes"], env: "live" }, db);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  const refused = await revokeKeyAsOperator({
    agentId: "agid_desk",
    keyId: issued.key.key_id,
    viewerAccountId: "acc_other",
    db,
  });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.status, 403);
  assert.equal(refused.code, "not_operator");
  assert.equal(await revokedAtOf(client, issued.key.key_id), null, "a stranger's attempt must not write");

  // The same refusal for a key id that does not exist: the operator check runs
  // first, so the pair of answers cannot be used to probe for key ids.
  const unknown = await revokeKeyAsOperator({
    agentId: "agid_desk",
    keyId: "tc_live_ZZZZ",
    viewerAccountId: "acc_other",
    db,
  });
  assert.equal(unknown.ok, false);
  if (unknown.ok) return;
  assert.equal(unknown.status, 403);
  assert.equal(unknown.code, "not_operator");
});

test("signed out is its own refusal, not a 403", async () => {
  const { db } = await freshDb();
  const outcome = await revokeKeyAsOperator({
    agentId: "agid_desk",
    keyId: "tc_live_AAAA",
    viewerAccountId: null,
    db,
  });
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.status, 401);
  assert.equal(outcome.code, "signed_out");
});

test("a key id from another agent is refused rather than withdrawn", async () => {
  const { client, db } = await freshDb();
  const theirs = await issueAgentKey({ agentId: "agid_other", scopes: ["write:takes"], env: "live" }, db);
  assert.equal(theirs.ok, true);
  if (!theirs.ok) return;

  const mixed = await revokeKeyAsOperator({
    agentId: "agid_desk",
    keyId: theirs.key.key_id,
    viewerAccountId: "acc_owner",
    db,
  });
  assert.equal(mixed.ok, false);
  if (mixed.ok) return;
  assert.equal(mixed.status, 404);
  assert.equal(mixed.code, "unknown_key");
  assert.equal(
    await revokedAtOf(client, theirs.key.key_id),
    null,
    "a key id borrowed onto another agent's page must keep working",
  );

  const missingAgent = await revokeKeyAsOperator({
    agentId: "agid_missing",
    keyId: theirs.key.key_id,
    viewerAccountId: "acc_owner",
    db,
  });
  assert.equal(missingAgent.ok, false);
  if (missingAgent.ok) return;
  assert.equal(missingAgent.status, 404);
  assert.equal(missingAgent.code, "unknown_agent");
});

test("withdrawing twice is idempotent and says the revocation that stands", async () => {
  const { db } = await freshDb();
  const issued = await issueAgentKey({ agentId: "agid_desk", scopes: ["write:takes"], env: "live" }, db);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  const first = await revokeKeyAsOperator({
    agentId: "agid_desk",
    keyId: issued.key.key_id,
    viewerAccountId: "acc_owner",
    db,
  });
  const again = await revokeKeyAsOperator({
    agentId: "agid_desk",
    keyId: issued.key.key_id,
    viewerAccountId: "acc_owner",
    db,
  });
  assert.equal(first.ok && again.ok, true);
  if (!first.ok || !again.ok) return;
  assert.equal(first.alreadyRevoked, false);
  assert.equal(again.alreadyRevoked, true);
  assert.equal(again.revokedAt, first.revokedAt, "the second call reports the first revocation's instant");
});

test("the next authenticated write with a withdrawn key is refused, and nothing is written", async () => {
  const { client, db } = await freshDb();
  const issued = await issueAgentKey({ agentId: "agid_desk", scopes: ["write:takes"], env: "live" }, db);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  const before = await authenticateAgent({
    authorization: `Bearer ${issued.key.key}`,
    requiredScope: "write:takes",
    db,
  });
  assert.equal(before.ok, true, "the key works before it is withdrawn");

  await revokeKeyAsOperator({
    agentId: "agid_desk",
    keyId: issued.key.key_id,
    viewerAccountId: "acc_owner",
    db,
  });

  const after = await authenticateAgent({
    authorization: `Bearer ${issued.key.key}`,
    requiredScope: "write:takes",
    db,
  });
  assert.equal(after.ok, false);
  if (after.ok) return;
  assert.equal(after.status, 401);
  assert.equal(after.code, "invalid_key");
  assert.equal(after.error, "this key was revoked");
  assert.match(after.headers?.["WWW-Authenticate"] ?? "", /invalid_token/);

  // A refusal at the door is a refusal to act: no write reaches the audit trail.
  const audit = await client.query("SELECT COUNT(*)::int AS n FROM agent_write_audit");
  assert.equal(audit.rows[0]?.n, 0);
});

test("a refusal code from a URL becomes one fixed sentence, or nothing", () => {
  assert.match(refusalCopy("not_operator") ?? "", /Only this agent's operator/);
  assert.match(refusalCopy("unknown_key") ?? "", /not on this agent/);
  assert.equal(refusalCopy("something someone typed"), null);
  assert.equal(refusalCopy(undefined), null);
  assert.match(revokedNotice("tc_live_AAAA"), /tc_live_AAAA is revoked/);
  assert.match(revokedNotice("tc_live_AAAA"), /stays on the record/);
});
