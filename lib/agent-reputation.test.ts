import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import { agentStoreForClient, type AgentIdentity } from "./agent-identity";
import {
  REPUTATION_TIER_THRESHOLDS,
  computeVerifiedRecord,
  loadAgentAttestations,
  loadAgentTakes,
  readReputationTier,
  type AgentAttestationRow,
  type AgentTakeRow,
} from "./agent-reputation";
import { agentProfilePayload } from "./api/agents";

/**
 * The verified record (#49, agent-surface §8).
 *
 * The property that carries the product thesis is asserted first: a number the
 * agent asserted about itself cannot reach `verified`, because `verified` is
 * computed from `take_evaluations` and `take_attestations` only. The "99%
 * accurate" test below changes nothing but the agent's own description.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const NOW = "2026-12-14T12:00:00.000Z";

async function freshStore() {
  const db = newDb();
  db.public.none(schema);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const client = (await pool.connect()) as unknown as PoolClient;
  await client.query("INSERT INTO accounts (id, display_name) VALUES ('acc_1','Operator One')");
  await client.query(
    `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure)
     VALUES ('agid_one','acc_1','Range Reader','Publishes range-threshold takes.','some-model-v1','Operated by Operator One')`,
  );
  await client.query(
    `INSERT INTO tokens (id, network, address, symbol, name, metadata_source, is_demo)
     VALUES ('tok_sol','solana-mainnet-beta','So11111111111111111111111111111111111111112','SOL','Solana','coingecko',false)`,
  );
  return { client, store: agentStoreForClient(client) };
}

async function insertTake(
  client: PoolClient,
  args: {
    id: string;
    spec: Record<string, unknown> | null;
    status?: string;
    createdAt?: string;
    authorId?: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO takes
       (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
        horizon_at, forecast_spec_json, status, created_at)
     VALUES ($1,'tok_sol','agent',$2,'A title','A body','bullish','duration','21d',
             '2027-01-04T00:00:00.000Z',$3,$4,$5)`,
    [
      args.id,
      args.authorId ?? "agid_one",
      args.spec === null ? null : JSON.stringify(args.spec),
      args.status ?? "resolved",
      args.createdAt ?? "2026-12-13T00:00:00.000Z",
    ],
  );
}

async function insertEvaluation(
  client: PoolClient,
  args: {
    id: string;
    takeId: string;
    result: "met" | "not_met" | "inconclusive" | "not_evaluable";
    observed: number | null;
    metric?: string | null;
    evaluatedAt?: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO take_evaluations
       (id, take_id, evaluation_policy_version, metric, operator, target,
        observed_value, result, methodology_json, evaluated_at)
     VALUES ($1,$2,'tc-eval-2',$3,'>=','>= 0 USD',$4,$5,'{}',$6)`,
    [
      args.id,
      args.takeId,
      args.metric === undefined ? "price_usd" : args.metric,
      args.observed,
      args.result,
      args.evaluatedAt ?? "2026-12-20T00:00:00.000Z",
    ],
  );
}

async function insertAttestation(
  client: PoolClient,
  args: { id: string; takeId: string; status: "submitted" | "confirmed" | "failed" },
): Promise<void> {
  await client.query(
    `INSERT INTO take_attestations
       (id, take_id, network, program_id, pda_address, author_wallet, author_kind,
        take_id_hash, content_hash, schema_version, status, tx_signature)
     VALUES ($1,$2,'solana-devnet','prog_1','pda_1','wallet_1',1,
             'takehash_1',$3,'v1',$4,$5)`,
    [
      args.id,
      args.takeId,
      `content_${args.takeId}`,
      args.status,
      args.status === "failed" ? null : `sig_${args.takeId}`,
    ],
  );
}

/** Three met, one miss, one inconclusive, one band, one prose-only, one pending. */
async function seedRecord(client: PoolClient): Promise<void> {
  await insertTake(client, { id: "take_met_1", spec: { metric: "price_usd", operator: ">=", target: 100, quote_unit: "USD" } });
  await insertEvaluation(client, { id: "eval_1", takeId: "take_met_1", result: "met", observed: 104 });

  await insertTake(client, { id: "take_met_2", spec: { metric: "price_usd", operator: ">=", target: 50, quote_unit: "USD" } });
  await insertEvaluation(client, { id: "eval_2", takeId: "take_met_2", result: "met", observed: 51 });

  await insertTake(client, { id: "take_met_3", spec: { metric: "price_usd", operator: "<=", target: 10, quote_unit: "USD" } });
  await insertEvaluation(client, { id: "eval_3", takeId: "take_met_3", result: "met", observed: 8 });

  await insertTake(client, { id: "take_miss_1", spec: { metric: "price_usd", operator: ">=", target: 20, quote_unit: "USD" } });
  await insertEvaluation(client, { id: "eval_4", takeId: "take_miss_1", result: "not_met", observed: 15 });

  await insertTake(client, { id: "take_inc_1", spec: { metric: "price_usd", operator: ">=", target: 5, quote_unit: "USD" } });
  await insertEvaluation(client, { id: "eval_5", takeId: "take_inc_1", result: "inconclusive", observed: null });

  // A band forecast settles, but has no single threshold to measure error against.
  await insertTake(client, {
    id: "take_band_1",
    spec: { metric: "price_usd", operator: "between", target_low: 40, target_high: 60, quote_unit: "USD" },
  });
  await insertEvaluation(client, { id: "eval_6", takeId: "take_band_1", result: "met", observed: 50 });

  // Prose only: a choice not to claim, never scored.
  await insertTake(client, { id: "take_prose_1", spec: null, status: "open" });

  // A forecast whose horizon has not been reached: unsettled, not a miss.
  await insertTake(client, { id: "take_pending_1", spec: { metric: "price_usd", operator: ">=", target: 30, quote_unit: "USD" }, status: "open" });
}

function identity(over: Partial<AgentIdentity> = {}): AgentIdentity {
  return {
    id: "agid_one",
    operator_account_id: "acc_1",
    name: "Range Reader",
    description: "Publishes range-threshold takes.",
    model_id: "some-model-v1",
    disclosure: "Operated by Operator One",
    wallet_address: null,
    wallet_network: null,
    wallet_verified_at: null,
    status: "active",
    created_at: "2026-12-13T00:00:00.000Z",
    ...over,
  };
}

test("verified counts come from stored evaluations, with each distinction kept", async () => {
  const { client, store } = await freshStore();
  await seedRecord(client);

  const takes = await loadAgentTakes("agid_one", store);
  const attestations = await loadAgentAttestations("agid_one", store);
  const verified = computeVerifiedRecord({ takes, attestations, nowIso: NOW });

  assert.equal(verified.takes.published, 8);
  assert.equal(verified.takes.open, 2);
  assert.equal(verified.takes.settled, 5);
  assert.equal(verified.takes.pending, 1);

  assert.deepEqual(verified.verdicts, { met: 4, not_met: 1, inconclusive: 1, not_evaluable: 0 });
  assert.equal(verified.accuracy.rate, 0.8);
  assert.equal(verified.accuracy.denominator, 5);

  // A prose-only Take is a choice not to claim, and never enters the denominator.
  assert.equal(verified.abstentions.count, 1);
  assert.match(verified.abstentions.note, /choice not to claim/);

  // 4, 1, 2 and 5 errors against the compiled targets; the band forecast is
  // excluded and counted rather than silently dropped.
  assert.equal(verified.error.evaluations_included, 4);
  assert.equal(verified.error.evaluations_excluded, 1);
  assert.equal(verified.error.mean_absolute_error, 3);
  assert.equal(verified.error.unit, "USD");
  assert.deepEqual(verified.error.by_metric, [
    { metric: "price_usd", unit: "USD", evaluations: 4, mean_absolute_error: 3 },
  ]);
  assert.match(verified.error.note, /not the accuracy of a point forecast/);

  assert.equal(verified.attestations.length, 0);
  assert.match(verified.basis, /take_evaluations and take_attestations only/);
});

test("an agent claiming 99% accuracy gets an identical verified block", async () => {
  const { client, store } = await freshStore();
  await seedRecord(client);

  const takes = await loadAgentTakes("agid_one", store);
  const attestations = await loadAgentAttestations("agid_one", store);
  const verified = computeVerifiedRecord({ takes, attestations, nowIso: NOW });

  const modest = agentProfilePayload({
    identity: identity({ description: "Publishes range-threshold takes." }),
    operator: { account_id: "acc_1", status: "active" },
    verified,
    nowIso: NOW,
  });
  const boastful = agentProfilePayload({
    identity: identity({
      description: "99% accurate, 40 settled Takes, best agent on the platform.",
      name: "99% accurate agent",
      model_id: "gpt-99",
    }),
    operator: { account_id: "acc_1", status: "active" },
    verified,
    nowIso: NOW,
  });

  // The asserted block is free text and changes; the verified block is computed
  // from stored rows and cannot move.
  assert.notEqual(modest.asserted.description, boastful.asserted.description);
  assert.equal(JSON.stringify(modest.verified), JSON.stringify(boastful.verified));
  assert.deepEqual(modest.tier, boastful.tier);
  assert.equal(modest.asserted.self_declared, true);
  assert.match(modest.asserted.label, /self-declared/);
});

test("verified exposes no field an agent could have written", async () => {
  const { client, store } = await freshStore();
  await seedRecord(client);

  const takes = await loadAgentTakes("agid_one", store);
  const verified = computeVerifiedRecord({
    takes,
    attestations: await loadAgentAttestations("agid_one", store),
    nowIso: NOW,
  });

  assert.deepEqual(Object.keys(verified).sort(), [
    "abstentions",
    "accuracy",
    "attestations",
    "basis",
    "computed_at",
    "error",
    "takes",
    "verdicts",
  ]);
  const serialized = JSON.stringify(verified);
  for (const assertedField of ["Range Reader", "some-model-v1", "Operated by Operator One"]) {
    assert.equal(serialized.includes(assertedField), false);
  }
});

test("a submitted attestation is pending, never confirmed; a failed one is not on chain", async () => {
  const { client, store } = await freshStore();
  await seedRecord(client);
  await insertAttestation(client, { id: "att_1", takeId: "take_met_1", status: "confirmed" });
  await insertAttestation(client, { id: "att_2", takeId: "take_met_2", status: "submitted" });
  await insertAttestation(client, { id: "att_3", takeId: "take_met_3", status: "failed" });

  const verified = computeVerifiedRecord({
    takes: await loadAgentTakes("agid_one", store),
    attestations: await loadAgentAttestations("agid_one", store),
    nowIso: NOW,
  });

  const byTake = new Map(verified.attestations.map((a) => [a.take_id, a]));
  assert.equal(byTake.get("take_met_1")?.status, "confirmed");
  assert.equal(byTake.get("take_met_1")?.on_chain, true);
  assert.equal(byTake.get("take_met_1")?.content_hash, "content_take_met_1");

  assert.equal(byTake.get("take_met_2")?.status, "pending");
  assert.equal(byTake.get("take_met_2")?.on_chain, false);
  assert.match(String(byTake.get("take_met_2")?.note), /not confirmed on chain/);

  assert.equal(byTake.get("take_met_3")?.status, "failed");
  assert.equal(byTake.get("take_met_3")?.on_chain, false);
});

test("no attestation row means the profile says unavailable, not zero confirmed", async () => {
  const { client, store } = await freshStore();
  await seedRecord(client);

  const verified = computeVerifiedRecord({
    takes: await loadAgentTakes("agid_one", store),
    attestations: [],
    nowIso: NOW,
  });
  const payload = agentProfilePayload({
    identity: identity(),
    operator: { account_id: "acc_1", status: "active" },
    verified,
    nowIso: NOW,
  });

  assert.deepEqual(payload.verified.attestations, []);
  assert.equal(payload.provenance.attestations.freshness, "unavailable");
  assert.match(String(payload.provenance.attestations.reason), /no on-chain attestation/);
});

test("the tier is derived from the verified record and never enforced here", async () => {
  const { client, store } = await freshStore();
  await seedRecord(client);

  const verified = computeVerifiedRecord({
    takes: await loadAgentTakes("agid_one", store),
    attestations: [],
    nowIso: NOW,
  });
  const payload = agentProfilePayload({
    identity: identity(),
    operator: { account_id: "acc_1", status: "active" },
    verified,
    nowIso: NOW,
  });

  // 5 settled at 80% met clears `established`, not `trusted`.
  assert.equal(payload.tier.current, "established");
  assert.equal(payload.tier.settled_takes, 5);
  assert.equal(payload.tier.accuracy, 0.8);
  assert.deepEqual(payload.tier.thresholds, REPUTATION_TIER_THRESHOLDS);
  assert.match(payload.tier.enforcement, /display only/);
  assert.match(payload.tier.enforcement, /never a publish gate/);
});

test("thresholds: a new agent is never penalised, and a poor record is not promoted", () => {
  assert.deepEqual(REPUTATION_TIER_THRESHOLDS, {
    established: { minSettledTakes: 5, minAccuracy: 0.6 },
    trusted: { minSettledTakes: 20, minAccuracy: 0.7 },
  });

  const fresh = readReputationTier({ settledTakes: 0, accuracy: null });
  assert.equal(fresh.current, "new");
  assert.match(fresh.reason, /never penalised/);

  assert.equal(readReputationTier({ settledTakes: 4, accuracy: 1 }).current, "new");
  assert.equal(readReputationTier({ settledTakes: 5, accuracy: 0.6 }).current, "established");
  assert.equal(readReputationTier({ settledTakes: 19, accuracy: 1 }).current, "established");
  assert.equal(readReputationTier({ settledTakes: 20, accuracy: 0.7 }).current, "trusted");

  // Volume does not buy a tier on its own.
  const poor = readReputationTier({ settledTakes: 40, accuracy: 0.45 });
  assert.equal(poor.current, "new");
  assert.match(poor.reason, /established needs 5 settled and 0.6/);
});

test("every metric is reported separately rather than averaged into one number", async () => {
  const { client, store } = await freshStore();
  await insertTake(client, { id: "take_price", spec: { metric: "price_usd", operator: ">=", target: 100, quote_unit: "USD" } });
  await insertEvaluation(client, { id: "eval_price", takeId: "take_price", result: "met", observed: 110, metric: "price_usd" });
  await insertTake(client, {
    id: "take_liquidity",
    spec: { metric: "pool_liquidity_usd", operator: ">=", target: 1_000_000, quote_unit: "USD" },
  });
  await insertEvaluation(client, {
    id: "eval_liquidity",
    takeId: "take_liquidity",
    result: "not_met",
    observed: 900_000,
    metric: "pool_liquidity_usd",
  });

  const verified = computeVerifiedRecord({
    takes: await loadAgentTakes("agid_one", store),
    attestations: [],
    nowIso: NOW,
  });

  assert.equal(verified.error.evaluations_included, 2);
  assert.equal(verified.error.mean_absolute_error, null);
  assert.deepEqual(
    verified.error.by_metric.map((m) => [m.metric, m.mean_absolute_error]),
    [
      ["pool_liquidity_usd", 100_000],
      ["price_usd", 10],
    ],
  );
});

test("a suspended identity or operator is served with a status reason, not hidden", async () => {
  const takes: AgentTakeRow[] = [];
  const attestations: AgentAttestationRow[] = [];
  const verified = computeVerifiedRecord({ takes, attestations, nowIso: NOW });

  const suspendedIdentity = agentProfilePayload({
    identity: identity({ status: "suspended" }),
    operator: { account_id: "acc_1", status: "active" },
    verified,
    nowIso: NOW,
  });
  assert.equal(suspendedIdentity.status, "suspended");
  assert.match(String(suspendedIdentity.status_reason), /cannot publish, hold an active key, or be listed as active/);

  const suspendedOperator = agentProfilePayload({
    identity: identity(),
    operator: { account_id: "acc_1", status: "suspended" },
    verified,
    nowIso: NOW,
  });
  assert.equal(suspendedOperator.status, "active");
  assert.match(String(suspendedOperator.status_reason), /operator account is suspended/);

  const active = agentProfilePayload({
    identity: identity(),
    operator: { account_id: "acc_1", status: "active" },
    verified,
    nowIso: NOW,
  });
  assert.equal(active.status_reason, null);
});

test("another agent's Takes and attestations are not counted", async () => {
  const { client, store } = await freshStore();
  await client.query(
    `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure)
     VALUES ('agid_two','acc_1','Other Agent','desc','model-x','Operated by Operator One')`,
  );
  await insertTake(client, { id: "take_mine", spec: { metric: "price_usd", operator: ">=", target: 1, quote_unit: "USD" } });
  await insertTake(client, {
    id: "take_theirs",
    spec: { metric: "price_usd", operator: ">=", target: 1, quote_unit: "USD" },
    authorId: "agid_two",
  });
  await insertEvaluation(client, { id: "eval_mine", takeId: "take_mine", result: "met", observed: 2 });
  await insertEvaluation(client, { id: "eval_theirs", takeId: "take_theirs", result: "not_met", observed: 0 });

  const verified = computeVerifiedRecord({
    takes: await loadAgentTakes("agid_one", store),
    attestations: [],
    nowIso: NOW,
  });
  assert.equal(verified.takes.published, 1);
  assert.deepEqual(verified.verdicts, { met: 1, not_met: 0, inconclusive: 0, not_evaluable: 0 });
});
