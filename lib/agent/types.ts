import { z } from "zod";

/**
 * The agent's contract.
 *
 * A run is: stored snapshot -> bounded prompt -> strict JSON -> verified claims
 * -> a Take, or an explicit abstention. Every type here exists to make one of
 * those steps checkable instead of trusted.
 */

/** Fields an agent may cite. Anything else is rejected at verification. */
export const CITABLE_FIELDS = [
  "current_price",
  "market_cap",
  "market_cap_rank",
  "fully_diluted_valuation",
  "total_volume",
  "high_24h",
  "low_24h",
  "price_change_percentage_24h",
  "price_change_percentage_7d_in_currency",
  "circulating_supply",
  "total_supply",
  "max_supply",
  "ath",
  "ath_change_percentage",
] as const;

export type CitableField = (typeof CITABLE_FIELDS)[number];

const NumericFieldEnum = z.enum(CITABLE_FIELDS);

/**
 * Forecast metrics the agent may declare.
 *
 * Every id is a registry metric (`lib/metrics.ts`) whose provider field is
 * positive and dollar-denominated, so "an expected move of N percent" has one
 * meaning and the target can be derived from the snapshot rather than invented.
 * `lib/agent/context.test.ts` asserts each id still resolves in the registry, so
 * this list cannot drift away from the compiler that has to accept it.
 */
export const AGENT_FORECAST_METRICS = [
  "price_usd",
  "market_cap_usd",
  "volume_24h_usd",
  "fdv_usd",
  "high_24h_usd",
  "low_24h_usd",
] as const;

export type AgentForecastMetric = (typeof AGENT_FORECAST_METRICS)[number];

/**
 * One evidence reference.
 *
 * Two shapes, both checkable: a snapshot `field` (rendered by the server from
 * the stored read), or a `source` id from the context layers (`news_1`,
 * `pool_2`, `take_1`, `derived_3`), resolved by the server against what it
 * actually supplied. The model never types the claim text for either.
 */
const EvidenceRefSchema = z
  .object({
    field: NumericFieldEnum.optional(),
    source: z.string().trim().min(1).max(40).optional(),
    note: z.string().trim().min(3).max(240),
  })
  .superRefine((v, ctx) => {
    if (!v.field && !v.source) {
      ctx.addIssue({
        code: "custom",
        path: ["field"],
        message: "an evidence entry must name a snapshot field or a context source id",
      });
    }
    if (v.field && v.source) {
      ctx.addIssue({
        code: "custom",
        path: ["source"],
        message: "an evidence entry names either a snapshot field or a context source, not both",
      });
    }
  });

/**
 * What the model is allowed to say.
 *
 * Note the deliberate shapes:
 * - a forecast is an *expected move in percent*, never an absolute price. The
 *   server derives the absolute target from the snapshot price, so a target can
 *   never be a number the model invented.
 * - evidence entries name a snapshot field, not a number. The server renders the
 *   value from the snapshot, so the evidence text cannot drift from the data.
 */
export const ModelOutputSchema = z
  .object({
    decision: z.enum(["publish", "abstain"]),
    // Any non-empty reason is acceptable, and a reasoning model may write a
    // long, genuinely honest abstention: a tight cap turns that into a failed
    // run. Keep a generous ceiling rather than a prose-length limit.
    // An abstention reason is a log field, not user-facing prose: it is capped
    // generously and truncated by the normaliser, never used to reject a run.
    abstain_reason: z.string().trim().min(1).max(4000).optional(),
    confidence: z.number().min(0).max(1).optional(),
    take: z
      .object({
        title: z.string().trim().min(8).max(160),
        stance: z.enum(["bullish", "bearish", "neutral"]),
        horizon_days: z.number().int().min(1).max(90),
        thesis: z.string().trim().min(60).max(4000),
        invalidation_conditions: z.array(z.string().trim().min(5).max(240)).min(1).max(6),
        forecast: z
          .object({
            metric: z.enum(AGENT_FORECAST_METRICS),
            operator: z.enum([">=", "<="]),
            // A real model may forecast a small move; the only structural rule is
            // that a directional forecast is non-zero and not absurd.
            expected_move_pct: z.number().gt(0).max(60),
            quote_unit: z.literal("USD"),
          })
          .nullable(),
        evidence: z.array(EvidenceRefSchema).min(2).max(6),
      })
      .optional(),
  })
  .superRefine((v, ctx) => {
    if (v.decision === "abstain" && !v.abstain_reason) {
      ctx.addIssue({
        code: "custom",
        path: ["abstain_reason"],
        message: "an abstention must state why",
      });
    }
    if (v.decision === "publish" && !v.take) {
      ctx.addIssue({ code: "custom", path: ["take"], message: "a publish decision needs a take" });
    }
  });

export type ModelOutput = z.infer<typeof ModelOutputSchema>;

/** The evidence kinds the storage layer already understands (`lib/types.ts`). */
export type TakeEvidenceKind =
  | "market_metric"
  | "onchain_metric"
  | "external_source"
  | "author_claim";

/**
 * A verified evidence row, ready to store.
 *
 * `claim` is always rendered by the server from the stored source — the
 * snapshot, the event row, the pool row, the rival Take — never copied from
 * model text, so an evidence line cannot disagree with the data it cites.
 */
export interface VerifiedEvidence {
  /** Snapshot field when the citation is a market metric. */
  field: CitableField | null;
  value: number | null;
  /** Context source id (`news_1`, `pool_1`, `take_1`, `derived_1`) when it is not a metric. */
  sourceId: string | null;
  kind: TakeEvidenceKind;
  claim: string;
  note: string;
  provider: string;
  sourceRef: string;
  sourceUrl: string | null;
  observedAt: string | null;
}

export interface VerificationProblem {
  code:
    | "unknown_field"
    | "non_numeric_field"
    | "unsupported_numeric"
    | "unsupported_url"
    | "unsupported_event"
    | "missing_field"
    | "stance_forecast_mismatch"
    | "duplicate_evidence"
    | "unknown_source"
    | "unsupported_citation"
    | "uncompilable_forecast";
  detail: string;
}

export interface VerificationResult {
  ok: boolean;
  problems: VerificationProblem[];
  evidence: VerifiedEvidence[];
  allowedNumbers: number[];
}

/** The request handed to an injectable model adapter. */
export interface ModelRequest {
  system: string;
  prompt: string;
  /** Snapshot values the model is allowed to use, for adapters that constrain decoding. */
  allowedNumbers: number[];
}

export interface ModelResponse {
  /** Raw text the adapter expects to parse as JSON. */
  text: string;
  /** Which adapter produced this, e.g. "deterministic-stub" or "openai:gpt-x". */
  adapter: string;
  latencyMs: number;
}
