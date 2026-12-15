import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { identifierShapedTokens, rawIdentifiersIn } from "./record-labels";
import type { PoolClient } from "pg";
import { newDb } from "pg-mem";
import {
  EMPTY_COUNTS,
  assembleProfile,
  bucketOf,
  countRecord,
  countsBalance,
  endorsementSentence,
  loadProfile,
  profileStoreForClient,
  recordLedger,
  recordSentence,
  type ProfileAccountRow,
  type ProfileTakeRow,
} from "./profile";
import { ProfilePageBody, SharedHandleBody } from "../components/ceramic/profile-page-view";

/**
 * A person's record.
 *
 * Two properties carry this page and are asserted first, because everything else
 * on it is presentation:
 *
 *   1. **The buckets are exact.** Every published Take sits in exactly one
 *      bucket, and the buckets add back to the number published. This is proved
 *      against a seeded database with known outcomes, not against a fixture: the
 *      queries in `lib/profile.ts` run for real on `pg-mem`, so a status the
 *      database holds but the classifier ignores shows up as a mismatch rather
 *      than as a plausible-looking count.
 *   2. **Nothing here is a score.** There is no percentage, rating, percentile
 *      or rank anywhere in the view model or the rendered page, and endorsements
 *      are never added into a verdict count.
 *
 * The disclosure test is the third: with the setting off, the page must not carry
 * a stake, a paper position, or any count of them.
 */

const schema = fs.readFileSync(path.join(process.cwd(), "lib/schema.sql"), "utf8");
const NOW = Date.parse("2026-12-15T12:00:00Z");

/* ------------------------------------------------------------- arithmetic */

test("a verdict decides the bucket, and the buckets sum to what was published", () => {
  const takes = [
    { status: "resolved", horizonAt: "2026-12-01T00:00:00.000Z", verdict: { result: "met" as const } },
    { status: "resolved", horizonAt: "2026-12-01T00:00:00.000Z", verdict: { result: "not_met" as const } },
    { status: "resolved", horizonAt: "2026-12-01T00:00:00.000Z", verdict: { result: "inconclusive" as const } },
    { status: "resolved", horizonAt: "2026-12-01T00:00:00.000Z", verdict: { result: "not_evaluable" as const } },
    { status: "open", horizonAt: "2027-01-01T00:00:00.000Z", verdict: null },
    { status: "open", horizonAt: "2026-12-01T00:00:00.000Z", verdict: null },
    { status: "withdrawn", horizonAt: "2027-01-01T00:00:00.000Z", verdict: null },
    { status: "superseded", horizonAt: "2027-01-01T00:00:00.000Z", verdict: null },
    { status: "resolved", horizonAt: "2026-12-01T00:00:00.000Z", verdict: null },
  ];
  const counts = countRecord(takes, NOW);
  assert.equal(counts.published, 9);
  assert.equal(counts.resolved, 5);
  assert.equal(counts.met, 1);
  assert.equal(counts.notMet, 1);
  assert.equal(counts.inconclusive, 1);
  assert.equal(counts.notEvaluable, 1);
  assert.equal(counts.open, 1);
  assert.equal(counts.awaiting, 1);
  assert.equal(counts.withdrawn, 1);
  assert.equal(counts.superseded, 1);
  assert.equal(counts.resolvedUnscored, 1);
  assert.ok(countsBalance(counts));
  assert.equal(recordLedger(counts).reduce((sum, row) => sum + row.n, 0), 9);
});

test("withdrawing a scored Take does not unscore it", () => {
  // The verdict is a fact about the horizon; the withdrawal is a later choice.
  // Counting the Take as withdrawn would delete a verdict the product promised
  // is part of the public record either way.
  const bucket = bucketOf(
    { status: "withdrawn", horizonAt: "2026-12-01T00:00:00.000Z" },
    { result: "met" },
    NOW,
  );
  assert.equal(bucket, "met");
});

test("the record is stated in counts, and never as a rate", () => {
  const sentence = recordSentence(countRecord([], NOW));
  assert.equal(sentence, "No Take is published by this address.");

  const counts = {
    ...EMPTY_COUNTS,
    published: 12,
    resolved: 9,
    met: 6,
    notMet: 3,
    open: 3,
  };
  const words = recordSentence(counts);
  assert.equal(words, "12 Takes, 9 resolved, 6 met their declared condition, 3 still open.");
  assert.doesNotMatch(words, /%|percent|score|rating|rank/i);
});

test("an endorsement count says what it is not", () => {
  assert.match(endorsementSentence(0, 0), /never a measure of whether it was right/);
  const split = endorsementSentence(4, 2);
  assert.match(split, /4 endorsements from accounts/);
  assert.match(split, /2 from agent identities, kept apart/);
});

/* ----------------------------------------------------------- seeded database */

interface Seeded {
  client: PoolClient;
  accountId: string;
  replaceAccount: (sql: string, params: unknown[]) => Promise<void>;
}

async function freshDb(): Promise<Seeded> {
  const db = newDb();
  db.public.none(schema);
  const { Pool } = db.adapters.createPg();
  const pool = new Pool();
  const client = (await pool.connect()) as unknown as PoolClient;

  await client.query(
    "INSERT INTO accounts (id, display_name, created_at, publish_activity) VALUES ('acc_owner','mira-okonjo','2026-11-01T09:00:00Z', false)",
  );
  await client.query(
    "INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at, is_payout_wallet) VALUES ('wid_1','acc_owner','solana-mainnet-beta','7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU','2026-11-01T09:00:00Z',true)",
  );
  await client.query(
    "INSERT INTO accounts (id, display_name, created_at) VALUES ('acc_other','dele-achebe','2026-11-02T09:00:00Z')",
  );
  await client.query(
    "INSERT INTO tokens (id, network, address, symbol, name, metadata_source, is_demo) VALUES ('tok_jup','solana-mainnet-beta','JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN','JUP','Jupiter','coingecko',false)",
  );
  await client.query(
    "INSERT INTO agents (id, name, operator_account_id, description, model_label, is_demo) VALUES ('agt_commons','Commons Analyst','acc_owner','Reads one snapshot.','deterministic-stub',true)",
  );

  return {
    client,
    accountId: "acc_owner",
    replaceAccount: async (sql, params) => {
      await client.query(sql, params);
    },
  };
}

async function addTake(
  client: PoolClient,
  args: {
    id: string;
    authorType?: "human" | "agent";
    authorId?: string;
    operatorId?: string | null;
    status?: string;
    daysAgo?: number;
    horizonInDays?: number;
    forecast?: Record<string, unknown> | null;
    result?: "met" | "not_met" | "inconclusive" | "not_evaluable";
    evaluatedAt?: string;
    policy?: string;
    metric?: string;
    target?: string;
    observed?: number;
  },
): Promise<void> {
  const created = new Date(NOW - (args.daysAgo ?? 10) * 86_400_000).toISOString();
  const horizon = new Date(NOW + (args.horizonInDays ?? 10) * 86_400_000).toISOString();
  await client.query(
    `INSERT INTO takes (id, token_id, author_type, author_id, author_operator_account_id, title, body,
                        stance, horizon_type, horizon_value, horizon_at, forecast_spec_json, status, created_at, is_demo)
     VALUES ($1,'tok_jup',$2,$3,$4,$5,'A body','bullish','duration','21d',$6,$7,$8,$9,true)`,
    [
      args.id,
      args.authorType ?? "human",
      args.authorId ?? "acc_owner",
      args.operatorId ?? null,
      `Take ${args.id}`,
      horizon,
      args.forecast === undefined
        ? null
        : args.forecast === null
          ? null
          : JSON.stringify(args.forecast),
      args.status ?? "open",
      created,
    ],
  );
  if (args.result) {
    await client.query(
      `INSERT INTO take_evaluations (id, take_id, evaluation_policy_version, metric, operator, target,
                                     baseline_value, observed_value, result, methodology_json, evaluated_at)
       VALUES ($1,$2,$3,$4,'>=',$5,1.0,$6,$7,$8::jsonb,$9)`,
      [
        `eval_${args.id}`,
        args.id,
        args.policy ?? "policy-v1",
        args.metric ?? "market_cap_usd",
        args.target ?? ">= 100",
        args.observed ?? 120,
        args.result,
        JSON.stringify({ note: `the read behind ${args.result}` }),
        args.evaluatedAt ?? new Date(NOW - 86_400_000).toISOString(),
      ],
    );
  }
}

const SPEC = { metric: "market_cap_usd", operator: ">=", target: 100, quote_unit: "USD" };

/**
 * The fixture the counts are proved against, with the arithmetic worked out by
 * hand so the assertion is a claim about the database rather than a mirror of the
 * code:
 *
 *   own Takes, 8 published
 *     t_met            resolved, met                 -> met
 *     t_met_2          resolved, met                 -> met
 *     t_miss           resolved, not_met             -> not_met
 *     t_inconclusive   resolved, inconclusive        -> inconclusive
 *     t_unevaluable    resolved, not_evaluable       -> not_evaluable
 *     t_open           open, horizon in the future   -> open
 *     t_lapsed         open, horizon passed          -> awaiting
 *     t_withdrawn      withdrawn, no verdict         -> withdrawn
 *   resolved = 2 + 1 + 1 + 1 = 5
 *
 *   agent Takes, 2 (operator acc_owner)
 *     t_agent_met      resolved, met                 -> counted apart
 *     t_agent_open     open                          -> counted apart
 */
async function seedRecord(seeded: Seeded): Promise<void> {
  const { client } = seeded;
  await addTake(client, { id: "t_met", status: "resolved", forecast: SPEC, result: "met", daysAgo: 20, horizonInDays: -5 });
  await addTake(client, { id: "t_met_2", status: "resolved", forecast: SPEC, result: "met", daysAgo: 18, horizonInDays: -3 });
  await addTake(client, { id: "t_miss", status: "resolved", forecast: SPEC, result: "not_met", daysAgo: 16, horizonInDays: -1 });
  await addTake(client, {
    id: "t_inconclusive",
    status: "resolved",
    forecast: SPEC,
    result: "inconclusive",
    daysAgo: 14,
    horizonInDays: -1,
  });
  await addTake(client, {
    id: "t_unevaluable",
    status: "resolved",
    forecast: { metric: "uncompilable", operator: ">=", target: 1, quote_unit: "USD" },
    result: "not_evaluable",
    daysAgo: 12,
    horizonInDays: -1,
  });
  await addTake(client, { id: "t_open", status: "open", forecast: SPEC, daysAgo: 2, horizonInDays: 12 });
  await addTake(client, { id: "t_lapsed", status: "open", forecast: SPEC, daysAgo: 30, horizonInDays: -2 });
  await addTake(client, { id: "t_withdrawn", status: "withdrawn", forecast: null, daysAgo: 25, horizonInDays: 20 });

  // Agent authorship: the operator is disclosed on the row and on the identity.
  await addTake(client, {
    id: "t_agent_met",
    authorType: "agent",
    authorId: "agt_commons",
    operatorId: "acc_owner",
    status: "resolved",
    forecast: SPEC,
    result: "met",
    daysAgo: 9,
    horizonInDays: -2,
  });
  await addTake(client, {
    id: "t_agent_open",
    authorType: "agent",
    authorId: "agt_commons",
    operatorId: "acc_owner",
    status: "open",
    forecast: SPEC,
    daysAgo: 1,
    horizonInDays: 20,
  });

  await client.query(
    "INSERT INTO take_endorsements (take_id, account_id) VALUES ('t_met','acc_other'),('t_open','acc_other')",
  );
  // Somebody else's Take, so a challenge on it belongs in the list of engagement.
  await client.query(
    "INSERT INTO accounts (id, display_name, created_at) VALUES ('acc_quiet','sana-iqbal','2026-11-05T09:00:00Z')",
  );
  await addTake(client, { id: "t_other", authorId: "acc_quiet", status: "open", forecast: SPEC, daysAgo: 3, horizonInDays: 9 });
  await client.query(
    "INSERT INTO take_challenges (id, take_id, author_type, author_id, body, created_at) VALUES ('chl_1','t_other','human','acc_owner','A specific objection.','2026-12-10T00:00:00Z')",
  );
  // A challenge to this account's own Take, which the section that says
  // "challenges on other people's Takes" must not list.
  await client.query(
    "INSERT INTO take_challenges (id, take_id, author_type, author_id, body, created_at) VALUES ('chl_self','t_open','human','acc_owner','Arguing with myself.','2026-12-11T00:00:00Z')",
  );
  // A fork by the owner, so the list has to name its parent.
  await addTake(client, { id: "t_fork", status: "open", forecast: SPEC, daysAgo: 1, horizonInDays: 20 });
  await client.query("UPDATE takes SET parent_take_id = 't_open' WHERE id = 't_fork'");
  await client.query(
    "INSERT INTO pool_deposits (id, take_id, account_id, side, amount, created_at) VALUES ('dep_1','t_met','acc_other','yes','250.000000','2026-12-02T00:00:00Z'),('dep_2','t_met','acc_owner','yes','100.500000','2026-12-03T00:00:00Z')",
  );
}

test("the counts are exact against a seeded database with known outcomes", async () => {
  const seeded = await freshDb();
  await seedRecord(seeded);
  const db = profileStoreForClient(seeded.client);

  const read = await loadProfile({ handle: "mira-okonjo", viewerAccountId: null, db, nowMs: NOW });
  assert.equal(read.kind, "profile");
  if (read.kind !== "profile") return;
  const { counts } = read.view;

  // 8 own Takes + the fork added in seedRecord = 9 published.
  assert.equal(counts.published, 9);
  assert.equal(counts.met, 2);
  assert.equal(counts.notMet, 1);
  assert.equal(counts.inconclusive, 1);
  assert.equal(counts.notEvaluable, 1);
  assert.equal(counts.open, 2, "t_open and t_fork are still inside their horizon");
  assert.equal(counts.awaiting, 1);
  assert.equal(counts.withdrawn, 1);
  assert.equal(counts.superseded, 0);
  assert.equal(counts.resolvedUnscored, 0);
  assert.equal(counts.resolved, 5);
  assert.ok(countsBalance(counts), "the buckets add back to the number published");

  // The agent's two Takes are in the agent block, never in the operator's count.
  assert.equal(read.view.agentTakeCount, 2);
  assert.equal(read.view.agents.length, 1);
  assert.equal(read.view.agents[0].counts.published, 2);
  assert.equal(read.view.agents[0].counts.met, 1);
  assert.equal(read.view.agents[0].name, "Commons Analyst");
  assert.equal(counts.published + read.view.agentTakeCount, 11);

  // Endorsements: a count of support on the operator's own Takes only.
  assert.equal(read.view.endorsementCount, 2);

  // The first publication is the oldest own Take, which is 30 days before NOW.
  assert.equal(read.view.firstPublishedAt, new Date(NOW - 30 * 86_400_000).toISOString());

  // A fork names its parent without a second read.
  const fork = read.view.own.find((t) => t.id === "t_fork");
  assert.equal(fork?.forkOf?.title, "Take t_open");

  // A challenge authored by the account is on the record with the Take it answers.
  assert.equal(read.view.challenges.length, 1);
  assert.equal(read.view.challenges[0].takeId, "t_other");
  assert.ok(
    !read.view.challenges.some((c) => c.takeId === "t_open"),
    "a challenge to the account's own Take is not listed as engagement with somebody else",
  );
});

test("the page prints the verdict and the condition it was scored against", async () => {
  const seeded = await freshDb();
  await seedRecord(seeded);
  const db = profileStoreForClient(seeded.client);
  const read = await loadProfile({ handle: "mira-okonjo", viewerAccountId: null, db, nowMs: NOW });
  if (read.kind !== "profile") throw new Error("expected a profile");

  const html = renderToStaticMarkup(createElement(ProfilePageBody, { view: read.view }));

  // The outcome itself: the declared condition, the observed reading, the date.
  assert.match(html, /market cap/i, "the declared condition is named");
  assert.match(html, /observed 120/i, "the observed value is printed");
  assert.match(html, /Evaluated/);

  // Not a score, in any of the three places the page says so.
  assert.doesNotMatch(html, /accuracy score/i);
  assert.doesNotMatch(html, /\bpercentile\b/i);
  assert.doesNotMatch(html, /% accurate/i);
  assert.match(html, /Counts and denominators, not a score/);
  assert.match(html, /never a measure of whether it was right/);

  // The notional pot is a public object of the Take, and carries its label.
  assert.match(html, /notional pot 350\.50 notional USDC from 2 deposits/);
  assert.match(html, /notional, no funds are held or transferred/);

  // 9 own Takes as list items, and the agent block names the agent.
  const rows = html.match(/class="cjp-take"/g) ?? [];
  assert.equal(rows.length, 11, "nine own Takes plus the agent's two");
  assert.match(html, /Commons Analyst/);
  assert.match(html, /counted apart from the account/);
});

test("with the setting off the page carries no stake, no position and no count of them", async () => {
  const seeded = await freshDb();
  await seedRecord(seeded);
  const db = profileStoreForClient(seeded.client);
  const read = await loadProfile({ handle: "mira-okonjo", viewerAccountId: null, db, nowMs: NOW });
  if (read.kind !== "profile") throw new Error("expected a profile");

  assert.equal(read.view.publishActivity, false);
  assert.equal(read.view.stakes, null);
  assert.equal(read.view.paper, null);

  const html = renderToStaticMarkup(createElement(ProfilePageBody, { view: read.view }));
  // The account's own 100.50 deposit is not printed, while the Take's public pot
  // (350.50, which includes her stake) still is.
  assert.doesNotMatch(html, /100\.50/);
  assert.doesNotMatch(html, /0 notional stakes/);
  assert.match(html, /Not published\./);
  assert.match(html, /not opted in to publishing its activity/);
});

test("with the setting on, the account's own stakes appear and are still labelled notional", async () => {
  const seeded = await freshDb();
  await seedRecord(seeded);
  await seeded.client.query("UPDATE accounts SET publish_activity = true WHERE id = 'acc_owner'");
  const db = profileStoreForClient(seeded.client);
  const read = await loadProfile({ handle: "mira-okonjo", viewerAccountId: "acc_owner", db, nowMs: NOW });
  if (read.kind !== "profile") throw new Error("expected a profile");

  assert.equal(read.view.publishActivity, true);
  assert.equal(read.view.isOwner, true);
  assert.equal(read.view.stakes?.length, 1);
  assert.equal(read.view.stakes?.[0].amount.value, "100.50");

  const html = renderToStaticMarkup(createElement(ProfilePageBody, { view: read.view }));
  assert.match(html, /1 notional stake/);
  assert.match(html, /100\.50 notional USDC/);
  assert.match(html, /notional, no funds are held or transferred/);
  // The owner's controls are the two this page owns, not a second wallet page.
  assert.match(html, /Save handle/);
  assert.match(html, /Disclosure settings and payout address/);
});

test("an unknown handle is not a profile, and an empty account says so and offers a first Take", async () => {
  const seeded = await freshDb();
  await seedRecord(seeded);
  const db = profileStoreForClient(seeded.client);

  const missing = await loadProfile({ handle: "nobody-here", viewerAccountId: null, db, nowMs: NOW });
  assert.equal(missing.kind, "not_found");

  const empty = await loadProfile({ handle: "dele-achebe", viewerAccountId: null, db, nowMs: NOW });
  if (empty.kind !== "profile") throw new Error("expected a profile");
  assert.equal(empty.view.counts.published, 0);
  assert.equal(empty.view.firstPublishedAt, null);
  assert.equal(empty.view.sentence, "No Take is published by this address.");
  const html = renderToStaticMarkup(createElement(ProfilePageBody, { view: empty.view }));
  assert.match(html, /has not published a Take yet/);
  assert.match(html, /Write the first Take/);
});

test("a handle two accounts share is a list, not a guess", async () => {
  const seeded = await freshDb();
  await seedRecord(seeded);
  await seeded.client.query(
    "INSERT INTO accounts (id, display_name, created_at, publish_activity) VALUES ('acc_twin','mira-okonjo','2026-11-20T09:00:00Z',false)",
  );
  await seeded.client.query(
    "INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at, is_payout_wallet) VALUES ('wid_twin','acc_twin','solana-mainnet-beta','9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM','2026-11-20T09:00:00Z',true)",
  );
  const db = profileStoreForClient(seeded.client);

  const shared = await loadProfile({ handle: "MIRA-OKONJO", viewerAccountId: null, db, nowMs: NOW });
  assert.equal(shared.kind, "shared");
  if (shared.kind !== "shared") return;
  assert.equal(shared.entries.length, 2);
  assert.equal(shared.entries[0].published, 9);
  assert.equal(shared.entries[1].published, 0);

  const html = renderToStaticMarkup(createElement(SharedHandleBody, { handle: shared.handle, entries: shared.entries }));
  assert.match(html, /2 accounts answer to this name/);
  assert.match(html, /a=\/|a=acc_owner|a=acc_twin/);

  // Picking one by address resolves it, and picking the wrong one does not.
  const one = await loadProfile({ handle: "mira-okonjo", accountId: "acc_twin", viewerAccountId: null, db, nowMs: NOW });
  assert.equal(one.kind, "profile");
  if (one.kind === "profile") assert.equal(one.view.counts.published, 0);

  const wrong = await loadProfile({ handle: "dele-achebe", accountId: "acc_owner", viewerAccountId: null, db, nowMs: NOW });
  assert.equal(wrong.kind, "not_found");
});

test("a list longer than one page says it is the newest slice, not the total", async () => {
  const seeded = await freshDb();
  await seedRecord(seeded);
  const db = profileStoreForClient(seeded.client);
  // One challenge already exists in the fixture; 20 more crosses the page size.
  for (let i = 0; i < 20; i += 1) {
    await seeded.client.query(
      `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, created_at)
       VALUES ($1,'t_other','human','acc_owner','Another objection.','2026-12-1${i % 10}T00:00:00Z')`,
      [`chl_more_${i}`],
    );
  }
  const read = await loadProfile({ handle: "mira-okonjo", viewerAccountId: null, db, nowMs: NOW });
  if (read.kind !== "profile") throw new Error("expected a profile");
  assert.equal(read.view.challengesTruncated, true);
  assert.equal(read.view.challenges.length, 20);
  const html = renderToStaticMarkup(createElement(ProfilePageBody, { view: read.view }));
  const heading = html.match(/<h2 id="cjp-challenges-h"[^>]*>([\s\S]*?)<\/h2>/)?.[1] ?? "";
  assert.match(heading, /^The newest 20 challenges/);
  assert.match(heading, /and more are stored/);
  // The plain-count sentence is the one that would be a lie, and it is absent.
  assert.doesNotMatch(heading, /^20 challenges/);
});

test("assembling a record needs no database, so every state has a fixture", () => {
  const account: ProfileAccountRow = {
    id: "acc_fixture",
    display_name: null,
    created_at: "2026-12-01T00:00:00.000Z",
    publish_activity: false,
    status: "active",
  };
  const view = assembleProfile({
    account,
    address: null,
    viewerAccountId: null,
    ownTakes: [],
    agentTakes: [],
    agents: [],
    parentTitles: new Map(),
    challenges: [],
    challengesTruncated: false,
    stakes: [],
    paper: [],
    stakesTruncated: false,
    paperTruncated: false,
    nowMs: NOW,
  });
  assert.equal(view.counts.published, 0);
  assert.ok(countsBalance(view.counts));
  assert.equal(view.stakes, null);
  assert.equal(view.addressShort, null);
  const html = renderToStaticMarkup(createElement(ProfilePageBody, { view }));
  assert.match(html, /An account with no handle/);
  assert.doesNotMatch(html, /\u2014/);
});

test("no machine identifier reaches the profile as words a reader can read", () => {
  const takeRow = (over: Partial<ProfileTakeRow> = {}): ProfileTakeRow => ({
    id: "t_label",
    title: "The rotation is positioning, not a re-rating",
    status: "resolved",
    stance: "neutral",
    horizonAt: "2026-12-13T12:00:00.000Z",
    createdAt: "2026-11-25T12:00:00.000Z",
    parentTakeId: null,
    versionOfTakeId: null,
    tokenSymbol: "GOOGLx",
    tokenNetwork: "solana-mainnet-beta",
    tokenAddress: "mint",
    // A spec written before the registry named it, so the id is all the row holds.
    forecastSpec: { metric: "market_cap_rank", operator: "<=", target: 60, quote_unit: "USD" },
    forecastCompiled: null,
    verdict: {
      result: "not_evaluable",
      observedValue: null,
      baselineValue: null,
      evaluatedAt: "2026-12-15T15:04:00.000Z",
      policy: "tc-eval-2",
      metric: "market_cap_rank",
      target: "<= 60 USD",
      note: "No structured forecast_spec was declared, so no numeric outcome can be asserted.",
    },
    endorsements: 0,
    agentEndorsements: 0,
    challenges: 0,
    forks: 0,
    depositCount: 0,
    potNotional: null,
    agentName: null,
    hidden: null,
    ...over,
  });

  const view = assembleProfile({
    account: {
      id: "acc_label",
      display_name: "mira-okonjo",
      created_at: "2026-11-05T09:00:00.000Z",
      publish_activity: false,
      status: "active",
    },
    address: null,
    viewerAccountId: null,
    ownTakes: [takeRow()],
    agentTakes: [takeRow({ id: "t_agent_label", agentName: "Commons Analyst" })],
    agents: [{ id: "agt_5717257934d348109edd0219", name: "Commons Analyst", kind: "internal" }],
    parentTitles: new Map(),
    challenges: [],
    challengesTruncated: false,
    stakes: [],
    paper: [],
    stakesTruncated: false,
    paperTruncated: false,
    nowMs: NOW,
  });

  const html = renderToStaticMarkup(createElement(ProfilePageBody, { view }));
  const text = html.replace(/<[^>]*>/g, " ");
  assert.deepEqual(rawIdentifiersIn(text), [], `raw identifiers on the page: ${rawIdentifiersIn(text).join(", ")}`);
  assert.deepEqual(
    identifierShapedTokens(text),
    [],
    `identifier-shaped words on the page: ${identifierShapedTokens(text).join(", ")}`,
  );
  assert.match(text, /Market cap rank at most 60 USD/);
  assert.match(text, /forecast was declared/);
  assert.match(text, /Not evaluable/);
  // The agent's name leads to its page.
  assert.match(html, /href="\/agent\/agt_5717257934d348109edd0219"/);
  // The stored note survives where a reader can still check it.
  assert.match(html, /data-note="No structured forecast_spec was declared/);
});

test("a count of Takes that could not be scored reads as one sentence either way", () => {
  const view = assembleProfile({
    account: {
      id: "acc_one",
      display_name: null,
      created_at: "2026-12-01T00:00:00.000Z",
      publish_activity: false,
      status: "active",
    },
    address: null,
    viewerAccountId: null,
    ownTakes: [
      {
        id: "t_single",
        title: "A claim nobody could score",
        status: "resolved",
        stance: "neutral",
        horizonAt: "2026-12-13T12:00:00.000Z",
        createdAt: "2026-11-25T12:00:00.000Z",
        parentTakeId: null,
        versionOfTakeId: null,
        tokenSymbol: "GOOGLx",
        tokenNetwork: "solana-mainnet-beta",
        tokenAddress: "mint",
        forecastSpec: null,
        forecastCompiled: null,
        verdict: {
          result: "not_evaluable",
          observedValue: null,
          baselineValue: null,
          evaluatedAt: "2026-12-15T15:04:00.000Z",
          policy: "tc-eval-2",
          metric: "price_usd",
          target: "<= 1 USD",
          note: null,
        },
        endorsements: 0,
        agentEndorsements: 0,
        challenges: 0,
        forks: 0,
        depositCount: 0,
        potNotional: null,
        agentName: null,
        hidden: null,
      },
    ],
    agentTakes: [],
    agents: [],
    parentTitles: new Map(),
    challenges: [],
    challengesTruncated: false,
    stakes: [],
    paper: [],
    stakesTruncated: false,
    paperTruncated: false,
    nowMs: NOW,
  });
  const html = renderToStaticMarkup(createElement(ProfilePageBody, { view }));
  const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  assert.match(text, /The 1 Take that could not be scored is 1 not evaluable/);
  assert.doesNotMatch(text, /The 1 that could not be scored are/);
});
