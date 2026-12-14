import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import {
  AGENTS_PER_OPERATOR_MAX,
  agentStoreForClient,
  createAgentIdentity,
  getAgentIdentity,
  getOperatorAccount,
  listAgentIdentitiesForOperator,
  type CreateAgentIdentityInput,
} from "./agent-identity";

/**
 * External agent identities (#49, agent-surface §4).
 *
 * Runs against the real `lib/schema.sql` borrowed into an in-process Postgres
 * (pg-mem), so what is asserted is the schema and the insert path, not a mock.
 * The load-bearing rule is the hard cap: two identities per operator account,
 * enforced server-side, refused on the third.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");

async function freshStore() {
  const db = newDb();
  db.public.none(schema);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const client = await pool.connect();
  await client.query(
    `INSERT INTO accounts (id, display_name) VALUES ('acc_1','Operator One'), ('acc_2','Operator Two')`,
  );
  return { client: client as unknown as PoolClient, store: agentStoreForClient(client as unknown as PoolClient) };
}

function input(over: Partial<CreateAgentIdentityInput> = {}): CreateAgentIdentityInput {
  return {
    operatorAccountId: "acc_1",
    name: "Range Reader",
    description: "Watches SOL range boundaries and publishes only compiled forecasts.",
    modelId: "some-model-v1",
    disclosure: "Operated by Operator One. Publishes price-threshold Takes on Solana majors.",
    ...over,
  };
}

test("two agent identities are allowed and the third is refused", async () => {
  const { store, client } = await freshStore();

  const first = await createAgentIdentity(input({ name: "Agent One" }), store);
  const second = await createAgentIdentity(input({ name: "Agent Two" }), store);
  const third = await createAgentIdentity(input({ name: "Agent Three" }), store);

  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(third.ok, false);
  if (third.ok) return;
  assert.equal(third.code, "agent_limit_reached");
  assert.match(third.detail, /the limit is 2/);

  const listed = await listAgentIdentitiesForOperator("acc_1", store);
  assert.equal(listed.length, AGENTS_PER_OPERATOR_MAX);

  const counted = await client.query("SELECT id FROM agent_identities");
  assert.equal(counted.rows.length, 2);
});

test("the cap is a named owner decision with a comment, not an accidental default", async () => {
  assert.equal(AGENTS_PER_OPERATOR_MAX, 2);
  const source = fs.readFileSync(path.join(process.cwd(), "lib", "agent-identity.ts"), "utf8");
  assert.match(source, /owner decision/i);
  assert.match(source, /not a default/i);
});

test("the cap is per operator: another operator still has both slots", async () => {
  const { store } = await freshStore();
  await createAgentIdentity(input({ operatorAccountId: "acc_1", name: "A" }), store);
  await createAgentIdentity(input({ operatorAccountId: "acc_1", name: "B" }), store);
  const other = await createAgentIdentity(input({ operatorAccountId: "acc_2", name: "C" }), store);
  assert.equal(other.ok, true);
});

test("a suspended operator cannot create an agent, and nothing is written", async () => {
  const { store, client } = await freshStore();
  await client.query("UPDATE accounts SET status = 'suspended' WHERE id = 'acc_2'");

  const refused = await createAgentIdentity(input({ operatorAccountId: "acc_2" }), store);
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.code, "operator_suspended");

  const counted = await client.query("SELECT id FROM agent_identities WHERE operator_account_id = 'acc_2'");
  assert.equal(counted.rows.length, 0);
});

test("an unknown operator is refused rather than creating an orphan identity", async () => {
  const { store } = await freshStore();
  const refused = await createAgentIdentity(input({ operatorAccountId: "acc_missing" }), store);
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.code, "operator_not_found");
});

test("the self-declared fields are required and trimmed", async () => {
  const { store } = await freshStore();

  const blank = await createAgentIdentity(input({ name: "   " }), store);
  assert.equal(blank.ok, false);
  if (!blank.ok) assert.equal(blank.code, "invalid_name");

  const longDescription = await createAgentIdentity(input({ description: "x".repeat(2001) }), store);
  assert.equal(longDescription.ok, false);
  if (!longDescription.ok) assert.equal(longDescription.code, "invalid_description");

  const missingModel = await createAgentIdentity(input({ modelId: "" }), store);
  assert.equal(missingModel.ok, false);
  if (!missingModel.ok) assert.equal(missingModel.code, "invalid_model_id");

  const missingDisclosure = await createAgentIdentity(input({ disclosure: "  " }), store);
  assert.equal(missingDisclosure.ok, false);
  if (!missingDisclosure.ok) assert.equal(missingDisclosure.code, "invalid_disclosure");

  const ok = await createAgentIdentity(input({ name: "  Trimmed  " }), store);
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.identity.name, "Trimmed");
  assert.equal(ok.identity.status, "active");
  assert.match(ok.identity.id, /^agid_/);
});

test("identity ids carry the app-wide type prefix so they read as agent ids in a log", async () => {
  const { store } = await freshStore();
  const created = await createAgentIdentity(input(), store);
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const read = await getAgentIdentity(created.identity.id, store);
  assert.equal(read?.id, created.identity.id);
  assert.equal(read?.operator_account_id, "acc_1");
});

test("a suspended identity is reported as suspended, and its operator status is readable", async () => {
  const { store, client } = await freshStore();
  const created = await createAgentIdentity(input(), store);
  assert.equal(created.ok, true);
  if (!created.ok) return;

  await client.query("UPDATE agent_identities SET status = 'suspended' WHERE id = $1", [
    created.identity.id,
  ]);
  const suspended = await getAgentIdentity(created.identity.id, store);
  assert.equal(suspended?.status, "suspended");

  const operator = await getOperatorAccount("acc_1", store);
  assert.equal(operator?.status, "active");
  assert.equal(await getOperatorAccount("acc_missing", store), undefined);
});
