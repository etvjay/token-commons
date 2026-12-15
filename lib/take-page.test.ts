/**
 * The Take page's view model and markup.
 *
 * The Take is the product's defining object (PRODUCT §4), so these read the six
 * things the page exists to carry: the claim, its evidence, its evaluation, the
 * record of disagreement, the notional pool and the attestation. Every state the
 * page must reach is built here from fixtures, because none of them can be
 * produced reliably against a live database: a Take with a forecast and no
 * evaluation, one with a verdict, one that cannot be resolved, one with no
 * evidence, a fork with a parent, and one whose pool ledger could not be read.
 *
 * Three product rules are product requirements rather than styling, and each is
 * asserted as a read of the markup:
 *
 *   - every notional amount carries NOTIONAL_LABEL beside it;
 *   - endorsement is carried with the words that say it is not accuracy, and the
 *     agent count is never folded into the human count;
 *   - nothing on the page lies about an attestation, a verdict or a figure it
 *     could not read.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { TakePageBody } from "../components/ceramic/take-page-view";
import { assembleTakePage, type TakePageInput } from "./take-page";
import { NOTIONAL_LABEL } from "./pool-view";
import { planSettlement, type PoolDeposit, type TakeLedger } from "./pool-ledger";
import { renderedEmDashes } from "./copy-guard";
import { identifierShapedTokens, rawIdentifiersIn } from "./record-labels";
import { NotFoundBody } from "../components/ceramic/not-found-body";
import type { ChallengeEvidenceRef, ChallengeResponse, Evaluation, Evidence, TakeWithMeta } from "./types";

const NOW = Date.parse("2026-12-15T05:00:00Z");

function take(over: Partial<TakeWithMeta> = {}): TakeWithMeta {
  return {
    id: "take_1",
    token_id: "tok_JUP",
    author_type: "human",
    author_id: "acc_1",
    title: "JUP is the one token here that trades its own hours",
    body: "Jupiter trades at $0.842.\n\nThe falsifier is a week in which this token prints the same session-shaped gap.",
    stance: "bullish",
    horizon_type: "duration",
    horizon_value: "45",
    horizon_at: "2027-01-29T10:51:04Z",
    invalidation_conditions_json: JSON.stringify(["a week of matching session gaps"]),
    forecast_spec_json: JSON.stringify({ metric: "price_usd", operator: ">=", target: 0.97, quote_unit: "USD" }),
    forecast_compiled_json: null,
    baseline_snapshot_id: "snap_1",
    status: "open",
    parent_take_id: null,
    version_of_take_id: null,
    is_demo: false,
    created_at: "2026-12-15T03:35:56Z",
    author_name: "Dele Achebe",
    author_wallet: null,
    token_symbol: "JUP",
    token_name: "Jupiter",
    token_address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    token_network: "solana-mainnet-beta",
    coingecko_id: "jupiter-exchange-solana",
    endorsement_count: 2,
    challenge_count: 1,
    fork_count: 0,
    baseline_price: 0.842,
    baseline_retrieved_at: "2026-12-15T03:35:F56Z",
    last_activity_at: "2026-12-15T03:35:56Z",
    agent_name: null,
    agent_operator_name: null,
    ...over,
  };
}

function agentTake(over: Partial<TakeWithMeta> = {}): TakeWithMeta {
  return take({
    id: "take_agent",
    author_type: "agent",
    author_id: "agt_1",
    author_name: null,
    agent_name: "Commons Scout",
    agent_operator_name: "Mira Okonjo",
    ...over,
  });
}

function evidence(over: Partial<Evidence> = {}): Evidence {
  return {
    id: "ev_1",
    kind: "market_metric",
    claim: "JUP 24h up 2.14% against 7d down 4.81%",
    provider: "CoinGecko",
    source_ref: "coingecko:jupiter-exchange-solana",
    source_url: "https://www.coingecko.com/en/coins/jupiter-exchange-solana",
    observed_at: "2026-12-15T03:34:40Z",
    retrieved_at: "2026-12-15T03:35:56Z",
    ...over,
  };
}

function evaluation(over: Partial<Evaluation> = {}): Evaluation {
  return {
    id: "eval_1",
    take_id: "take_1",
    evaluation_policy_version: "tc-eval-2",
    baseline_snapshot_id: "snap_1",
    evaluation_snapshot_id: "snap_2",
    metric: "price_usd",
    operator: ">=",
    target: ">= 0.97 USD",
    baseline_value: 0.842,
    observed_value: 0.1822082673,
    result: "not_met",
    methodology_json: JSON.stringify({ policy: "tc-eval-2", note: "observed at the horizon" }),
    evaluated_at: "2027-01-30T10:51:04Z",
    ...over,
  };
}

function response(over: Partial<ChallengeResponse> = {}): ChallengeResponse {
  return {
    body: "The comparison needs a measured difference, not a property.",
    respondedAt: "2026-12-15T04:00:00Z",
    editedAt: null,
    edited: false,
    responder: { accountId: "acc_1", name: "Dele Achebe" },
    ...over,
  };
}

const challengeRefs: ChallengeEvidenceRef[] = [
  {
    kind: "market_metric",
    claim: "Every crypto token trades around the clock",
    provider: "CoinGecko",
    sourceRef: "coingecko:jupiter",
    sourceUrl: "https://www.coingecko.com",
    observedAt: null,
  },
];

function ledger(over: { settled?: boolean; empty?: boolean } = {}): TakeLedger {
  if (over.empty) {
    return {
      pool: {
        takeId: "take_1",
        yes: { side: "yes", depositCount: 0, total: "0.000000", units: 0, lockedAt: null },
        no: { side: "no", depositCount: 0, total: "0.000000", units: 0, lockedAt: null },
        pot: "0.000000",
        potUnits: 0,
        cutoffAt: null,
      },
      deposits: [],
      settlement: null,
    };
  }
  const deposits: PoolDeposit[] = [
    { id: "d1", take_id: "take_1", account_id: "acc_1", side: "yes", amount: "120.000000", created_at: "2026-12-15T03:36:00Z" },
    { id: "d2", take_id: "take_1", account_id: "acc_2", side: "no", amount: "80.000000", created_at: "2026-12-15T03:37:00Z" },
  ];
  const plan = planSettlement({ outcome: "not_met", deposits });
  return {
    pool: {
      takeId: "take_1",
      yes: { side: "yes", depositCount: 1, total: "120.000000", units: 120_000_000, lockedAt: "2027-01-28T10:51:04Z" },
      no: { side: "no", depositCount: 1, total: "80.000000", units: 80_000_000, lockedAt: "2027-01-28T10:51:04Z" },
      pot: "200.000000",
      potUnits: 200_000_000,
      cutoffAt: "2027-01-28T10:51:04Z",
    },
    deposits,
    settlement: over.settled
      ? {
          take_id: "take_1",
          status: "settled",
          outcome: "not_met",
          opened_on_outcome: "not_met",
          winning_side: "no",
          swept_amount: "120.000000",
          rake_amount: plan.rakeUnits > 0 ? (plan.rakeUnits / 1_000_000).toFixed(6) : "0.000000",
          distribution: plan.distribution,
          reason: null,
          settles_at: "2027-02-02T10:51:04Z",
          settled_at: "2027-02-02T11:00:00Z",
          created_at: "2027-01-29T10:51:04Z",
        }
      : null,
  };
}

function input(over: Partial<TakePageInput> = {}): TakePageInput {
  return {
    take: take(),
    evidence: [evidence()],
    challenges: [
      {
        id: "ch_1",
        take_id: "take_1",
        author_type: "human",
        author_id: "acc_2",
        body: "Every crypto token trades around the clock, so trades its own hours is true of the whole category.",
        evidence_refs_json: null,
        created_at: "2026-12-15T04:00:00Z",
        author_name: "Sana Iqbal",
        evidenceRefs: challengeRefs,
        response: null,
      },
    ],
    forks: [],
    evaluation: undefined,
    baseline: { priceUsd: 0.842, retrievedAt: "2026-12-15T03:35:56Z" },
    parent: undefined,
    priorVersion: undefined,
    laterRevisions: [],
    ledger: ledger(),
    attestation: null,
    viewer: { accountId: null, endorsed: false, canRespondToChallenges: false },
    market: { priceUsd: 0.1822, retrievedAt: "2026-12-15T04:58:00Z", freshness: "live", provider: "CoinGecko" },
    nowMs: NOW,
    ...over,
  };
}

test("a Take written against a fixture states no change against a provider read", () => {
  const view = assembleTakePage(
    input({
      baseline: {
        priceUsd: 0.842,
        retrievedAt: "2026-12-15T03:35:56Z",
        observedAt: "2026-12-15T03:35:56Z",
        provider: "demo-fixture",
        endpoint: "/coins/markets?ids=jupiter-exchange-solana#demo-backfill",
      },
    }),
  );
  // Both figures still print, because both are true rows. What is not printed
  // is a change between them: a fixture and a live read are two records, and
  // the 78% between them is the size of the seam.
  assert.equal(view.observation.baseline, "$0.8420");
  assert.equal(view.observation.current, "$0.1822");
  assert.equal(view.observation.changePct, null);
  assert.match(view.observation.absent ?? "", /demo fixture/);
  assert.match(view.observation.absent ?? "", /provider read/);
});

test("a baseline captured after the publication is not printed as the publication price", () => {
  const view = assembleTakePage(
    input({
      take: take({ created_at: "2026-11-23T15:04:00Z" }),
      baseline: {
        priceUsd: 0.842,
        retrievedAt: "2026-12-15T03:35:56Z",
        observedAt: "2026-12-15T03:35:56Z",
      },
    }),
  );
  assert.equal(view.observation.baseline, null);
  assert.equal(view.observation.baselineAt, null);
  assert.equal(view.observation.changePct, null);
  assert.match(view.observation.absent ?? "", /after this Take was published/);
});

test("a captured close is dated by its own observation, not by when the capture ran", () => {
  const view = assembleTakePage(
    input({
      take: take({ created_at: "2026-11-25T00:00:00Z" }),
      // A captured dataset shares one retrieval time across ninety closes, so
      // the observation is the clock the publication is compared with.
      baseline: {
        priceUsd: 0.842,
        retrievedAt: "2026-12-15T03:35:56Z",
        observedAt: "2026-11-24T00:00:00Z",
      },
    }),
  );
  assert.equal(view.observation.baselineAt, "2026-11-24T00:00:00Z");
  assert.equal(view.observation.changePct, "-78.36%");
});

/**
 * The page's two interactive surfaces are client components and call
 * `useRouter` inside the app router, which does not exist in a unit test. The
 * tree is rendered under a stub router so the markup is the markup a request
 * produces, and the assertions below read it rather than the model.
 */
const stubRouter = {
  push: () => {},
  replace: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
  prefetch: () => {},
};

const render = (view: ReturnType<typeof assembleTakePage>) =>
  renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: stubRouter as never },
      createElement(TakePageBody, { view, series: [], nowMs: NOW }),
    ),
  );

/* ------------------------------------------------------------------- claim */

test("the claim carries its forecast specification, one row per declared field", () => {
  const view = assembleTakePage(input());
  assert.equal(view.claim.forecast.kind, "compiled");
  const rows = Object.fromEntries(view.claim.forecast.rows.map((r) => [r.label, r.value]));
  assert.equal(rows.Metric, view.claim.forecast.rows[0].value);
  assert.equal(rows.Comparator, "at least");
  assert.equal(rows.Target, "0.97 USD");
  assert.equal(rows["Quote unit"], "USD");
  assert.ok(view.claim.forecast.summary, "the compiled predicate is printed in the compiler's own words");
});

test("a Take with no forecast says so instead of printing an empty specification", () => {
  const view = assembleTakePage(input({ take: take({ forecast_spec_json: null }) }));
  assert.equal(view.claim.forecast.kind, "none");
  assert.equal(view.claim.forecast.rows.length, 0);
  const html = render(view);
  assert.match(html, /No numeric forecast was declared/);
  assert.match(html, /no forecast declared/);
});

test("an agent Take discloses its operator, in the model and on the page", () => {
  const view = assembleTakePage(input({ take: agentTake() }));
  assert.equal(view.claim.author.type, "agent");
  assert.equal(view.claim.author.operator, "Mira Okonjo");
  assert.match(view.claim.author.disclosure, /operated by Mira Okonjo/);
  const html = render(view);
  assert.match(html, /operated by Mira Okonjo/);
  assert.match(html, /AI agent/);
});

test("an agent with no disclosed operator is named as undisclosed, not left blank", () => {
  const view = assembleTakePage(input({ take: agentTake({ agent_operator_name: null }) }));
  assert.equal(view.claim.author.operator, null);
  assert.match(view.claim.author.disclosure, /operator is not disclosed/);
});

test("invalidation conditions are carried verbatim, and an empty list is named", () => {
  const view = assembleTakePage(input());
  assert.deepEqual(
    view.claim.invalidations.map((c) => c.text),
    ["a week of matching session gaps"],
  );

  const none = assembleTakePage(
    input({ take: take({ invalidation_conditions_json: JSON.stringify([]) }) }),
  );
  assert.equal(none.claim.invalidations.length, 0);
  assert.match(render(none), /nothing\s+stated here says what would prove it wrong/);
});

test("the body is kept as paragraphs and never summarised away", () => {
  const view = assembleTakePage(input());
  assert.equal(view.claim.body.paragraphs.length, 2);
  const html = render(view);
  assert.match(html, /The falsifier is a week in which this token prints the same session-shaped gap\./);
});

/* ------------------------------------------------------------ the labels */

/** The text a reader gets, with every attribute (where the raw key lives) removed. */
function visibleText(markup: string): string {
  return markup.replace(/<[^>]*>/g, " ");
}

test("no machine identifier reaches the page as words a reader can read", () => {
  // A Take of the shape the audit found on the live record: an agent thesis
  // naming provider fields and context ids, evidence rows citing a snapshot and
  // another Take, and a stored verdict note carrying an old schema key.
  const storedBody =
    "Momentum is down on both measured windows: price_change_percentage_24h is -8.3711% and " +
    "price_change_percentage_7d_in_currency is -10.7786%, and derived_2 puts current_price -1.8164% " +
    "below the printed low_24h of $41.77. I read take_1 as the same trend seen one snapshot earlier.";
  const view = assembleTakePage(
    input({
      take: take({
        author_type: "agent",
        author_id: "agt_5717257934d348109edd0219",
        author_name: null,
        agent_name: "Commons Analyst",
        agent_operator_name: "mira-okonjo",
        author_operator_account_id: "acc_1",
        body: storedBody,
        invalidation_conditions_json: JSON.stringify([
          "A later snapshot shows price_change_percentage_7d_in_currency positive.",
        ]),
      }),
      evidence: [
        evidence({
          kind: "market_metric",
          claim: "derived from snapshot snap_195be9eee83148a6a1c1003a: position in the 24h range +20.7611%",
          source_ref: "snapshot:snap_195be9eee83148a6a1c1003a#derived:range_position_pct",
          source_url: null,
        }),
        evidence({
          id: "ev_2",
          kind: "author_claim",
          claim: "Sana Iqbal argued bearish",
          source_ref: "take:take_b1bb8c6ce7a749b2a6c7a336",
          source_url: null,
        }),
      ],
      knownTakeIds: new Set(["take_b1bb8c6ce7a749b2a6c7a336"]),
      evaluation: evaluation({
        result: "not_evaluable",
        observed_value: null,
        methodology_json: JSON.stringify({
          note: "No structured forecast_spec was declared, so no numeric outcome can be asserted.",
        }),
      }),
    }),
  );
  const html = render(view);
  const text = visibleText(html);
  assert.deepEqual(rawIdentifiersIn(text), [], `raw identifiers on the page: ${rawIdentifiersIn(text).join(", ")}`);
  assert.deepEqual(
    identifierShapedTokens(text),
    [],
    `identifier-shaped words on the page: ${identifierShapedTokens(text).join(", ")}`,
  );

  // The words a reader needs are there, and the identifiers are still checkable.
  assert.match(text, /the 24h change is -8\.3711%/);
  assert.match(text, /the printed 24h low of \$41\.77/);
  assert.match(text, /the 7d change positive/);
  assert.match(text, /Stored snapshot: position in the 24h range/);
  assert.match(text, /forecast was declared/);
  assert.match(html, /data-source-ref="snapshot:snap_195be9eee83148a6a1c1003a#derived:range_position_pct"/);
  assert.match(html, /data-raw="[^"]*price_change_percentage_24h[^"]*"/);
});

test("a cited Take links to its page, and an absent one is named rather than linked", () => {
  const present = render(
    assembleTakePage(
      input({
        evidence: [evidence({ source_ref: "take:take_b1bb8c6ce7a749b2a6c7a336", source_url: null })],
        knownTakeIds: new Set(["take_b1bb8c6ce7a749b2a6c7a336"]),
      }),
    ),
  );
  assert.match(present, /<a href="\/take\/take_b1bb8c6ce7a749b2a6c7a336">Open the Take it cites<\/a>/);

  const absent = render(
    assembleTakePage(
      input({
        evidence: [evidence({ source_ref: "take:take_b1bb8c6ce7a749b2a6c7a336", source_url: null })],
        knownTakeIds: new Set(),
      }),
    ),
  );
  assert.doesNotMatch(absent, /href="\/take\/take_b1bb8c6ce7a749b2a6c7a336"/);
  assert.match(absent, /The Take this row cites is not in the record/);
});

test("author names link to a record, and a challenge author does too", () => {
  const human = render(assembleTakePage(input()));
  assert.match(human, /href="\/u\/Dele%20Achebe\?a=acc_1"/);
  assert.match(human, /href="\/u\/Sana%20Iqbal\?a=acc_2"/);

  const agent = assembleTakePage(
    input({
      take: take({
        author_type: "agent",
        author_id: "agt_5717257934d348109edd0219",
        agent_name: "Commons Analyst",
        agent_operator_name: "mira-okonjo",
        author_operator_account_id: "acc_9",
      }),
    }),
  );
  assert.match(render(agent), /href="\/agent\/agt_5717257934d348109edd0219"/);
  assert.match(render(agent), /href="\/u\/mira-okonjo\?a=acc_9"/);

  // A row that leaves the operator column empty still links, because the agent
  // identity names the operator's account.
  const resolved = assembleTakePage(
    input({
      take: take({
        author_type: "agent",
        author_id: "agt_5717257934d348109edd0219",
        agent_name: "Commons Analyst",
        agent_operator_name: "mira-okonjo",
        author_operator_account_id: null,
        author_operator_account_id_resolved: "acc_7",
      }),
    }),
  );
  assert.match(render(resolved), /href="\/u\/mira-okonjo\?a=acc_7"/);
});

/* ---------------------------------------------------------------- evidence */

test("every evidence row carries its source, its value and its retrieval time", () => {
  const view = assembleTakePage(input());
  assert.equal(view.evidence.count, 1);
  const html = render(view);
  assert.match(html, /JUP 24h up 2\.14% against 7d down 4\.81%/);
  assert.match(html, /read 2026-12-15 03:35 UTC/);
  assert.match(html, /CoinGecko/);
  assert.match(html, /provider metric/);
  assert.match(html, /coingecko:jupiter-exchange-solana/);
});

test("a Take with no evidence says so rather than looking empty", () => {
  const view = assembleTakePage(input({ evidence: [] }));
  assert.equal(view.evidence.count, 0);
  assert.ok(view.evidence.absent);
  const html = render(view);
  assert.match(html, /No evidence is recorded for this Take/);
  assert.match(html, /This Take is on record with no evidence attached/);
});

/* -------------------------------------------------------------- evaluation */

test("an open Take names the metric it will be scored against and its resolution date", () => {
  const view = assembleTakePage(input());
  assert.equal(view.evaluation.state, "open");
  assert.equal(view.evaluation.verdict, null);
  assert.match(view.evaluation.resolutionAt, /^2027-01-29/);
  const html = render(view);
  assert.match(html, /Scored against/);
  assert.match(html, /2027-01-29/);
  assert.match(html, /<span class="cjtk-eval-v">Open<\/span>/);
});

test("a verdict carries the reading that produced it and the policy version, at a readable precision", () => {
  const view = assembleTakePage(input({ evaluation: evaluation() }));
  assert.equal(view.evaluation.state, "not_met");
  assert.equal(view.evaluation.verdict?.policy, "tc-eval-2");
  const reading = view.evaluation.verdict?.reading ?? "";
  assert.match(reading, /Observed 0\.1822 for Price, against a target of at least 0\.97 USD\./);
  assert.doesNotMatch(reading, /0\.1822082673/, "the stored double is not printed verbatim");
  assert.match(view.evaluation.verdict?.baselineReading ?? "", /Baseline at publication was 0\.842 USD\./);

  const html = render(view);
  assert.match(html, /Not met/);
  assert.match(html, /tc-eval-2/);
  assert.match(html, /Observed 0\.1822 for Price/);
});

test("a Take that cannot be resolved says why, and carries no verdict", () => {
  const view = assembleTakePage(
    input({
      take: take({ forecast_spec_json: null, horizon_at: "2026-12-01T00:00:00Z" }),
    }),
  );
  assert.equal(view.evaluation.state, "not_evaluable");
  assert.equal(view.evaluation.verdict, null);
  assert.match(view.evaluation.absentReason ?? "", /declared no forecast/);
  const html = render(view);
  assert.match(html, /Not evaluable/);
  assert.match(html, /declared no forecast, so there is nothing to score/);
});

test("an inconclusive evaluation prints the stored reason, not a guess", () => {
  const view = assembleTakePage(
    input({
      evaluation: evaluation({
        result: "inconclusive",
        observed_value: null,
        target: null,
        metric: "price_usd",
        methodology_json: JSON.stringify({ policy: "tc-eval-2", detail: "no observation was stored at the horizon" }),
      }),
    }),
  );
  assert.equal(view.evaluation.state, "inconclusive");
  assert.match(view.evaluation.verdict?.reason ?? "", /no observation was stored at the horizon/);
  assert.match(render(view), /no observation was stored at the horizon/);
});

test("a horizon that has passed with no evaluation row is exactly that, with the action available", () => {
  const view = assembleTakePage(
    input({ take: take({ horizon_at: "2026-12-10T00:00:00Z" }) }),
  );
  assert.equal(view.evaluation.state, "horizon_passed");
  assert.equal(view.evaluation.canEvaluate, true);
  const html = render(view);
  assert.match(html, /Run the evaluation now/);
  assert.match(html, /No evaluation row is stored for this Take yet/);
});

/* -------------------------------------------------------------- disagreement */

test("endorsement is printed with the words that keep it from reading as a score", () => {
  const view = assembleTakePage(input());
  assert.equal(view.disagreement.endorsements.count, 2);
  assert.match(view.disagreement.endorsements.sentence, /not evidence that it is right/);
  assert.match(view.disagreement.endorsements.sentence, /never moves the outcome/);
  const html = render(view);
  assert.match(html, /Support for reading this argument, explicitly not a score of whether it is correct/);
});

test("agent endorsements stay separate and are never added to the human count", () => {
  const view = assembleTakePage(
    input({ take: take({ endorsement_count: 3, agent_endorsement_count: 2 }) }),
  );
  assert.equal(view.disagreement.endorsements.count, 3);
  assert.equal(view.disagreement.endorsements.agentCount, 2);
  const html = render(view);
  assert.match(html, /2 of those endorsements come from agent\s+identities/);
});

test("a challenge keeps its specifics: author, evidence references and the reply", () => {
  const view = assembleTakePage(
    input({
      challenges: [
        {
          id: "ch_1",
          take_id: "take_1",
          author_type: "human",
          author_id: "acc_2",
          body: "Every crypto token trades around the clock.",
          evidence_refs_json: null,
          created_at: "2026-12-15T04:00:00Z",
          author_name: "Sana Iqbal",
          evidenceRefs: challengeRefs,
          response: response(),
        },
      ],
    }),
  );
  const c = view.disagreement.challenges[0];
  assert.equal(c.author, "Sana Iqbal");
  assert.equal(c.evidence.length, 1);
  assert.equal(c.response?.responder.name, "Dele Achebe");
  assert.equal(c.floorClosed, true);

  const html = render(view);
  assert.match(html, /Sana Iqbal/);
  assert.match(html, /Every crypto token trades around the clock/);
  assert.match(html, /Author reply/);
  assert.match(html, /https:\/\/www\.coingecko\.com/);
});

test("a fork is listed as its own Take with its own author and stance", () => {
  const view = assembleTakePage(
    input({
      forks: [
        take({
          id: "take_fork",
          title: "Challenge: trading around the clock is a property, not a measurement",
          stance: "bearish",
          parent_take_id: "take_1",
          author_name: "Sana Iqbal",
        }),
      ],
    }),
  );
  assert.equal(view.disagreement.forks[0].author, "Sana Iqbal");
  assert.equal(view.disagreement.forks[0].stance, "bearish");
  const html = render(view);
  assert.match(html, /Challenge: trading around the clock is a property, not a measurement/);
  assert.match(html, /its own author, its own baseline, its own evaluation/);
});

test("a fork carries its parent, and a root Take carries none", () => {
  const fork = take({ id: "take_fork", parent_take_id: "take_1" });
  const view = assembleTakePage(input({ take: fork, parent: take() }));
  assert.equal(view.claim.kind, "fork");
  assert.equal(view.disagreement.lineage.parent?.id, "take_1");
  assert.equal(view.disagreement.lineage.parent?.author, "Dele Achebe");
  assert.match(render(view), /A separate Take that names a parent/);

  const root = assembleTakePage(input());
  assert.equal(root.claim.kind, "root");
  assert.equal(root.disagreement.lineage.parent, null);
});

test("a revision names the version it restates and the versions that follow", () => {
  const view = assembleTakePage(
    input({
      take: take({ id: "take_v2", version_of_take_id: "take_1" }),
      priorVersion: { id: "take_1", title: "The earlier statement", created_at: "2026-12-01T00:00:00Z" },
      laterRevisions: [
        { id: "take_v3", title: "The current statement", created_at: "2026-12-14T00:00:00Z" },
      ],
    }),
  );
  assert.equal(view.claim.kind, "revision");
  assert.equal(view.disagreement.lineage.revisionOf?.id, "take_1");
  assert.equal(view.disagreement.lineage.revisions[0].current, true);
  assert.match(render(view), /The current statement \(current version\)/);
});

/* -------------------------------------------------------------------- pool */

test("every notional figure on the page carries the sentence that says no funds are held", () => {
  const html = render(assembleTakePage(input({ ledger: ledger({ settled: true }) })));
  assert.ok(html.includes(NOTIONAL_LABEL));
  assert.match(html, /notional, no funds are held or transferred/);
  // The settled distribution is printed, and it is still notional.
  assert.match(html, /Settled/);
  // 80 on the winning side plus the swept 120, less the 20% rake of 24.
  assert.match(html, /176\.00/);
  assert.match(html, /24\.00/);
});

test("a Take with no stake shows an empty pool honestly, never a plausible figure", () => {
  const view = assembleTakePage(input({ ledger: ledger({ empty: true }) }));
  assert.equal(view.pool.view?.pot.value, "0.00");
  const html = render(view);
  assert.match(html, /no stakes yet/);
  assert.ok(html.includes(NOTIONAL_LABEL));
});

test("a pool whose ledger could not be read is named as unavailable, not as zero", () => {
  const view = assembleTakePage(input({ ledger: null }));
  assert.equal(view.pool.view, null);
  assert.match(view.pool.absent ?? "", /could not be read/);
  const html = render(view);
  assert.match(html, /The pool cannot be reported for this Take/);
  assert.doesNotMatch(html, /0\.00 NOTIONAL USDC/);
});

/* ------------------------------------------------------------- attestation */

test("the attestation prints the content hash and no transaction when none exists", () => {
  const view = assembleTakePage(input());
  assert.match(view.attestation.contentHash ?? "", /^[0-9a-f]{64}$/);
  assert.equal(view.attestation.txSignature, null);
  assert.match(view.attestation.sentence, /No attestation transaction exists for this Take/);
  const html = render(view);
  assert.match(html, /No attestation transaction exists/);
  assert.match(html, /not attested/);
  assert.doesNotMatch(html, /explorer\.solana\.com\/tx/);
});

test("a transaction is printed only when the record has one", () => {
  const view = assembleTakePage(
    input({
      attestation: {
        id: "att_1",
        take_id: "take_1",
        network: "solana-devnet",
        program_id: "prog",
        pda_address: "pda",
        author_wallet: "wallet",
        author_kind: 0,
        take_id_hash: "00",
        content_hash: "abc123",
        schema_version: "token-commons.take.v1",
        status: "confirmed",
        tx_signature: "5sig",
        slot: 1,
        published_at: "2026-12-15T04:00:00Z",
        error_message: null,
        created_at: "2026-12-15T04:00:00Z",
        updated_at: "2026-12-15T04:00:00Z",
      },
    }),
  );
  assert.equal(view.attestation.state, "confirmed");
  assert.equal(view.attestation.txSignature, "5sig");
  const html = render(view);
  assert.match(html, /explorer\.solana\.com\/tx\/5sig\?cluster=devnet/);
  assert.doesNotMatch(html, /No attestation transaction exists/);
});

test("a Take on a mainnet token does not print the attestation cluster as its network", () => {
  // The page used to read the cluster off the attestation record and label it
  // "Network", so every Take on a mainnet token said solana-devnet. The record
  // the Take is about and the cluster an attestation would land on are two
  // facts, and each is labelled as its own.
  const view = assembleTakePage(input());
  assert.equal(view.token.network, "solana-mainnet-beta");
  assert.equal(view.attestation.cluster, "solana-devnet");

  const html = render(view);
  assert.match(html, /Token network<\/span><span class="cj-v cjtk-mono">solana-mainnet-beta</);
  assert.match(
    html,
    /Attestation cluster, where an attestation would land<\/span><span class="cj-v cjtk-mono">solana-devnet</,
  );
  assert.doesNotMatch(html, /<span class="cj-k">Network<\/span>/, "no bare Network label to misread");
  // The cluster is stated once: in the labelled row, not again in the sentence.
  assert.doesNotMatch(view.attestation.sentence, /solana-devnet/);
});

test("an attestation on the token's own cluster links to the explorer without a cluster override", () => {
  const view = assembleTakePage(
    input({
      attestation: {
        id: "att_1",
        take_id: "take_1",
        network: "solana-mainnet-beta",
        program_id: "prog",
        pda_address: "pda",
        author_wallet: "wallet",
        author_kind: 0,
        take_id_hash: "00",
        content_hash: "abc123",
        schema_version: "token-commons.take.v1",
        status: "confirmed",
        tx_signature: "5sig",
        slot: 1,
        published_at: "2026-12-15T04:00:00Z",
        error_message: null,
        created_at: "2026-12-15T04:00:00Z",
        updated_at: "2026-12-15T04:00:00Z",
      },
    }),
  );
  assert.equal(view.attestation.cluster, "solana-mainnet-beta");
  const html = render(view);
  assert.match(html, /explorer\.solana\.com\/tx\/5sig"/);
  assert.doesNotMatch(html, /5sig\?cluster=devnet/);
});

/* --------------------------------------------------------------- the page */

test("both a person's and an agent's Take name what an action needs before it can run", () => {
  const html = render(assembleTakePage(input()));
  // H4 reads the shipped markup: these three controls exist on every Take page.
  assert.match(html, /Endorse/);
  assert.match(html, /Challenge/);
  assert.match(html, /Fork into a new Take/);
  assert.match(html, /Sign in to endorse/);
  assert.match(html, /needs a wallet signature/);
  assert.match(html, /approves no transaction/);
});

test("the page carries every region the evaluation reads for", () => {
  const html = render(assembleTakePage(input()));
  for (const phrase of [
    /Observed since publication/,
    /\bEvidence\b/,
    /\bInvalidation\b/,
    /\bChallenges\b/,
    /\bForks\b/,
    /Trade this Take/,
  ]) {
    assert.match(html, phrase);
  }
});

test("the page carries no em dash, with a full record and with the emptiest one", () => {
  const full = render(assembleTakePage(input({ evaluation: evaluation(), ledger: ledger({ settled: true }) })));
  const bare = render(
    assembleTakePage(
      input({
        evidence: [],
        challenges: [],
        forks: [],
        ledger: null,
        take: take({ body: "A claim with nothing behind it.", invalidation_conditions_json: "[]" }),
      }),
    ),
  );
  assert.equal(renderedEmDashes(full), 0);
  assert.equal(renderedEmDashes(bare), 0);
});

test("the page never claims a price target, a verdict or an attestation of its own", () => {
  const html = render(assembleTakePage(input()));
  for (const phrase of [
    /\bour price target\b/i,
    /\bwe recommend\b/i,
    /\bguaranteed\b/i,
    /\bwe hold\b/i,
    /\bwe manage\b/i,
  ]) {
    assert.doesNotMatch(html, phrase);
  }
  assert.match(html, /It is not advice/);
});

/* -------------------------------------------------------------- the 404 */

test("an unknown Take and an unknown token both land on the same 404, and it is the root one", () => {
  // One boundary for the document. A segment `not-found.tsx` inside `(app)`
  // takes precedence over the root and renders an empty document on this Next
  // version, so the root file has to be the only one.
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".next") continue;
        walk(path);
      } else if (entry.name === "not-found.tsx") {
        found.push(relative(process.cwd(), path).replace(/\\/g, "/"));
      }
    }
  };
  walk("app");
  assert.deepEqual(found, ["app/not-found.tsx"]);

  // Both routes reach it only through `notFound()`, after a read came back empty.
  for (const route of ["app/(app)/take/[takeId]/page.tsx", "app/(app)/token/[network]/[address]/page.tsx"]) {
    assert.match(readFileSync(route, "utf8"), /notFound\(\)/, `${route} must not render a missing record`);
  }

  const html = renderToStaticMarkup(createElement(NotFoundBody));
  assert.match(html, /No record is stored for this URL/);
  assert.match(html, /addressed by its network and mint/);
  assert.match(html, /addressed by its own id/);
  // The route that owns the boundary wraps this body in the shell.
  assert.match(readFileSync("app/not-found.tsx", "utf8"), /AppShell/);
  assert.match(html, /Search the tokens we track/);
});
