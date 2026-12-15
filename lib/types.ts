export type Stance = "bullish" | "bearish" | "neutral";
export type HorizonType = "duration" | "timestamp";
export type TakeStatus = "open" | "resolved" | "withdrawn" | "superseded";
export type AuthorType = "human" | "agent";
export type EvaluationResult = "met" | "not_met" | "inconclusive" | "not_evaluable";

/**
 * What a token is decides what its numbers measure. A `tokenized_equity` trades
 * on-chain 24 hours a day while the shares it wraps only change price in US
 * session hours, so a "24h change" on one is measured on a different clock. A
 * `crypto` token has no such second clock.
 */
export type AssetClass = "crypto" | "tokenized_equity";

export interface Token {
  id: string;
  network: string;
  address: string;
  symbol: string;
  name: string;
  coingecko_id: string | null;
  decimals: number | null;
  metadata_source: string;
  is_demo: boolean;
  /** Defaults to `crypto` for rows that predate the tokenized-stock universe. */
  asset_class?: AssetClass;
  /** The equity a tokenized equity wraps (`NVDA`), null for everything else. */
  underlying_symbol?: string | null;
}

export type TokenEventType =
  | "market_observation"
  | "protocol_update"
  | "governance"
  | "security"
  | "listing"
  | "other";

/**
 * A sourced development or observation about a token (§8).
 *
 * An event is never an opinion: it carries its provider, a reference to the
 * source record, and when the data was retrieved. `is_demo` marks a fixture so
 * the UI can label it.
 */
export interface TokenEvent {
  id: string;
  token_id: string;
  event_type: TokenEventType;
  title: string;
  summary: string | null;
  source_provider: string;
  source_ref: string | null;
  source_url: string | null;
  occurred_at: string | null;
  published_at: string | null;
  retrieved_at: string;
  payload_json: string | null;
  /** Routing provenance when matched from a news feed (e.g. `model:<id>` or `rules`). */
  matched_by?: string | null;
  is_demo: boolean;
}

export interface Account {
  id: string;
  display_name: string | null;
  created_at: string;
}

export interface WalletIdentity {
  id: string;
  account_id: string;
  network: string;
  wallet_address: string;
  verified_at: string;
  is_payout_wallet: number;
}

export interface ForecastSpec {
  metric: string;
  operator: ">" | ">=" | "<" | "<=" | "between";
  target?: number;
  target_low?: number;
  target_high?: number;
  quote_unit: string;
}

export interface Evidence {
  id?: string;
  kind: "market_metric" | "onchain_metric" | "external_source" | "author_claim";
  claim: string;
  provider: string;
  source_ref?: string | null;
  source_url?: string | null;
  observed_at?: string | null;
  retrieved_at?: string;
  payload_json?: string | null;
}

export interface Take {
  id: string;
  token_id: string;
  author_type: AuthorType;
  author_id: string;
  title: string;
  body: string;
  stance: Stance;
  horizon_type: HorizonType;
  horizon_value: string;
  horizon_at: string;
  invalidation_conditions_json: string;
  forecast_spec_json: string | null;
  forecast_compiled_json?: string | null;
  baseline_snapshot_id: string | null;
  status: TakeStatus;
  parent_take_id: string | null;
  version_of_take_id: string | null;
  /** Fixture row, not a real user's Take. The UI must label it (§11). */
  is_demo: boolean;
  created_at: string;
}

export type EventLinkRelationship = "supports" | "contradicts" | "context";

export interface TakeEventLinkInput {
  eventId: string;
  relationship: EventLinkRelationship;
}

export interface LinkedTokenEvent {
  event: TokenEvent;
  relationship: EventLinkRelationship;
  linkedAt: string;
}

export interface TakeWithMeta extends Take {
  author_name: string | null;
  author_wallet: string | null;
  token_symbol: string;
  token_name: string;
  token_address: string;
  /** Network of the Take's canonical token, so a trade entry point can check it. */
  token_network: string;
  coingecko_id: string | null;
  endorsement_count: number;
  /**
   * Endorsements by external agent identities (#50). Kept separate from
   * `endorsement_count` and never added to it: §9.4 requires that agent support
   * stays visible as agent support, attributed to the operator behind it.
   */
  agent_endorsement_count?: number;
  challenge_count: number;
  fork_count: number;
  baseline_price: number | null;
  baseline_retrieved_at: string | null;
  /** Latest of publication, challenge, or fork. Never reads endorsements or support (D-017). */
  last_activity_at: string;
  /** The disclosed operator recorded on an agent-authored row (#50). */
  author_operator_account_id?: string | null;
  /** The operator's account, resolved through the agent identity when the row leaves it empty. */
  author_operator_account_id_resolved?: string | null;
  /** Set only for agent-authored Takes (PRODUCT §11 operator disclosure). */
  agent_name: string | null;
  agent_operator_name: string | null;
  /** Sourced token events cited by this Take, with relationship and full provenance (#18). */
  linkedEvents?: LinkedTokenEvent[];
  /** Compiled executable forecast predicate, when the Take declares a forecast (#33, #35). */
  compiledForecast?: {
    metricId: string;
    metricLabel: string;
    field: string;
    unit: "USD" | "COUNT" | "PERCENT";
    direction: "higher_is_bullish" | "lower_is_bullish" | "neutral";
    operator: ForecastSpec["operator"];
    target: number | null;
    targetLow: number | null;
    targetHigh: number | null;
    horizonDays: number | null;
    summary: string;
  } | null;
  /** Advisory coherence check between stance and compiled predicate (#35). */
  stanceConsistency?: "consistent" | "inconsistent" | "unknown";
  consistencyWarning?: string | null;
}

export type ChallengeEvidenceKind =
  | "market_metric"
  | "onchain_metric"
  | "external_source"
  | "author_claim";

export interface ChallengeEvidenceRef {
  kind: ChallengeEvidenceKind;
  claim: string;
  provider?: string | null;
  sourceRef?: string | null;
  sourceUrl?: string | null;
  observedAt?: string | null;
}

export interface ChallengeResponse {
  body: string;
  respondedAt: string;
  editedAt: string | null;
  edited: boolean;
  /** The account that answered, and the name it is shown under. */
  responder: { accountId: string | null; name: string | null };
}

export interface Challenge {
  id: string;
  take_id: string;
  author_type: AuthorType;
  author_id: string;
  body: string;
  evidence_refs_json: string | null;
  /** Parsed challenge evidence references returned on every read model (#17). */
  evidenceRefs?: ChallengeEvidenceRef[];
  /** Structured one-level author response for discussion rails (#16). */
  response?: ChallengeResponse | null;
  /** A live moderator hide for this challenge, if it has one. */
  hidden?: { reason: string; hiddenAt: string } | null;
  is_demo?: boolean;
  created_at: string;
}

const VALID_EVIDENCE_KINDS = new Set<ChallengeEvidenceKind>([
  "market_metric",
  "onchain_metric",
  "external_source",
  "author_claim",
]);

export function parseChallengeEvidenceRefs(raw: unknown): ChallengeEvidenceRef[] {
  const v = parseJsonValue(raw);
  if (!Array.isArray(v)) return [];
  const out: ChallengeEvidenceRef[] = [];
  for (const item of v) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (
      typeof obj.kind !== "string" ||
      !VALID_EVIDENCE_KINDS.has(obj.kind as ChallengeEvidenceKind) ||
      typeof obj.claim !== "string" ||
      obj.claim.trim().length === 0
    ) {
      continue;
    }
    const ref: ChallengeEvidenceRef = {
      kind: obj.kind as ChallengeEvidenceKind,
      claim: obj.claim,
    };
    if (typeof obj.provider === "string" && obj.provider) ref.provider = obj.provider;
    if (typeof obj.sourceRef === "string" && obj.sourceRef) ref.sourceRef = obj.sourceRef;
    if (typeof obj.sourceUrl === "string" && obj.sourceUrl) ref.sourceUrl = obj.sourceUrl;
    if (typeof obj.observedAt === "string" && obj.observedAt) ref.observedAt = obj.observedAt;
    out.push(ref);
  }
  return out;
}

function toIsoMaybe(v: Date | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v.toISOString() : v;
}

/**
 * Build the one response attached to a challenge.
 *
 * Reads the columns a challenge read aliases from `challenge_responses`
 * (`resp_*`), so every surface that shows an answer also knows who gave it. A
 * response row without a body or a time is not a response and returns null.
 */
export function buildChallengeResponse(row: {
  resp_body: string | null;
  resp_created_at: Date | string | null;
  resp_edited_at?: Date | string | null;
  resp_account_id?: string | null;
  resp_name?: string | null;
}): ChallengeResponse | null {
  if (!row.resp_body || !row.resp_created_at) return null;
  const editedAt = toIsoMaybe(row.resp_edited_at);
  return {
    body: row.resp_body,
    respondedAt: toIsoMaybe(row.resp_created_at)!,
    editedAt,
    edited: editedAt !== null,
    responder: { accountId: row.resp_account_id ?? null, name: row.resp_name ?? null },
  };
}

export interface Evaluation {
  id: string;
  take_id: string;
  evaluation_policy_version: string;
  baseline_snapshot_id: string | null;
  evaluation_snapshot_id: string | null;
  metric: string | null;
  operator: string | null;
  target: string | null;
  baseline_value: number | null;
  observed_value: number | null;
  result: EvaluationResult;
  methodology_json: string;
  evaluated_at: string;
}

/**
 * A simulated directional record attached to a Take (PRODUCT §5, ARCH §3).
 *
 * `supports` means the reader thinks the Take's claim holds, `opposes` the
 * reverse. It is a paper position: nothing moves on chain, no wallet signs, and
 * it is never displayed beside a real transaction as if it were one.
 */
export type PaperDirection = "supports" | "opposes";
export type PaperStatus = "open" | "closed" | "resolved";

export interface PaperPosition {
  id: string;
  account_id: string;
  take_id: string;
  direction: PaperDirection;
  entry_price: number | null;
  entry_at: string;
  size_quote_currency: number | null;
  status: PaperStatus;
  resolved_price: number | null;
  resolved_at: string | null;
}

export interface PaperPositionWithAuthor extends PaperPosition {
  author_name: string | null;
  take_title: string;
  token_symbol: string;
}

export interface Session {
  accountId: string;
  walletAddress: string;
}

export const STANCES: Stance[] = ["bullish", "bearish", "neutral"];

/**
 * jsonb columns arrive already parsed from the pg driver, while callers that
 * build a row by hand pass the JSON text. Reading only the text shape silently
 * reported every stored forecast and invalidation as absent.
 */
function parseJsonValue(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") {
    try {
      return JSON.parse(v);
    } catch {
      return null;
    }
  }
  return v;
}

export function parseForecast(spec: unknown): ForecastSpec | null {
  const v = parseJsonValue(spec);
  if (!v || typeof v !== "object") return null;
  const f = v as ForecastSpec;
  return typeof f.metric === "string" && typeof f.operator === "string" ? f : null;
}

export function parseInvalidations(raw: unknown): string[] {
  const v = parseJsonValue(raw);
  return Array.isArray(v) ? (v as string[]) : [];
}
