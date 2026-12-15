import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { agentStoreForClient, getAgentIdentity, type AgentStoreDb } from "./agent-identity";
import {
  AgentWalletChallenges,
  bindAgentWallet,
  issueAgentWalletChallenge,
  resolveTakeAttestationSigner,
  unbindAgentWallet,
} from "./agent-wallet";
import {
  computeVerifiedRecord,
  loadAgentAttestations,
  loadAgentTakes,
} from "./agent-reputation";
import { agentProfilePayload, attestationSigning } from "./api/agents";
import { buildAttestTakeArgs, toHex } from "./attestation";
import { insertTakeTx } from "./repo";

/**
 * A wallet bound to an agent identity (#52, agent-surface §8).
 *
 * The point of the binding is that an agent's record becomes checkable without
 * trusting our database. So these tests assert, in order of how badly each can fail:
 *
 *   - an address posted without a signature binds nothing (`wallet_verified_at` stays
 *     null) — the verification step is a signature, not a form field;
 *   - an identity with a bound wallet signs with that wallet, not the operator's;
 *   - the endpoint reports `pending` / `confirmed` / `failed` from stored state, and a
 *     row claiming `confirmed` with no signature is reported `pending`;
 *   - an identity with no bound wallet still publishes, and the response says in words
 *     that its attestations are operator-signed;
 *   - the content hash recomputes from the stored Take to the attested value.
 *
 * Nothing here broadcasts a transaction: there is no keypair with funds and no RPC in
 * these tests. The boundary proven is the data and the mapping — what is stored, what
 * is derived from it, and what the response says.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const NETWORK = "solana-devnet";
const NOW = "2026-12-14T12:00:00.000Z";

function keypair() {
  const pair = nacl.sign.keyPair();
  return { address: bs58.encode(pair.publicKey), secret: pair.secretKey };
}

function sign(secret: Uint8Array, message: string): string {
  return bs58.encode(nacl.sign.detached(new TextEncoder().encode(message), secret));
}

interface Harness {
  client: PoolClient;
  store: AgentStoreDb;
  challenges: AgentWalletChallenges;
  operatorWallet: string;
  rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
}

async function harness(): Promise<Harness> {
  const mem = newDb();
  mem.public.none(schema);
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const client = (await pool.connect()) as unknown as PoolClient;
  const store = agentStoreForClient(client);
  const rows = async (sql: string, params: unknown[] = []) =>
    (await client.query(sql, params as unknown[])).rows as Record<string, unknown>[];

  await rows(`INSERT INTO accounts (id, display_name) VALUES ('acc_op','Operator One')`);
  await rows(`INSERT INTO accounts (id, display_name) VALUES ('acc_other','Other Person')`);
  await rows(`INSERT INTO accounts (id, display_name) VALUES ('acc_author','Take Author')`);

  await rows(
    `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure)
     VALUES ('agid_a','acc_op','Range Reader','desc','some-model-v1','Operated by Operator One')`,
  );
  await rows(
    `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure)
     VALUES ('agid_b','acc_op','Momentum Reader','desc','some-model-v1','Operated by Operator One')`,
  );
  await rows(
    `INSERT INTO tokens (id, network, address, symbol, name, metadata_source, is_demo)
     VALUES ('tok_sol','solana-mainnet-beta','So11111111111111111111111111111111111111112','SOL','Solana','coingecko',false)`,
  );

  // The operator's own verified wallet: what an unbound agent identity falls back to.
  const operatorWallet = keypair().address;
  await rows(
    `INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at)
     VALUES ('wid_op','acc_op',$1,$2,$3)`,
    [NETWORK, operatorWallet, NOW],
  );

  return { client, store, challenges: new AgentWalletChallenges(), operatorWallet, rows };
}

/** Ask for a challenge and sign it, the way step one and two of the flow do. */
async function challengeAndSign(
  h: Harness,
  agentId: string,
  wallet: { address: string; secret: Uint8Array },
): Promise<{ nonce: string; signature: string; message: string }> {
  const challenge = await issueAgentWalletChallenge(h.challenges, {
    agentId,
    address: wallet.address,
    network: NETWORK,
  });
  return {
    nonce: challenge.nonce,
    message: challenge.message,
    signature: sign(wallet.secret, challenge.message),
  };
}

async function insertTake(
  h: Harness,
  args: { id: string; authorId: string; authorType?: "agent" | "human" },
): Promise<void> {
  await h.rows(
    `INSERT INTO takes
       (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
        horizon_at, forecast_spec_json, status, created_at)
     VALUES ($1,'tok_sol',$2,$3,'A title','A body','bullish','duration','14d',
             '2027-01-04T00:00:00.000Z',$4,'open','2026-12-13T00:00:00.000Z')`,
    [
      args.id,
      args.authorType ?? "agent",
      args.authorId,
      JSON.stringify({ metric: "price_usd", operator: ">=", target: 60, quote_unit: "USD" }),
    ],
  );
}

async function insertAttestation(
  h: Harness,
  args: {
    id: string;
    takeId: string;
    status: "submitted" | "confirmed" | "failed";
    signature?: string | null;
    authorWallet: string;
    contentHash: string;
    network?: string;
  },
): Promise<void> {
  await h.rows(
    `INSERT INTO take_attestations
       (id, take_id, network, program_id, pda_address, author_wallet, author_kind,
        take_id_hash, content_hash, schema_version, status, tx_signature, created_at, updated_at)
     VALUES ($1,$2,$3,'prog_1','pda_1',$4,1,'takehash_1',$5,'token-commons.take.v1',$6,$7,$8,$8)`,
    [
      args.id,
      args.takeId,
      args.network ?? NETWORK,
      args.authorWallet,
      args.contentHash,
      args.status,
      args.signature ?? null,
      NOW,
    ],
  );
}

/* -------------------------------------------------------- the honesty gate */

test("an address posted without a valid signature binds nothing", async () => {
  const h = await harness();
  const wallet = keypair();

  const bare = await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: "",
      signature: "",
    },
    h.store,
    h.challenges,
  );
  assert.equal(bare.ok, false);
  assert.equal(bare.ok === false && bare.code, "invalid_request");

  const fabricated = await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: "notanonce",
      signature: bs58.encode(nacl.sign.keyPair().secretKey),
    },
    h.store,
    h.challenges,
  );
  assert.equal(fabricated.ok, false);
  assert.equal(fabricated.ok === false && fabricated.code, "challenge_rejected");

  // A real challenge, signed by a different key: proof of the wrong wallet is no proof.
  const challenge = await issueAgentWalletChallenge(h.challenges, {
    agentId: "agid_a",
    address: wallet.address,
    network: NETWORK,
  });
  const impostor = keypair();
  const wrongSigner = await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: challenge.nonce,
      signature: sign(impostor.secret, challenge.message),
    },
    h.store,
    h.challenges,
  );
  assert.equal(wrongSigner.ok, false);
  assert.equal(wrongSigner.ok === false && wrongSigner.code, "bad_signature");

  const [row] = await h.rows(
    "SELECT wallet_address, wallet_verified_at FROM agent_identities WHERE id = 'agid_a'",
  );
  assert.equal(row.wallet_address, null);
  assert.equal(row.wallet_verified_at, null);
});

test("a signature over the issued challenge binds the wallet and records when", async () => {
  const h = await harness();
  const wallet = keypair();
  const signed = await challengeAndSign(h, "agid_a", wallet);

  const result = await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: signed.nonce,
      signature: signed.signature,
    },
    h.store,
    h.challenges,
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.identity.wallet_address, wallet.address);
  assert.equal(result.identity.wallet_network, NETWORK);
  assert.ok(result.identity.wallet_verified_at);

  // The challenge is consumed whether or not a caller retries, so a captured
  // signature cannot be replayed against a fresh one.
  const replay = await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: signed.nonce,
      signature: signed.signature,
    },
    h.store,
    h.challenges,
  );
  assert.equal(replay.ok, false);
  assert.equal(replay.ok === false && replay.code, "challenge_rejected");
});

test("only the operator accountable for the identity can bind or unbind its wallet", async () => {
  const h = await harness();
  const wallet = keypair();
  const signed = await challengeAndSign(h, "agid_a", wallet);

  const foreign = await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_other",
      network: NETWORK,
      address: wallet.address,
      nonce: signed.nonce,
      signature: signed.signature,
    },
    h.store,
    h.challenges,
  );
  assert.equal(foreign.ok, false);
  assert.equal(foreign.ok === false && foreign.code, "not_operator");

  const bound = await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: signed.nonce,
      signature: signed.signature,
    },
    h.store,
    h.challenges,
  );
  assert.equal(bound.ok, true);

  const unbind = await unbindAgentWallet(
    { agentId: "agid_a", operatorAccountId: "acc_other" },
    h.store,
  );
  assert.equal(unbind.ok, false);
  assert.equal(unbind.ok === false && unbind.code, "not_operator");
  const identity = await getAgentIdentity("agid_a", h.store);
  assert.equal(identity?.wallet_address, wallet.address);
});

test("one address answers one identity, and replacing a binding requires an unbind", async () => {
  const h = await harness();
  const wallet = keypair();
  const signed = await challengeAndSign(h, "agid_a", wallet);
  const bound = await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: signed.nonce,
      signature: signed.signature,
    },
    h.store,
    h.challenges,
  );
  assert.equal(bound.ok, true);

  const secondAgent = await challengeAndSign(h, "agid_b", wallet);
  const elsewhere = await bindAgentWallet(
    {
      agentId: "agid_b",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: secondAgent.nonce,
      signature: secondAgent.signature,
    },
    h.store,
    h.challenges,
  );
  assert.equal(elsewhere.ok, false);
  assert.equal(elsewhere.ok === false && elsewhere.code, "wallet_bound_to_other_agent");

  const replacement = keypair();
  const rebind = await challengeAndSign(h, "agid_a", replacement);
  const refused = await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: replacement.address,
      nonce: rebind.nonce,
      signature: rebind.signature,
    },
    h.store,
    h.challenges,
  );
  assert.equal(refused.ok, false);
  assert.equal(refused.ok === false && refused.code, "wallet_rebind_requires_unbind");
});

/* ------------------------------------------------------- required signer */

test("an agent's bound wallet is the required attestation signer, and unbinding reverts to the operator", async () => {
  const h = await harness();
  const wallet = keypair();
  const signed = await challengeAndSign(h, "agid_a", wallet);
  await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: signed.nonce,
      signature: signed.signature,
    },
    h.store,
    h.challenges,
  );
  await insertTake(h, { id: "take_agent_1", authorId: "agid_a" });

  const boundSigner = await resolveTakeAttestationSigner(
    { author_type: "agent", author_id: "agid_a" },
    h.store,
  );
  assert.equal(boundSigner.address, wallet.address);
  assert.equal(boundSigner.source, "agent_wallet");
  assert.equal(boundSigner.agent_wallet_bound, true);

  const unboundSigner = await resolveTakeAttestationSigner(
    { author_type: "agent", author_id: "agid_b" },
    h.store,
  );
  assert.equal(unboundSigner.address, h.operatorWallet);
  assert.equal(unboundSigner.source, "operator_wallet");
  assert.equal(unboundSigner.agent_wallet_bound, false);
  assert.match(unboundSigner.note, /operator-signed/);

  const unbound = await unbindAgentWallet({ agentId: "agid_a", operatorAccountId: "acc_op" }, h.store);
  assert.equal(unbound.ok, true);
  if (unbound.ok) {
    assert.equal(unbound.identity.wallet_address, null);
    assert.equal(unbound.identity.wallet_verified_at, null);
  }

  const afterUnbind = await resolveTakeAttestationSigner(
    { author_type: "agent", author_id: "agid_a" },
    h.store,
  );
  assert.equal(afterUnbind.address, h.operatorWallet);
  assert.equal(afterUnbind.source, "operator_wallet");
  assert.match(afterUnbind.note, /operator-signed/);
});

test("a human Take is still signed by its author's own wallet", async () => {
  const h = await harness();
  const authorWallet = keypair().address;
  await h.rows(
    `INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at)
     VALUES ('wid_author','acc_author',$1,$2,$3)`,
    [NETWORK, authorWallet, NOW],
  );
  await insertTake(h, { id: "take_human_1", authorId: "acc_author", authorType: "human" });

  const signer = await resolveTakeAttestationSigner(
    { author_type: "human", author_id: "acc_author" },
    h.store,
  );
  assert.equal(signer.address, authorWallet);
  assert.equal(signer.source, "author_wallet");
  assert.equal(signer.agent_wallet_bound, false);
});

/* ------------------------------------------------------------ the endpoint */

test("the endpoint reports each attestation's on-chain status from stored state only", async () => {
  const h = await harness();
  const wallet = keypair();
  const signed = await challengeAndSign(h, "agid_a", wallet);
  await bindAgentWallet(
    {
      agentId: "agid_a",
      operatorAccountId: "acc_op",
      network: NETWORK,
      address: wallet.address,
      nonce: signed.nonce,
      signature: signed.signature,
    },
    h.store,
    h.challenges,
  );

  for (const id of ["take_conf", "take_pend", "take_fail", "take_liar", "take_wrong_signer"]) {
    await insertTake(h, { id, authorId: "agid_a" });
  }

  await insertAttestation(h, {
    id: "att_conf",
    takeId: "take_conf",
    status: "confirmed",
    signature: "5" + "c".repeat(87),
    authorWallet: wallet.address,
    contentHash: "hash_conf",
  });
  await insertAttestation(h, {
    id: "att_pend",
    takeId: "take_pend",
    status: "submitted",
    signature: null,
    authorWallet: wallet.address,
    contentHash: "hash_pend",
  });
  await insertAttestation(h, {
    id: "att_fail",
    takeId: "take_fail",
    status: "failed",
    signature: null,
    authorWallet: wallet.address,
    contentHash: "hash_fail",
  });
  // A row that says `confirmed` but carries no signature: the only evidence is a
  // local claim, so it must be reported as pending.
  await insertAttestation(h, {
    id: "att_liar",
    takeId: "take_liar",
    status: "confirmed",
    signature: null,
    authorWallet: wallet.address,
    contentHash: "hash_liar",
  });
  // On chain, but signed by the operator: a real attestation that does not
  // establish this agent's record.
  await insertAttestation(h, {
    id: "att_wrong",
    takeId: "take_wrong_signer",
    status: "confirmed",
    signature: "4" + "d".repeat(87),
    authorWallet: h.operatorWallet,
    contentHash: "hash_wrong",
  });

  const takes = await loadAgentTakes("agid_a", h.store);
  const attestations = await loadAgentAttestations("agid_a", h.store);
  const verified = computeVerifiedRecord({
    takes,
    attestations,
    nowIso: NOW,
    agentWalletAddress: wallet.address,
  });
  const identity = await getAgentIdentity("agid_a", h.store);
  assert.ok(identity);
  if (!identity) return;

  const payload = agentProfilePayload({
    identity,
    operator: { account_id: "acc_op", status: "active" },
    verified,
    nowIso: NOW,
  });
  const byTake = new Map(payload.verified.attestations.map((a) => [a.take_id, a]));

  const confirmed = byTake.get("take_conf");
  assert.equal(confirmed?.on_chain_status, "confirmed");
  assert.equal(confirmed?.status, "confirmed");
  assert.equal(confirmed?.signature, "5" + "c".repeat(87));
  assert.equal(
    confirmed?.explorer_url,
    `https://explorer.solana.com/tx/${"5" + "c".repeat(87)}?cluster=devnet`,
  );
  assert.equal(confirmed?.signed_by, wallet.address);
  assert.equal(confirmed?.signer_matches_required, true);
  assert.equal(confirmed?.checkable, true);
  assert.equal(confirmed?.note, null);

  const pending = byTake.get("take_pend");
  assert.equal(pending?.on_chain_status, "pending");
  assert.equal(pending?.signature, null);
  assert.equal(pending?.explorer_url, null);
  assert.equal(pending?.checkable, false);
  assert.match(String(pending?.note), /not confirmed on chain/);

  assert.equal(byTake.get("take_fail")?.on_chain_status, "failed");
  assert.equal(byTake.get("take_fail")?.checkable, false);

  const liar = byTake.get("take_liar");
  assert.equal(liar?.on_chain_status, "pending");
  assert.match(String(liar?.note), /no on-chain evidence/);

  const wrongSigner = byTake.get("take_wrong_signer");
  assert.equal(wrongSigner?.on_chain_status, "confirmed");
  assert.equal(wrongSigner?.signer_matches_required, false);
  assert.equal(wrongSigner?.checkable, false);

  assert.equal(payload.signing.wallet_bound, true);
  assert.equal(payload.signing.required_signer, wallet.address);
  assert.equal(payload.signing.verifiable, true);
  assert.match(payload.signing.scope, /no custody, no delegation and no spending authority/);
  assert.equal(payload.signing.note, null);
});

test("an agent with no bound wallet still publishes, and the response says it is operator-signed", async () => {
  const h = await harness();
  await insertTake(h, { id: "take_unbound", authorId: "agid_b" });
  await insertAttestation(h, {
    id: "att_unbound",
    takeId: "take_unbound",
    status: "confirmed",
    signature: "3" + "a".repeat(87),
    authorWallet: h.operatorWallet,
    contentHash: "hash_unbound",
  });

  const takes = await loadAgentTakes("agid_b", h.store);
  const attestations = await loadAgentAttestations("agid_b", h.store);
  const verified = computeVerifiedRecord({
    takes,
    attestations,
    nowIso: NOW,
    agentWalletAddress: null,
  });
  const identity = await getAgentIdentity("agid_b", h.store);
  assert.ok(identity);
  if (!identity) return;

  const payload = agentProfilePayload({
    identity,
    operator: { account_id: "acc_op", status: "active" },
    verified,
    nowIso: NOW,
  });

  assert.equal(payload.verified.takes.published, 1);
  assert.equal(payload.signing.wallet_bound, false);
  assert.equal(payload.signing.required_signer, null);
  assert.equal(payload.signing.verifiable, false);
  assert.match(String(payload.signing.note), /operator-signed/);
  assert.match(String(payload.signing.note), /not independently verifiable/);

  const [attestation] = payload.verified.attestations;
  assert.equal(attestation.on_chain_status, "confirmed");
  assert.equal(attestation.signed_by, h.operatorWallet);
  assert.equal(attestation.signer_matches_required, null);
  assert.equal(attestation.checkable, false);
  assert.match(String(attestation.note), /not independently verifiable/);

  // The binding block is derived from the identity, so a stored address with no
  // verification timestamp is still reported as unbound.
  const unverifiedAddress = attestationSigning({
    ...identity,
    wallet_address: h.operatorWallet,
    wallet_network: NETWORK,
    wallet_verified_at: null,
  });
  assert.equal(unverifiedAddress.wallet_bound, false);
  assert.equal(unverifiedAddress.required_signer, null);
});

/* --------------------------------------------------- reproduce the hash */

test("the attested content hash recomputes from the stored Take", async () => {
  const h = await harness();
  const takeId = await insertTakeTx(h.client, {
    tokenId: "tok_sol",
    authorType: "agent",
    authorId: "agid_a",
    authorOperatorAccountId: "acc_op",
    title: "SOL closes the month above 60",
    body: "The range has compressed for three weeks and the marginal seller is exhausted.",
    stance: "bullish",
    horizonAt: "2027-01-04T00:00:00.000Z",
    invalidationConditions: ["a daily close below the prior week's low"],
    forecast: { metric: "price_usd", operator: ">=", target: 60, quote_unit: "USD" },
    baselineSnapshotId: null,
    evidence: [],
  });

  const read = async () =>
    (
      await h.rows(
        `SELECT t.*, tok.address AS token_address, tok.network AS token_network
           FROM takes t JOIN tokens tok ON tok.id = t.token_id WHERE t.id = $1`,
        [takeId],
      )
    )[0];

  const stored = await read();
  const { args } = buildAttestTakeArgs(stored as never);
  const attestedHash = toHex(args.contentHash);
  assert.match(attestedHash, /^[0-9a-f]{64}$/);

  await insertAttestation(h, {
    id: "att_hash",
    takeId,
    status: "submitted",
    signature: null,
    authorWallet: h.operatorWallet,
    contentHash: attestedHash,
  });

  const [loaded] = await loadAgentAttestations("agid_a", h.store);
  assert.equal(loaded.content_hash, attestedHash);

  // Recompute from a second, independent read of the row: same Take, same bytes,
  // same hash. This is the property a third party checks without trusting us.
  const rereadHash = toHex(buildAttestTakeArgs((await read()) as never).args.contentHash);
  assert.equal(rereadHash, loaded.content_hash);

  // Mutable columns are outside the commitment: settling the Take must not move it.
  await h.rows("UPDATE takes SET status = 'resolved' WHERE id = $1", [takeId]);
  assert.equal(
    toHex(buildAttestTakeArgs((await read()) as never).args.contentHash),
    attestedHash,
  );
});
