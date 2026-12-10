export type Stance = "bullish" | "bearish" | "neutral";
export type HorizonType = "duration" | "timestamp";
export type TakeStatus = "open" | "resolved" | "withdrawn" | "superseded";
export type AuthorType = "human" | "agent";
export type EvaluationResult = "met" | "not_met" | "inconclusive" | "not_evaluable";

export interface Token {
  id: string;
  network: string;
  address: string;
  symbol: string;
  name: string;
  coingecko_id: string | null;
  decimals: number | null;
  metadata_source: string;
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
  baseline_snapshot_id: string | null;
  status: TakeStatus;
  parent_take_id: string | null;
  version_of_take_id: string | null;
  created_at: string;
}

export interface TakeWithMeta extends Take {
  author_name: string | null;
  author_wallet: string | null;
  token_symbol: string;
  token_name: string;
  token_address: string;
  coingecko_id: string | null;
  endorsement_count: number;
  challenge_count: number;
  fork_count: number;
  baseline_price: number | null;
  baseline_retrieved_at: string | null;
}

export interface Challenge {
  id: string;
  take_id: string;
  author_type: AuthorType;
  author_id: string;
  body: string;
  evidence_refs_json: string | null;
  response_body: string | null;
  responded_at: string | null;
  created_at: string;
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

export interface Session {
  accountId: string;
  walletAddress: string;
}

export const STANCES: Stance[] = ["bullish", "bearish", "neutral"];

export function parseForecast(spec: string | null): ForecastSpec | null {
  if (!spec) return null;
  try {
    return JSON.parse(spec) as ForecastSpec;
  } catch {
    return null;
  }
}

export function parseInvalidations(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as string[]) : [];
  } catch {
    return [];
  }
}
