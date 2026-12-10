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

export async function marketForToken(tokenId: string): Promise<MarketView> {
  const token = await getTokenById(tokenId);
  if (!token?.coingecko_id) {
    return {
      payload: null,
      retrievedAt: null,
      freshness: "unavailable",
      error: "token has no CoinGecko id",
    };
  }

  const cached = await latestSnapshotForToken(tokenId);
  if (cached) {
    const age = Date.now() - new Date(cached.retrieved_at).getTime();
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
    const payload = await fetchSnapshot(token.coingecko_id);
    const retrievedAt = new Date().toISOString();
    await insertSnapshot({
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
