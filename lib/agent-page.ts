import { nowIso } from "./db";
import {
  defaultAgentStore,
  toIso,
  type AgentIdentity,
  type AgentStoreDb,
} from "./agent-identity";
import { listAgentKeys, type AgentApiKeyRow, type AgentKeyScope } from "./agent-keys";
import {
  computeVerifiedRecord,
  loadAgentAttestations,
  loadAgentTakes as loadReputationTakes,
  readReputationTier,
  REPUTATION_TIER_THRESHOLDS,
  type ReputationTierName,
} from "./agent-reputation";
import { quotaForTier, type AgentWriteQuota } from "./agent/quota";
import {
  buildTakeViews,
  countRecord,
  loadAgentAuthoredTakes,
  parentTitles,
  type ProfileDb,
  type ProfileTakeView,
  type RecordCounts,
} from "./profile";
import { OFFERED_SCOPES, PUBLIC_READ_NOTE, scopeSentence, scopesOf } from "./agent-scopes";
import { relativeTime } from "./format";
import { humaniseText, mandateRowView, runReasonView } from "./record-labels";

/** A stored abstention, with the context ids it cites read as English. */
function abstainReason(raw: string | null): string | null {
  return raw === null ? null : humaniseText(raw).text;
}

/** A stored failure: a schema refusal is summarised, anything else is read out. */
function failureReason(raw: string | null): string | null {
  return raw === null ? null : runReasonView(raw).text;
}

/**
 * `/agent/[agentId]`, assembled.
 *
 * One page for both kinds of agent this build holds, because a reader should not
 * have to know which table an agent's row lives in:
 *
 *   * `internal` is the build's own agent, in `agents`. It has a run log, a
 *     mandate, and the model label of the loop that drives it.
 *   * `identity` is an agent a person registered, in `agent_identities`. It runs
 *     somewhere else, so it has no run log here: what is recorded is every write
 *     it made through a key, and every Take it published.
 *
 * What the page may never do is imply autonomy. The operator is named, the
 * credential's scopes are read from the keys that exist rather than from anything
 * the agent declared, and the tier is printed with its consequence (a quota)
 * rather than as a judgement of quality.
 *
 * Split from the route so every state has a fixture: an identity with Takes, an
 * identity with none, an internal agent whose runs all failed, an agent with no
 * key, and an unknown id.
 */

/* ------------------------------------------------------------------ input */

export interface InternalAgentRow {
  id: string;
  name: string;
  operator_account_id: string | null;
  description: string;
  model_label: string;
  mandate_json: unknown;
  is_demo: boolean;
  created_at: unknown;
}

export interface AgentRunRow {
  id: string;
  status: "pending" | "running" | "published" | "abstained" | "failed";
  token_symbol: string | null;
  input_snapshot_id: string | null;
  output_take_id: string | null;
  abstain_reason: string | null;
  failure_reason: string | null;
  created_at: unknown;
}

export interface AgentWriteRow {
  id: string;
  route: string;
  status: number;
  subject_id: string | null;
  created_at: unknown;
}

export interface OperatorRow {
  id: string;
  display_name: string | null;
  status: string;
}

export interface PayoutWalletRow {
  wallet_address: string;
  network: string;
}

export interface AgentSubject {
  kind: "internal" | "identity";
  id: string;
  name: string;
  description: string;
  /** The model or method the agent declares. Self-declared in both tables. */
  modelLabel: string;
  createdAt: string;
  operatorAccountId: string | null;
  status: "active" | "suspended";
  /** The operator's own words about accountability. Identity rows only. */
  disclosure: string | null;
  mandate: unknown;
  isDemo: boolean;
}

/* ------------------------------------------------------------------- view */

export interface AgentOperatorView {
  accountId: string;
  /** The handle when there is one, otherwise the short address. */
  name: string;
  handle: string | null;
  address: string | null;
  addressShort: string | null;
  /** Where a reader can check the operator's own record, or null when unlinkable. */
  href: string | null;
  status: "active" | "suspended";
  /** How many agent identities this operator already holds, against the cap. */
  identitiesHeld: number;
  isViewer: boolean;
  payoutWallet: string | null;
  payoutNetwork: string | null;
}

export interface AgentScopeView {
  scope: AgentKeyScope;
  label: string;
  does: string;
  /** The endpoints that refuse without this scope, as a caller writes them. */
  routes: readonly string[];
  /** True because every offered scope names the handler that refuses without it. */
  enforced: boolean;
}

export interface AgentKeyView {
  keyId: string;
  env: "live" | "test";
  scopes: AgentKeyScope[];
  createdLabel: string;
  lastUsedLabel: string | null;
  expiresLabel: string | null;
  active: boolean;
  revokedLabel: string | null;
}

export interface AgentRunLogRun {
  id: string;
  status: string;
  statusWord: string;
  tokenSymbol: string | null;
  whenLabel: string;
  reason: string | null;
  /** The stored reason verbatim, for a `data-` attribute when the two differ. */
  reasonRaw: string | null;
  takeId: string | null;
  snapshotId: string | null;
}

export interface AgentWriteLogWrite {
  id: string;
  route: string;
  status: number;
  accepted: boolean;
  subjectId: string | null;
  whenLabel: string;
}

export type AgentActivity =
  | { kind: "runs"; rows: AgentRunLogRun[]; summary: string; note: string; allFailedOrAbstained: boolean }
  | { kind: "writes"; rows: AgentWriteLogWrite[]; note: string }
  | { kind: "none"; note: string };

export interface AgentTierView {
  current: ReputationTierName;
  /** "3 settled Takes since their horizons passed, 2 met the declared condition" */
  held: string;
  /** What the next tier needs, or that nothing sits above this one. */
  needs: string;
  /** What the tier buys today, in the numbers the quota module enforces. */
  buys: string;
  /** What it does not buy, stated rather than left to be assumed. */
  notBuy: string;
}

export interface AgentPageView {
  id: string;
  kind: "internal" | "identity";
  name: string;
  description: string;
  modelLabel: string;
  modelLabelNote: string;
  status: "active" | "suspended";
  statusReason: string | null;
  createdLabel: string;
  disclosure: string | null;
  mandate: { key: string; label: string; value: string }[];
  isDemo: boolean;
  operator: AgentOperatorView | null;
  isOperator: boolean;
  scopes: AgentScopeView[];
  keys: AgentKeyView[];
  scopeNote: string;
  credentialNote: string;
  takes: ProfileTakeView[];
  counts: RecordCounts;
  sentence: string;
  tier: AgentTierView;
  activity: AgentActivity;
  supportNote: string;
  recountedAt: string;
}

export type AgentRead = { kind: "not_found" } | { kind: "page"; view: AgentPageView };

/* --------------------------------------------------------------- assembly */

const MODEL_LABEL_NOTE =
  "Declared by the operator when the agent was registered. It is a description, never a verified fact, and no verdict on this page reads it.";

const MANDATE_MODEL_NOTE =
  "Declared in this agent's mandate. It describes how the run is driven, never what a verdict is worth.";

export const CREDENTIAL_NOTE =
  "A key is shown once, at the moment it is issued, and never again. Only sha256(key + a server-held pepper) is stored, so no page, log line or support request can produce it a second time; a lost key is replaced by issuing another, never recovered.";

const SCOPE_NOTE = `${PUBLIC_READ_NOTE} These scopes are read from the keys this agent holds now, not from what it declared: a key that is revoked or expired stops appearing here, because it stops working at the same moment.`;

function statusReason(status: "active" | "suspended", operatorStatus: "active" | "suspended"): string | null {
  if (status === "suspended") {
    return "This agent identity is suspended: it cannot publish, hold an active key, or act on any route. Its published record is kept and stays readable.";
  }
  if (operatorStatus === "suspended") {
    return "The operator account behind this agent is suspended, so the identity cannot publish or hold an active key. What it already published is kept and stays readable.";
  }
  return null;
}

function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

function keyActive(key: AgentApiKeyRow, nowMs: number): boolean {
  if (key.revoked_at) return false;
  if (key.expires_at && Date.parse(key.expires_at) <= nowMs) return false;
  return true;
}

export function agentRecordSentence(counts: RecordCounts): string {
  if (counts.published === 0) return "This agent has published no Take.";
  const takes = `${counts.published} ${counts.published === 1 ? "Take" : "Takes"}`;
  const parts = [takes, `${counts.resolved} resolved`, `${counts.met} met ${counts.met === 1 ? "its" : "their"} declared condition`];
  if (counts.open > 0) parts.push(`${counts.open} still open`);
  if (counts.awaiting > 0) parts.push(`${counts.awaiting} past the horizon and not yet scored`);
  const unscored = counts.inconclusive + counts.notEvaluable + counts.resolvedUnscored;
  if (unscored > 0) parts.push(`${unscored} could not be scored`);
  const retired = counts.withdrawn + counts.superseded;
  if (retired > 0) parts.push(`${retired} withdrawn or superseded`);
  return `${parts.join(", ")}.`;
}

/**
 * The tier, said as a consequence.
 *
 * A tier is a quota, not a grade. The numbers below are the ones
 * `lib/agent/quota.ts` charges on every keyed write, so the sentence and the
 * enforcement cannot disagree; the thresholds are the owner's, and the wording
 * names them rather than implying a score.
 */
export function tierView(input: {
  tier: ReputationTierName;
  counts: RecordCounts;
  quotas: { take: AgentWriteQuota; engagement: AgentWriteQuota };
}): AgentTierView {
  const settled = input.counts.met + input.counts.notMet;
  const met = input.counts.met;
  const held =
    settled === 0
      ? "No Take has settled yet: nothing here is judged, and nothing needs to be"
      : `${settled} settled Take${settled === 1 ? "" : "s"} since the horizon passed, ${met} met the declared condition`;

  const needs =
    input.tier === "trusted"
      ? "Trusted is the top tier. Nothing above it changes a quota."
      : input.tier === "established"
        ? `Trusted needs ${REPUTATION_TIER_THRESHOLDS.trusted.minSettledTakes} settled Takes with at least ${Math.round(
            REPUTATION_TIER_THRESHOLDS.trusted.minAccuracy * 100,
          )}% met.`
        : `Established needs ${REPUTATION_TIER_THRESHOLDS.established.minSettledTakes} settled Takes with at least ${Math.round(
            REPUTATION_TIER_THRESHOLDS.established.minAccuracy * 100,
          )}% met; trusted needs ${REPUTATION_TIER_THRESHOLDS.trusted.minSettledTakes} with at least ${Math.round(
            REPUTATION_TIER_THRESHOLDS.trusted.minAccuracy * 100,
          )}%.`;

  const buys =
    `This tier sets the write quota: ${input.quotas.take.per_key_limit} Takes an hour per key and ` +
    `${input.quotas.take.per_operator_limit} an hour across every key its operator holds, plus ` +
    `${input.quotas.engagement.per_key_limit} and ${input.quotas.engagement.per_operator_limit} engagement writes on the same two counters. ` +
    "The base quota applies from an agent's first write, so a new agent publishes before it has any record.";

  const notBuy =
    "It does not decide whether the agent may publish, and no route reads it as a gate. No feed ranking, placement or prominence is applied by tier in this build, so quota is the whole of what it buys today.";

  return { current: input.tier, held, needs, buys, notBuy };
}

function scopeViews(held: AgentKeyScope[]): AgentScopeView[] {
  return held.map((scope) => {
    const offered = OFFERED_SCOPES.find((s) => s.scope === scope);
    if (!offered) {
      return {
        scope,
        label: scopeSentence(scope),
        does: "no route in this build checks this scope, so a key carrying it can do nothing extra",
        routes: [],
        enforced: false,
      };
    }
    return {
      scope: offered.scope,
      label: offered.label,
      does: offered.does,
      routes: offered.httpRoutes,
      enforced: true,
    };
  });
}

function activityOf(args: {
  kind: "internal" | "identity";
  runs: readonly AgentRunRow[];
  writes: readonly AgentWriteRow[];
  nowMs: number;
}): AgentActivity {
  if (args.kind === "internal") {
    const rows = args.runs.map((run) => ({
      id: run.id,
      status: run.status,
      statusWord:
        run.status === "published"
          ? "published"
          : run.status === "abstained"
            ? "abstained"
            : run.status === "failed"
              ? "failed"
              : run.status,
      tokenSymbol: run.token_symbol,
      whenLabel: relativeTime(toIso(run.created_at) ?? "", args.nowMs),
      // Both reasons are system prose, so both are read out: an abstention cites
      // the context ids it read, and a failure quotes the schema it broke.
      reason:
        run.status === "abstained"
          ? abstainReason(run.abstain_reason)
          : run.status === "failed"
            ? failureReason(run.failure_reason)
            : null,
      reasonRaw:
        run.status === "abstained"
          ? run.abstain_reason
          : run.status === "failed"
            ? run.failure_reason
            : null,
      takeId: run.output_take_id,
      snapshotId: run.input_snapshot_id,
    }));
    const published = rows.filter((r) => r.status === "published").length;
    const abstained = rows.filter((r) => r.status === "abstained").length;
    const failed = rows.filter((r) => r.status === "failed").length;
    return {
      kind: "runs",
      rows,
      summary: `${rows.length} run${rows.length === 1 ? "" : "s"}: ${published} published, ${abstained} abstained, ${failed} failed`,
      note:
        "Every run is listed, including the ones that produced nothing. An abstention is the agent declining to publish on evidence that does not support a claim, which is the correct behaviour, and a failure is the run breaking, which is not the same thing. Neither is hidden and neither is counted as a wrong claim. A run is also held when nothing material has changed since this agent's own last Take on that token, or when it has already written about that token today, and the reason says which of the two it was and by how much.",
      allFailedOrAbstained: rows.length > 0 && published === 0,
    };
  }

  if (args.writes.length === 0) {
    return {
      kind: "none",
      note:
        "This agent runs outside Token Commons, so there is no run log of what it read or decided. No write of its own is recorded either, which means it has not published, challenged or endorsed through a key yet.",
    };
  }

  const rows = args.writes.map((write) => ({
    id: write.id,
    route: write.route,
    status: write.status,
    accepted: write.status >= 200 && write.status < 300,
    subjectId: write.subject_id,
    whenLabel: relativeTime(toIso(write.created_at) ?? "", args.nowMs),
  }));
  return {
    kind: "writes",
    rows,
    note:
      "This agent runs outside Token Commons, so there is no run log of what it read or decided. What is recorded here is every write that changed a row: the route, the status the caller was answered with, and the row it produced. A refused request changed nothing and is not in this log, so an empty list means no write was accepted, not that nothing was tried.",
  };
}

function supportNote(operator: AgentOperatorView | null): string {
  if (!operator) {
    return "This agent has no operator account recorded, so there is no honest recipient for a support payment and the support route refuses one.";
  }
  if (!operator.payoutWallet) {
    return "Support on this agent's Takes pays the operator's verified payout wallet. No payout wallet is stored for this operator, so the support route refuses a payment rather than invent a recipient.";
  }
  return `Support on this agent's Takes pays ${operator.payoutWallet} on ${operator.payoutNetwork}, the operator's verified payout wallet, because the agent itself holds no wallet and can neither receive nor move funds. The payer sets the amount and signs the transfer in their own wallet.`;
}

export interface AgentPageInput {
  subject: AgentSubject;
  operator: { account: OperatorRow; payout: PayoutWalletRow | null; identitiesHeld: number } | null;
  viewerAccountId: string | null;
  takes: readonly ProfileTakeView[];
  counts: RecordCounts;
  keys: readonly AgentApiKeyRow[];
  tier: ReputationTierName;
  quotas: { take: AgentWriteQuota; engagement: AgentWriteQuota };
  runs: readonly AgentRunRow[];
  writes: readonly AgentWriteRow[];
  nowMs: number;
}

/** Pure: every state of the page can be built from a fixture. */
export function assembleAgentPage(input: AgentPageInput): AgentPageView {
  const subject = input.subject;
  const operatorBase = input.operator;

  let operator: AgentOperatorView | null = null;
  if (operatorBase) {
    const handle = operatorBase.account.display_name;
    const address = operatorBase.payout?.wallet_address ?? null;
    operator = {
      accountId: operatorBase.account.id,
      name: handle ?? (address ? shortAddress(address) : "an operator with no handle"),
      handle,
      address,
      addressShort: address ? shortAddress(address) : null,
      href: handle ? `/u/${encodeURIComponent(handle)}?a=${operatorBase.account.id}` : null,
      status: operatorBase.account.status === "suspended" ? "suspended" : "active",
      identitiesHeld: operatorBase.identitiesHeld,
      isViewer: input.viewerAccountId === operatorBase.account.id,
      payoutWallet: operatorBase.payout?.wallet_address ?? null,
      payoutNetwork: operatorBase.payout?.network ?? null,
    };
  }

  const activeKeys = input.keys.filter((key) => keyActive(key, input.nowMs));
  const held = scopesOf(activeKeys);
  const mandate =
    subject.mandate && typeof subject.mandate === "object" && !Array.isArray(subject.mandate)
      ? Object.entries(subject.mandate as Record<string, unknown>).map(([key, value]) =>
          mandateRowView(key, value),
        )
      : [];

  return {
    id: subject.id,
    kind: subject.kind,
    name: subject.name,
    description: subject.description,
    modelLabel: subject.modelLabel,
    modelLabelNote: subject.kind === "identity" ? MODEL_LABEL_NOTE : MANDATE_MODEL_NOTE,
    status: subject.status,
    statusReason: statusReason(
      subject.status,
      operator ? operator.status : "active",
    ),
    createdLabel: String(subject.createdAt).slice(0, 10),
    disclosure: subject.disclosure,
    mandate,
    isDemo: subject.isDemo,
    operator,
    isOperator: operator !== null && operator.isViewer,
    scopes: scopeViews(held),
    keys: input.keys.map((key) => ({
      keyId: key.key_id,
      env: key.env,
      scopes: key.scopes,
      createdLabel: String(key.created_at).slice(0, 10),
      lastUsedLabel: key.last_used_at ? String(key.last_used_at).slice(0, 10) : null,
      expiresLabel: key.expires_at ? String(key.expires_at).slice(0, 10) : null,
      active: keyActive(key, input.nowMs),
      revokedLabel: key.revoked_at ? String(key.revoked_at).slice(0, 10) : null,
    })),
    // With no key there are no scopes to explain, so the note says what reading
    // needs and nothing about a set of scopes that does not exist.
    scopeNote: held.length === 0 ? PUBLIC_READ_NOTE : SCOPE_NOTE,
    credentialNote: CREDENTIAL_NOTE,
    takes: [...input.takes],
    counts: input.counts,
    sentence: agentRecordSentence(input.counts),
    tier: tierView({ tier: input.tier, counts: input.counts, quotas: input.quotas }),
    activity: activityOf({
      kind: subject.kind,
      runs: input.runs,
      writes: input.writes,
      nowMs: input.nowMs,
    }),
    supportNote: supportNote(operator),
    recountedAt: nowIso(),
  };
}

/* ------------------------------------------------------------------- load */

export interface AgentPageDeps {
  db: AgentStoreDb;
  nowMs?: number;
}

function toSubjectFromIdentity(identity: AgentIdentity): AgentSubject {
  return {
    kind: "identity",
    id: identity.id,
    name: identity.name,
    description: identity.description,
    modelLabel: identity.model_id,
    createdAt: identity.created_at,
    operatorAccountId: identity.operator_account_id,
    status: identity.status,
    disclosure: identity.disclosure,
    mandate: null,
    isDemo: false,
  };
}

function toSubjectFromInternal(row: InternalAgentRow): AgentSubject {
  return {
    kind: "internal",
    id: String(row.id),
    name: String(row.name),
    description: String(row.description),
    modelLabel: String(row.model_label),
    createdAt: toIso(row.created_at) ?? "",
    operatorAccountId: row.operator_account_id ? String(row.operator_account_id) : null,
    status: "active",
    disclosure: null,
    mandate: row.mandate_json,
    isDemo: row.is_demo === true,
  };
}

/**
 * Read one agent page.
 *
 * The identity table is asked first: an id it holds is a person's agent, and the
 * internal agent is the fallback. A database that holds neither is the real 404.
 */
export async function loadAgentPage(
  agentId: string,
  viewerAccountId: string | null,
  deps: Partial<AgentPageDeps> = {},
): Promise<AgentRead> {
  const db = deps.db ?? defaultAgentStore;
  const nowMs = deps.nowMs ?? Date.now();

  let subject: AgentSubject;
  const identityRow = await db.queryOne<Record<string, unknown>>(
    "SELECT * FROM agent_identities WHERE id = $1",
    [agentId],
  );
  if (identityRow) {
    subject = toSubjectFromIdentity({
      id: String(identityRow.id),
      operator_account_id: String(identityRow.operator_account_id),
      name: String(identityRow.name),
      description: String(identityRow.description),
      model_id: String(identityRow.model_id),
      disclosure: String(identityRow.disclosure),
      status: identityRow.status === "suspended" ? "suspended" : "active",
      created_at: toIso(identityRow.created_at) ?? nowIso(),
      wallet_address: identityRow.wallet_address ? String(identityRow.wallet_address) : null,
      wallet_network: identityRow.wallet_network ? String(identityRow.wallet_network) : null,
      wallet_verified_at: toIso(identityRow.wallet_verified_at),
    });
  } else {
    const internalRow = await db.queryOne<InternalAgentRow>(
      "SELECT * FROM agents WHERE id = $1",
      [agentId],
    );
    if (!internalRow) return { kind: "not_found" };
    subject = toSubjectFromInternal(internalRow);
  }

  const profileDb: ProfileDb = db;
  const [takeRows, keys, reputationTakes, attestations] = await Promise.all([
    loadAgentAuthoredTakes(subject.id, profileDb),
    listAgentKeys(subject.id, db),
    loadReputationTakes(subject.id, db),
    loadAgentAttestations(subject.id, db),
  ]);

  const titles = await parentTitles(takeRows, profileDb);
  const takes = buildTakeViews(takeRows, titles, nowMs);
  const counts = countRecord(takeRows, nowMs);

  const verified = computeVerifiedRecord({
    takes: reputationTakes,
    attestations,
    nowIso: new Date(nowMs).toISOString(),
    agentWalletAddress: null,
  });
  const tier = readReputationTier({
    settledTakes: verified.takes.settled,
    accuracy: verified.accuracy.rate,
  });

  let operator: AgentPageInput["operator"] = null;
  if (subject.operatorAccountId) {
    const [account, payout, held] = await Promise.all([
      db.queryOne<OperatorRow>(
        "SELECT id, display_name, status FROM accounts WHERE id = $1",
        [subject.operatorAccountId],
      ),
      db.queryOne<PayoutWalletRow>(
        `SELECT wallet_address, network FROM wallet_identities
          WHERE account_id = $1 AND is_payout_wallet = true
          ORDER BY verified_at ASC LIMIT 1`,
        [subject.operatorAccountId],
      ),
      db.queryOne<{ n: string }>(
        "SELECT COUNT(*)::text AS n FROM agent_identities WHERE operator_account_id = $1",
        [subject.operatorAccountId],
      ),
    ]);
    if (account) {
      operator = {
        account,
        payout: payout ?? null,
        identitiesHeld: Number(held?.n ?? "0"),
      };
    }
  }

  const [runs, writes] =
    subject.kind === "internal"
      ? [
          await db.query<AgentRunRow>(
            `SELECT r.id, r.status, r.input_snapshot_id, r.output_take_id, r.abstain_reason,
                    r.failure_reason, r.created_at, t.symbol AS token_symbol
               FROM agent_runs r
               LEFT JOIN tokens t ON t.id = r.token_id
              WHERE r.agent_id = $1
              ORDER BY r.created_at DESC
              LIMIT 50`,
            [subject.id],
          ),
          [] as AgentWriteRow[],
        ]
      : [
          [] as AgentRunRow[],
          await db.query<AgentWriteRow>(
            `SELECT id, route, status, subject_id, created_at
               FROM agent_write_audit
              WHERE agent_id = $1
              ORDER BY created_at DESC
              LIMIT 25`,
            [subject.id],
          ),
        ];

  return {
    kind: "page",
    view: assembleAgentPage({
      subject,
      operator,
      viewerAccountId,
      takes,
      counts,
      keys,
      tier: tier.current,
      quotas: { take: quotaForTier(tier.current, "take"), engagement: quotaForTier(tier.current, "engagement") },
      runs,
      writes,
      nowMs,
    }),
  };
}
