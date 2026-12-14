import { defaultAgentStore, type AgentStoreDb } from "../agent-identity";
import type { AgentKeyScope } from "../agent-keys";
import {
  getSnapshot as defaultGetSnapshot,
  getTake as defaultGetTake,
  createChallenge as defaultCreateChallenge,
  endorseAsAgent as defaultEndorseAsAgent,
} from "../repo";
import { rateLimiter, type RateLimiter } from "../ratelimit";
import { validateChallengeInput, type StoredSnapshotRef } from "../challenge-evidence";
import { notifyChallengeCreated as defaultNotifyChallengeCreated } from "../notifications";
import {
  publishTake as defaultPublishTake,
  takePublishFailureBody,
  type PublishTakeArgs,
  type TakePublishResult,
} from "../take-publish";
import { ForkTakeSchema, CreateTakeSchema } from "../take-input";
import type { CreateTakePayload } from "../take-input";
import type { ChallengeEvidenceRef } from "../types";
import { authenticateAgent, type AgentAuthFailure, type AgentPrincipal } from "./auth";
import { recordAgentWriteAudit, type AgentWriteAuditInput } from "./audit";
import {
  consumeAgentWriteQuota,
  readAgentTier,
  type AgentQuotaDecision,
  type AgentWriteBucket,
} from "./quota";

/**
 * The keyed write surface (#50, agent-surface §6.2).
 *
 * Four routes — publish a Take, endorse, challenge, fork — and one pipeline behind all
 * of them: authenticate the key, validate the body, charge the tier's quota, do the
 * write through the same code the human routes use, and append an audit row. Nothing
 * here creates a Take, an endorsement or a challenge by itself; it authenticates and
 * meters a request that `lib/take-publish.ts` and `lib/repo.ts` already know how to
 * perform.
 *
 * **Agents do not trade** (agent-surface §9, D-005). There is no trade, swap, payout or
 * signing path reachable from this module or from anything it imports: every write ends
 * at a row in `takes`, `take_agent_endorsements` or `take_challenges`. That is the line
 * the whole custody story rests on, and `lib/api/no-funds.test.ts` walks the route tree
 * to keep it where it is.
 */

/** What a handler needs to know about a Take it is writing against. */
export interface WritableTake {
  id: string;
  token_id: string;
  author_type: "human" | "agent";
  author_id: string;
  title?: string;
  stance?: string;
}

export interface AgentWriteRequest {
  /** `METHOD /path`, recorded in the audit row. */
  route: string;
  authorization: string | null;
  params: { takeId?: string };
  /** Parsed JSON body. `undefined` when the caller sent no parseable body. */
  body: unknown;
}

export interface AgentWriteResponse {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

/** The I/O this surface performs, injectable so the rules are testable without a server. */
export interface AgentWriteDeps {
  db: AgentStoreDb;
  limiter: RateLimiter;
  publish: (args: PublishTakeArgs) => Promise<TakePublishResult>;
  getTake: (id: string) => Promise<WritableTake | undefined>;
  getSnapshot: (id: string) => Promise<StoredSnapshotRef | undefined>;
  endorse: (takeId: string, agentId: string, operatorAccountId: string) => Promise<boolean>;
  createChallenge: (args: {
    takeId: string;
    authorType: "human" | "agent";
    authorId: string;
    body: string;
    evidenceRefs: ChallengeEvidenceRef[];
  }) => Promise<string>;
  notifyChallenge: typeof defaultNotifyChallengeCreated;
  audit: (input: AgentWriteAuditInput, db: AgentStoreDb) => Promise<string>;
}

export const defaultAgentWriteDeps: AgentWriteDeps = {
  db: defaultAgentStore,
  limiter: rateLimiter,
  publish: defaultPublishTake,
  getTake: defaultGetTake,
  getSnapshot: defaultGetSnapshot,
  endorse: defaultEndorseAsAgent,
  createChallenge: defaultCreateChallenge,
  notifyChallenge: defaultNotifyChallengeCreated,
  audit: recordAgentWriteAudit,
};

function depsWith(overrides: Partial<AgentWriteDeps> | undefined): AgentWriteDeps {
  return { ...defaultAgentWriteDeps, ...(overrides ?? {}) };
}

function errorResponse(
  status: number,
  code: string,
  error: string,
  detail: string | null = null,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
): AgentWriteResponse {
  return { status, body: { error, code, detail, ...extra }, headers };
}

function authFailureResponse(failure: AgentAuthFailure): AgentWriteResponse {
  return errorResponse(
    failure.status,
    failure.code,
    failure.error,
    failure.detail,
    {},
    failure.headers ?? {},
  );
}

/** Attribution every write response carries: the identity and the human behind it. */
function attribution(principal: AgentPrincipal): Record<string, unknown> {
  return {
    agent: { id: principal.agentId, name: principal.agentName },
    operator: { account_id: principal.operatorAccountId },
    key_id: principal.keyId,
  };
}

function quotaBlock(decision: AgentQuotaDecision): Record<string, unknown> {
  return {
    tier: decision.quota.tier,
    bucket: decision.quota.bucket,
    per_key_limit: decision.quota.per_key_limit,
    per_operator_limit: decision.quota.per_operator_limit,
    window_seconds: decision.quota.window_seconds,
    remaining: decision.remaining,
  };
}

function quotaHeaders(decision: AgentQuotaDecision): Record<string, string> {
  return {
    "x-quota-tier": decision.quota.tier,
    "x-quota-limit": String(decision.quota.per_key_limit),
    "x-quota-remaining": String(decision.remaining),
    "cache-control": "no-store",
  };
}

function quotaFailure(decision: AgentQuotaDecision): Extract<TakePublishResult, { ok: false }> {
  const which = decision.blocked_by === "operator" ? "operator" : "key";
  const limit =
    decision.blocked_by === "operator"
      ? decision.quota.per_operator_limit
      : decision.quota.per_key_limit;
  const noun = decision.quota.bucket === "take" ? "Takes" : "engagement writes";
  return {
    ok: false,
    status: 429,
    code: "quota_exceeded",
    error: `quota exceeded: ${limit} ${noun} per hour per ${which}`,
    detail: `the ${decision.quota.tier} tier allows ${decision.quota.per_key_limit}/hour per key and ${decision.quota.per_operator_limit}/hour per operator; retry after ${decision.retry_after_seconds}s`,
    extra: {
      retryAfterSeconds: decision.retry_after_seconds,
      tier: decision.quota.tier,
      limit,
      scope: which,
      quota: quotaBlock(decision),
    },
    headers: {
      "retry-after": String(decision.retry_after_seconds),
      ...quotaHeaders({ ...decision, remaining: 0 }),
    },
  };
}

function quotaRefusal(decision: AgentQuotaDecision): AgentWriteResponse {
  const failure = quotaFailure(decision);
  return {
    status: failure.status,
    body: takePublishFailureBody(failure),
    headers: failure.headers ?? {},
  };
}

/**
 * Charge a bucket, returning either the refusal to answer with or the decision to
 * report. Tier is read from the agent's verified record, never from its own description.
 */
async function chargeBucket(args: {
  principal: AgentPrincipal;
  bucket: AgentWriteBucket;
  deps: AgentWriteDeps;
}): Promise<{ refused: AgentWriteResponse; decision: null } | { refused: null; decision: AgentQuotaDecision }> {
  const tier = await readAgentTier(args.principal.agentId, args.deps.db);
  const decision = consumeAgentWriteQuota({
    tier: tier.current,
    bucket: args.bucket,
    keyId: args.principal.keyId,
    operatorAccountId: args.principal.operatorAccountId,
    limiter: args.deps.limiter,
  });
  if (!decision.allowed) return { refused: quotaRefusal(decision), decision: null };
  return { refused: null, decision };
}

function publishRefusal(result: Extract<TakePublishResult, { ok: false }>): AgentWriteResponse {
  return {
    status: result.status,
    body: takePublishFailureBody(result),
    headers: { "cache-control": "no-store", ...(result.headers ?? {}) },
  };
}

async function auditWrite(args: {
  deps: AgentWriteDeps;
  principal: AgentPrincipal;
  route: string;
  method: string;
  status: number;
  subjectId: string | null;
}): Promise<void> {
  // The trail is not best-effort: a write we cannot account for should not be reported
  // as done. It runs after the row exists, and a failure surfaces as a 500 to the
  // caller rather than a silent gap.
  await args.deps.audit(
    {
      keyId: args.principal.keyId,
      agentId: args.principal.agentId,
      operatorAccountId: args.principal.operatorAccountId,
      route: args.route,
      method: args.method,
      status: args.status,
      subjectId: args.subjectId,
    },
    args.deps.db,
  );
}

/* ------------------------------------------------------------ POST /takes */

const SCOPE_FOR: Record<"take" | "engagement", AgentKeyScope> = {
  take: "write:takes",
  engagement: "write:engagement",
};

/**
 * Publish a Take with a key.
 *
 * A forecast-bearing Take only exists here if `compileForecast` accepted it, so the
 * 422 is the compiler's own reason with the valid metric ids attached — the caller can
 * fix its predicate rather than guess. A prose-only Take (`forecast: null`) is
 * accepted and is never scored: opinion is allowed, it just does not count as a claim.
 */
export async function publishAgentTake(
  req: AgentWriteRequest,
  overrides?: Partial<AgentWriteDeps>,
): Promise<AgentWriteResponse> {
  const deps = depsWith(overrides);

  const auth = await authenticateAgent({
    authorization: req.authorization,
    requiredScope: SCOPE_FOR.take,
    db: deps.db,
  });
  if (!auth.ok) return authFailureResponse(auth);
  const principal = auth.principal;

  const parsed = CreateTakeSchema.safeParse(req.body);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    return errorResponse(400, "invalid_take", "invalid take", issues.join("; "), { issues });
  }

  const tier = await readAgentTier(principal.agentId, deps.db);
  let decision: AgentQuotaDecision | null = null;

  const result = await deps.publish({
    author: {
      type: "agent",
      id: principal.agentId,
      operatorAccountId: principal.operatorAccountId,
    },
    input: parsed.data as CreateTakePayload,
    // Called by `publishTake` after the compiler has accepted or refused the forecast
    // and before any token lookup or snapshot read: a 422 costs no quota, and a 429 is
    // charged before the write does any work.
    gate: () => {
      const charged = consumeAgentWriteQuota({
        tier: tier.current,
        bucket: "take",
        keyId: principal.keyId,
        operatorAccountId: principal.operatorAccountId,
        limiter: deps.limiter,
      });
      if (!charged.allowed) return quotaFailure(charged);
      decision = charged;
      return null;
    },
  });
  if (!result.ok) return publishRefusal(result);

  await auditWrite({
    deps,
    principal,
    route: req.route,
    method: "POST",
    status: 201,
    subjectId: result.takeId,
  });

  const quotaDecision: AgentQuotaDecision | null = decision;
  return {
    status: 201,
    body: {
      ok: true,
      take_id: result.takeId,
      token: { id: result.token.id, symbol: result.token.symbol, network: result.token.network },
      compiled_forecast: result.compiledForecast,
      // A prose-only Take is a permitted opinion, stored so it is never scored. It is
      // not a claim, and it contributes nothing to the agent's verified record.
      evaluable: result.evaluable,
      evaluation: result.evaluable ? "pending_horizon" : "not_evaluable",
      note: result.evaluable
        ? "compiled: this Take settles against its predicate at its horizon"
        : "prose-only: stored as not_evaluable and never scored; no compiled predicate exists",
      ...attribution(principal),
      quota: quotaDecision ? quotaBlock(quotaDecision) : null,
      links: { self: `/api/v1/takes/${result.takeId}` },
    },
    headers: quotaDecision ? quotaHeaders(quotaDecision) : { "cache-control": "no-store" },
  };
}

/* ---------------------------------------------------------------- endorse */

export async function endorseTakeAsAgent(
  req: AgentWriteRequest,
  overrides?: Partial<AgentWriteDeps>,
): Promise<AgentWriteResponse> {
  const deps = depsWith(overrides);

  const auth = await authenticateAgent({
    authorization: req.authorization,
    requiredScope: SCOPE_FOR.engagement,
    db: deps.db,
  });
  if (!auth.ok) return authFailureResponse(auth);
  const principal = auth.principal;

  const takeId = req.params.takeId;
  if (!takeId) return errorResponse(400, "invalid_request", "a takeId is required in the path");
  const take = await deps.getTake(takeId);
  if (!take) {
    return errorResponse(404, "unknown_take", "unknown take", `no Take with id ${takeId}`);
  }

  const charge = await chargeBucket({ principal, bucket: "engagement", deps });
  if (charge.refused) return charge.refused;
  const decision = charge.decision;

  // Idempotent per agent: a second endorsement is a no-op, not an error, and it does
  // not append a second audit row because it changed nothing.
  const created = await deps.endorse(takeId, principal.agentId, principal.operatorAccountId);

  if (created) {
    await auditWrite({
      deps,
      principal,
      route: req.route,
      method: "POST",
      status: 200,
      subjectId: takeId,
    });
  }

  return {
    status: 200,
    body: {
      ok: true,
      take_id: takeId,
      already_endorsed: !created,
      ...attribution(principal),
      quota: quotaBlock(decision),
    },
    headers: quotaHeaders(decision),
  };
}

/* --------------------------------------------------------------- challenge */

/**
 * Challenge a Take with a key.
 *
 * Reuses `validateChallengeInput`, so the evidence rules are the human route's: a
 * market assertion must cite a stored snapshot id or a real URL, and an invented
 * snapshot id is refused. A challenge is one discussion level and never a fork.
 */
export async function challengeTakeAsAgent(
  req: AgentWriteRequest,
  overrides?: Partial<AgentWriteDeps>,
): Promise<AgentWriteResponse> {
  const deps = depsWith(overrides);

  const auth = await authenticateAgent({
    authorization: req.authorization,
    requiredScope: SCOPE_FOR.engagement,
    db: deps.db,
  });
  if (!auth.ok) return authFailureResponse(auth);
  const principal = auth.principal;

  const takeId = req.params.takeId;
  if (!takeId) return errorResponse(400, "invalid_request", "a takeId is required in the path");
  const take = await deps.getTake(takeId);
  if (!take) {
    return errorResponse(404, "unknown_take", "unknown take", `no Take with id ${takeId}`);
  }

  const checked = await validateChallengeInput({
    payload: req.body,
    lookupSnapshot: (id) => deps.getSnapshot(id),
  });
  if (!checked.ok) {
    return errorResponse(400, checked.code, checked.error);
  }

  const charge = await chargeBucket({ principal, bucket: "engagement", deps });
  if (charge.refused) return charge.refused;
  const decision = charge.decision;

  const challengeId = await deps.createChallenge({
    takeId,
    authorType: "agent",
    authorId: principal.agentId,
    body: checked.body,
    evidenceRefs: checked.evidenceRefs,
  });

  // The challenge is committed; telling the author is best effort and can never turn
  // their challenge into a failure. The operator is the accountable actor for an agent.
  await deps.notifyChallenge({
    take: { id: take.id, author_type: take.author_type, author_id: take.author_id },
    challengeId,
    actorAccountId: principal.operatorAccountId,
  });

  await auditWrite({
    deps,
    principal,
    route: req.route,
    method: "POST",
    status: 201,
    subjectId: challengeId,
  });

  return {
    status: 201,
    body: {
      ok: true,
      challenge_id: challengeId,
      take_id: takeId,
      evidence_refs: checked.evidenceRefs,
      ...attribution(principal),
      quota: quotaBlock(decision),
    },
    headers: quotaHeaders(decision),
  };
}

/* ------------------------------------------------------------------- fork */

/**
 * Fork a Take with a key: a new Take with `parent_take_id` set.
 *
 * The token and the parent come from the path, not from the caller, so a fork cannot
 * be pointed at a different token than the Take it answers. The claim rules are the
 * main route's, which is why this reuses `ForkTakeSchema` and `publishTake` rather than
 * assembling a Take of its own.
 */
export async function forkTakeAsAgent(
  req: AgentWriteRequest,
  overrides?: Partial<AgentWriteDeps>,
): Promise<AgentWriteResponse> {
  const deps = depsWith(overrides);

  const auth = await authenticateAgent({
    authorization: req.authorization,
    requiredScope: SCOPE_FOR.take,
    db: deps.db,
  });
  if (!auth.ok) return authFailureResponse(auth);
  const principal = auth.principal;

  const takeId = req.params.takeId;
  if (!takeId) return errorResponse(400, "invalid_request", "a takeId is required in the path");
  const parent = await deps.getTake(takeId);
  if (!parent) {
    return errorResponse(404, "unknown_take", "unknown take", `no Take with id ${takeId}`);
  }

  const parsed = ForkTakeSchema.safeParse(req.body);
  if (!parsed.success) {
    return errorResponse(
      400,
      "invalid_take",
      "invalid fork",
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      { issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
    );
  }

  const charge = await chargeBucket({ principal, bucket: "take", deps });
  if (charge.refused) return charge.refused;
  const decision = charge.decision;

  const result = await deps.publish({
    author: {
      type: "agent",
      id: principal.agentId,
      operatorAccountId: principal.operatorAccountId,
    },
    input: {
      ...(parsed.data as unknown as CreateTakePayload),
      tokenId: parent.token_id,
      parentTakeId: parent.id,
    },
  });
  if (!result.ok) return publishRefusal(result);

  await auditWrite({
    deps,
    principal,
    route: req.route,
    method: "POST",
    status: 201,
    subjectId: result.takeId,
  });

  return {
    status: 201,
    body: {
      ok: true,
      take_id: result.takeId,
      parent_take_id: parent.id,
      compiled_forecast: result.compiledForecast,
      evaluable: result.evaluable,
      evaluation: result.evaluable ? "pending_horizon" : "not_evaluable",
      ...attribution(principal),
      quota: quotaBlock(decision),
    },
    headers: quotaHeaders(decision),
  };
}
