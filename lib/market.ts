import { fetchPriceSeries, fetchSnapshot, type MarketSnapshotPayload, type PricePoint } from "./coingecko";
import { query } from "./db";
import { marketPopulation } from "./market-population";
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
  /**
   * The record the payload belongs to: the stored row's provider and endpoint,
   * or the provider and endpoint a live read used. A caller that compares this
   * read with another observation needs it to tell a fixture from a provider
   * read, so a change is never printed across that seam.
   */
  provider?: string;
  endpoint?: string | null;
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
      provider: "CoinGecko",
      endpoint: null,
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
        provider: cached.provider,
        endpoint: cached.source_endpoint,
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
    return {
      payload,
      retrievedAt,
      freshness: "live",
      error: null,
      provider: "CoinGecko",
      endpoint: `/coins/markets?ids=${token.coingecko_id}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (cached) {
      return {
        payload: parseJsonColumn<MarketSnapshotPayload>(cached.payload_json),
        retrievedAt: cached.retrieved_at,
        freshness: "cached",
        error: message,
        provider: cached.provider,
        endpoint: cached.source_endpoint,
      };
    }
    return {
      payload: null,
      retrievedAt: null,
      freshness: "unavailable",
      error: message,
      provider: "CoinGecko",
      endpoint: null,
    };
  }
}

export interface PriceSeriesView {
  series: PricePoint[];
  /**
   * Where the line came from. `provider` is a read made now; `stored` is the
   * observations already in `market_snapshots`, drawn because the provider did
   * not answer. A stored series is a record of past observations, never a
   * current price, and the page says so.
   */
  source: "provider" | "stored" | "none";
  /** The provider's failure, kept even when a stored series is drawn in its place. */
  error: string | null;
  /** Oldest observation in a stored series, so a reader can see the window it covers. */
  observedFrom: string | null;
  /**
   * Generated observations left out of a stored series because a provider read
   * follows them. Joining the two records would draw a move that neither
   * contains, so the line is drawn from the newest record only.
   */
  fixtureObservationsDropped: number;
}

const DAY_MS = 86_400_000;

export interface PriceSeriesDeps {
  getTokenById: typeof getTokenById;
  fetchPriceSeries: typeof fetchPriceSeries;
  storedPrices: (tokenId: string, sinceIso: string) => Promise<(PricePoint & { fixture?: boolean })[]>;
  now: () => number;
}

/**
 * The stored closes for a token, oldest first, mapped to `{t, p}` points.
 * Snapshots without a price or an observation time are skipped rather than
 * interpolated: a gap in the record stays a gap.
 */
async function storedPricePoints(
  tokenId: string,
  sinceIso: string,
): Promise<(PricePoint & { fixture: boolean })[]> {
  const rows = await query<{
    observed_at: string | Date;
    payload_json: unknown;
    provider: string;
    source_endpoint: string;
  }>(
    `SELECT observed_at, payload_json, provider, source_endpoint
       FROM market_snapshots
      WHERE token_id = $1 AND observed_at IS NOT NULL AND observed_at >= $2
      ORDER BY observed_at ASC`,
    [tokenId, sinceIso],
  );
  const points: (PricePoint & { fixture: boolean })[] = [];
  for (const row of rows) {
    const payload = parseJsonColumn<MarketSnapshotPayload>(row.payload_json);
    const price = payload?.current_price;
    if (typeof price !== "number" || !Number.isFinite(price)) continue;
    const t = row.observed_at instanceof Date ? row.observed_at.getTime() : Date.parse(String(row.observed_at));
    if (!Number.isFinite(t)) continue;
    points.push({
      t,
      p: price,
      fixture: marketPopulation({ provider: row.provider, endpoint: row.source_endpoint }) === "fixture",
    });
  }
  return points;
}

export const defaultPriceSeriesDeps: PriceSeriesDeps = {
  getTokenById,
  fetchPriceSeries,
  storedPrices: storedPricePoints,
  now: () => Date.now(),
};

/**
 * A price series for a chart, with an honest fallback.
 *
 * The provider read comes first. When it fails, the observations already stored
 * for the token are drawn instead of an empty box — a tokenized stock holds
 * three months of captured closes, and refusing to draw them because a rate
 * limit answered would hide data the page already has. The caller is told which
 * of the two it got, so the line can never be presented as a live read.
 */
export async function priceSeriesForToken(
  tokenId: string,
  days: number,
  deps: PriceSeriesDeps = defaultPriceSeriesDeps,
): Promise<PriceSeriesView> {
  const token = await deps.getTokenById(tokenId);
  if (!token?.coingecko_id) {
    return {
      series: [],
      source: "none",
      error: "token has no CoinGecko id",
      observedFrom: null,
      fixtureObservationsDropped: 0,
    };
  }
  try {
    const series = await deps.fetchPriceSeries(token.coingecko_id, days);
    if (series.length >= 2) {
      return {
        series,
        source: "provider",
        error: null,
        observedFrom: null,
        fixtureObservationsDropped: 0,
      };
    }
    throw new Error("provider returned fewer than two points");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const since = new Date(deps.now() - days * DAY_MS).toISOString();
    const stored = await deps.storedPrices(tokenId, since);
    // A stored line is drawn from one record. If a provider read follows a run
    // of generated observations, the generated ones are left out: a line
    // through both would show a fall that never happened, and the chart that
    // plots the full history marks the seam instead.
    const lastFixture = stored.length > 0 ? stored[stored.length - 1].fixture === true : false;
    const kept = lastFixture ? stored : stored.filter((point) => point.fixture !== true);
    const dropped = stored.length - kept.length;
    if (kept.length >= 2) {
      return {
        series: kept.map(({ t, p }) => ({ t, p })),
        source: "stored",
        error: message,
        observedFrom: new Date(kept[0].t).toISOString(),
        fixtureObservationsDropped: dropped,
      };
    }
    return {
      series: [],
      source: "none",
      error: message,
      observedFrom: null,
      fixtureObservationsDropped: dropped,
    };
  }
}
