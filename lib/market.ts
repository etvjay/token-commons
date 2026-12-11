import { fetchPriceSeries, fetchSnapshot, type MarketSnapshotPayload, type PricePoint } from "./coingecko";
import { getTokenById, insertSnapshot, latestSnapshotForToken, parseJsonColumn } from "./repo";

/**
 * Market reads for the UI.
 *
 * Freshness is explicit: a value is either live (just fetched), cached (a stored
 * snapshot, with its retrieval time), or unavailable. The UI must never render
 * a stale number as if it were current.
 */

export type Freshness = "live" | "cached" | "unavailable";

export interface MarketView {
  payload: MarketSnapshotPayload | null;
  retrievedAt: string | null;
  freshness: Freshness;
  error: string | null;
}

const CACHE_TTL_MS = 60_000;

/**
 * The I/O this module performs, injectable so the honesty rules can be tested
 * without a database or a network — the same seam `runAgent` uses for its model
 * adapter. Production always uses the defaults.
 */
export interface MarketDeps {
  getTokenById: typeof getTokenById;
  latestSnapshotForToken: typeof latestSnapshotForToken;
  insertSnapshot: typeof insertSnapshot;
  fetchSnapshot: typeof fetchSnapshot;
  now: () => number;
}

export const defaultMarketDeps: MarketDeps = {
  getTokenById,
  latestSnapshotForToken,
  insertSnapshot,
  fetchSnapshot,
  now: () => Date.now(),
};

export async function marketForToken(
  tokenId: string,
  deps: MarketDeps = defaultMarketDeps,
): Promise<MarketView> {
  const token = await deps.getTokenById(tokenId);
  if (!token?.coingecko_id) {
    return {
      payload: null,
      retrievedAt: null,
      freshness: "unavailable",
      error: "token has no CoinGecko id",
    };
  }

  const cached = await deps.latestSnapshotForToken(tokenId);
  if (cached) {
    const age = deps.now() - new Date(cached.retrieved_at).getTime();
    if (age < CACHE_TTL_MS) {
      return {
        payload: parseJsonColumn<MarketSnapshotPayload>(cached.payload_json),
        retrievedAt: cached.retrieved_at,
        freshness: "cached",
        error: null,
      };
    }
  }

  try {
    const payload = await deps.fetchSnapshot(token.coingecko_id);
    const retrievedAt = new Date(deps.now()).toISOString();
    await deps.insertSnapshot({
      tokenId,
      provider: "CoinGecko",
      payload,
      observedAt: payload.last_updated,
      endpoint: `/coins/markets?ids=${token.coingecko_id}`,
    });
    return { payload, retrievedAt, freshness: "live", error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (cached) {
      return {
        payload: parseJsonColumn<MarketSnapshotPayload>(cached.payload_json),
        retrievedAt: cached.retrieved_at,
        freshness: "cached",
        error: message,
      };
    }
    return { payload: null, retrievedAt: null, freshness: "unavailable", error: message };
  }
}

export async function priceSeriesForToken(
  tokenId: string,
  days: number,
): Promise<{ series: PricePoint[]; error: string | null }> {
  const token = await getTokenById(tokenId);
  if (!token?.coingecko_id) return { series: [], error: "token has no CoinGecko id" };
  try {
    const series = await fetchPriceSeries(token.coingecko_id, days);
    return { series, error: null };
  } catch (err) {
    return { series: [], error: err instanceof Error ? err.message : String(err) };
  }
}
