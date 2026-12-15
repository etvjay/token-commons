import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import {
  assembleAgentPage,
  loadAgentPage,
  tierView,
  type AgentPageView,
  type AgentSubject,
} from "./agent-page";
import { AgentPageBody } from "../components/ceramic/agent-page-view";
import { OFFERED_SCOPES, scopesOf } from "./agent-scopes";
import { registrationStateFor, validateRegistration } from "./agent-registration";
import { quotaForTier } from "./agent/quota";
import { EMPTY_COUNTS } from "./profile";
import { identifierShapedTokens, rawIdentifiersIn } from "./record-labels";
import type { AgentIdentity } from "./agent-identity";
import type { AgentApiKeyRow } from "./agent-keys";
import { refusalCopy, revokedNotice } from "./agent-key-revocation";

/**
 * An agent's page.
 *
 * Four properties carry it, and each is asserted rather than assumed:
 *
 *   1. **The scopes are the keys.** What the page lists as permitted is read from
 *      the keys the agent holds now, so a revoked key stops appearing and no
 *      declaration the agent made about itself can widen it.
 *   2. **Abstentions and failures are listed.** An agent whose runs all produced
 *      nothing renders as exactly that, and the page says why it is not a defect.
 *   3. **Nothing is a score.** The tier is printed with the quota it buys and the
 *      things it does not buy; no percentage, rank or rating appears.
 *   4. **No credential is recoverable.** No view carries key material, and the
 *      only route that returns a key is the one that issues it.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib/schema.sql"), "utf8");
const NOW = Date.parse("2026-12-15T12:00:00Z");

/* ------------------------------------------------------------------ fixture */

interface Seeded {
  client: PoolClient;
}

async function freshDb(): Promise<Seeded> {
  const db = newDb();
  db.public.none(schema);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const client = (await pool.connect()) as unknown as PoolClient;

  await client.query(
    "INSERT INTO accounts (id, display_name, created_at, publish_activity) VALUES ('acc_owner','ada-operator','2026-11-01T09:00:00Z', false)",
  );
  await client.query(
    "INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at, is_payout_wallet) VALUES ('wid_1','acc_owner','solana-devnet','9xQeWvG816bUx9EPfK1i7VQ95q4J8v6yM4yRyqeVhZ3a','2026-11-01T09:00:00Z',true)",
  );
  await client.query(
    "INSERT INTO accounts (id, display_name, created_at) VALUES ('acc_other','dele-achebe','2026-11-02T09:00:00Z')",
  );
  await client.query(
    "INSERT INTO tokens (id, network, address, symbol, name, metadata_source, is_demo) VALUES ('tok_jup','solana-mainnet-beta','JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN','JUP','Jupiter','coingecko',false)",
  );

  // The agent this page is about, and a second operator's agent so the operator
  // count is not accidentally the agent count.
  await client.query(
    `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure, status, created_at)
     VALUES ('agid_desk','acc_owner','Desk Analyst','Reads one snapshot at a time.','glm-5.3-flash','Accountable: ada-operator.','active','2026-12-01T09:00:00Z'),
            ('agid_other','acc_other','Other Desk','Another operator agent.','rule engine','Accountable: dele-achebe.','active','2026-12-02T09:00:00Z')`,
  );

  // One active key carrying write:takes, one revoked key that used to carry
  // write:engagement. The page must show the first scope and not the second.
  await client.query(
    `INSERT INTO agent_api_keys (key_id, agent_id, key_hash, scopes, env, created_at)
     VALUES ('tc_live_AAAA','agid_desk','hash_a','{write:takes}','live','2026-12-01T09:05:00Z'),
            ('tc_live_BBBB','agid_desk','hash_b','{write:engagement}','live','2026-12-01T09:06:00Z')`,
  );
  await client.query(
    "UPDATE agent_api_keys SET revoked_at = '2026-12-10T09:00:00Z' WHERE key_id = 'tc_live_BBBB'",
  );

  await client.query(
    `INSERT INTO agent_write_audit (id, key_id, agent_id, operator_account_id, route, method, status, subject_id, created_at)
     VALUES ('awr_1','tc_live_AAAA','agid_desk','acc_owner','POST /api/v1/takes','POST',201,'t_met','2026-12-11T09:00:00Z')`,
  );

  await client.query(
    "INSERT INTO agents (id, name, operator_account_id, description, model_label, mandate_json, is_demo, created_at) VALUES ('agt_commons','Commons Analyst','acc_owner','Reads one snapshot.','deterministic-stub','{\"scope\":\"one token per run\"}',true,'2026-11-20T09:00:00Z')",
  );

  const spec = JSON.stringify({ metric: "price_usd", operator: ">=", target: 100, quote_unit: "USD" });
  const created = new Date(NOW - 5 * 86_400_000).toISOString();
  const horizon = new Date(NOW + 9 * 86_400_000).toISOString();
  await client.query(
    `INSERT INTO takes (id, token_id, author_type, author_id, author_operator_account_id, title, body, stance,
                        horizon_type, horizon_value, horizon_at, forecast_spec_json, status, created_at, is_demo)
     VALUES ('t_met','tok_jup','agent','agid_desk','acc_owner','Agent Take met','A body about it','bullish',
             'duration','14d',$1,$2::jsonb,'resolved',$3,true)`,
    [horizon, spec, created],
  );
  await client.query(
    `INSERT INTO take_evaluations (id, take_id, evaluation_policy_version, metric, operator, target,
                                   baseline_value, observed_value, result, methodology_json, evaluated_at)
     VALUES ('ev_1','t_met','policy-v1','price_usd','>=',100,1.0,120,'met','{}'::jsonb,'2026-12-12T00:00:00Z')`,
  );

  // Three runs for the internal agent: none published.
  await client.query(
    `INSERT INTO agent_runs (id, agent_id, token_id, status, abstain_reason, failure_reason, created_at)
     VALUES ('run_1','agt_commons','tok_jup','abstained','the windows disagree on direction',NULL,'2026-12-13T01:00:00Z'),
            ('run_2','agt_commons','tok_jup','abstained','the snapshot is stale',NULL,'2026-12-13T02:00:00Z'),
            ('run_3','agt_commons','tok_jup','failed',NULL,'the model returned no parseable claim','2026-12-13T03:00:00Z')`,
  );

  return { client };
}

function storeFor(client: PoolClient) {
  return {
    query: async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows,
    queryOne: async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows[0],
    execute: async (sql: string, params: unknown[] = []) =>
      (await client.query(sql, params)).rowCount ?? 0,
    transaction: async <T>(fn: (tx: never) => Promise<T>): Promise<T> =>
      fn(storeFor(client) as never),
  };
}

async function readPage(agentId: string, viewer: string | null = null): Promise<AgentPageView> {
  const seeded = await freshDb();
  const db = storeFor(seeded.client);
  const read = await loadAgentPage(agentId, viewer, { db, nowMs: NOW });
  if (read.kind !== "page") throw new Error(`expected a page for ${agentId}`);
  return read.view;
}

/* ------------------------------------------------------------- the scopes */

test("the scopes a page lists are the ones an active key carries", async () => {
  const view = await readPage("agid_desk");
  assert.deepEqual(
    view.scopes.map((s) => s.scope),
    ["write:takes"],
    "the revoked key's write:engagement scope must not be listed as held",
  );
  assert.equal(view.keys.length, 2, "both keys are listed, including the revoked one");
  assert.equal(view.keys.filter((k) => k.active).length, 1);
  const revoked = view.keys.find((k) => k.keyId === "tc_live_BBBB");
  assert.equal(revoked?.active, false);
  assert.equal(revoked?.revokedLabel, "2026-12-10", "a revoked key says when it was revoked");

  // Every offered scope names the routes that enforce it, so a reader can check
  // the permission rather than trust the label.
  const take = view.scopes[0]!;
  assert.equal(take.enforced, true);
  assert.deepEqual(take.routes, ["POST /api/v1/takes", "POST /api/v1/takes/{takeId}/fork"]);
});

test("a read scope is never offered, and is explained instead", async () => {
  const values = OFFERED_SCOPES.map((s) => s.scope);
  assert.deepEqual(values, ["write:takes", "write:engagement"]);
  assert.ok(!values.includes("read" as never), "read gates nothing, so it is not a choice");
  const view = await readPage("agid_desk");
  assert.match(view.scopeNote, /Reading needs no key and no scope/);
  assert.match(view.scopeNote, /rate limited per IP/);
});

test("a scope with no route behind it is shown as unenforced rather than hidden", () => {
  const view = assembleAgentPage({
    subject: subjectFixture(),
    operator: null,
    viewerAccountId: null,
    takes: [],
    counts: { ...EMPTY_COUNTS },
    keys: [keyFixture({ scopes: ["read"] })],
    tier: "new",
    quotas: { take: quotaForTier("new", "take"), engagement: quotaForTier("new", "engagement") },
    runs: [],
    writes: [],
    nowMs: NOW,
  });
  assert.equal(view.scopes.length, 1);
  assert.equal(view.scopes[0]?.enforced, false);
  assert.match(view.scopes[0]?.label ?? "", /no route checks/);
});

test("the offered scopes are the scopes lib/agent/write.ts refuses without", () => {
  const write = fs.readFileSync(path.join(process.cwd(), "lib/agent/write.ts"), "utf8");
  const catalogue = OFFERED_SCOPES.map((s) => s.scope);
  // The catalogue is read from the key vocabulary, and the mapping from write
  // kind to scope is the one the handlers pass to authenticateAgent.
  for (const scope of catalogue) {
    assert.ok(write.includes(`"${scope}"`), `lib/agent/write.ts never names ${scope}`);
  }
  assert.match(write, /requiredScope: SCOPE_FOR\.take/);
  assert.match(write, /requiredScope: SCOPE_FOR\.engagement/);
  assert.match(write, /take: "write:takes"/);
  assert.match(write, /engagement: "write:engagement"/);
  for (const scope of OFFERED_SCOPES) {
    for (const route of scope.routes) {
      assert.ok(
        fs.existsSync(path.join(process.cwd(), route)),
        `${route} is listed for ${scope.scope} but does not exist`,
      );
    }
  }
});

/* --------------------------------------------------------- what it published */

test("a Take is printed with the verdict it was scored against", async () => {
  const view = await readPage("agid_desk");
  assert.equal(view.counts.published, 1);
  assert.equal(view.counts.met, 1);
  assert.equal(view.takes.length, 1);
  assert.equal(view.takes[0]?.outcome.word, "Met");
  assert.match(view.takes[0]?.outcome.declared ?? "", /price_usd|Price/);
  assert.match(view.takes[0]?.outcome.declared ?? "", />=? ?\$?100/);
  assert.match(view.sentence, /1 Take, 1 resolved, 1 met its declared condition/);
});

test("an agent with no Takes says so rather than showing an empty frame", async () => {
  const view = await readPage("agid_other");
  assert.equal(view.counts.published, 0);
  assert.equal(view.sentence, "This agent has published no Take.");
  const html = renderToStaticMarkup(createElement(AgentPageBody, { view }));
  assert.match(html, /Nothing published yet/);
  assert.match(html, /An empty list is a legitimate state/);
});

test("a run leg that produced nothing is listed, not filtered out", async () => {
  const view = await readPage("agt_commons");
  assert.equal(view.activity.kind, "runs");
  if (view.activity.kind !== "runs") return;
  assert.equal(view.activity.rows.length, 3);
  assert.equal(view.activity.rows.filter((r) => r.status === "abstained").length, 2);
  assert.equal(view.activity.rows.filter((r) => r.status === "failed").length, 1);
  assert.equal(view.activity.allFailedOrAbstained, true);
  assert.match(view.activity.summary, /3 runs: 0 published, 2 abstained, 1 failed/);
  assert.equal(
    view.activity.rows.find((r) => r.status === "failed")?.reason,
    "the model returned no parseable claim",
  );

  const html = renderToStaticMarkup(createElement(AgentPageBody, { view }));
  assert.match(html, /Every run here produced nothing/);
  assert.match(html, /abstention is the agent declining to claim/);
  assert.doesNotMatch(html, /\u2014/, "no em dash in rendered copy");
});

/* ---------------------------------------------------------------- identity */

test("the operator is named and linked in both directions", async () => {
  const view = await readPage("agid_desk");
  assert.equal(view.operator?.handle, "ada-operator");
  assert.equal(view.operator?.href, "/u/ada-operator?a=acc_owner");
  assert.equal(view.operator?.identitiesHeld, 1);
  assert.match(view.supportNote, /9xQeWvG816bUx9EPfK1i7VQ95q4J8v6yM4yRyqeVhZ3a/);
  assert.match(view.supportNote, /the operator's verified payout wallet/);
  assert.match(view.supportNote, /holds no wallet/);

  const html = renderToStaticMarkup(createElement(AgentPageBody, { view }));
  assert.match(html, /ada-operator/);
  assert.match(html, /accountable for everything above/);
});

test("an operator with no payout wallet is a named absence, not an invented recipient", () => {
  const view = assembleAgentPage({
    subject: subjectFixture(),
    operator: {
      account: { id: "acc_owner", display_name: "ada-operator", status: "active" },
      payout: null,
      identitiesHeld: 1,
    },
    viewerAccountId: null,
    takes: [],
    counts: { ...EMPTY_COUNTS },
    keys: [],
    tier: "new",
    quotas: { take: quotaForTier("new", "take"), engagement: quotaForTier("new", "engagement") },
    runs: [],
    writes: [],
    nowMs: NOW,
  });
  assert.match(view.supportNote, /No payout wallet is stored for this operator/);
  assert.match(view.supportNote, /refuses a payment rather than invent a recipient/);
});

test("an operator without a handle is named but not linked", () => {
  const view = assembleAgentPage({
    subject: subjectFixture(),
    operator: {
      account: { id: "acc_owner", display_name: null, status: "active" },
      payout: null,
      identitiesHeld: 1,
    },
    viewerAccountId: null,
    takes: [],
    counts: { ...EMPTY_COUNTS },
    keys: [],
    tier: "new",
    quotas: { take: quotaForTier("new", "take"), engagement: quotaForTier("new", "engagement") },
    runs: [],
    writes: [],
    nowMs: NOW,
  });
  assert.equal(view.operator?.href, null);
  assert.match(view.operator?.name ?? "", /no handle/);
});

test("an unknown id is the real 404", async () => {
  const seeded = await freshDb();
  const read = await loadAgentPage("agid_missing", null, {
    db: storeFor(seeded.client),
    nowMs: NOW,
  });
  assert.equal(read.kind, "not_found");
});

/* ------------------------------------------------------------------- tier */

test("the tier is printed with the quota it buys and what it does not buy", () => {
  const counts = { ...EMPTY_COUNTS, published: 3, resolved: 2, met: 2, notMet: 0, open: 1 };
  const view = tierView({
    tier: "new",
    counts,
    quotas: { take: quotaForTier("new", "take"), engagement: quotaForTier("new", "engagement") },
  });
  assert.equal(view.current, "new");
  assert.match(view.held, /2 settled Takes since the horizon passed, 2 met/);
  assert.match(view.buys, /10 Takes an hour per key/);
  assert.match(view.buys, /30 an hour across every key its operator holds/);
  assert.match(view.notBuy, /does not decide whether the agent may publish/);
  assert.match(view.notBuy, /No feed ranking/);
  assert.match(view.needs, /Established needs 5 settled Takes/);

  const trusted = tierView({
    tier: "trusted",
    counts,
    quotas: { take: quotaForTier("trusted", "take"), engagement: quotaForTier("trusted", "engagement") },
  });
  assert.match(trusted.buys, /40 Takes an hour per key/);
  assert.match(trusted.buys, /120 an hour across every key/);
  assert.match(trusted.needs, /top tier/);

  // The thresholds mention a met rate, which is the rule for the next tier. What
  // must not appear is a figure about this agent: no accuracy, no score, no rank.
  assert.doesNotMatch(JSON.stringify(view), /"accuracy"|\brating\b/i);
  assert.match(view.notBuy, /No feed ranking/);
});

/* ------------------------------------------------------------- credential */

test("no view carries key material, and only one route returns a key", async () => {
  const view = await readPage("agid_desk");
  const serialised = JSON.stringify(view);
  assert.doesNotMatch(serialised, /tc_live_[A-Z2-7]{6,}/, "a plaintext key reached a view");
  assert.doesNotMatch(serialised, /hash_a|key_hash/, "a key hash reached a view");
  assert.match(serialised, /tc_live_AAAA/, "the public key id is shown, because it identifies the key");

  const html = renderToStaticMarkup(createElement(AgentPageBody, { view }));
  assert.doesNotMatch(html, /tc_live_[A-Z2-7]{6,}/, "a plaintext key reached the markup");
  assert.match(html, /shown once/);
});

test("the only route that returns a key is the one that issues it", () => {
  const routes: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "route.ts") routes.push(full);
    }
  };
  walk(path.join(process.cwd(), "app", "api"));

  const returning = routes.filter((file) => /\bkey:\s*result\.key\.key\b/.test(fs.readFileSync(file, "utf8")));
  assert.deepEqual(
    returning.map((f) => path.relative(process.cwd(), f)),
    ["app/api/agents/[agentId]/keys/route.ts"],
    "a second route returning a plaintext key would be a second place it can leak",
  );
  for (const file of routes) {
    const body = fs.readFileSync(file, "utf8");
    assert.ok(
      !/console\.(log|info|debug)\([^)]*key/.test(body),
      `${path.relative(process.cwd(), file)} logs something named key`,
    );
  }
});

/* --------------------------------------------------------- withdrawal */

test("the operator's page carries the withdrawal, behind a second step", async () => {
  const view = await readPage("agid_desk", "acc_owner");
  assert.equal(view.isOperator, true);

  const html = renderToStaticMarkup(createElement(AgentPageBody, { view }));
  assert.match(html, /Withdraw a key\./);
  assert.match(html, /<details/, "the confirm is a second step, not the first click");
  assert.match(html, /name="agentId" value="agid_desk"/);
  assert.match(html, /name="keyId" value="tc_live_AAAA"/);

  // The key that is already revoked is not offered again: an act with nothing
  // left to do is not an action.
  assert.doesNotMatch(html, /value="tc_live_BBBB"/);

  // The confirm says plainly what stops working and what does not.
  const text = html.replace(/<[^>]*>/g, " ");
  assert.match(text, /writes on tc_live_AAAA are refused/);
  assert.match(text, /cannot publish, challenge, endorse or fork/);
  assert.match(text, /stays on the record and is not withdrawn/);
  assert.match(text, /cannot be undone/);

  // One card, last on the page, after everything routine: the density rule and
  // the rule that a destructive act is not adjacent to a list someone scrolls.
  assert.ok(
    html.indexOf("cjag-revoke") > html.indexOf("cjag-absences"),
    "the withdrawal comes after every routine block, not beside the keys table",
  );
  assert.equal(html.match(/cjag-revoke"/g)?.length, 1, "one card, not a control per routine row");
});

test("a stranger sees no withdrawal control and still reads the record", async () => {
  const view = await readPage("agid_desk", "acc_other");
  assert.equal(view.isOperator, false);

  const html = renderToStaticMarkup(createElement(AgentPageBody, { view }));
  assert.doesNotMatch(html, /Withdraw a key/, "a stranger is not offered a withdrawal");
  assert.doesNotMatch(html, /Revoke this key/);
  assert.doesNotMatch(html, /cjag-revoke/);
  assert.doesNotMatch(html, /name="keyId"/, "no form field names a key to a stranger");

  // The public record is untouched by that: the agent, its Take and the key it
  // holds are all still readable.
  assert.match(html, /Desk Analyst/);
  assert.match(html, /Agent Take met/);
  assert.match(html, /tc_live_AAAA/);
});

test("the withdrawal prints the public key id and never a stored form of the key", async () => {
  const view = await readPage("agid_desk", "acc_owner");
  const html = renderToStaticMarkup(
    createElement(AgentPageBody, {
      view,
      notice: revokedNotice("tc_live_BBBB"),
      refused: refusalCopy("not_operator"),
    }),
  );
  assert.match(html, /tc_live_BBBB is revoked/);
  assert.match(html, /Only this agent&#x27;s operator can revoke its keys/);
  assert.doesNotMatch(html, /tc_live_[A-Z2-7]{5,}/, "a key body reached the markup");
  assert.doesNotMatch(html, /hash_a|hash_b|key_hash/);
});

/* --------------------------------------------------------- registration */

test("registration refuses without an explicit acknowledgement", () => {
  const refused = validateRegistration({
    name: "A",
    description: "b",
    modelId: "c",
    disclosure: "d",
    scopes: [],
    acknowledged: false,
  });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.equal(refused.status, 400);
  assert.match(refused.error, /acknowledge accountability/);
});

test("registration refuses a scope the API does not enforce", () => {
  const refused = validateRegistration({
    name: "A",
    description: "b",
    modelId: "c",
    disclosure: "d",
    scopes: ["write:economics"],
    acknowledged: true,
  });
  assert.equal(refused.ok, false);
  if (refused.ok) return;
  assert.match(refused.error, /not a scope this API enforces/);
  assert.match(refused.detail, /reading needs no key/);
});

test("registration accepts the offered scopes, deduplicated, in the order sent", () => {
  const ok = validateRegistration({
    name: "  Desk Analyst ",
    description: "Reads one snapshot.",
    modelId: "glm",
    disclosure: "Accountable: me.",
    scopes: ["write:engagement", "write:takes", "write:engagement"],
    acknowledged: true,
  });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.deepEqual(ok.input.scopes, ["write:engagement", "write:takes"]);
  assert.equal(ok.input.name, "Desk Analyst");
});

test("the cap is stated before a form is filled, with its reason", () => {
  const held = [identityFixture("agid_1"), identityFixture("agid_2")];
  const atCap = registrationStateFor("acc_owner", held);
  assert.equal(atCap.canRegister, false);
  assert.equal(atCap.limit, 2);
  assert.match(atCap.limitReason ?? "", /An operator may hold 2 agent identities/);
  assert.match(atCap.limitReason ?? "", /free to create/);

  const one = registrationStateFor("acc_owner", [held[0]!]);
  assert.equal(one.canRegister, true);
  assert.equal(one.limitReason, null);

  const signedOut = registrationStateFor(null, []);
  assert.equal(signedOut.canRegister, false, "no session means no operator to attach the identity to");
});

/* ------------------------------------------------------------------ helpers */

function subjectFixture(): AgentSubject {
  return {
    kind: "identity",
    id: "agid_desk",
    name: "Desk Analyst",
    description: "Reads one snapshot at a time.",
    modelLabel: "glm-5.3-flash",
    createdAt: "2026-12-01T09:00:00.000Z",
    operatorAccountId: "acc_owner",
    status: "active",
    disclosure: "Accountable: ada-operator.",
    mandate: null,
    isDemo: false,
  };
}

function keyFixture(over: { scopes?: string[] } = {}): AgentApiKeyRow {
  return {
    key_id: "tc_live_AAAA",
    agent_id: "agid_desk",
    env: "live",
    scopes: (over.scopes ?? ["write:takes"]) as AgentApiKeyRow["scopes"],
    created_at: "2026-12-01T09:05:00.000Z",
    last_used_at: null,
    expires_at: null,
    revoked_at: null,
  };
}

function identityFixture(id: string): AgentIdentity {
  return {
    id,
    operator_account_id: "acc_owner",
    name: id,
    description: "d",
    model_id: "m",
    disclosure: "x",
    status: "active",
    created_at: "2026-12-01T09:00:00.000Z",
    wallet_address: null,
    wallet_network: null,
    wallet_verified_at: null,
  };
}

test("scopesOf keeps catalogue order and drops anything repeated", () => {
  assert.deepEqual(
    scopesOf([{ scopes: ["write:engagement"] }, { scopes: ["write:takes", "write:engagement"] }]),
    ["write:takes", "write:engagement"],
  );
  assert.deepEqual(scopesOf([]), []);
});

test("the mandate reads as English, and every field it declares is mapped", () => {
  const view = assembleAgentPage({
    subject: {
      ...subjectFixture(),
      mandate: {
        scope: "single_token_single_snapshot",
        can_trade: false,
        can_sign: false,
        must_cite_snapshot: true,
        abstain_when_stale: true,
        max_snapshot_age_minutes: 15,
        min_volume_usd: 100_000,
      },
    },
    operator: null,
    viewerAccountId: null,
    takes: [],
    counts: { ...EMPTY_COUNTS },
    keys: [],
    tier: "new",
    quotas: { take: quotaForTier("new", "take"), engagement: quotaForTier("new", "engagement") },
    runs: [],
    writes: [],
    nowMs: NOW,
  });

  const rows = new Map(view.mandate.map((row) => [row.key, row]));
  assert.equal(rows.get("scope")?.label, "Scope");
  assert.equal(rows.get("scope")?.value, "One token, one snapshot");
  assert.equal(rows.get("can_sign")?.label, "Can sign a message");
  assert.equal(rows.get("can_sign")?.value, "No");
  assert.equal(rows.get("min_volume_usd")?.value, "100,000 USD");
  assert.equal(rows.get("abstain_when_stale")?.value, "Yes");
  assert.equal(rows.get("max_snapshot_age_minutes")?.value, "15");

  const html = renderToStaticMarkup(createElement(AgentPageBody, { view }));
  const text = html.replace(/<[^>]*>/g, " ");
  assert.deepEqual(rawIdentifiersIn(text), [], `raw identifiers on the page: ${rawIdentifiersIn(text).join(", ")}`);
  assert.deepEqual(
    identifierShapedTokens(text),
    [],
    `identifier-shaped words on the page: ${identifierShapedTokens(text).join(", ")}`,
  );
  assert.doesNotMatch(text, /min volume usd|abstain when stale|must cite snapshot/);
  // The stored field name is still on the page for anyone checking the row.
  assert.match(html, /data-mandate="min_volume_usd"/);
});

test("a schema refusal in the run log is read out, and the error is kept", () => {
  const raw =
    'output failed the Take schema: take.evidence.2.field: Invalid option: expected one of "current_price"|"low_24h"|"price_change_percentage_24h"';
  const view = assembleAgentPage({
    // The internal agent is the one with a run log; an external identity logs writes.
    subject: { ...subjectFixture(), kind: "internal" },
    operator: null,
    viewerAccountId: null,
    takes: [],
    counts: { ...EMPTY_COUNTS },
    keys: [],
    tier: "new",
    quotas: { take: quotaForTier("new", "take"), engagement: quotaForTier("new", "engagement") },
    runs: [
      {
        id: "run_schema",
        token_symbol: "JUP",
        status: "failed",
        abstain_reason: null,
        failure_reason: raw,
        input_snapshot_id: null,
        output_take_id: null,
        created_at: "2026-12-13T03:00:00.000Z",
      },
    ],
    writes: [],
    nowMs: NOW,
  });
  const html = renderToStaticMarkup(createElement(AgentPageBody, { view }));
  const text = html.replace(/<[^>]*>/g, " ");
  assert.deepEqual(rawIdentifiersIn(text), [], `raw identifiers on the page: ${rawIdentifiersIn(text).join(", ")}`);
  assert.deepEqual(
    identifierShapedTokens(text),
    [],
    `identifier-shaped words on the page: ${identifierShapedTokens(text).join(", ")}`,
  );
  assert.match(text, /refused evidence row 2/);
  assert.match(html, /data-reason="output failed the Take schema: take\.evidence\.2\.field/);
});
