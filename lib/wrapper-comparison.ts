import type { MarketSnapshotPayload } from "./coingecko";
import { query } from "./db";
import { parseJsonColumn } from "./repo";
import type { Token } from "./types";
import {
  buildWrapperComparison,
  isTokenizedEquity,
  type WrapperComparison,
  type WrapperQuote,
} from "./tokenized-equity";

/**
 * The server-side read behind `EquityWrapperCompare`.
 *
 * Kept out of `lib/tokenized-equity.ts` on purpose: that module holds the
 * wording and the basis maths, and it is imported by client components. This one
 * touches the database, so it may only be imported from a server surface.
 *
 * The query reads each wrapper's latest stored price. `observed_at` breaks the
 * tie on `retrieved_at` because the seeded capture stores 90 daily closes and one
 * live quote under a single retrieval time — ordering on the retrieval alone
 * could hand back a three-month-old close as the current price.
 */
interface TokenSnapshotRow {
  symbol: string;
  name: string;
  underlying_symbol: string | null;
  payload_json: unknown;
  /** timestamptz comes back as a `Date` from pg, not a string. */
  observed_at: string | Date | null;
  retrieved_at: string | Date;
}

function toIso(v: string | Date | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

/**
 * The wrappers over the same equity as `token`, with each one's latest stored
 * price. Null when the token is not a tokenized equity or has no sibling.
 */
export async function wrapperComparisonForToken(
  token: Pick<Token, "symbol" | "asset_class" | "underlying_symbol">,
): Promise<WrapperComparison | null> {
  if (!isTokenizedEquity(token)) return null;
  const underlying = token.underlying_symbol?.trim() ?? null;
  if (!underlying) return null;

  const rows = await query<TokenSnapshotRow>(
    `SELECT k.symbol, k.name, k.underlying_symbol, s.payload_json, s.observed_at, s.retrieved_at
       FROM tokens k
       JOIN LATERAL (
         SELECT payload_json, observed_at, retrieved_at
           FROM market_snapshots
          WHERE token_id = k.id
          ORDER BY retrieved_at DESC, observed_at DESC NULLS LAST
          LIMIT 1
       ) s ON true
      WHERE k.asset_class = 'tokenized_equity' AND k.underlying_symbol = $1
      ORDER BY k.symbol ASC`,
    [underlying],
  );

  const quotes: WrapperQuote[] = [];
  for (const row of rows) {
    const payload = parseJsonColumn<MarketSnapshotPayload>(row.payload_json);
    const priceUsd = payload?.current_price;
    if (typeof priceUsd !== "number" || !Number.isFinite(priceUsd)) continue;
    quotes.push({
      symbol: row.symbol,
      name: row.name,
      priceUsd,
      observedAt: toIso(row.observed_at),
      retrievedAt: toIso(row.retrieved_at)!,
    });
  }

  return buildWrapperComparison(underlying, quotes, token.symbol);
}
