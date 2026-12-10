import { getToken, listEventsForToken, listRecentSnapshots, listRootTakesForToken, parseJsonColumn } from "./repo";
import { marketForToken, type Freshness } from "./market";
import type { MarketSnapshotPayload } from "./coingecko";
import type { TakeWithMeta, Token, TokenEvent } from "./types";

/**
 * The token feed: market context, sourced events, and every root Take (§8).
 *
 * Three rules shape this payload:
 *   - A snapshot is an observation at a retrieval time, never "now". Each one
 *     carries its provider, retrieval time, and age so the UI can refuse to
 *     present an old number as current.
 *   - Events are only what an integrated source actually reported. There is no
 *     generated commentary here.
 *   - Every root Take is returned. Competitors are not merged into one
 *     canonical Take, and challenge/fork counts are display metadata only —
 *     they are never a truth or accuracy signal (D-011, §4).
 */

export type FeedSort = "latest" | "active";

export interface MarketUpdate {
  snapshotId: string;
  provider: string;
  sourceEndpoint: string;
  retrievedAt: string;
  observedAt: string | null;
  ageSeconds: number;
  stale: boolean;
  priceUsd: number | null;
  change24hPct: number | null;
  volume24hUsd: number | null;
  marketCapUsd: number | null;
}

export type FeedItem =
  | { kind: "token_event"; at: string; event: TokenEvent }
  | { kind: "market_update"; at: string; update: MarketUpdate }
  | { kind: "take"; at: string; take: TakeWithMeta };

export interface TokenFeedPayload {
  token: Token;
  sort: FeedSort;
  generatedAt: string;
  market: {
    provider: string;
    retrievedAt: string | null;
    freshness: Freshness;
    error: string | null;
    priceUsd: number | null;
    change24hPct: number | null;
    change7dPct: number | null;
    volume24hUsd: number | null;
    marketCapUsd: number | null;
    observedAt: string | null;
  };
  marketUpdates: MarketUpdate[];
  events: TokenEvent[];
  takes: TakeWithMeta[];
  timeline: FeedItem[];
  counts: {
    rootTakes: number;
    events: number;
    marketUpdates: number;
    /** Display metadata, explicitly not a truth score. */
    challenges: number;
    forks: number;
    endorsements: number;
  };
  /** How provisional data is labelled in this payload. */
  dataNotes: string[];
}

/** A snapshot older than this is reported as stale rather than current. */
export const STALE_AFTER_SECONDS = 15 * 60;

function toMarketUpdate(
  snapshot: Awaited<ReturnType<typeof listRecentSnapshots>>[number],
  now: number,
): MarketUpdate {
  const payload = parseJsonColumn<MarketSnapshotPayload>(snapshot.payload_json);
  const ageSeconds = Math.max(0, Math.round((now - new Date(snapshot.retrieved_at).getTime()) / 1000));
  return {
    snapshotId: snapshot.id,
    provider: snapshot.provider,
    sourceEndpoint: snapshot.source_endpoint,
    retrievedAt: snapshot.retrieved_at,
    observedAt: snapshot.observed_at,
    ageSeconds,
    stale: ageSeconds > STALE_AFTER_SECONDS,
    priceUsd: payload?.current_price ?? null,
    change24hPct: payload?.price_change_percentage_24h ?? null,
    volume24hUsd: payload?.total_volume ?? null,
    marketCapUsd: payload?.market_cap ?? null,
  };
}

export async function buildTokenFeed(
  network: string,
  address: string,
  sort: FeedSort,
): Promise<TokenFeedPayload | null> {
  const token = await getToken(network, address);
  if (!token) return null;

  const [market, snapshots, events, takes] = await Promise.all([
    marketForToken(token.id),
    listRecentSnapshots(token.id, 12),
    listEventsForToken(token.id, 50),
    listRootTakesForToken(token.id),
  ]);

  const now = Date.now();
  const marketUpdates = snapshots.map((s) => toMarketUpdate(s, now)).sort(
    (a, b) => new Date(b.retrievedAt).getTime() - new Date(a.retrievedAt).getTime(),
  );

  const sortedTakes =
    sort === "active"
      ? [...takes].sort(
          (a, b) =>
            new Date(b.last_activity_at).getTime() - new Date(a.last_activity_at).getTime() ||
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
        )
      : takes; // repository already returns newest first

  const timeline: FeedItem[] = [
    ...events.map((e) => ({
      kind: "token_event" as const,
      at: e.occurred_at ?? e.published_at ?? e.retrieved_at,
      event: e,
    })),
    ...marketUpdates.map((u) => ({ kind: "market_update" as const, at: u.retrievedAt, update: u })),
    ...sortedTakes.map((t) => ({ kind: "take" as const, at: t.created_at, take: t })),
  ];

  // Latest: one chronological stream. Active: Takes first, ranked by the
  // recency of real activity, then the sourced context behind them.
  timeline.sort((a, b) => {
    if (sort === "active" && a.kind !== b.kind) {
      const rank = (k: FeedItem["kind"]) => (k === "take" ? 0 : k === "token_event" ? 1 : 2);
      return rank(a.kind) - rank(b.kind);
    }
    return new Date(b.at).getTime() - new Date(a.at).getTime();
  });

  const dataNotes = [
    "Challenge, fork, and endorsement counts are display metadata, not truth or accuracy scores.",
    `Market snapshots older than ${Math.round(STALE_AFTER_SECONDS / 60)} minutes are labelled stale and are not presented as current.`,
  ];
  if (events.some((e) => e.is_demo)) dataNotes.push("Rows marked demo are fixtures, not observed events.");

  return {
    token,
    sort,
    generatedAt: new Date(now).toISOString(),
    market: {
      provider: "CoinGecko",
      retrievedAt: market.retrievedAt,
      freshness: market.freshness,
      error: market.error,
      priceUsd: market.payload?.current_price ?? null,
      change24hPct: market.payload?.price_change_percentage_24h ?? null,
      change7dPct: market.payload?.price_change_percentage_7d_in_currency ?? null,
      volume24hUsd: market.payload?.total_volume ?? null,
      marketCapUsd: market.payload?.market_cap ?? null,
      observedAt: market.payload?.last_updated ?? null,
    },
    marketUpdates,
    events,
    takes: sortedTakes,
    timeline,
    counts: {
      rootTakes: takes.length,
      events: events.length,
      marketUpdates: marketUpdates.length,
      challenges: takes.reduce((n, t) => n + t.challenge_count, 0),
      forks: takes.reduce((n, t) => n + t.fork_count, 0),
      endorsements: takes.reduce((n, t) => n + t.endorsement_count, 0),
    },
    dataNotes,
  };
}
