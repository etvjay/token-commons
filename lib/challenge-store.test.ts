import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { Client } from "pg";
import { challenges } from "./challenge-store";
import { buildMessage, issueNonce, verifySignature } from "./auth";
import { closePool } from "./db";
import { testDatabase } from "./test-database";

/**
 * Where a wallet challenge lives, and what consumes it.
 *
 * The point of the store is that a nonce issued by one process is verifiable by
 * another. That is what a serverless deployment does on nearly every sign-in, and
 * it is the property a `Map` cannot have. So the assertions here are about the row,
 * not about the shape of the call:
 *
 *   - it is consumed exactly once, so a captured signature has nothing to replay;
 *   - the wrong address, the wrong nonce and an expired challenge are refused with
 *     different reasons, because the caller has to say which one happened;
 *   - a sign-in challenge and an agent binding challenge for one address can be
 *     open at the same time without overwriting each other;
 *   - a challenge signed successfully is consumed, and so is one whose signature
 *     fails, which is what stops an attacker retrying against a live nonce.
 *
 * Real PostgreSQL only: these are properties of a row that outlives a process.
 */

const ROOT = process.cwd();
const schemaSql = fs.readFileSync(path.join(ROOT, "lib", "schema.sql"), "utf8");
const DB = testDatabase("lib/challenge-store.test.ts");

const setup: { url: string | null } = { url: null };
const ready = (async () => {
  if (!DB.configured) return;
  const harness = await DB.schema();
  setup.url = harness.url;
  // The app's own pool reads this variable, so pointing it here is what makes the
  // module under test talk to the harness schema. Its first-query migration is off:
  // the schema is applied below, once, so a failure is about a challenge and not
  // about a bootstrap that happened to run underneath it.
  process.env.DATABASE_URL = harness.url;
  process.env.TOKEN_COMMONS_AUTO_MIGRATE = "off";
  const client = new Client({ connectionString: harness.url });
  await client.connect();
  try {
    await client.query(schemaSql);
  } finally {
    await client.end();
  }
})();

after(async () => {
  await ready;
  if (setup.url) await closePool();
});

function keypair() {
  const pair = nacl.sign.keyPair();
  return { address: bs58.encode(pair.publicKey), secret: pair.secretKey };
}

test("a challenge is consumed once, and a replay of the same nonce is refused", { skip: DB.skip }, async () => {
  await ready;
  const wallet = keypair().address;
  const issued = await challenges.issue({
    address: wallet,
    agentId: null,
    buildMessage: (nonce) => buildMessage(wallet, nonce),
  });
  assert.match(issued.message, new RegExp(`Nonce: ${issued.nonce}`));
  assert.ok(issued.expiresAt.getTime() > Date.now(), "a fresh challenge expires in the future");

  const first = await challenges.consume({ address: wallet, agentId: null, nonce: issued.nonce });
  assert.equal(first.ok, true);

  const replay = await challenges.consume({ address: wallet, agentId: null, nonce: issued.nonce });
  assert.deepEqual(replay, { ok: false, code: "used" });
});

test("the wrong address, the wrong nonce and an expired challenge are told apart", { skip: DB.skip }, async () => {
  await ready;
  const wallet = keypair().address;
  const issued = await challenges.issue({
    address: wallet,
    agentId: null,
    buildMessage: (nonce) => buildMessage(wallet, nonce),
  });

  const otherAddress = await challenges.consume({
    address: keypair().address,
    agentId: null,
    nonce: issued.nonce,
  });
  assert.deepEqual(otherAddress, { ok: false, code: "no_challenge" }, "another address has nothing open");

  const wrongNonce = await challenges.consume({
    address: wallet,
    agentId: null,
    nonce: bs58.encode(new Uint8Array(16).fill(7)),
  });
  assert.deepEqual(wrongNonce, { ok: false, code: "nonce_mismatch" }, "the address has one open, and this is not it");

  const expired = await challenges.issue({
    address: wallet,
    agentId: null,
    ttlMs: -1_000,
    buildMessage: (nonce) => buildMessage(wallet, nonce),
  });
  const late = await challenges.consume({ address: wallet, agentId: null, nonce: expired.nonce });
  assert.deepEqual(late, { ok: false, code: "expired" });
});

test("issuing again replaces the challenge the address had open", { skip: DB.skip }, async () => {
  await ready;
  const wallet = keypair().address;
  const first = await challenges.issue({
    address: wallet,
    agentId: null,
    buildMessage: (nonce) => buildMessage(wallet, nonce),
  });
  const second = await challenges.issue({
    address: wallet,
    agentId: null,
    buildMessage: (nonce) => buildMessage(wallet, nonce),
  });

  assert.deepEqual(
    await challenges.consume({ address: wallet, agentId: null, nonce: first.nonce }),
    { ok: false, code: "nonce_mismatch" },
    "the superseded nonce is gone, and the address's open challenge is the newer one",
  );
  assert.equal((await challenges.consume({ address: wallet, agentId: null, nonce: second.nonce })).ok, true);
});

test("a sign-in challenge and an agent binding challenge for one address do not collide", { skip: DB.skip }, async () => {
  await ready;
  const wallet = keypair().address;
  const login = await challenges.issue({
    address: wallet,
    agentId: null,
    buildMessage: (nonce) => buildMessage(wallet, nonce),
  });
  const binding = await challenges.issue({
    address: wallet,
    agentId: "agid_scope_test",
    buildMessage: (nonce) => `bind ${nonce}`,
  });

  // The binding challenge is not a sign-in challenge for the same address.
  assert.deepEqual(
    await challenges.consume({ address: wallet, agentId: null, nonce: binding.nonce }),
    { ok: false, code: "no_challenge" },
  );
  assert.deepEqual(
    await challenges.consume({ address: wallet, agentId: "another_agent", nonce: binding.nonce }),
    { ok: false, code: "no_challenge" },
  );

  const consumedBind = await challenges.consume({
    address: wallet,
    agentId: "agid_scope_test",
    nonce: binding.nonce,
  });
  assert.deepEqual(consumedBind, { ok: true, message: `bind ${binding.nonce}` });

  const consumedLogin = await challenges.consume({ address: wallet, agentId: null, nonce: login.nonce });
  assert.equal(consumedLogin.ok, true, "consuming the binding challenge left the sign-in challenge alone");
});

test("a signed sign-in verifies once, and the same signature cannot be presented twice", { skip: DB.skip }, async () => {
  await ready;
  const wallet = keypair();
  const issued = await issueNonce(wallet.address);
  const signature = bs58.encode(
    nacl.sign.detached(new TextEncoder().encode(issued.message), wallet.secret),
  );

  assert.deepEqual(await verifySignature(wallet.address, signature, issued.nonce), { ok: true });
  assert.deepEqual(await verifySignature(wallet.address, signature, issued.nonce), {
    ok: false,
    reason: "nonce_used",
  });
});

test("a signature over different text is refused, and it spends the nonce", { skip: DB.skip }, async () => {
  await ready;
  const wallet = keypair();
  const issued = await issueNonce(wallet.address);
  const signature = bs58.encode(
    nacl.sign.detached(new TextEncoder().encode("some other message entirely"), wallet.secret),
  );

  assert.deepEqual(await verifySignature(wallet.address, signature, issued.nonce), {
    ok: false,
    reason: "bad_signature",
  });
  // The attempt consumed it, so an attacker cannot now try again against a live nonce.
  assert.deepEqual(await verifySignature(wallet.address, signature, issued.nonce), {
    ok: false,
    reason: "nonce_used",
  });
});
