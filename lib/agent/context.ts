import type { TakeWithMeta, TokenEvent } from "../types";
import { POOL_PROVIDER, type PoolContextView } from "../pools";
import { resolveTakePredicateRead } from "../compile-forecast";
import { derivedFactFigure, derivedWords } from "../record-labels";
import type { BoundedSnapshot } from "./snapshot";

/**
 * The evidence the agent reasons over, beyond the market snapshot (#28).
 *
 * The snapshot alone is flat drift: a 24h and 7d percentage on one price. A
 * careful reader with only those fields is right to abstain, and the live model
 * did exactly that on all five tokens. Nothing here is invented to change its
 * mind; every item is a fact the product already stores, with its provenance:
 *
 *   - reported news      `token_events` routed from a publisher feed (#26)
 *   - liquidity          deepest Solana pool, reserve and 24h volume (#25)
 *   - competing Takes    other authors' claims on the same token
 *   - derived facts      arithmetic over snapshot fields, labelled as derived
 *
 * The layer is deliberately explicit about what kind of thing each item is: a
 * headline is a *reported* fact with a publisher, not verified truth, and a
 * rival Take is an argument, not a measurement. `prompt.ts` says so to the model
 * and `verify.ts` holds the model to it.
 */

/** Identifiers the model cites. They are stable within one run, never global. */
export type ContextSourceKind = "news" | "pool" | "take" | "derived";

export interface ContextNewsItem {
  id: string;
  eventId: string;
  headline: string;
  publisher: string;
  publishedAt: string | null;
  url: string | null;
  eventType: string;
  routedBy: string | null;
}

export interface ContextPoolItem {
  id: string;
  poolAddress: string;
  poolName: string;
  dex: string;
  reserveInUsd: number | null;
  volume24hUsd: number | null;
  observedAt: string | null;
  retrievedAt: string;
  provider: string;
}

export interface ContextRivalTake {
  id: string;
  takeId: string;
  authorName: string | null;
  stance: "bullish" | "bearish" | "neutral";
  title: string;
  createdAt: string;
  horizonAt: string;
  /** The compiled predicate, when the Take carries a settlable forecast. */
  predicate: string | null;
  /** A bounded opening of the argument, so the model can argue with it. */
  excerpt: string;
}

export type DerivedFactKey =
  | "pct_from_24h_high"
  | "pct_from_24h_low"
  | "range_position_pct"
  | "volume_to_market_cap"
  | "pct_from_ath";

export interface ContextDerivedFact {
  id: string;
  key: DerivedFactKey;
  label: string;
  /** Full precision: this is the value the verifier will match a claim against. */
  value: number;
  unit: "PERCENT" | "RATIO";
  /** Printed exactly as the prompt shows it, so the model copies it faithfully. */
  printed: string;
}

export interface AgentContext {
  news: ContextNewsItem[];
  pools: ContextPoolItem[];
  rivalTakes: ContextRivalTake[];
  derived: ContextDerivedFact[];
  /** Provenance of the liquidity layer, so the prompt can state its freshness. */
  pool: {
    provider: string | null;
    freshness: string | null;
    retrievedAt: string | null;
    error: string | null;
  };
}

export const EMPTY_AGENT_CONTEXT: AgentContext = {
  news: [],
  pools: [],
  rivalTakes: [],
  derived: [],
  pool: { provider: null, freshness: null, retrievedAt: null, error: null },
};

export const CONTEXT_LIMITS = {
  news: 5,
  pools: 3,
  rivalTakes: 4,
  excerptChars: 320,
} as const;

/* --------------------------------------------------------------- derivation */

/**
 * Derived facts must be arithmetic the *server* did, from fields it already
 * holds. No provider call, no estimate, no model arithmetic: the model is told
 * these are computed, and the verifier treats them as supplied values.
 */
export function deriveSnapshotFacts(snapshot: BoundedSnapshot): ContextDerivedFact[] {
  const n = snapshot.numbers;
  const price = n.current_price;
  const high = n.high_24h;
  const low = n.low_24h;
  const volume = n.total_volume;
  const cap = n.market_cap;
  const ath = n.ath;

  const facts: Omit<ContextDerivedFact, "id" | "label" | "printed">[] = [];

  if (price !== undefined && high !== undefined && high > 0) {
    facts.push({
      key: "pct_from_24h_high",
      value: (price / high - 1) * 100,
      unit: "PERCENT",
    });
  }
  if (price !== undefined && low !== undefined && low > 0) {
    facts.push({
      key: "pct_from_24h_low",
      value: (price / low - 1) * 100,
      unit: "PERCENT",
    });
  }
  if (price !== undefined && high !== undefined && low !== undefined && high > low) {
    facts.push({
      key: "range_position_pct",
      value: ((price - low) / (high - low)) * 100,
      unit: "PERCENT",
    });
  }
  if (volume !== undefined && cap !== undefined && cap > 0) {
    facts.push({
      key: "volume_to_market_cap",
      value: volume / cap,
      unit: "RATIO",
    });
  }
  // Only when the provider did not send its own ATH-relative field, so the
  // agent never sees two slightly different versions of the same fact.
  if (price !== undefined && ath !== undefined && ath > 0 && n.ath_change_percentage === undefined) {
    facts.push({
      key: "pct_from_ath",
      value: (price / ath - 1) * 100,
      unit: "PERCENT",
    });
  }

  return facts.map((f, i) => ({
    ...f,
    id: `derived_${i + 1}`,
    // One home for the words and one for the figure: `lib/record-labels.ts`.
    label: derivedWords(f.key)?.label ?? f.key,
    // The label table decides the shape, because the shape is not the unit: a
    // range position and a price change are both measured on a 0 to 100 scale and
    // only one of them has a direction. Printing both as signed percentages made
    // a position of 93.4132 read as a gain of 93%, which was arithmetic on the
    // snapshot that neither the snapshot nor the price did.
    printed: derivedFactFigure(f.key, f.value),
  }));
}

/** Format a USD figure the way the prompt prints it: exact, thousands separated. */
export function formatUsd(value: number): string {
  if (!Number.isFinite(value)) return "n/a";
  return `$${Math.round(value).toLocaleString("en-US")}`;
}

/* ------------------------------------------------------------- assembly */

export interface BuildAgentContextInput {
  snapshot: BoundedSnapshot;
  /** Sourced events for this token, already scoped by the caller. */
  events?: TokenEvent[] | null;
  pool?: PoolContextView | null;
  rivalTakes?:
    | {
        id: string;
        author_name?: string | null;
        agent_name?: string | null;
        stance: string;
        title: string;
        body?: string | null;
        created_at: string;
        horizon_at: string;
        compiledForecast?: { summary?: string } | null;
      }[]
    | null;
}

function isStance(v: string): v is "bullish" | "bearish" | "neutral" {
  return v === "bullish" || v === "bearish" || v === "neutral";
}

function isoOrNull(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString();
  const parsed = Date.parse(String(v));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/**
 * Assemble the context. Pure: every input is a row the caller already read, so
 * the same function can be exercised against fixtures with no database.
 */
export function buildAgentContext(input: BuildAgentContextInput): AgentContext {
  const events = input.events ?? [];
  const seenHeadlines = new Set<string>();
  const news: ContextNewsItem[] = [];
  for (const e of events) {
    // `matched_by` is the routing provenance (#26): an event without it was not
    // routed from a publisher headline, so it is not presented as reported news.
    if (!e.matched_by) continue;
    if (!e.title || e.title.trim() === "") continue;
    const key = e.title.trim().toLowerCase();
    if (seenHeadlines.has(key)) continue;
    seenHeadlines.add(key);
    news.push({
      id: `news_${news.length + 1}`,
      eventId: e.id,
      headline: e.title.trim(),
      publisher: e.source_provider,
      publishedAt: isoOrNull(e.published_at ?? e.occurred_at ?? e.retrieved_at),
      url: e.source_url ?? null,
      eventType: e.event_type,
      routedBy: e.matched_by ?? null,
    });
    if (news.length >= CONTEXT_LIMITS.news) break;
  }

  const pools: ContextPoolItem[] = [];
  const poolView = input.pool ?? null;
  if (poolView && poolView.freshness !== "unavailable") {
    for (const p of poolView.pools) {
      if (p.reserveInUsd === null && p.volume24hUsd === null) continue;
      pools.push({
        id: `pool_${pools.length + 1}`,
        poolAddress: p.poolAddress,
        poolName: p.poolName,
        dex: p.dex,
        reserveInUsd: p.reserveInUsd,
        volume24hUsd: p.volume24hUsd,
        observedAt: isoOrNull(p.observedAt),
        retrievedAt: isoOrNull(poolView.retrievedAt) ?? "",
        provider: poolView.provider,
      });
      if (pools.length >= CONTEXT_LIMITS.pools) break;
    }
  }

  const rivalTakes: ContextRivalTake[] = [];
  const seenTakes = new Set<string>();
  for (const t of input.rivalTakes ?? []) {
    if (!t || typeof t.title !== "string" || t.title.trim() === "") continue;
    if (seenTakes.has(t.id)) continue;
    seenTakes.add(t.id);
    if (!isStance(t.stance)) continue;
    const body = (t.body ?? "").replace(/\s+/g, " ").trim();
    rivalTakes.push({
      id: `take_${rivalTakes.length + 1}`,
      takeId: t.id,
      authorName: t.agent_name ?? t.author_name ?? null,
      stance: t.stance,
      title: t.title.trim(),
      createdAt: isoOrNull(t.created_at) ?? t.created_at,
      horizonAt: isoOrNull(t.horizon_at) ?? t.horizon_at,
      predicate: t.compiledForecast?.summary ?? null,
      excerpt: body.length > CONTEXT_LIMITS.excerptChars
        ? `${body.slice(0, CONTEXT_LIMITS.excerptChars).trimEnd()}…`
        : body,
    });
    if (rivalTakes.length >= CONTEXT_LIMITS.rivalTakes) break;
  }

  return {
    news,
    pools,
    rivalTakes,
    derived: deriveSnapshotFacts(input.snapshot),
    pool: {
      provider: poolView?.provider ?? null,
      freshness: poolView?.freshness ?? null,
      retrievedAt: isoOrNull(poolView?.retrievedAt ?? null),
      error: poolView?.error ?? null,
    },
  };
}

/* -------------------------------------------------------------- lookups */

export function findNews(ctx: AgentContext, id: string): ContextNewsItem | null {
  return ctx.news.find((n) => n.id === id) ?? null;
}

export function findPool(ctx: AgentContext, id: string): ContextPoolItem | null {
  return ctx.pools.find((p) => p.id === id) ?? null;
}

export function findRivalTake(ctx: AgentContext, id: string): ContextRivalTake | null {
  return ctx.rivalTakes.find((t) => t.id === id) ?? null;
}

export function findDerived(ctx: AgentContext, id: string): ContextDerivedFact | null {
  return ctx.derived.find((d) => d.id === id) ?? null;
}

/**
 * Every number the model may state from the context layer: derived facts (the
 * server's arithmetic) and the stored pool figures. The verifier adds these to
 * the snapshot pool, so a pool reserve it invented still fails.
 */
export function contextNumbers(ctx: AgentContext): number[] {
  const out: number[] = [];
  for (const d of ctx.derived) if (Number.isFinite(d.value)) out.push(d.value);
  for (const p of ctx.pools) {
    if (typeof p.reserveInUsd === "number" && Number.isFinite(p.reserveInUsd)) out.push(p.reserveInUsd);
    if (typeof p.volume24hUsd === "number" && Number.isFinite(p.volume24hUsd)) out.push(p.volume24hUsd);
  }
  return out;
}

/** Dates the model may write, because the context supplied them. */
export function contextDates(ctx: AgentContext, snapshot: BoundedSnapshot): string[] {
  const out: string[] = [];
  const push = (v: string | null | undefined) => {
    if (!v) return;
    const d = isoOrNull(v);
    if (d) out.push(d.slice(0, 10));
  };
  for (const n of ctx.news) push(n.publishedAt);
  for (const p of ctx.pools) {
    push(p.observedAt);
    push(p.retrievedAt);
  }
  push(ctx.pool.retrievedAt);
  push(snapshot.observedAt);
  push(snapshot.retrievedAt);
  return out;
}

/**
 * Names the model may attribute a report to. A publisher, a DEX, or the market
 * provider is something the run actually supplied; anything else is a citation
 * of a source the agent does not have.
 */
export function contextSources(ctx: AgentContext, snapshot: BoundedSnapshot): string[] {
  const out = new Set<string>();
  for (const n of ctx.news) out.add(n.publisher.toLowerCase());
  for (const p of ctx.pools) out.add(p.dex.toLowerCase());
  out.add(snapshot.provider.toLowerCase());
  // The token itself is supplied evidence: "the Jupiter DAO said" is the subject
  // of a headline, not an invented outlet.
  out.add(snapshot.symbol.toLowerCase());
  out.add(snapshot.name.toLowerCase());
  if (ctx.pool.provider) out.add(ctx.pool.provider.toLowerCase());
  return [...out];
}

/** Headlines and Take titles: the only text a Take may quote verbatim. */
export function quotableText(ctx: AgentContext): string[] {
  return [...ctx.news.map((n) => n.headline), ...ctx.rivalTakes.map((t) => t.title)];
}

/* ------------------------------------------------------------- loading */

export interface AgentContextDeps {
  listEventsForToken: (tokenId: string, limit?: number) => Promise<TokenEvent[]>;
  listRootTakesForToken: (tokenId: string) => Promise<TakeWithMeta[]>;
  poolsForToken: (tokenId: string) => Promise<PoolContextView>;
}

/**
 * Read the context layers for one token. Each layer fails independently and
 * honestly: a pool provider that is down reports `unavailable` with its reason,
 * and an empty news store is an empty news store, never invented copy.
 */
export async function loadAgentContext(args: {
  tokenId: string;
  snapshot: BoundedSnapshot;
  deps: AgentContextDeps;
  /** Takes that already exist for this token; the caller's own prior Takes included. */
  excludeTakeIds?: string[];
}): Promise<AgentContext> {
  const [events, pool, takes] = await Promise.all([
    args.deps.listEventsForToken(args.tokenId, 50).catch(() => [] as TokenEvent[]),
    args.deps.poolsForToken(args.tokenId).catch(
      (err: unknown) =>
        ({
          provider: POOL_PROVIDER,
          sourceEndpoint: null,
          freshness: "unavailable",
          retrievedAt: null,
          deepestPool: null,
          pools: [],
          error: err instanceof Error ? err.message : String(err),
        }) as PoolContextView,
    ),
    args.deps.listRootTakesForToken(args.tokenId).catch(() => []),
  ]);

  const excluded = new Set(args.excludeTakeIds ?? []);
  return buildAgentContext({
    snapshot: args.snapshot,
    events,
    pool,
    rivalTakes: takes
      .filter((t) => !excluded.has(t.id))
      .map((t) => ({ ...t, compiledForecast: resolveTakePredicateRead(t).compiledForecast })),
  });
}
