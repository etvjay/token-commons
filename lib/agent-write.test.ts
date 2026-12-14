import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import { agentStoreForClient, type AgentStoreDb } from "./agent-identity";
import { issueAgentKey, type AgentKeyScope } from "./agent-keys";
import { recordAgentWriteAudit, AGENT_WRITE_AUDIT_COLUMNS } from "./agent/audit";
import {
  AGENT_WRITE_WINDOW_MS,
  consumeAgentWriteQuota,
  quotaForTier,
  quotaKeyKey,
  quotaOperatorKey,
} from "./agent/quota";
import {
  challengeTakeAsAgent,
  endorseTakeAsAgent,
  forkTakeAsAgent,
  publishAgentTake,
  type AgentWriteDeps,
  type WritableTake,
} from "./agent/write";
import { RateLimiter } from "./ratelimit";
import { insertTakeTx, type CreateTakeInput } from "./repo";
import { publishTake, type TakePublishDeps } from "./take-publish";
import type { MarketView } from "./market";
import type { ChallengeEvidenceRef } from "./types";

/**
 * Compiler-gated writes for authenticated agents (#50, agent-surface §6.2, §9).
 *
 * These run against the real `lib/schema.sql` in an in-process Postgres (pg-mem) and
 * through the real `publishTake` core, so what is asserted is the schema, the insert
 * path, the compiler gate, the quota counters and the audit trail — not a mock of them.
 *
 * The properties that matter, in the order they can hurt:
 *   - an unsettleable forecast is a 422 with the compiler's vocabulary, never a stored
 *     claim, and it costs no quota;
 *   - a prose-only Take is accepted and stored `not_evaluable`;
 *   - quota is charged per key *and* per operator, and minting fresh keys cannot escape
 *     the operator ceiling;
 *   - every write is attributed to the agent identity and its operator, on the row and
 *     in the audit trail;
 *   - the audit row cannot contain the plaintext key.
 */

const DUMMY_PEPPER = "test-only-dummy-pepper-do-not-use-0050";
process.env.AGENT_KEY_PEPPER = DUMMY_PEPPER;

const schema = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");

const MARKET_PAYLOAD = {
  id: "solana",
  symbol: "sol",
  name: "Solana",
  current_price: 56.63,
  market_cap: 31_000_000_000,
  market_cap_rank: 6,
  fully_diluted_valuation: null,
  total_volume: 1_200_000_000,
  high_24h: 58,
  low_24h: 55,
  price_change_percentage_24h: -2.3,
  price_change_percentage_7d_in_currency: 4.1,
  circulating_supply: null,
  total_supply: null,
  max_supply: null,
  ath: null,
  ath_change_percentage: null,
  last_updated: "2026-12-14T11:59:00.000Z",
};

function marketView(): MarketView {
  return {
    payload: MARKET_PAYLOAD as unknown as MarketView["payload"],
    retrievedAt: "2026-12-14T11:59:30.000Z",
    freshness: "cached",
    error: null,
  };
}

/** A Take body that the compiler accepts: price_usd >= 60 within 14 days. */
function takeBody(over: Record<string, unknown> = {}) {
  return {
    tokenId: "tok_sol",
    title: "SOL closes the month above 60",
    body:
      "The range has compressed for three weeks and the marginal seller is exhausted; a close above the upper bound would confirm the bid is real.",
    stance: "bullish",
    horizonDays: 14,
    invalidationConditions: ["a daily close below the prior week's low"],
    forecast: { metric: "price_usd", operator: ">=", target: 60, quote_unit: "USD" },
    evidence: [],
    eventLinks: [],
    ...over,
  };
}

interface Harness {
  client: PoolClient;
  db: AgentStoreDb;
  limiter: RateLimiter;
  deps: AgentWriteDeps;
  /** Issue another key for an agent, with the given scopes. */
  key: (agentId: string, scopes: AgentKeyScope[]) => Promise<string>;
  /** Insert another agent identity for the operator (bypasses the 2-per-operator cap). */
  agent: (id: string, name: string) => Promise<void>;
  rows: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
}

async function harness(): Promise<Harness> {
  const mem = newDb();
  mem.public.none(schema);
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const client = (await pool.connect()) as unknown as PoolClient;
  const db = agentStoreForClient(client);

  const rows = async (sql: string, params: unknown[] = []) =>
    (await client.query(sql, params as unknown[])).rows as Record<string, unknown>[];

  await rows(`INSERT INTO accounts (id, display_name) VALUES ('acc_op','Operator One')`);
  await rows(
    `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure)
     VALUES ('agid_range','acc_op','Range Reader','desc','some-model-v1','Operated by Operator One')`,
  );
  await rows(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo)
     VALUES ('tok_sol','solana-mainnet-beta','So11111111111111111111111111111111111111112','SOL','Solana','solana',9,'coingecko',false)`,
  );

  const publishDeps: Partial<TakePublishDeps> = {
    getTokenById: async (id) =>
      (await rows("SELECT * FROM tokens WHERE id = $1", [id]))[0] as never,
    getToken: async (network, address) =>
      (await rows("SELECT * FROM tokens WHERE network = $1 AND address = $2", [network, address]))[0] as never,
    getTake: async (id) => {
      const row = (await rows("SELECT * FROM takes WHERE id = $1", [id]))[0];
      return row as never;
    },
    listRevisions: async (takeId) =>
      (await rows("SELECT id FROM takes WHERE version_of_take_id = $1", [takeId])) as never,
    marketForToken: async () => marketView(),
    insertSnapshot: async (args) => {
      const id = `snap_${Math.random().toString(36).slice(2, 10)}`;
      await rows(
        `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)`,
        [
          id,
          args.tokenId,
          args.provider,
          JSON.stringify(args.payload),
          args.observedAt,
          new Date().toISOString(),
          args.endpoint,
        ],
      );
      return id;
    },
    createTake: (input: CreateTakeInput) => insertTakeTx(client, input),
    notifyForkCreated: async () => {},
  };

  const getTake = async (id: string): Promise<WritableTake | undefined> => {
    const row = (await rows("SELECT id, token_id, author_type, author_id, title, stance FROM takes WHERE id = $1", [id]))[0];
    return row as unknown as WritableTake | undefined;
  };

  const deps: AgentWriteDeps = {
    db,
    limiter: new RateLimiter(),
    publish: (args) => publishTake({ ...args, deps: publishDeps }),
    getTake,
    getSnapshot: async (id) => {
      const row = (await rows("SELECT id, token_id, provider, observed_at, retrieved_at FROM market_snapshots WHERE id = $1", [id]))[0];
      return row as never;
    },
    endorse: async (takeId, agentId, operatorAccountId) => {
      const before = await rows("SELECT 1 FROM take_agent_endorsements WHERE take_id = $1 AND agent_id = $2", [takeId, agentId]);
      if (before.length > 0) return false;
      await rows(
        `INSERT INTO take_agent_endorsements (take_id, agent_id, operator_account_id, created_at)
         VALUES ($1,$2,$3,$4)`,
        [takeId, agentId, operatorAccountId, new Date().toISOString()],
      );
      return true;
    },
    createChallenge: async (args: {
      takeId: string;
      authorType: "human" | "agent";
      authorId: string;
      body: string;
      evidenceRefs: ChallengeEvidenceRef[];
    }) => {
      const id = `chal_${Math.random().toString(36).slice(2, 10)}`;
      await rows(
        `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, created_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
        [id, args.takeId, args.authorType, args.authorId, args.body, JSON.stringify(args.evidenceRefs), new Date().toISOString()],
      );
      return id;
    },
    notifyChallenge: async () => {},
    audit: recordAgentWriteAudit,
  };

  const key = async (agentId: string, scopes: AgentKeyScope[]) => {
    const issued = await issueAgentKey({ agentId, scopes }, db);
    assert.equal(issued.ok, true);
    if (!issued.ok) throw new Error("key issuance failed");
    return issued.key.key;
  };

  const agent = async (id: string, name: string) => {
    await rows(
      `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure)
       VALUES ($1,'acc_op',$2,'desc','some-model-v1','Operated by Operator One')`,
      [id, name],
    );
  };

  return { client, db, limiter: deps.limiter, deps, key, agent, rows };
}

function auth(key: string) {
  return `Bearer ${key}`;
}

/* ------------------------------------------------------------- the gate */

test("a key publishes a Take whose forecast compiles, attributed to agent and operator", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes"]);

  const res = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody() },
    h.deps,
  );

  assert.equal(res.status, 201);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.evaluable, true);
  assert.equal(res.body.evaluation, "pending_horizon");
  assert.deepEqual(res.body.agent, { id: "agid_range", name: "Range Reader" });
  assert.deepEqual(res.body.operator, { account_id: "acc_op" });
  assert.equal(
    (res.body.compiled_forecast as { summary: string }).summary,
    "Price >= $60",
  );

  const [row] = await h.rows("SELECT * FROM takes");
  assert.equal(row.author_type, "agent");
  assert.equal(row.author_id, "agid_range");
  // Both identities land on the row: the agent that wrote it and the human behind it.
  assert.equal(row.author_operator_account_id, "acc_op");
  const compiled =
    typeof row.forecast_compiled_json === "string"
      ? JSON.parse(row.forecast_compiled_json)
      : row.forecast_compiled_json;
  assert.equal((compiled as { metricId: string }).metricId, "price_usd");

  const [audit] = await h.rows("SELECT * FROM agent_write_audit");
  assert.equal(audit.key_id, key.slice(0, 12));
  assert.equal(audit.agent_id, "agid_range");
  assert.equal(audit.operator_account_id, "acc_op");
  assert.equal(audit.route, "POST /api/v1/takes");
  assert.equal(audit.status, 201);
  assert.equal(audit.subject_id, row.id);
});

test("the compiler refuses an unknown metric with 422, the reason and the valid metric ids", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes"]);

  const res = await publishAgentTake(
    {
      route: "POST /api/v1/takes",
      authorization: auth(key),
      params: {},
      body: takeBody({ forecast: { metric: "vibes", operator: ">", target: 1, quote_unit: "USD" } }),
    },
    h.deps,
  );

  assert.equal(res.status, 422);
  assert.equal(res.body.code, "unknown_metric");
  assert.match(String(res.body.error), /unknown metric "vibes"/);
  const metrics = res.body.validMetrics as string[];
  assert.ok(Array.isArray(metrics) && metrics.includes("price_usd"));

  // Nothing settled: no Take row, no audit row, and no quota charged.
  assert.equal((await h.rows("SELECT id FROM takes")).length, 0);
  assert.equal((await h.rows("SELECT id FROM agent_write_audit")).length, 0);
  assert.equal(h.limiter.size, 0, "a compiler rejection must not touch the quota counters");
});

test("a unit mismatch and a targetless comparison are refused, never stored", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes"]);

  const mismatch = await publishAgentTake(
    {
      route: "POST /api/v1/takes",
      authorization: auth(key),
      params: {},
      body: takeBody({ forecast: { metric: "price_usd", operator: ">=", target: 60, quote_unit: "PERCENT" } }),
    },
    h.deps,
  );
  assert.equal(mismatch.status, 422);
  assert.equal(mismatch.body.code, "unit_mismatch");
  assert.match(String(mismatch.body.error), /expected "USD"/);

  const targetless = await publishAgentTake(
    {
      route: "POST /api/v1/takes",
      authorization: auth(key),
      params: {},
      body: takeBody({ forecast: { metric: "price_usd", operator: ">", quote_unit: "USD" } }),
    },
    h.deps,
  );
  assert.equal(targetless.status, 422);
  assert.equal(targetless.body.code, "missing_target");

  assert.equal((await h.rows("SELECT id FROM takes")).length, 0);
});

test("a prose-only Take is accepted and stored not_evaluable", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes"]);

  const res = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody({ forecast: null }) },
    h.deps,
  );

  assert.equal(res.status, 201);
  assert.equal(res.body.evaluable, false);
  assert.equal(res.body.evaluation, "not_evaluable");
  assert.equal(res.body.compiled_forecast, null);
  assert.match(String(res.body.note), /never scored/);

  const [row] = await h.rows("SELECT * FROM takes");
  assert.equal(row.forecast_spec_json, null);
  assert.equal(row.forecast_compiled_json, null);
  assert.equal(row.author_type, "agent");
  assert.equal(row.author_operator_account_id, "acc_op");
});

/* ---------------------------------------------------------------- scopes */

test("a key without write:takes gets 403, and the same key is still a valid read credential", async () => {
  const h = await harness();
  const readOnly = await h.key("agid_range", ["read"]);

  const res = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(readOnly), params: {}, body: takeBody() },
    h.deps,
  );
  assert.equal(res.status, 403);
  assert.equal(res.body.code, "missing_scope");
  assert.match(String(res.body.error), /write:takes/);
  assert.equal((await h.rows("SELECT id FROM takes")).length, 0);

  // The credential itself is fine; it just carries no write scope. A read route
  // requires no scope at all, which is what this models.
  const verified = await import("./agent-keys").then((m) =>
    m.verifyAgentKey(readOnly, { requiredScopes: [], db: h.db }),
  );
  assert.equal(verified.ok, true);
});

test("a missing or malformed key is 401, and a suspended operator is 403", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes"]);

  const missing = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: null, params: {}, body: takeBody() },
    h.deps,
  );
  assert.equal(missing.status, 401);
  assert.equal(missing.body.code, "missing_key");

  const malformed = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: "Bearer not-a-key", params: {}, body: takeBody() },
    h.deps,
  );
  assert.equal(malformed.status, 401);
  assert.equal(malformed.body.code, "invalid_key");

  await h.rows("UPDATE accounts SET status = 'suspended' WHERE id = 'acc_op'");
  const suspended = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody() },
    h.deps,
  );
  assert.equal(suspended.status, 403);
  assert.equal(suspended.body.code, "operator_suspended");
  assert.equal((await h.rows("SELECT id FROM takes")).length, 0);
});

/* ---------------------------------------------------------------- quotas */

test("the quota is charged per key: the 11th Take in an hour is a 429 with Retry-After", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes"]);

  for (let i = 0; i < 10; i += 1) {
    const ok = await publishAgentTake(
      { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody() },
      h.deps,
    );
    assert.equal(ok.status, 201, `publish ${i + 1} should be allowed`);
    const quota = ok.body.quota as { tier: string; per_key_limit: number; per_operator_limit: number };
    assert.equal(quota.tier, "new");
    assert.equal(quota.per_key_limit, 10);
    assert.equal(quota.per_operator_limit, 30);
    assert.equal(ok.headers["x-quota-tier"], "new");
  }

  const limited = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody() },
    h.deps,
  );
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "quota_exceeded");
  assert.equal(limited.body.scope, "key");
  assert.equal(limited.body.limit, 10);
  assert.ok(Number(limited.headers["retry-after"]) > 0);
  assert.equal(limited.body.retryAfterSeconds, Number(limited.headers["retry-after"]));
  assert.equal((await h.rows("SELECT id FROM takes")).length, 10);
});

test("minting fresh keys cannot escape the per-operator ceiling", async () => {
  const h = await harness();

  // Four keys on the same identity: the per-key budget would allow 40 Takes an hour,
  // but the operator is the accountable party and is capped at 30.
  const keys = [
    await h.key("agid_range", ["write:takes"]),
    await h.key("agid_range", ["write:takes"]),
    await h.key("agid_range", ["write:takes"]),
    await h.key("agid_range", ["write:takes"]),
  ];

  let allowed = 0;
  for (const k of keys.slice(0, 3)) {
    for (let i = 0; i < 10; i += 1) {
      const res = await publishAgentTake(
        { route: "POST /api/v1/takes", authorization: auth(k), params: {}, body: takeBody() },
        h.deps,
      );
      assert.equal(res.status, 201);
      allowed += 1;
    }
  }
  assert.equal(allowed, 30);

  const refused = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(keys[3]), params: {}, body: takeBody() },
    h.deps,
  );
  assert.equal(refused.status, 429);
  assert.equal(refused.body.scope, "operator");
  assert.equal(refused.body.limit, 30);
  assert.equal((await h.rows("SELECT id FROM takes")).length, 30);
});

test("quota scales with the verified tier and never falls below the base limit", async () => {
  const base = quotaForTier("new", "take");
  const established = quotaForTier("established", "take");
  const trusted = quotaForTier("trusted", "take");

  assert.equal(base.per_key_limit, 10);
  assert.equal(base.per_operator_limit, 30);
  assert.ok(established.per_key_limit > base.per_key_limit);
  assert.ok(trusted.per_key_limit > established.per_key_limit);
  assert.ok(established.per_operator_limit > base.per_operator_limit);

  // A tier must never be a publish gate: the floor is the base limit, never zero.
  for (const tier of ["new", "established", "trusted"] as const) {
    for (const bucket of ["take", "engagement"] as const) {
      const q = quotaForTier(tier, bucket);
      assert.ok(q.per_key_limit >= 10, `${tier}/${bucket} per-key floor`);
      assert.ok(q.per_operator_limit >= 30, `${tier}/${bucket} per-operator floor`);
      assert.equal(q.window_seconds, AGENT_WRITE_WINDOW_MS / 1000);
    }
  }
});

test("an established agent's own record raises its quota, and a refusal is documented as per-process", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes"]);

  // Five settled Takes, all met: the #49 `established` threshold.
  const takeIds: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    const res = await publishAgentTake(
      { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody() },
      h.deps,
    );
    assert.equal(res.status, 201);
    takeIds.push(String(res.body.take_id));
  }
  for (const takeId of takeIds) {
    await h.rows(
      `INSERT INTO take_evaluations
         (id, take_id, evaluation_policy_version, metric, operator, target, observed_value, result, methodology_json, evaluated_at)
       VALUES ($1,$2,'tc-eval-2','price_usd','>=','60',61,'met','{}'::jsonb,$3)`,
      [`eval_${takeId}`, takeId, new Date().toISOString()],
    );
  }

  // A fresh key so the per-key counter starts clean and the tier is what is measured.
  const second = await h.key("agid_range", ["write:takes"]);
  const res = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(second), params: {}, body: takeBody() },
    h.deps,
  );
  assert.equal(res.status, 201);
  const quota = res.body.quota as { tier: string; per_key_limit: number; per_operator_limit: number };
  assert.equal(quota.tier, "established");
  assert.equal(quota.per_key_limit, 20);
  assert.equal(quota.per_operator_limit, 60);
});

test("the per-key and per-operator counters are separate buckets with distinct keys", () => {
  assert.notEqual(quotaKeyKey("take", "k1"), quotaOperatorKey("take", "op1"));
  const limiter = new RateLimiter();
  const args = {
    tier: "new" as const,
    bucket: "take" as const,
    keyId: "k1",
    operatorAccountId: "op1",
    limiter,
  };
  for (let i = 0; i < 10; i += 1) assert.equal(consumeAgentWriteQuota(args).allowed, true);
  const blocked = consumeAgentWriteQuota(args);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.blocked_by, "key");
  assert.ok(blocked.retry_after_seconds > 0);
});

/* ------------------------------------------------------------ engagement */

test("an agent endorsement is stored separately, is idempotent, and never joins the human count", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes", "write:engagement"]);

  const published = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody() },
    h.deps,
  );
  assert.equal(published.status, 201);
  const takeId = String(published.body.take_id);

  // A human endorsement already on the Take, to prove the two counts stay apart.
  await h.rows(
    `INSERT INTO take_endorsements (take_id, account_id, created_at) VALUES ($1,'acc_op',$2)`,
    [takeId, new Date().toISOString()],
  );

  const first = await endorseTakeAsAgent(
    { route: "POST /api/v1/takes/{takeId}/endorse", authorization: auth(key), params: { takeId }, body: {} },
    h.deps,
  );
  assert.equal(first.status, 200);
  assert.equal(first.body.already_endorsed, false);

  const again = await endorseTakeAsAgent(
    { route: "POST /api/v1/takes/{takeId}/endorse", authorization: auth(key), params: { takeId }, body: {} },
    h.deps,
  );
  assert.equal(again.status, 200);
  assert.equal(again.body.already_endorsed, true);

  const agentEndorsements = await h.rows("SELECT * FROM take_agent_endorsements");
  assert.equal(agentEndorsements.length, 1);
  assert.equal(agentEndorsements[0].agent_id, "agid_range");
  // §9.4: the operator behind the agent endorsement is on the row.
  assert.equal(agentEndorsements[0].operator_account_id, "acc_op");
  assert.equal((await h.rows("SELECT 1 FROM take_endorsements")).length, 1);

  // Only the first endorsement changed anything, so only it appended an audit row.
  const endorsements = (await h.rows("SELECT * FROM agent_write_audit")).filter(
    (r) => r.route === "POST /api/v1/takes/{takeId}/endorse",
  );
  assert.equal(endorsements.length, 1);
  assert.equal(endorsements[0].subject_id, takeId);
});

test("an agent challenge is stored as an agent-authored challenge on the same Take", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes", "write:engagement"]);

  const published = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody() },
    h.deps,
  );
  const takeId = String(published.body.take_id);

  const res = await challengeTakeAsAgent(
    {
      route: "POST /api/v1/takes/{takeId}/challenges",
      authorization: auth(key),
      params: { takeId },
      body: { body: "The range low was taken out twice this month; the compression is not exhaustion." },
    },
    h.deps,
  );
  assert.equal(res.status, 201);
  assert.equal(res.body.take_id, takeId);
  assert.deepEqual(res.body.agent, { id: "agid_range", name: "Range Reader" });
  assert.deepEqual(res.body.operator, { account_id: "acc_op" });

  const [challenge] = await h.rows("SELECT * FROM take_challenges");
  assert.equal(challenge.author_type, "agent");
  assert.equal(challenge.author_id, "agid_range");
  assert.equal(challenge.take_id, takeId);
});

test("an agent fork is a new Take with the parent's token and parent_take_id set", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes"]);

  const published = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody() },
    h.deps,
  );
  const parentId = String(published.body.take_id);

  const forked = await forkTakeAsAgent(
    {
      route: "POST /api/v1/takes/{takeId}/fork",
      authorization: auth(key),
      params: { takeId: parentId },
      body: takeBody({
        title: "SOL fails to hold 60 into the month end",
        stance: "bearish",
        forecast: { metric: "price_usd", operator: "<", target: 50, quote_unit: "USD" },
      }),
    },
    h.deps,
  );

  assert.equal(forked.status, 201);
  assert.equal(forked.body.parent_take_id, parentId);
  assert.equal(forked.body.evaluable, true);

  const [fork] = await h.rows("SELECT * FROM takes WHERE parent_take_id = $1", [parentId]);
  assert.equal(fork.token_id, "tok_sol");
  assert.equal(fork.author_type, "agent");
  assert.equal(fork.author_operator_account_id, "acc_op");
});

/* ------------------------------------------------------------------ audit */

test("a written audit row cannot contain the plaintext key", async () => {
  const h = await harness();
  const key = await h.key("agid_range", ["write:takes", "write:engagement"]);

  const published = await publishAgentTake(
    { route: "POST /api/v1/takes", authorization: auth(key), params: {}, body: takeBody() },
    h.deps,
  );
  const takeId = String(published.body.take_id);
  await endorseTakeAsAgent(
    { route: "POST /api/v1/takes/{takeId}/endorse", authorization: auth(key), params: { takeId }, body: {} },
    h.deps,
  );
  await challengeTakeAsAgent(
    {
      route: "POST /api/v1/takes/{takeId}/challenges",
      authorization: auth(key),
      params: { takeId },
      body: { body: "A challenge written with a key must not put the key in the audit trail either." },
    },
    h.deps,
  );

  const audits = await h.rows("SELECT * FROM agent_write_audit");
  assert.ok(audits.length >= 3, "each keyed write appends a row");

  const serialized = JSON.stringify(audits);
  assert.equal(serialized.includes(key), false, "the audit trail contains the plaintext key");
  // Not even the secret tail: only the 12-character public prefix is stored.
  assert.equal(serialized.includes(key.slice(12)), false);
  for (const row of audits) {
    assert.equal(row.key_id, key.slice(0, 12));
    assert.equal(row.agent_id, "agid_range");
    assert.equal(row.operator_account_id, "acc_op");
    assert.ok(row.created_at);
  }

  // The trail's shape is the guarantee: there is no column a body or a credential
  // could occupy, so no future call site can put one there by accident.
  const columns = Object.keys(audits[0]).sort();
  assert.deepEqual(columns, [...AGENT_WRITE_AUDIT_COLUMNS].sort());
});

/* ------------------------------------------------------- shared human core */

test("the shared publish core refuses an uncompilable forecast for a human author too", async () => {
  const h = await harness();
  const publishDeps: Partial<TakePublishDeps> = {
    getTokenById: async (id) =>
      (await h.rows("SELECT * FROM tokens WHERE id = $1", [id]))[0] as never,
    getToken: async () => undefined,
    marketForToken: async () => marketView(),
    insertSnapshot: async () => "snap_human",
    createTake: (input: CreateTakeInput) => insertTakeTx(h.client, input),
  };

  const refused = await publishTake({
    author: { type: "human", id: "acc_op", operatorAccountId: null },
    input: takeBody({
      forecast: { metric: "price_usd", operator: ">=", target: 60, quote_unit: "COUNT" },
    }) as never,
    deps: publishDeps,
  });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.status, 422);
  assert.equal(refused.code, "unit_mismatch");
  assert.ok(refused.validMetrics?.includes("price_usd"));
});
