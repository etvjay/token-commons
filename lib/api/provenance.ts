import type { Freshness, MarketView } from "../market";
import type { PoolContextView } from "../pools";
import type { NewsSourceHealthRow } from "../news";
import type { Evidence, TokenEvent } from "../types";

/**
 * Provenance for the public read API (`/api/v1`, #48).
 *
 * Every `/api/v1` response carries a `provenance` block, keyed by source. The
 * block answers one question an outside agent cannot answer for itself: was
 * this value fetched for this request, served from a stored copy, or not
 * obtainable at all — and if not, why.
 *
 * `freshness` has the same three values the UI uses (`lib/market.ts`):
 *   - `live`        fetched from the provider for this request
 *   - `cached`      served from storage; `retrieved_at` says when it was stored
 *   - `unavailable` no value exists; `reason` says what stopped it
 *
 * A route that aggregates several sources gets one entry per source. There is
 * never a single blanket `provenance` for a payload whose sources have
 * different freshness: that would let a fresh price vouch for a stale pool read.
 */
export interface ProvenanceEntry {
  provider: string;
  /** When the value behind this entry was read or stored. Null when unavailable. */
  retrieved_at: string | null;
  freshness: Freshness;
  /** Explicit reason for `unavailable`; null otherwise. */
  reason: string | null;
}

export type Provenance = Record<string, ProvenanceEntry>;

/** Provider label for rows Token Commons itself stores (Takes, registry, verdicts). */
export const REGISTRY_PROVIDER = "token-commons";

/**
 * Provenance for one of our own stored rows. These are attributed records, not
 * provider observations: `retrieved_at` is when this response read the row.
 */
export function registryEntry(retrievedAt: string | null = null): ProvenanceEntry {
  return {
    provider: REGISTRY_PROVIDER,
    retrieved_at: retrievedAt,
    freshness: retrievedAt ? "cached" : "unavailable",
    reason: retrievedAt ? null : "row was not read",
  };
}

export function unavailableEntry(provider: string, reason: string): ProvenanceEntry {
  return { provider, retrieved_at: null, freshness: "unavailable", reason };
}

/** CoinGecko market reads carry their own freshness through `MarketView`. */
export function marketEntry(view: MarketView): ProvenanceEntry {
  // `error` is the provider's reason in both failed-fetch cases: `unavailable`
  // (nothing stored) and `cached` (a stored snapshot served with the failure
  // attached). Passing it through keeps the failure visible either way.
  return {
    provider: "CoinGecko",
    retrieved_at: view.retrievedAt,
    freshness: view.freshness,
    reason: view.error,
  };
}

/** GeckoTerminal on-chain liquidity carries its own freshness through `PoolContextView`. */
export function liquidityEntry(view: PoolContextView): ProvenanceEntry {
  return {
    provider: view.provider,
    retrieved_at: view.retrievedAt,
    freshness: view.freshness,
    reason: view.error,
  };
}

function slug(raw: string): string {
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s.length > 0 ? s.slice(0, 40) : "source";
}

function latestIso(values: (string | null | undefined)[]): string | null {
  let best: number | null = null;
  let out: string | null = null;
  for (const v of values) {
    if (!v) continue;
    const t = Date.parse(v);
    if (!Number.isFinite(t)) continue;
    if (best === null || t > best) {
      best = t;
      out = v;
    }
  }
  return out;
}

/**
 * One entry per publishing source for stored token events.
 *
 * Events are stored rows, so freshness is `cached` and `retrieved_at` is the
 * newest row's own `retrieved_at` — the moment that publisher's item was
 * ingested. When there are no events at all, the caller decides whether the
 * absence is honest emptiness or an unavailable news layer; see
 * `newsProvenance`.
 */
export function eventSources(
  events: readonly TokenEvent[],
  prefix: "events" | "news" = "events",
): Provenance {
  const byProvider = new Map<string, { provider: string; times: (string | null | undefined)[] }>();
  for (const e of events) {
    const key = `${prefix}:${slug(e.source_provider)}`;
    const bucket = byProvider.get(key) ?? { provider: e.source_provider, times: [] };
    bucket.times.push(e.retrieved_at);
    byProvider.set(key, bucket);
  }
  const out: Provenance = {};
  for (const [key, { provider, times }] of byProvider) {
    out[key] = {
      provider,
      retrieved_at: latestIso(times),
      freshness: "cached",
      reason: null,
    };
  }
  return out;
}

/**
 * Provenance for the news layer when a token has no matched events.
 *
 * An empty array is not a value: it could mean "the publisher had nothing to
 * say about this token" or "ingestion has never run here". The stored
 * source-health rows are the only honest way to tell those apart.
 */
export function newsProvenance(
  events: readonly TokenEvent[],
  health: readonly NewsSourceHealthRow[],
): Provenance {
  if (events.length > 0) return eventSources(events, "news");

  if (health.length === 0) {
    return {
      news: unavailableEntry(
        "news-ingest",
        "no news ingestion has run in this deployment, so an empty news list means 'not collected', not 'no news'",
      ),
    };
  }

  const healthy = health.filter((h) => h.status === "ok");
  if (healthy.length === 0) {
    const providers = [...new Set(health.map((h) => h.provider))].join(", ");
    return {
      news: unavailableEntry(
        providers || "news-ingest",
        "every configured news feed last reported an error; see news_source_health for the reason",
      ),
    };
  }

  return {
    news: {
      provider: [...new Set(healthy.map((h) => h.provider))].join(", "),
      retrieved_at: latestIso(healthy.map((h) => h.checked_at)),
      freshness: "cached",
      reason: "ingestion ran successfully and matched no stored headline to this token",
    },
  };
}

/**
 * One entry per evidence provider cited by a Take. Evidence is an attributed
 * claim with a provider stamp; merging them into one entry would let a
 * provider with fresh data cover for one with none.
 */
export function evidenceProvenance(evidence: readonly Evidence[]): Provenance {
  const byProvider = new Map<string, { provider: string; times: (string | null | undefined)[] }>();
  for (const e of evidence) {
    const key = `evidence:${slug(e.provider)}`;
    const bucket = byProvider.get(key) ?? { provider: e.provider, times: [] };
    bucket.times.push(e.retrieved_at ?? null);
    byProvider.set(key, bucket);
  }
  const out: Provenance = {};
  for (const [key, { provider, times }] of byProvider) {
    out[key] = {
      provider,
      retrieved_at: latestIso(times),
      freshness: "cached",
      reason: null,
    };
  }
  if (Object.keys(out).length === 0) {
    out.evidence = unavailableEntry(REGISTRY_PROVIDER, "this Take cites no stored evidence rows");
  }
  return out;
}
