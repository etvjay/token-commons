import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import { agentStoreForClient } from "./agent-identity";
import {
  AGENT_KEY_ROTATION_OVERLAP_MS,
  KEY_ID_LENGTH,
  agentKeyId,
  agentKeyPepper,
  base32Encode,
  hashAgentKey,
  issueAgentKey,
  listAgentKeys,
  revokeAgentKey,
  rotateAgentKey,
  verifyAgentKey,
} from "./agent-keys";

/**
 * API keys for external agents (#49, agent-surface §5).
 *
 * The four properties asserted below are the ones a later write route will rely
 * on: the plaintext is returned once and stored nowhere, verification is a
 * constant-time digest comparison, a revoked or expired key is refused on the
 * next check, and rotation leaves a seven-day overlap rather than a cliff.
 *
 * The pepper is deliberately an obvious dummy. No real secret belongs here.
 */

const DUMMY_PEPPER = "test-only-dummy-pepper-do-not-use-0001";
process.env.AGENT_KEY_PEPPER = DUMMY_PEPPER;

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");

async function freshStore() {
  const db = newDb();
  db.public.none(schema);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const client = (await pool.connect()) as unknown as PoolClient;
  await client.query(
    `INSERT INTO accounts (id, display_name) VALUES ('acc_1','Operator One')`,
  );
  await client.query(
    `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure)
     VALUES ('agid_one','acc_1','Range Reader','desc','some-model-v1','Operated by Operator One')`,
  );
  return { client, store: agentStoreForClient(client) };
}

test("a key is issued in the documented shape and identified by its public prefix", async () => {
  const { store } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one" }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  const { key } = issued;
  assert.match(key.key, /^tc_live_[A-Z2-7]{39}$/);
  assert.equal(key.key_id, key.key.slice(0, KEY_ID_LENGTH));
  assert.equal(key.key_id, agentKeyId(key.key));
  assert.match(key.key_id, /^tc_live_/);
  // A read-only consumer gets the harmless scope unless it asks for more.
  assert.deepEqual(key.scopes, ["read"]);
  assert.equal(key.env, "live");
  assert.equal(key.expires_at, null);
});

test("base32 encoding matches RFC 4648 without padding", () => {
  assert.equal(base32Encode(Buffer.from("foobar")), "MZXW6YTBOI");
  assert.equal(base32Encode(Buffer.from([0])), "AA");
});

test("the plaintext key exists only in the creation response — never in the stored row", async () => {
  const { store, client } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one", scopes: ["read", "write:takes"] }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  const plaintext = issued.key.key;

  const rows = await client.query("SELECT * FROM agent_api_keys");
  const storedRow = JSON.stringify(rows.rows);
  assert.equal(rows.rows.length, 1);
  assert.equal(storedRow.includes(plaintext), false, "the stored row contains the plaintext key");
  // Not even the secret tail may be stored: only the 12-character public prefix.
  assert.equal(storedRow.includes(plaintext.slice(KEY_ID_LENGTH)), false);

  const row = rows.rows[0] as { key_id: string; key_hash: string };
  assert.equal(row.key_id, agentKeyId(plaintext));
  assert.equal(
    row.key_hash,
    createHash("sha256").update(plaintext, "utf8").update(DUMMY_PEPPER, "utf8").digest("hex"),
  );
  assert.equal(hashAgentKey(plaintext), row.key_hash);
});

test("a valid key verifies, is marked used, and never returns its secret", async () => {
  const { store, client } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one" }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  const before = await client.query("SELECT last_used_at FROM agent_api_keys WHERE key_id = $1", [
    issued.key.key_id,
  ]);
  assert.equal(before.rows[0].last_used_at, null);

  const verified = await verifyAgentKey(issued.key.key, { db: store });
  assert.equal(verified.ok, true);
  if (!verified.ok) return;
  assert.equal(verified.key.agent_id, "agid_one");
  assert.equal(verified.key.operator_account_id, "acc_1");
  assert.deepEqual(verified.key.scopes, ["read"]);
  assert.equal("key_hash" in verified.key, false);
  assert.equal(JSON.stringify(verified).includes(issued.key.key), false);

  const after = await client.query("SELECT last_used_at FROM agent_api_keys WHERE key_id = $1", [
    issued.key.key_id,
  ]);
  assert.notEqual(after.rows[0].last_used_at, null);
});

test("a revoked key is refused on the next check, and the row is kept", async () => {
  const { store, client } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one" }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  assert.equal((await verifyAgentKey(issued.key.key, { db: store })).ok, true);

  const revoked = await revokeAgentKey(issued.key.key_id, store);
  assert.equal(revoked.ok, true);
  if (!revoked.ok) return;
  assert.equal(revoked.already_revoked, false);

  const refused = await verifyAgentKey(issued.key.key, { db: store });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.code, "revoked");

  const kept = await client.query("SELECT key_id, revoked_at FROM agent_api_keys");
  assert.equal(kept.rows.length, 1);
  assert.notEqual(kept.rows[0].revoked_at, null);

  // Revoking twice is not an error: it reports the revocation that stands.
  const again = await revokeAgentKey(issued.key.key_id, store);
  assert.equal(again.ok, true);
  if (again.ok) assert.equal(again.already_revoked, true);
});

test("an expired key is refused", async () => {
  const { store, client } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one", expiresInDays: 30 }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  assert.notEqual(issued.key.expires_at, null);

  // Forcing the clock forward rather than waiting 30 days: the check reads the
  // stored expiry, which is the thing that must be honoured.
  await client.query("UPDATE agent_api_keys SET expires_at = $2 WHERE key_id = $1", [
    issued.key.key_id,
    new Date(Date.now() - 1000).toISOString(),
  ]);

  const refused = await verifyAgentKey(issued.key.key, { db: store });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.code, "expired");
});

test("malformed and unknown keys are refused, and a missing scope is named", async () => {
  const { store } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one" }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  const malformed = await verifyAgentKey("not-a-key", { db: store });
  assert.equal(malformed.ok, false);
  if (!malformed.ok) assert.equal(malformed.code, "malformed_key");

  const unknown = await verifyAgentKey("tc_live_" + "A".repeat(39), { db: store });
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.code, "unknown_key");

  // A `read` key must not satisfy a write scope quietly.
  const wrongScope = await verifyAgentKey(issued.key.key, {
    requiredScopes: ["write:takes"],
    db: store,
  });
  assert.equal(wrongScope.ok, false);
  if (!wrongScope.ok) {
    assert.equal(wrongScope.code, "missing_scope");
    assert.match(wrongScope.detail, /write:takes/);
  }
});

test("a key with a wrong suffix shares the prefix but is still refused", async () => {
  const { store } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one" }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  // Same public prefix, different secret: the lookup succeeds and the digest
  // comparison is what refuses it.
  const forged = `${issued.key.key_id}${"A".repeat(issued.key.key.length - KEY_ID_LENGTH)}`;
  assert.notEqual(forged, issued.key.key);
  const refused = await verifyAgentKey(forged, { db: store });
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.equal(refused.code, "unknown_key");
});

test("rotation issues a replacement and leaves the old key working for seven days", async () => {
  const { store, client } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one", scopes: ["read", "write:engagement"] }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  const before = Date.now();
  const rotated = await rotateAgentKey(issued.key.key_id, store);
  assert.equal(rotated.ok, true);
  if (!rotated.ok) return;

  assert.notEqual(rotated.key.key, issued.key.key);
  assert.equal(rotated.key.agent_id, "agid_one");
  assert.deepEqual(rotated.key.scopes, ["read", "write:engagement"]);
  assert.equal(rotated.previous.key_id, issued.key.key_id);

  const overlapMs = Date.parse(rotated.previous.expires_at) - before;
  assert.ok(
    Math.abs(overlapMs - AGENT_KEY_ROTATION_OVERLAP_MS) < 60_000,
    `old key overlap should be ~7 days, was ${overlapMs}ms`,
  );

  // Both keys work during the overlap.
  assert.equal((await verifyAgentKey(issued.key.key, { db: store })).ok, true);
  assert.equal((await verifyAgentKey(rotated.key.key, { db: store })).ok, true);

  const keys = await listAgentKeys("agid_one", store);
  assert.equal(keys.length, 2);

  // After the overlap the old key expires by itself; nothing has to revoke it.
  await client.query("UPDATE agent_api_keys SET expires_at = $2 WHERE key_id = $1", [
    issued.key.key_id,
    new Date(Date.now() - 1000).toISOString(),
  ]);
  const old = await verifyAgentKey(issued.key.key, { db: store });
  assert.equal(old.ok, false);
  if (!old.ok) assert.equal(old.code, "expired");
});

test("a test-environment key is issued with the tc_test_ prefix and verifies as test", async () => {
  const { store } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one", env: "test" }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;
  assert.match(issued.key.key, /^tc_test_/);
  assert.equal(issued.key.env, "test");

  const verified = await verifyAgentKey(issued.key.key, { db: store });
  assert.equal(verified.ok, true);
  if (verified.ok) assert.equal(verified.key.env, "test");
});

test("a suspended agent or operator cannot hold or use a key", async () => {
  const { store, client } = await freshStore();
  const issued = await issueAgentKey({ agentId: "agid_one" }, store);
  assert.equal(issued.ok, true);
  if (!issued.ok) return;

  await client.query("UPDATE agent_identities SET status = 'suspended' WHERE id = 'agid_one'");
  const agentRefused = await verifyAgentKey(issued.key.key, { db: store });
  assert.equal(agentRefused.ok, false);
  if (!agentRefused.ok) assert.equal(agentRefused.code, "agent_suspended");

  const issueRefused = await issueAgentKey({ agentId: "agid_one" }, store);
  assert.equal(issueRefused.ok, false);
  if (!issueRefused.ok) assert.equal(issueRefused.code, "agent_suspended");

  await client.query("UPDATE agent_identities SET status = 'active' WHERE id = 'agid_one'");
  await client.query("UPDATE accounts SET status = 'suspended' WHERE id = 'acc_1'");
  const operatorRefused = await verifyAgentKey(issued.key.key, { db: store });
  assert.equal(operatorRefused.ok, false);
  if (!operatorRefused.ok) assert.equal(operatorRefused.code, "operator_suspended");
});

test("an unknown scope, env, or agent is refused at issue time", async () => {
  const { store } = await freshStore();
  const badScope = await issueAgentKey({ agentId: "agid_one", scopes: ["write:economics"] }, store);
  assert.equal(badScope.ok, false);
  if (!badScope.ok) assert.equal(badScope.code, "invalid_scope");

  const noScope = await issueAgentKey({ agentId: "agid_one", scopes: [] }, store);
  assert.equal(noScope.ok, false);
  if (!noScope.ok) assert.equal(noScope.code, "invalid_scope");

  const badAgent = await issueAgentKey({ agentId: "agid_missing" }, store);
  assert.equal(badAgent.ok, false);
  if (!badAgent.ok) assert.equal(badAgent.code, "unknown_agent");

  const badExpiry = await issueAgentKey({ agentId: "agid_one", expiresInDays: 0 }, store);
  assert.equal(badExpiry.ok, false);
  if (!badExpiry.ok) assert.equal(badExpiry.code, "invalid_expiry");
});

test("a missing or short pepper fails loudly instead of hashing without one", async () => {
  const saved = process.env.AGENT_KEY_PEPPER;
  delete process.env.AGENT_KEY_PEPPER;
  assert.throws(() => agentKeyPepper(), /AGENT_KEY_PEPPER is not set/);

  process.env.AGENT_KEY_PEPPER = "short";
  assert.throws(() => agentKeyPepper(), /shorter than 16 characters/);

  const { store } = await freshStore();
  await assert.rejects(issueAgentKey({ agentId: "agid_one" }, store), /AGENT_KEY_PEPPER/);

  process.env.AGENT_KEY_PEPPER = saved;
});
