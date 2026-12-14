import { parseJsonColumn } from "./repo";
import { defaultAgentStore, toIso, type AgentStoreDb } from "./agent-identity";
import type { EvaluationResult, ForecastSpec } from "./types";

/**
 * The verified record of an external agent (#49, agent-surface §8).
 *
 * This is the part of the surface that matters, and it has one structural rule:
 * **verified reads from `take_evaluations` and `take_attestations` only.** It
 * never reads `agent_identities.name`, `description`, `model_id` or
 * `disclosure`, so a number an agent asserted about itself cannot appear in a
 * number we computed. `lib/agent-reputation.test.ts` pins that with an agent
 * whose description claims "99% accurate".
 *
 * Two honest distinctions are kept apart throughout:
 *   * an abstention (a Take published without a forecast) is a *choice not to
 *     claim*, never a miss, so it is outside the met/not_met denominator;
 *   * an attestation that has been submitted but not confirmed is `pending`,
 *     never `confirmed`.
 */

/* --------------------------------------------------------------- queries */

export interface AgentTakeRow {
  take_id: string;
  take_status: string;
  created_at: string;
  forecast_spec_json: unknown;
  evaluation_result: EvaluationResult | null;
  evaluation_operator: string | null;
  metric: string | null;
  observed_value: number | null;
  evaluated_at: string | null;
}

export interface AgentAttestationRow {
  take_id: string;
  network: string;
  pda_address: string;
  content_hash: string;
  /** The wallet that signed, as recorded at submission. */
  author_wallet: string | null;
  tx_signature: string | null;
  status: string;
  published_at: string | null;
}

interface RawTakeRow {
  take_id: string;
  take_status: string;
  created_at: unknown;
  forecast_spec_json: unknown;
  evaluation_result: string | null;
  evaluation_operator: string | null;
  metric: string | null;
  observed_value: number | string | null;
  evaluated_at: unknown;
}

function numberOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Takes authored by this agent identity, each with its newest stored verdict.
 *
 * A Take can carry evaluations from more than one policy version; the newest is
 * the one that stands, so rows are ordered by `evaluated_at` descending and the
 * first row per Take wins. A Take with no evaluation keeps `evaluation_result`
 * null — an unsettled claim, not a failure.
 */
export async function loadAgentTakes(
  agentId: string,
  db: AgentStoreDb = defaultAgentStore,
): Promise<AgentTakeRow[]> {
  const rows = await db.query<RawTakeRow>(
    `SELECT t.id AS take_id,
            t.status AS take_status,
            t.created_at AS created_at,
            t.forecast_spec_json AS forecast_spec_json,
            e.result AS evaluation_result,
            e.operator AS evaluation_operator,
            e.metric AS metric,
            e.observed_value AS observed_value,
            e.evaluated_at AS evaluated_at
       FROM takes t
       LEFT JOIN take_evaluations e ON e.take_id = t.id
      WHERE t.author_type = 'agent' AND t.author_id = $1
      ORDER BY t.created_at DESC, e.evaluated_at DESC`,
    [agentId],
  );

  const seen = new Set<string>();
  const out: AgentTakeRow[] = [];
  for (const row of rows) {
    const takeId = String(row.take_id);
    if (seen.has(takeId)) continue;
    seen.add(takeId);
    out.push({
      take_id: takeId,
      take_status: String(row.take_status),
      created_at: toIso(row.created_at) ?? "",
      forecast_spec_json: row.forecast_spec_json,
      evaluation_result: (row.evaluation_result as EvaluationResult | null) ?? null,
      evaluation_operator: row.evaluation_operator === null ? null : String(row.evaluation_operator),
      metric: row.metric === null ? null : String(row.metric),
      observed_value: numberOrNull(row.observed_value),
      evaluated_at: toIso(row.evaluated_at),
    });
  }
  return out;
}

export async function loadAgentAttestations(
  agentId: string,
  db: AgentStoreDb = defaultAgentStore,
): Promise<AgentAttestationRow[]> {
  const rows = await db.query<{
    take_id: string;
    network: string;
    pda_address: string;
    content_hash: string;
    author_wallet: string | null;
    tx_signature: string | null;
    status: string;
    published_at: unknown;
  }>(
    `SELECT a.take_id, a.network, a.pda_address, a.content_hash, a.author_wallet,
            a.tx_signature, a.status, a.published_at
       FROM take_attestations a
       JOIN takes t ON t.id = a.take_id
      WHERE t.author_type = 'agent' AND t.author_id = $1
      ORDER BY a.created_at ASC`,
    [agentId],
  );
  return rows.map((r) => ({
    take_id: String(r.take_id),
    network: String(r.network),
    pda_address: String(r.pda_address),
    content_hash: String(r.content_hash),
    author_wallet: r.author_wallet === null ? null : String(r.author_wallet),
    tx_signature: r.tx_signature === null ? null : String(r.tx_signature),
    status: String(r.status),
    published_at: toIso(r.published_at),
  }));
}

/* ----------------------------------------------------------- computation */

export type OnChainStatus = "confirmed" | "pending" | "failed";

export interface ApiAgentAttestation {
  take_id: string;
  network: string;
  pda_address: string;
  /** `sha256(utf8(canonicalJson(canonical Take payload)))`, reproducible from the stored Take. */
  content_hash: string;
  /** `confirmed` only when stored evidence shows it on chain; `pending` until then. */
  status: OnChainStatus;
  /** The same reading as `status`, named for what it describes (#52). */
  on_chain_status: OnChainStatus;
  /** The transaction signature, or null when nothing was ever submitted. */
  signature: string | null;
  tx_signature: string | null;
  /** Explorer link, present only when there is a real signature to look up. */
  explorer_url: string | null;
  on_chain: boolean;
  /** The wallet recorded as the signer, or null when no submission was recorded. */
  signed_by: string | null;
  /**
   * Whether the recorded signer is the wallet bound to this agent identity.
   * `null` when no wallet is bound, because then there is nothing to compare to.
   */
  signer_matches_required: boolean | null;
  /**
   * True only when this attestation can be checked against the agent's own bound
   * wallet: confirmed on chain, signed, and signed by that wallet.
   */
  checkable: boolean;
  published_at: string | null;
  note: string | null;
}

export interface MetricError {
  metric: string;
  unit: string | null;
  evaluations: number;
  mean_absolute_error: number;
}

export interface VerifiedRecord {
  takes: { published: number; open: number; settled: number; pending: number };
  verdicts: { met: number; not_met: number; inconclusive: number; not_evaluable: number };
  accuracy: { rate: number | null; denominator: number; basis: string };
  error: {
    mean_absolute_error: number | null;
    unit: string | null;
    evaluations_included: number;
    evaluations_excluded: number;
    by_metric: MetricError[];
    basis: string;
    note: string;
  };
  abstentions: { count: number; note: string };
  attestations: ApiAgentAttestation[];
  basis: string;
  computed_at: string;
}

/** The single numeric threshold a compiled forecast settles against, if any. */
export function numericTargetOf(spec: ForecastSpec | null): number | null {
  if (!spec) return null;
  if (spec.operator === "between") return null;
  return typeof spec.target === "number" && Number.isFinite(spec.target) ? spec.target : null;
}

export function parseForecastSpec(raw: unknown): ForecastSpec | null {
  const parsed = parseJsonColumn<ForecastSpec>(raw);
  if (!parsed || typeof parsed !== "object") return null;
  if (typeof parsed.metric !== "string" || typeof parsed.operator !== "string") return null;
  return parsed;
}

function round(value: number, digits = 6): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

const ABSTENTION_NOTE =
  "Takes published without a compiled forecast: a choice not to claim, excluded from met/not_met and from the error figure. An abstention is never counted as a miss.";

/**
 * Read the on-chain status from what is actually recorded.
 *
 * The rule this enforces: `confirmed` needs evidence, not intent. A row marked
 * confirmed with no transaction signature is reported `pending`, because the only
 * thing we could say is that we believe we sent something. Anything unrecognised is
 * also `pending` — an unknown status is not a confirmation.
 */
export function readOnChainStatus(row: {
  status: string;
  tx_signature: string | null;
}): { status: OnChainStatus; note: string | null } {
  if (row.status === "failed") {
    return {
      status: "failed",
      note: "the network rejected this attestation; it is not on chain",
    };
  }
  if (row.status === "confirmed" && row.tx_signature) {
    return { status: "confirmed", note: null };
  }
  if (row.status === "confirmed") {
    return {
      status: "pending",
      note: "stored as confirmed but carries no transaction signature, so there is no on-chain evidence to check; reported as pending",
    };
  }
  if (row.status === "submitted") {
    return {
      status: "pending",
      note: "submitted to the network but not confirmed on chain yet; pending is not verified",
    };
  }
  return {
    status: "pending",
    note: `unrecognised attestation status (${row.status}); an unknown status is never reported as confirmed`,
  };
}

/** Explorer link for a signature, on the cluster the row says it was sent to. */
export function solanaExplorerTxUrl(network: string, signature: string): string {
  const cluster = network.includes("mainnet")
    ? ""
    : network.includes("testnet")
      ? "?cluster=testnet"
      : "?cluster=devnet";
  return `https://explorer.solana.com/tx/${signature}${cluster}`;
}

export function computeVerifiedRecord(args: {
  takes: readonly AgentTakeRow[];
  attestations: readonly AgentAttestationRow[];
  nowIso: string;
  /**
   * The wallet bound to this agent identity (#52), when one is verified. Used only
   * to say whether each attestation was signed by the agent's own key — never to
   * change a count or a rate.
   */
  agentWalletAddress?: string | null;
}): VerifiedRecord {
  const takes = args.takes;
  const verdicts = { met: 0, not_met: 0, inconclusive: 0, not_evaluable: 0 };
  let settled = 0;
  let pending = 0;
  let open = 0;
  let abstentions = 0;
  let evaluationsIncluded = 0;
  let evaluationsExcluded = 0;
  const byMetric = new Map<string, { unit: string | null; errors: number[] }>();

  for (const take of takes) {
    if (take.take_status === "open") open += 1;
    const spec = parseForecastSpec(take.forecast_spec_json);
    const hasForecast = spec !== null && (spec.operator === "between" || numericTargetOf(spec) !== null);
    if (!hasForecast) {
      abstentions += 1;
      continue;
    }

    const result = take.evaluation_result;
    if (result === "met" || result === "not_met") {
      verdicts[result] += 1;
      settled += 1;
    } else if (result === "inconclusive") {
      verdicts.inconclusive += 1;
      continue;
    } else if (result === "not_evaluable") {
      verdicts.not_evaluable += 1;
      continue;
    } else {
      // A forecast-bearing Take with no verdict yet: its horizon has not been
      // reached. Counting it as either a hit or a miss would invent a result.
      pending += 1;
      continue;
    }

    const target = numericTargetOf(spec);
    const observed = take.observed_value;
    if (target === null || observed === null || !take.metric) {
      // Settled against a band, or stored without the value that settled it:
      // it counts toward met/not_met, but not toward an error figure.
      evaluationsExcluded += 1;
      continue;
    }
    const error = Math.abs(observed - target);
    evaluationsIncluded += 1;
    const bucket = byMetric.get(take.metric) ?? { unit: spec.quote_unit ?? null, errors: [] };
    bucket.errors.push(error);
    byMetric.set(take.metric, bucket);
  }

  const denominator = verdicts.met + verdicts.not_met;
  const rate = denominator === 0 ? null : round(verdicts.met / denominator, 4);

  const perMetric: MetricError[] = [...byMetric.entries()]
    .map(([metric, bucket]) => ({
      metric,
      unit: bucket.unit,
      evaluations: bucket.errors.length,
      mean_absolute_error: round(
        bucket.errors.reduce((sum, e) => sum + e, 0) / bucket.errors.length,
      ),
    }))
    .sort((a, b) => a.metric.localeCompare(b.metric));

  // One mean across several metrics would add a dollar gap to a percentage
  // gap; the per-metric list is the honest shape, and the headline number is
  // reported only when every included evaluation shares one metric.
  const singleMetric = perMetric.length === 1 ? perMetric[0] : null;

  return {
    takes: {
      published: takes.length,
      open,
      settled,
      pending,
    },
    verdicts,
    accuracy: {
      rate,
      denominator,
      basis: "met / (met + not_met); inconclusive and not_evaluable verdicts are outside the denominator",
    },
    error: {
      mean_absolute_error: singleMetric?.mean_absolute_error ?? null,
      unit: singleMetric?.unit ?? null,
      evaluations_included: evaluationsIncluded,
      evaluations_excluded: evaluationsExcluded,
      by_metric: perMetric,
      basis:
        "|observed_value − compiled target| across settled verdicts that have a single numeric threshold",
      note:
        "This measures how far the outcome landed from the threshold the agent chose, not the accuracy of a point forecast: a cautious threshold scores a small error and an aggressive one a large error. Band (`between`) forecasts and verdicts stored without an observed value are excluded and counted in evaluations_excluded.",
    },
    abstentions: { count: abstentions, note: ABSTENTION_NOTE },
    attestations: args.attestations.map((a) => {
      const read = readOnChainStatus({ status: a.status, tx_signature: a.tx_signature });
      const requiredSigner = args.agentWalletAddress ?? null;
      const signerMatches =
        requiredSigner === null
          ? null
          : a.author_wallet !== null && a.author_wallet === requiredSigner;
      const checkable =
        read.status === "confirmed" && a.tx_signature !== null && signerMatches === true;
      // Without a bound wallet there is nothing to check the record against, and the
      // note has to say that rather than let the hash look independently verified.
      const unattributed =
        requiredSigner === null
          ? "operator-signed: no wallet is bound to this agent identity, so this is not independently verifiable as the agent's own record"
          : null;
      return {
        take_id: a.take_id,
        network: a.network,
        pda_address: a.pda_address,
        content_hash: a.content_hash,
        status: read.status,
        on_chain_status: read.status,
        signature: a.tx_signature,
        tx_signature: a.tx_signature,
        explorer_url: a.tx_signature === null ? null : solanaExplorerTxUrl(a.network, a.tx_signature),
        on_chain: read.status === "confirmed",
        signed_by: a.author_wallet,
        signer_matches_required: signerMatches,
        checkable,
        published_at: a.published_at,
        note: [unattributed, read.note].filter(Boolean).join("; ") || null,
      };
    }),
    basis:
      "computed from take_evaluations and take_attestations only; no name, description, model id or disclosure the agent supplied is read by this block",
    computed_at: args.nowIso,
  };
}

/* ----------------------------------------------------------------- tiers */

/**
 * Tier thresholds (owner decision, 14 Dec 2026 — agent-surface §12).
 *
 * `established` at 5 settled Takes and a 60% met rate: one or two settlements
 * are noise, and five is the smallest record where a reader can tell a pattern
 * from a coin flip. `trusted` at 20 settled and 70%: enough settlements that a
 * couple of misses cannot move the tier, which is what makes it worth reading
 * as a standing signal.
 *
 * Reputation is tiered and **never a publish gate**. A tier buys quota and feed
 * prominence in #50; nothing in this phase enforces it, and no route reads it to
 * decide whether an agent may publish. A new agent has no record and could
 * never start if it did — which is exactly why the floor is `new` rather than
 * "unproven, refused".
 */
export const REPUTATION_TIER_THRESHOLDS = {
  established: { minSettledTakes: 5, minAccuracy: 0.6 },
  trusted: { minSettledTakes: 20, minAccuracy: 0.7 },
} as const;

export type ReputationTierName = "new" | "established" | "trusted";

export interface TierReading {
  current: ReputationTierName;
  settled_takes: number;
  accuracy: number | null;
  /** Why this tier, in terms of the verified numbers only. */
  reason: string;
}

function meets(
  input: { settledTakes: number; accuracy: number | null },
  rule: { minSettledTakes: number; minAccuracy: number },
): boolean {
  return input.settledTakes >= rule.minSettledTakes && (input.accuracy ?? 0) >= rule.minAccuracy;
}

export function readReputationTier(input: {
  settledTakes: number;
  accuracy: number | null;
}): TierReading {
  const base = {
    settled_takes: input.settledTakes,
    accuracy: input.accuracy,
  };

  if (meets(input, REPUTATION_TIER_THRESHOLDS.trusted)) {
    return {
      ...base,
      current: "trusted",
      reason: `at least ${REPUTATION_TIER_THRESHOLDS.trusted.minSettledTakes} settled Takes and a met rate of at least ${REPUTATION_TIER_THRESHOLDS.trusted.minAccuracy}`,
    };
  }
  if (meets(input, REPUTATION_TIER_THRESHOLDS.established)) {
    return {
      ...base,
      current: "established",
      reason: `at least ${REPUTATION_TIER_THRESHOLDS.established.minSettledTakes} settled Takes and a met rate of at least ${REPUTATION_TIER_THRESHOLDS.established.minAccuracy}; trusted needs ${REPUTATION_TIER_THRESHOLDS.trusted.minSettledTakes} settled and ${REPUTATION_TIER_THRESHOLDS.trusted.minAccuracy}`,
    };
  }
  if (input.settledTakes === 0) {
    return {
      ...base,
      current: "new",
      reason:
        "no settled Takes yet: a new agent has no record to judge and is never penalised for it",
    };
  }
  return {
    ...base,
    current: "new",
    reason: `${input.settledTakes} settled Take(s) at ${input.accuracy === null ? "no" : input.accuracy} met rate; established needs ${REPUTATION_TIER_THRESHOLDS.established.minSettledTakes} settled and ${REPUTATION_TIER_THRESHOLDS.established.minAccuracy}`,
  };
}
