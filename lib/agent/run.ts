import { fetchSnapshot, MarketDataError, type MarketSnapshotPayload } from "../coingecko";
import { execute, newId, nowIso, query, queryOne } from "../db";
import { createTake, getSnapshot, getTokenById, insertSnapshot, listEventsForToken, listRootTakesForToken, parseJsonColumn } from "../repo";
import { poolsForToken } from "../pools";
import { decideOnEvidence, type AttemptLogEntry } from "./decide";
import { NO_PROVIDER_ID_REASON } from "./candidates";
import { EMPTY_AGENT_CONTEXT, loadAgentContext, type AgentContext } from "./context";
import { FRESHNESS_POLICY, gradeEvidence, toBoundedSnapshot, type BoundedSnapshot } from "./snapshot";
import { resolveAdapter, type ModelAdapter } from "./model";
import { AGENT_PACE, claimChange, paceGate, readForecast } from "./throttle";
import type { VerificationProblem } from "./types";

export { normalizeModelOutput, normalizeAbstainReason } from "./normalize";

/**
 * One agent run, end to end (ARCHITECTURE §4).
 *
 *   fetch snapshot -> grade evidence -> load context layers -> bounded prompt
 *   -> model -> schema -> verification -> compiled forecast -> publish | abstain
 *   -> audit row
 *
 * Every exit path writes an `agent_runs` row. A run that leaves no trace is
 * indistinguishable from a run that never happened, which is exactly what an
 * untrustworthy agent would want.
 */

export interface AgentRow {
  id: string;
  name: string;
  operator_account_id: string | null;
  description: string;
  model_label: string;
  mandate_json: unknown;
  is_demo: boolean;
  created_at: string;
}

export type RunStatus = "published" | "abstained" | "failed";

export interface RunResult {
  runId: string;
  status: RunStatus;
  agentId: string;
  tokenId: string;
  tokenSymbol: string;
  snapshotId: string | null;
  takeId: string | null;
  reason: string | null;
  adapter: string;
  isLanguageModel: boolean;
  evidenceGrade: string | null;
  verifiedFacts: { field: string; claim: string; value: number | null }[];
  problems: VerificationProblem[];
  attempts: number;
  /** What each attempt did — a timeout, a trim, or a publish downgraded to abstention. */
  attemptLog: { attempt: number; outcome: string; detail: string | null }[];
  /** Raw model replies, present only when AGENT_DEBUG_RAW=1. */
  rawOutputs?: { attempt: number; text: string }[];
  /** How much context the run was given, so a thin prompt is visible in the audit. */
  contextLayers?: { news: number; pools: number; rivalTakes: number; derived: number };
}

/**
 * The run policy version, bumped whenever what a run is allowed to do changes.
 *
 * `-3` adds the pace gate: a run now also has to show that something material
 * changed since this agent's own last Take on the token, and that it has not
 * already written about that token today. A row written under `-2` was not held
 * to that, so the two are not the same kind of evidence.
 *
 * `-4` makes that material change a comparison of the claim rather than of the
 * price. A `-3` row could publish the same direction and the same target three
 * times in an afternoon because each snapshot was 3% away from the last one, so
 * the two are not the same kind of evidence either.
 */
export const RUN_POLICY_VERSION = "tc-agent-run-4";

/** The pace gate reads its own rows; it does not borrow the run's queries. */
const paceRows = async (sql: string, params: unknown[] = []): Promise<Record<string, unknown>[]> =>
  query<Record<string, unknown>>(sql, params) as Promise<Record<string, unknown>[]>;

export async function getAgent(id: string): Promise<AgentRow | undefined> {
  return queryOne<AgentRow>("SELECT * FROM agents WHERE id = $1", [id]);
}

export async function listAgents(): Promise<AgentRow[]> {
  return query<AgentRow>("SELECT * FROM agents ORDER BY created_at ASC");
}

export interface AgentRunRow {
  id: string;
  agent_id: string;
  token_id: string;
  input_snapshot_id: string | null;
  output_take_id: string | null;
  status: RunStatus;
  abstain_reason: string | null;
  failure_reason: string | null;
  prompt_meta_json: unknown;
  created_at: string;
  token_symbol: string | null;
}

export async function listAgentRuns(agentId: string, limit = 50): Promise<AgentRunRow[]> {
  return query<AgentRunRow>(
    `SELECT r.*, t.symbol AS token_symbol
     FROM agent_runs r
     LEFT JOIN tokens t ON t.id = r.token_id
     WHERE r.agent_id = $1
     ORDER BY r.created_at DESC
     LIMIT $2`,
    [agentId, limit],
  );
}

export interface AgentTakeRow {
  id: string;
  title: string;
  stance: string;
  created_at: string;
  horizon_at: string;
  token_symbol: string;
  baseline_snapshot_id: string | null;
}

export async function listAgentTakes(agentId: string): Promise<AgentTakeRow[]> {
  return query<AgentTakeRow>(
    `SELECT t.id, t.title, t.stance, t.created_at, t.horizon_at, tok.symbol AS token_symbol, t.baseline_snapshot_id
     FROM takes t JOIN tokens tok ON tok.id = t.token_id
     WHERE t.author_type = 'agent' AND t.author_id = $1
     ORDER BY t.created_at DESC`,
    [agentId],
  );
}

/**
 * Obtain the snapshot for this run.
 *
 * Default is a fresh CoinGecko read. `snapshotId` replays a stored one, which is
 * how a published Take can be re-derived from the exact bytes that produced it.
 */
async function obtainSnapshot(args: {
  tokenId: string;
  coingeckoId: string;
  forceSnapshotId?: string | null;
}): Promise<{ bounded: BoundedSnapshot; error: string | null }> {
  const token = await getTokenById(args.tokenId);
  if (!token) throw new Error("token not found");

  const base = {
    tokenId: token.id,
    symbol: token.symbol,
    name: token.name,
    network: token.network,
    address: token.address,
  };

  if (args.forceSnapshotId) {
    const stored = await getSnapshot(args.forceSnapshotId);
    if (!stored) throw new Error(`snapshot ${args.forceSnapshotId} not found`);
    if (stored.token_id !== args.tokenId) throw new Error("snapshot belongs to a different token");
    return {
      bounded: toBoundedSnapshot({
        ...base,
        snapshotId: stored.id,
        provider: stored.provider,
        endpoint: stored.source_endpoint,
        observedAt: stored.observed_at,
        retrievedAt: stored.retrieved_at,
        payload: parseJsonColumn<MarketSnapshotPayload>(stored.payload_json),
      }),
      error: null,
    };
  }

  const endpoint = `/coins/markets?ids=${args.coingeckoId}`;
  try {
    const payload = await fetchSnapshot(args.coingeckoId);
    const snapshotId = await insertSnapshot({
      tokenId: token.id,
      provider: "CoinGecko",
      payload,
      observedAt: payload.last_updated,
      endpoint,
    });
    return {
      bounded: toBoundedSnapshot({
        ...base,
        snapshotId,
        provider: "CoinGecko",
        endpoint,
        observedAt: payload.last_updated,
        retrievedAt: nowIso(),
        payload,
      }),
      error: null,
    };
  } catch (err) {
    // Do not substitute a stored read and call it fresh: the run has no evidence.
    return {
      bounded: toBoundedSnapshot({
        ...base,
        snapshotId: "unavailable",
        provider: "CoinGecko",
        endpoint,
        observedAt: null,
        retrievedAt: nowIso(),
        payload: null,
      }),
      error:
        err instanceof MarketDataError
          ? err.message
          : err instanceof Error
            ? err.message
            : String(err),
    };
  }
}

export interface RunRequest {
  agentId: string;
  tokenId: string;
  /** Replay a stored snapshot instead of fetching a new one. */
  snapshotId?: string | null;
  /**
   * The instant this run judges evidence freshness against. Defaults to now.
   *
   * A replay of a captured series sets this to the capture time: the question
   * "is this snapshot stale?" is asked relative to the data's own clock, not
   * against the wall clock of whenever someone reseeded the demo. The snapshot's
   * stored `retrieved_at` is never rewritten — the row, and the Take's citation,
   * still say when the provider read actually happened.
   */
  asOf?: string | null;
  /** Injection point for tests; defaults to the configured adapter. */
  adapter?: ModelAdapter;
}

export async function runAgent(req: RunRequest): Promise<RunResult> {
  const agent = await getAgent(req.agentId);
  if (!agent) throw new Error("agent not found");

  const token = await getTokenById(req.tokenId);
  if (!token) throw new Error("token not found");
  if (!token.coingecko_id) {
    // The cadence reports this same sentence as its skip reason, so the two
    // cannot say different things about the same token.
    throw new Error(NO_PROVIDER_ID_REASON);
  }

  const adapter = req.adapter ?? resolveAdapter();
  const runId = newId("run");
  const startedAt = Date.now();
  let promptChars = 0;
  /** Full attempt trail for the audit row: the count alone explains nothing. */
  let attemptTrail: AttemptLogEntry[] = [];
  /** What the pace gate saw and concluded, so a held run is checkable. */
  let paceAudit: Record<string, unknown> | null = null;
  let rawOutputs: { attempt: number; text: string }[] = [];

  const base: Omit<RunResult, "status" | "reason"> = {
    runId,
    agentId: agent.id,
    tokenId: token.id,
    tokenSymbol: token.symbol,
    snapshotId: null,
    takeId: null,
    adapter: adapter.label,
    isLanguageModel: adapter.isLanguageModel,
    evidenceGrade: null,
    verifiedFacts: [],
    problems: [],
    attempts: 0,
    attemptLog: [],
  };

  const finish = async (
    r: Pick<RunResult, "status" | "reason"> & Partial<RunResult>,
  ): Promise<RunResult> => {
    const result: RunResult = { ...base, ...r };
    await execute(
      `INSERT INTO agent_runs
         (id, agent_id, token_id, input_snapshot_id, output_take_id, status,
          abstain_reason, failure_reason, prompt_meta_json, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
      [
        runId,
        agent.id,
        token.id,
        result.snapshotId,
        result.takeId,
        result.status,
        result.status === "abstained" ? result.reason : null,
        result.status === "failed" ? result.reason : null,
        JSON.stringify({
          policy: RUN_POLICY_VERSION,
          adapter: adapter.label,
          is_language_model: adapter.isLanguageModel,
          model_label: agent.model_label,
          mandate: agent.mandate_json ?? null,
          evidence_grade: result.evidenceGrade,
          verified_facts: result.verifiedFacts,
          context_layers: result.contextLayers ?? null,
          attempts: attemptTrail,
          attempt_count: result.attempts,
          raw_outputs: result.rawOutputs?.length ? result.rawOutputs : undefined,
          pace_gate: paceAudit,
          prompt_chars: promptChars,
          latency_ms: Date.now() - startedAt,
          hash_algorithm: "none",
          note: "The prompt is rebuilt from the stored snapshot and stored context at audit time; only its size is kept here.",
        }),
        nowIso(),
      ],
    );
    logRun(result);
    return result;
  };

  try {
    // --- 1. snapshot -----------------------------------------------------
    const obtained = await obtainSnapshot({
      tokenId: token.id,
      coingeckoId: token.coingecko_id,
      forceSnapshotId: req.snapshotId ?? null,
    });
    const snapshot = obtained.bounded;
    if (snapshot.snapshotId !== "unavailable") base.snapshotId = snapshot.snapshotId;

    // --- 2. evidence gate ------------------------------------------------
    const asOfMs = req.asOf ? Date.parse(req.asOf) : Date.now();
    const grade = gradeEvidence(
      snapshot,
      FRESHNESS_POLICY,
      Number.isFinite(asOfMs) ? asOfMs : Date.now(),
    );
    base.evidenceGrade = grade.verdict;
    if (grade.verdict !== "ok") {
      return await finish({
        status: "abstained",
        reason: obtained.error
          ? `market data unavailable (${obtained.error}); a Take is not written without a snapshot`
          : (grade.reason ?? `evidence ${grade.verdict}`),
      });
    }

    // --- 3. pace gate: the daily floor -----------------------------------
    // A cadence is not a diversity problem, so it is fixed here rather than in
    // the feed. The floor is the half of the gate that can be answered from the
    // record alone, so it runs before the model call and a held run costs no
    // tokens. Whether the claim is material is a question about a claim, and it
    // is asked in step 5b once there is one to read.
    const pace = await paceGate(paceRows, {
      agentId: agent.id,
      tokenId: token.id,
      symbol: token.symbol,
      nowMs: asOfMs,
      priceUsd:
        typeof snapshot.numbers.current_price === "number" ? snapshot.numbers.current_price : null,
    });
    paceAudit = {
      policy: RUN_POLICY_VERSION,
      held: pace.verdict.hold,
      gate: pace.verdict.gate,
      reason: pace.verdict.hold ? pace.verdict.reason : pace.verdict.because,
      last_take_id: pace.facts.lastTake?.takeId ?? null,
      last_take_at: pace.facts.lastTake
        ? new Date(pace.facts.lastTake.createdAtMs).toISOString()
        : null,
      last_take_price: pace.facts.lastTake?.priceUsd ?? null,
      price_now: pace.facts.priceUsd,
      published_today: pace.facts.publishedToday,
      news_since_last_take: pace.facts.newsSinceLastTake,
      target_tolerance_pct: AGENT_PACE.targetTolerancePct,
      per_token_per_day: AGENT_PACE.perTokenPerDay,
      per_token_per_day_with_news: AGENT_PACE.perTokenPerDayWithNews,
      claim_change: null,
    };
    if (pace.verdict.hold) {
      return await finish({
        status: "abstained",
        reason: pace.verdict.reason,
        attemptLog: [{ attempt: 0, outcome: `held_by_${pace.verdict.gate}`, detail: pace.verdict.reason }],
      });
    }

    // --- 4. context layers ----------------------------------------------
    // News, liquidity, rival Takes and derived facts are added evidence, never
    // a replacement for the snapshot: a failure in any layer is recorded and the
    // run continues with what it has.
    let context: AgentContext;
    try {
      context = await loadAgentContext({
        tokenId: token.id,
        snapshot,
        deps: { listEventsForToken, listRootTakesForToken, poolsForToken },
      });
    } catch (err) {
      console.warn(
        `agent context unavailable for ${token.symbol}: ${err instanceof Error ? err.message : String(err)}`,
      );
      context = EMPTY_AGENT_CONTEXT;
    }

    base.contextLayers = {
      news: context.news.length,
      pools: context.pools.length,
      rivalTakes: context.rivalTakes.length,
      derived: context.derived.length,
    };

    // --- 5. bounded prompt -> model -> schema -> verification -------------
    const outcome = await decideOnEvidence({ snapshot, context, adapter });
    promptChars = outcome.promptChars;
    base.attempts = outcome.attempts;
    base.problems = outcome.problems;
    attemptTrail = outcome.attemptsLog;
    if (outcome.rawOutputs.length > 0) base.rawOutputs = outcome.rawOutputs;
    base.attemptLog = outcome.attemptsLog.map((a) => ({
      attempt: a.attempt,
      outcome: a.outcome,
      detail: a.detail ?? null,
    }));

    if (outcome.status === "abstained") {
      return await finish({ status: "abstained", reason: outcome.reason });
    }
    if (outcome.status === "failed" || !outcome.take) {
      return await finish({ status: "failed", reason: outcome.reason ?? "no verifiable output" });
    }

    // --- 5b. pace gate: material change ----------------------------------
    // The claim now exists, so it can be compared with this agent's own last
    // Take on the token: direction, forecast target, and the conditions it names
    // as proof it is wrong. Nothing else counts as new, and the reason says which
    // of the three was compared and what it found, so a held run is checkable
    // rather than a bare label.
    const change = claimChange({
      symbol: token.symbol,
      last: pace.facts.lastTake,
      next: {
        stance: outcome.take.stance,
        forecast: readForecast(outcome.take.forecast),
        invalidations: outcome.take.invalidationConditions,
      },
    });
    paceAudit.claim_change = {
      held: change.hold,
      gate: change.gate,
      reason: change.hold ? change.reason : change.because,
      ...change.compared,
    };
    if (change.hold) {
      return await finish({
        status: "abstained",
        reason: change.reason,
        attemptLog: [
          ...base.attemptLog,
          { attempt: outcome.attempts, outcome: `held_by_${change.gate}`, detail: change.reason },
        ],
      });
    }

    // --- 6. publish ------------------------------------------------------
    const takeId = await createTake({
      tokenId: token.id,
      authorType: "agent",
      authorId: agent.id,
      title: outcome.take.title,
      body: outcome.take.thesis,
      stance: outcome.take.stance,
      horizonAt: new Date(Date.now() + outcome.take.horizonDays * 86_400_000).toISOString(),
      invalidationConditions: outcome.take.invalidationConditions,
      forecast: outcome.take.forecast,
      forecastCompiled: outcome.take.compiled ?? undefined,
      baselineSnapshotId: snapshot.snapshotId,
      evidence: outcome.evidence.map((e) => ({
        kind: e.kind,
        claim: e.claim,
        provider: e.provider,
        source_ref: e.sourceRef,
        source_url: e.sourceUrl,
        observed_at: e.observedAt,
        // The run is what read this evidence; the source's own timestamp is
        // `observed_at`, never overwritten by it.
        retrieved_at: nowIso(),
        payload_json: JSON.stringify({
          snapshot_id: snapshot.snapshotId,
          field: e.field,
          source_id: e.sourceId,
          value: e.value,
          note: e.note,
        }),
      })),
      isDemo: agent.is_demo,
    });

    return await finish({
      status: "published",
      reason: null,
      takeId,
      verifiedFacts: outcome.evidence.map((e) => ({
        field: e.field ?? e.sourceId ?? "context",
        claim: e.claim,
        value: e.value,
      })),
    });
  } catch (err) {
    return await finish({
      status: "failed",
      reason: `run crashed: ${err instanceof Error ? err.message : String(err)}`,
    });
  }
}

function logRun(r: RunResult) {
  // Structured log (ARCHITECTURE §9): one line, no secrets, no prose.
  console.log(
    JSON.stringify({
      event: "agent_run",
      run_id: r.runId,
      agent_id: r.agentId,
      token_id: r.tokenId,
      status: r.status,
      snapshot_id: r.snapshotId,
      take_id: r.takeId,
      adapter: r.adapter,
      attempts: r.attempts,
      context: r.contextLayers ?? null,
      reason: r.reason,
    }),
  );
}
