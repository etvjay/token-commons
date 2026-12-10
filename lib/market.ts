import { fetchPriceSeries, fetchSnapshot, type MarketSnapshotPayload, type PricePoint } from "./coingecko";
import { getToken, insertSnapshot, latestSnapshotForToken } from "./repo";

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
  const token = getTokenById(tokenId);
  if (!token?.coingecko_id) {
    return { payload: null, retrievedAt: null, freshness: "unavailable", error: "token has no CoinGecko id" };
  }

  const cached = latestSnapshotForToken(tokenId);
  if (cached) {
    const age = Date.now() - new Date(cached.retrieved_at).getTime();
    if (age < CACHE_TTL_MS) {
      return {
        payload: JSON.parse(cached.payload_json) as MarketSnapshotPayload,
        retrievedAt: cached.retrieved_at,
        freshness: "cached",
        error: null,
      };
    }
  }

  try {
    const payload = await fetchSnapshot(token.coingecko_id);
    const retrievedAt = new Date().toISOString();
    insertSnapshot({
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
        payload: JSON.parse(cached.payload_json) as MarketSnapshotPayload,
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
  const token = getTokenById(tokenId);
  if (!token?.coingecko_id) return { series: [], error: "token has no CoinGecko id" };
  try {
    const series = await fetchPriceSeries(token.coingecko_id, days);
    return { series, error: null };
  } catch (err) {
    return { series: [], error: err instanceof Error ? err.message : String(err) };
  }
}

function getTokenById(tokenId: string) {
  const row = require("./db")
    .db()
    .prepare("SELECT * FROM tokens WHERE id = ?")
    .get(tokenId) as { id: string; coingecko_id: string | null } | undefined;
  return row;
}
