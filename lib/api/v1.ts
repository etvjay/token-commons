import { resolveTakePredicateRead, type CompiledPredicate } from "../compile-forecast";
import type { MarketSnapshotPayload } from "../coingecko";
import type { TokenFeedPayload } from "../feed";
import type { MarketView } from "../market";
import type { NewsSourceHealthRow } from "../news";
import type { PoolContextView, PoolSummary } from "../pools";
import type { SearchPayload } from "../record-search";
import { parseJsonColumn, type StoredSnapshot } from "../repo";
import type { TokenProfileView } from "../token-profile";
import {
  parseForecast,
  parseInvalidations,
  type Evaluation,
  type Evidence,
  type ForecastSpec,
  type LinkedTokenEvent,
  type TakeWithMeta,
  type Token,
  type TokenEvent,
  type Stance,
} from "../types";
import {
  eventSources,
  evidenceProvenance,
  liquidityEntry,
  marketEntry,
  newsProvenance,
  registryEntry,
  unavailableEntry,
  type Provenance,
} from "./provenance";

/**
 * Response bodies for the public read API (#48).
 *
 * Every function here is pure: it takes rows a `lib/` reader already produced
 * and shapes them into the documented contract. The route handlers do the I/O
 * and nothing else, so the contract (and its provenance rules) can be tested
 * without a database — and cannot drift per route.
 *
 * Shapes use snake_case for stored fields, matching the database and the
 * existing `/api` routes. No row's raw `*_json` column is exposed unparsed.
 */

/* ------------------------------------------------------------------ tokens */

export interface ApiToken {
  id: string;
  network: string;
  address: string;
  symbol: string;
  name: string;
  coingecko_id: string | null;
  decimals: number | null;
  metadata_source: string;
  is_demo: boolean;
}

export function apiToken(t: Token): ApiToken {
  return {
    id: t.id,
    network: t.network,
    address: t.address,
    symbol: t.symbol,
    name: t.name,
    coingecko_id: t.coingecko_id,
    decimals: t.decimals,
    metadata_source: t.metadata_source,
    is_demo: t.is_demo,
  };
}

/* ------------------------------------------------------------------ market */

export interface ApiMarket {
  provider: string;
  freshness: MarketView["freshness"];
  retrieved_at: string | null;
  reason: string | null;
  price_usd: number | null;
  change_24h_pct: number | null;
  change_7d_pct: number | null;
  volume_24h_usd: number | null;
  market_cap_usd: number | null;
  observed_at: string | null;
}

export function apiMarket(view: MarketView): ApiMarket {
  const p = view.payload;
  return {
    provider: "CoinGecko",
    freshness: view.freshness,
    retrieved_at: view.retrievedAt,
    reason: view.error,
    price_usd: p?.current_price ?? null,
    change_24h_pct: p?.price_change_percentage_24h ?? null,
    change_7d_pct: p?.price_change_percentage_7d_in_currency ?? null,
    volume_24h_usd: p?.total_volume ?? null,
    market_cap_usd: p?.market_cap ?? null,
    observed_at: p?.last_updated ?? null,
  };
}

export interface ApiSnapshot {
  id: string;
  provider: string;
  source_endpoint: string;
  retrieved_at: string;
  observed_at: string | null;
  price_usd: number | null;
  change_24h_pct: number | null;
  volume_24h_usd: number | null;
  market_cap_usd: number | null;
}

export function apiSnapshot(stored: StoredSnapshot): ApiSnapshot {
  const p = parseJsonColumn<MarketSnapshotPayload>(stored.payload_json);
  return {
    id: stored.id,
    provider: stored.provider,
    source_endpoint: stored.source_endpoint,
    retrieved_at: stored.retrieved_at,
    observed_at: stored.observed_at,
    price_usd: p?.current_price ?? null,
    change_24h_pct: p?.price_change_percentage_24h ?? null,
    volume_24h_usd: p?.total_volume ?? null,
    market_cap_usd: p?.market_cap ?? null,
  };
}

/* ------------------------------------------------------------------ tokens list */

export interface TokensPayload {
  count: number;
  tokens: ApiToken[];
  provenance: Provenance;
}

export function tokensPayload(tokens: readonly Token[], nowIso: string): TokensPayload {
  return {
    count: tokens.length,
    tokens: tokens.map(apiToken),
    provenance: { tokens: registryEntry(nowIso) },
  };
}

/* ------------------------------------------------------------------ token detail */

export interface TokenDetailPayload {
  token: ApiToken;
  market: ApiMarket;
  latest_snapshot: ApiSnapshot | null;
  profile: TokenProfileView | null;
  provenance: Provenance;
}

export function tokenDetailPayload(args: {
  token: Token;
  market: MarketView;
  stored: StoredSnapshot | undefined;
  profile: TokenProfileView | null;
  nowIso: string;
}): TokenDetailPayload {
  const profileProvenance = args.profile
    ? {
        provider: args.profile.provider,
        retrieved_at: args.profile.retrievedAt,
        freshness: "cached" as const,
        reason: null,
      }
    : unavailableEntry(
        "CoinGecko",
        "no profile is cached for this token; this route reads the cache only and never fetches a profile",
      );

  return {
    token: apiToken(args.token),
    market: apiMarket(args.market),
    latest_snapshot: args.stored ? apiSnapshot(args.stored) : null,
    profile: args.profile,
    provenance: {
      token: registryEntry(args.nowIso),
      market: marketEntry(args.market),
      profile: profileProvenance,
    },
  };
}

/* ------------------------------------------------------------------ takes */

export interface ApiTake {
  id: string;
  token_id: string;
  token_symbol: string;
  token_network: string;
  author_type: TakeWithMeta["author_type"];
  author_id: string;
  author_name: string | null;
  author_wallet: string | null;
  agent_name: string | null;
  agent_operator_name: string | null;
  title: string;
  body: string;
  stance: Stance;
  horizon_type: TakeWithMeta["horizon_type"];
  horizon_value: string;
  horizon_at: string;
  status: TakeWithMeta["status"];
  parent_take_id: string | null;
  version_of_take_id: string | null;
  invalidation_conditions: string[];
  forecast: ForecastSpec | null;
  compiled_predicate: CompiledPredicate | null;
  stance_consistency: "consistent" | "inconsistent" | "unknown";
  consistency_warning: string | null;
  counts: { endorsements: number; challenges: number; forks: number };
  /**
   * Endorsements by external agent identities (#50). A separate figure, never added to
   * `counts.endorsements`: §9.4 requires that agent support stays visible as agent
   * support, attributed to the operators behind it.
   */
  agent_endorsement_count: number;
  baseline_price: number | null;
  baseline_retrieved_at: string | null;
  last_activity_at: string;
  is_demo: boolean;
  created_at: string;
}

export function apiTake(t: TakeWithMeta): ApiTake {
  const read = resolveTakePredicateRead(t);
  return {
    id: t.id,
    token_id: t.token_id,
    token_symbol: t.token_symbol,
    token_network: t.token_network,
    author_type: t.author_type,
    author_id: t.author_id,
    author_name: t.author_name,
    author_wallet: t.author_wallet,
    agent_name: t.agent_name,
    agent_operator_name: t.agent_operator_name,
    title: t.title,
    body: t.body,
    stance: t.stance,
    horizon_type: t.horizon_type,
    horizon_value: t.horizon_value,
    horizon_at: t.horizon_at,
    status: t.status,
    parent_take_id: t.parent_take_id,
    version_of_take_id: t.version_of_take_id,
    invalidation_conditions: parseInvalidations(t.invalidation_conditions_json),
    forecast: parseForecast(t.forecast_spec_json),
    compiled_predicate: read.compiledForecast,
    stance_consistency: read.stanceConsistency,
    consistency_warning: read.consistencyWarning,
    counts: {
      endorsements: Number(t.endorsement_count ?? 0),
      challenges: Number(t.challenge_count ?? 0),
      forks: Number(t.fork_count ?? 0),
    },
    agent_endorsement_count: Number(t.agent_endorsement_count ?? 0),
    baseline_price: t.baseline_price,
    baseline_retrieved_at: t.baseline_retrieved_at,
    last_activity_at: t.last_activity_at,
    is_demo: t.is_demo,
    created_at: t.created_at,
  };
}

/* ------------------------------------------------------------------ thesis */

export interface ThesisPayload {
  token: ApiToken;
  /** The token's current market read, so a claim can be read beside its price. */
  market: ApiMarket;
  thesis: ApiTake[];
  counts: { root_takes: number; bullish: number; bearish: number; neutral: number };
  provenance: Provenance;
}

export function thesisPayload(args: {
  token: Token;
  takes: readonly TakeWithMeta[];
  market: MarketView;
  nowIso: string;
}): ThesisPayload {
  const counts = { root_takes: args.takes.length, bullish: 0, bearish: 0, neutral: 0 };
  for (const t of args.takes) {
    if (t.stance === "bullish") counts.bullish += 1;
    else if (t.stance === "bearish") counts.bearish += 1;
    else counts.neutral += 1;
  }
  return {
    token: apiToken(args.token),
    market: apiMarket(args.market),
    thesis: args.takes.map(apiTake),
    counts,
    provenance: {
      takes: registryEntry(args.nowIso),
      market: marketEntry(args.market),
    },
  };
}

/* ------------------------------------------------------------------ feed */

export interface FeedPayload extends TokenFeedPayload {
  provenance: Provenance;
}

/**
 * The feed envelope. `buildTokenFeed` already stamps every timeline item with
 * its own provenance; this block is the per-source summary for the page, so a
 * caller can see at a glance that the price is live while the pool/news layers
 * are not part of this payload at all.
 */
export function feedPayload(feed: TokenFeedPayload, nowIso: string): FeedPayload {
  const sources: Provenance = eventSources(feed.events);
  if (Object.keys(sources).length === 0) {
    sources.events = {
      provider: "token-commons",
      retrieved_at: nowIso,
      freshness: "cached",
      reason: "no sourced events are stored for this token on this page of the timeline",
    };
  }
  return {
    ...feed,
    provenance: {
      market: {
        provider: feed.market.provider,
        retrieved_at: feed.market.retrievedAt,
        freshness: feed.market.freshness,
        reason: feed.market.error,
      },
      takes: registryEntry(nowIso),
      ...sources,
    },
  };
}

/* ------------------------------------------------------------------ liquidity */

export interface LiquidityPayload {
  token: ApiToken;
  provider: string;
  source_endpoint: string | null;
  freshness: PoolContextView["freshness"];
  retrieved_at: string | null;
  reason: string | null;
  deepest_pool: PoolSummary | null;
  pools: PoolSummary[];
  provenance: Provenance;
}

export function liquidityPayload(token: Token, view: PoolContextView): LiquidityPayload {
  return {
    token: apiToken(token),
    provider: view.provider,
    source_endpoint: view.sourceEndpoint,
    freshness: view.freshness,
    retrieved_at: view.retrievedAt,
    reason: view.error,
    deepest_pool: view.deepestPool,
    pools: view.pools,
    provenance: { liquidity: liquidityEntry(view) },
  };
}

/* ------------------------------------------------------------------ news */

export interface ApiNewsItem {
  id: string;
  event_type: TokenEvent["event_type"];
  title: string;
  summary: string | null;
  publisher: string;
  url: string | null;
  source_ref: string | null;
  published_at: string | null;
  occurred_at: string | null;
  retrieved_at: string;
  matched_by: string | null;
  is_demo: boolean;
}

export function apiNewsItem(e: TokenEvent): ApiNewsItem {
  return {
    id: e.id,
    event_type: e.event_type,
    title: e.title,
    summary: e.summary,
    publisher: e.source_provider,
    url: e.source_url,
    source_ref: e.source_ref,
    published_at: e.published_at,
    occurred_at: e.occurred_at,
    retrieved_at: e.retrieved_at,
    matched_by: e.matched_by ?? null,
    is_demo: e.is_demo,
  };
}

export interface NewsPayload {
  token: ApiToken;
  count: number;
  news: ApiNewsItem[];
  provenance: Provenance;
}

export function newsPayload(args: {
  token: Token;
  events: readonly TokenEvent[];
  health: readonly NewsSourceHealthRow[];
}): NewsPayload {
  return {
    token: apiToken(args.token),
    count: args.events.length,
    news: args.events.map(apiNewsItem),
    provenance: newsProvenance(args.events, args.health),
  };
}

/* ------------------------------------------------------------------ evidence */

export interface ApiEvidence {
  id: string | null;
  kind: Evidence["kind"];
  claim: string;
  provider: string;
  source_ref: string | null;
  source_url: string | null;
  observed_at: string | null;
  retrieved_at: string | null;
}

export function apiEvidence(e: Evidence): ApiEvidence {
  return {
    id: e.id ?? null,
    kind: e.kind,
    claim: e.claim,
    provider: e.provider,
    source_ref: e.source_ref ?? null,
    source_url: e.source_url ?? null,
    observed_at: e.observed_at ?? null,
    retrieved_at: e.retrieved_at ?? null,
  };
}

/* ------------------------------------------------------------------ evaluation */

export interface ApiEvaluation {
  id: string;
  take_id: string;
  policy: string;
  result: Evaluation["result"];
  metric: string | null;
  operator: string | null;
  target: string | null;
  baseline_value: number | null;
  observed_value: number | null;
  baseline_snapshot_id: string | null;
  evaluation_snapshot_id: string | null;
  evaluated_at: string;
  methodology: Record<string, unknown> | null;
}

export function parseMethodology(raw: unknown): Record<string, unknown> | null {
  const parsed = parseJsonColumn<Record<string, unknown>>(raw);
  return parsed && typeof parsed === "object" ? parsed : null;
}

export function apiEvaluation(e: Evaluation): ApiEvaluation {
  return {
    id: e.id,
    take_id: e.take_id,
    policy: e.evaluation_policy_version,
    result: e.result,
    metric: e.metric,
    operator: e.operator,
    target: e.target,
    baseline_value: e.baseline_value,
    observed_value: e.observed_value,
    baseline_snapshot_id: e.baseline_snapshot_id,
    evaluation_snapshot_id: e.evaluation_snapshot_id,
    evaluated_at: e.evaluated_at,
    methodology: parseMethodology(e.methodology_json),
  };
}

/**
 * Provenance for a stored verdict, plus the data source the verdict rested on.
 *
 * A verdict is a stored computation, so `evaluation` is `cached` at the time it
 * ran. When the computation could not obtain the data it needed, the criterion
 * entry is `unavailable` with the recorded reason — that is the difference
 * between "we scored it and it failed" and "we could not score it".
 */
export function evaluationProvenance(e: Evaluation | undefined): Provenance {
  if (!e) {
    return {
      evaluation: unavailableEntry(
        "token-commons",
        "no evaluation row exists for this Take: its horizon has not been reached, or it has not been evaluated",
      ),
    };
  }

  const methodology = parseMethodology(e.methodology_json);
  const out: Provenance = {
    evaluation: {
      provider: "token-commons",
      retrieved_at: e.evaluated_at,
      freshness: "cached",
      reason: null,
    },
  };

  const observed = methodology?.observed;
  const endpoint =
    observed && typeof observed === "object" && "endpoint" in observed
      ? String((observed as Record<string, unknown>).endpoint)
      : null;

  if (e.result === "inconclusive" || e.result === "not_evaluable") {
    const reason =
      (typeof methodology?.reason === "string" ? methodology.reason : null) ??
      (typeof methodology?.detail === "string" ? methodology.detail : null) ??
      (typeof methodology?.note === "string" ? methodology.note : null) ??
      "the verdict records that no value was available";
    out.criterion = unavailableEntry(endpoint ?? "CoinGecko", reason);
  } else {
    out.criterion = {
      provider: endpoint ? "CoinGecko" : "token-commons",
      retrieved_at: e.evaluated_at,
      freshness: "cached",
      reason: null,
    };
  }

  return out;
}

export interface TakeDetailPayload {
  take: ApiTake;
  evidence: ApiEvidence[];
  linked_events: LinkedTokenEvent[];
  evaluation: ApiEvaluation | null;
  provenance: Provenance;
}

export function takeDetailPayload(args: {
  take: TakeWithMeta;
  evidence: readonly Evidence[];
  linkedEvents: readonly LinkedTokenEvent[];
  evaluation: Evaluation | undefined;
  nowIso: string;
}): TakeDetailPayload {
  return {
    take: apiTake(args.take),
    evidence: args.evidence.map(apiEvidence),
    linked_events: [...args.linkedEvents],
    evaluation: args.evaluation ? apiEvaluation(args.evaluation) : null,
    provenance: {
      take: registryEntry(args.nowIso),
      ...evidenceProvenance(args.evidence),
      ...evaluationProvenance(args.evaluation),
    },
  };
}

export interface EvaluationPayload {
  take_id: string;
  result: Evaluation["result"] | null;
  evaluation: ApiEvaluation | null;
  provenance: Provenance;
}

export function evaluationPayload(args: {
  takeId: string;
  evaluation: Evaluation | undefined;
}): EvaluationPayload {
  return {
    take_id: args.takeId,
    result: args.evaluation?.result ?? null,
    evaluation: args.evaluation ? apiEvaluation(args.evaluation) : null,
    provenance: evaluationProvenance(args.evaluation),
  };
}

/* ------------------------------------------------------------------ query */

export type ParsedLimit = { ok: true; limit: number } | { ok: false; error: string };

/** `?limit=` for a list route. Missing means the documented default. */
export function parseLimitParam(
  searchParams: URLSearchParams,
  fallback: number,
  max: number,
): ParsedLimit {
  const raw = searchParams.get("limit");
  if (raw === null || raw === "") return { ok: true, limit: fallback };
  if (!/^\d+$/.test(raw)) {
    return { ok: false, error: `limit must be an integer between 1 and ${max}` };
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > max) {
    return { ok: false, error: `limit must be an integer between 1 and ${max}` };
  }
  return { ok: true, limit: parsed };
}

/* ----------------------------------------------------------------- search */

/**
 * The read API's shape for `/api/v1/search`.
 *
 * Deliberately the same object the page renders: `searchRecord` builds one payload
 * and both surfaces print it, so an agent and a reader cannot be answered
 * differently by the same query.
 *
 * Provenance is per group. A group that could not be read gets its own
 * `unavailable` entry with the reason, so a partial answer is visible in the block
 * an agent is told to read rather than only in prose.
 */
export interface ApiSearchPayload extends SearchPayload {
  provenance: Provenance;
}

export function searchPayload(
  result: SearchPayload & { degraded: { group: string; error: string }[] },
): ApiSearchPayload {
  const provenance: Provenance = { record: registryEntry(result.read_at) };
  for (const failure of result.degraded) {
    provenance[`record:${failure.group}`] = unavailableEntry("token-commons", failure.error);
  }
  return { ...result, provenance };
}
