import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { MarketSnapshotPayload } from "./coingecko";

/**
 * The captured tokenized-stock dataset the seed is built from.
 *
 * The universe is six Solana tokenized equities plus one crypto token as a
 * long-tail contrast. Their market history came from one CoinGecko capture
 * (`data/tokenized-stocks-capture-2026-12-15.json`), which holds, per token, the
 * daily USD closes with the timestamps CoinGecko reported them, the market row
 * (price, market cap, 24h volume, 24h/7d change), and the top Solana pools with
 * reserves and 24h volume.
 *
 * Two provenance rules follow from that and are enforced here rather than in the
 * seed script:
 *
 *   - `provider` is `CoinGecko` and nothing else. These rows are provider data,
 *     so the old "CoinGecko (demo backfill)" label must not be attached to them;
 *     a fixture label on a real observation is a false statement about where the
 *     number came from.
 *   - `observed_at` is the instant the observation belongs to, and `retrieved_at`
 *     is the capture time. The capture is one retrieval holding 90 daily
 *     observations, so the two are deliberately different numbers and a reader
 *     can tell a three-month-old close from this morning's quote.
 *
 * Pool data in the same file is GeckoTerminal data (it is onchain data even
 * though it arrives over the CoinGecko host), so it is stamped with the
 * GeckoTerminal provider and never with CoinGecko.
 */

export const STOCK_CAPTURE_FILE = "data/tokenized-stocks-capture-2026-12-15.json";

/**
 * The equity each captured wrapper wraps.
 *
 * Two issuers can wrap the same equity at different prices, and naming the
 * underlying is what lets a page find the sibling wrapper and show the basis
 * between them. It lives here, beside the capture it describes, because both the
 * seed and `npm run db:load-capture` write these tokens and a second copy of this
 * map is a second answer to the same question.
 */
export const UNDERLYING_BY_SYMBOL: Record<string, string> = {
  NVDAx: "NVDA",
  NVDAon: "NVDA",
  TSLAx: "TSLA",
  GOOGLx: "GOOGL",
  MSTRx: "MSTR",
  CRCLx: "CRCL",
};

/** The provider that produced the market rows. */
export const CAPTURE_PROVIDER = "CoinGecko";

/** The provider that produced the pool rows, per the attribution guide. */
export const CAPTURE_POOL_PROVIDER = "GeckoTerminal";

const DAY_MS = 86_400_000;

export interface CapturedPool {
  name: string;
  address: string;
  reserveUsd: number | null;
  volume24hUsd: number | null;
  priceChange24h: number | null;
}

export interface CapturedToken {
  symbol: string;
  name: string;
  coingeckoId: string;
  network: string;
  address: string;
  priceUsd: number;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  change24hPct: number | null;
  change7dPct: number | null;
  homepage: string[];
  description: string | null;
  /** `[epoch ms, USD]`, oldest first. */
  dailyCloses: Array<[number, number]>;
  pools: CapturedPool[];
}

export interface StockCapture {
  capturedAt: string;
  provider: string;
  attribution: { market: string; onchain: string };
  notes: string;
  tokens: CapturedToken[];
}

function fail(where: string, why: string): never {
  throw new Error(`stock capture ${where}: ${why}`);
}

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/**
 * Validate a capture document and normalise it into `StockCapture`.
 *
 * It throws with the offending field rather than skipping a token: a universe
 * that silently arrives with five tokens instead of six is a seed that looks
 * fine and is wrong.
 */
export function parseStockCapture(raw: unknown): StockCapture {
  if (typeof raw !== "object" || raw === null) fail("document", "not an object");
  const doc = raw as Record<string, unknown>;
  const capturedAt = str(doc.capturedAt);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(capturedAt) || !Number.isFinite(Date.parse(capturedAt))) {
    fail("capturedAt", `not an ISO timestamp (${JSON.stringify(doc.capturedAt)})`);
  }
  const tokensRaw = Array.isArray(doc.tokens) ? doc.tokens : null;
  if (!tokensRaw || tokensRaw.length === 0) fail("tokens", "no tokens captured");

  const tokens: CapturedToken[] = tokensRaw.map((entry, i) => {
    if (typeof entry !== "object" || entry === null) fail(`tokens[${i}]`, "not an object");
    const t = entry as Record<string, unknown>;
    const symbol = str(t.symbol);
    if (!symbol) fail(`tokens[${i}]`, "missing symbol");
    const address = str(t.address);
    if (!address) fail(`${symbol}.address`, "missing mint address");
    const network = str(t.network);
    if (!network) fail(`${symbol}.network`, "missing network");
    const coingeckoId = str(t.coingeckoId);
    if (!coingeckoId) fail(`${symbol}.coingeckoId`, "missing CoinGecko id");
    const priceUsd = num(t.priceUsd);
    if (priceUsd === null || priceUsd <= 0) fail(`${symbol}.priceUsd`, "not a positive price");

    const closesRaw = Array.isArray(t.dailyCloses) ? t.dailyCloses : [];
    const dailyCloses: Array<[number, number]> = [];
    for (const point of closesRaw) {
      if (!Array.isArray(point) || point.length < 2) fail(`${symbol}.dailyCloses`, "malformed point");
      const ms = num(point[0]);
      const price = num(point[1]);
      if (ms === null || price === null || price <= 0) {
        fail(`${symbol}.dailyCloses`, `point is not [timestamp, positive price]: ${JSON.stringify(point)}`);
      }
      dailyCloses.push([ms, price]);
    }
    dailyCloses.sort((a, b) => a[0] - b[0]);
    if (dailyCloses.length < 8) {
      fail(`${symbol}.dailyCloses`, `only ${dailyCloses.length} points; a 7d change needs at least 8`);
    }

    const poolsRaw = Array.isArray(t.pools) ? t.pools : [];
    const pools: CapturedPool[] = [];
    for (const entryPool of poolsRaw) {
      if (typeof entryPool !== "object" || entryPool === null) continue;
      const p = entryPool as Record<string, unknown>;
      // A failed pool read is recorded in the capture as `{ error }`, which is
      // "no pool data", never a pool with zero liquidity.
      const poolAddress = str(p.address);
      if (!poolAddress) continue;
      pools.push({
        name: str(p.name) || poolAddress,
        address: poolAddress,
        reserveUsd: num(p.reserveUsd),
        volume24hUsd: num(p.volume24hUsd),
        priceChange24h: num(p.priceChange24h),
      });
    }

    return {
      symbol,
      name: str(t.name) || symbol,
      coingeckoId,
      network,
      address,
      priceUsd,
      marketCapUsd: num(t.marketCapUsd),
      volume24hUsd: num(t.volume24hUsd),
      change24hPct: num(t.change24hPct),
      change7dPct: num(t.change7dPct),
      homepage: Array.isArray(t.homepage) ? t.homepage.filter((h): h is string => typeof h === "string") : [],
      description: str(t.description) || null,
      dailyCloses,
      pools,
    };
  });

  const symbols = new Set<string>();
  for (const t of tokens) {
    if (symbols.has(t.symbol)) fail("tokens", `duplicate symbol ${t.symbol}`);
    symbols.add(t.symbol);
  }

  return {
    capturedAt: new Date(capturedAt).toISOString(),
    provider: str(doc.provider) || CAPTURE_PROVIDER,
    attribution: {
      market: str((doc.attribution as Record<string, unknown> | undefined)?.market) || "Data provided by CoinGecko",
      onchain:
        str((doc.attribution as Record<string, unknown> | undefined)?.onchain) ||
        "On-chain data provided by GeckoTerminal",
    },
    notes: str(doc.notes),
    tokens,
  };
}

export function readStockCapture(file: string = STOCK_CAPTURE_FILE): StockCapture {
  const full = path.isAbsolute(file) ? file : path.join(process.cwd(), file);
  if (!fs.existsSync(full)) fail(full, "not found; the seed reads its universe from this file");
  return parseStockCapture(JSON.parse(fs.readFileSync(full, "utf8")));
}

/* ------------------------------------------------------------- snapshots */

/**
 * The id a captured row is stored under.
 *
 * Derived by hashing everything that identifies the row, because the id is what a
 * later load uses to recognise its own work in a database that may also hold rows
 * from other writers. Two properties matter and both are tested:
 *
 *   - **Stable.** The same token, retrieval time and instant produce the same id on
 *     every run, so a reload updates the row it wrote rather than adding a second
 *     copy of it.
 *   - **Distinct.** The instant is part of the hash, so ninety daily closes from one
 *     retrieval are ninety rows. An earlier version of this took the first twelve
 *     characters of the parts joined together, which for one token is the token id
 *     and nothing else: every close of a token shared an id, and a load of 546
 *     snapshots stored six.
 */
export function capturedSnapshotId(tokenId: string, retrievedAt: string, observedAt: string): string {
  return `snap_cap_${createHash("sha256").update([tokenId, retrievedAt, observedAt].join("|")).digest("hex").slice(0, 24)}`;
}

/** The same for a pool snapshot, keyed by the pool address rather than an instant. */
export function capturedPoolId(tokenId: string, retrievedAt: string, poolAddress: string): string {
  return `pool_cap_${createHash("sha256").update([tokenId, retrievedAt, poolAddress].join("|")).digest("hex").slice(0, 24)}`;
}

export interface CapturedSnapshotRow {
  provider: string;
  endpoint: string;
  observedAt: string;
  retrievedAt: string;
  payload: MarketSnapshotPayload;
  priceUsd: number;
  /**
   * The capture's live quote: the last observation, carrying the market row
   * (market cap, volume, provider 24h/7d change). Everything else is a daily
   * close from the same retrieval.
   */
  isQuote: boolean;
}

/**
 * The percent change from the close `lookback` points earlier, or null when the
 * series does not reach back that far. Computed from two stored closes — never
 * interpolated, never estimated.
 */
function changeOver(points: Array<[number, number]>, index: number, lookback: number): number | null {
  const prior = points[index - lookback];
  if (!prior) return null;
  const [priorMs, priorPrice] = prior;
  const [ms, price] = points[index];
  const hours = (ms - priorMs) / 3_600_000;
  const expectedHours = 24 * lookback;
  // The gap has to be the window the label claims: a "7d" change measured across
  // four days, or across nine, is not a 7d change, so it is withheld rather than
  // mislabelled.
  if (!(hours > 0) || Math.abs(hours - expectedHours) > expectedHours * 0.25) return null;
  return ((price - priorPrice) / priorPrice) * 100;
}

/**
 * Turn one captured token into the snapshot rows the seed writes.
 *
 * One retrieval, many observations: `retrieved_at` is the capture time on every
 * row, `observed_at` is the instant each close belongs to. The final row is the
 * capture's live quote and carries the market row; every earlier row carries the
 * close and a 24h/7d change derived from the closes either side of it, with the
 * fields the capture did not observe (market cap, volume, session high/low) left
 * null rather than invented.
 */
export function capturedSnapshotRows(
  token: CapturedToken,
  capturedAt: string,
): CapturedSnapshotRow[] {
  const points = [...token.dailyCloses].sort((a, b) => a[0] - b[0]);
  if (points.length === 0) return [];
  const retrievedAt = new Date(capturedAt).toISOString();
  const rows: CapturedSnapshotRow[] = [];

  for (let i = 0; i < points.length; i++) {
    const [ms, price] = points[i];
    const isQuote = i === points.length - 1;
    const observedAt = new Date(ms).toISOString();

    const payload: MarketSnapshotPayload = {
      id: token.coingeckoId,
      symbol: token.symbol,
      name: token.name,
      current_price: isQuote ? token.priceUsd : price,
      market_cap: isQuote ? token.marketCapUsd : null,
      market_cap_rank: null,
      fully_diluted_valuation: null,
      total_volume: isQuote ? token.volume24hUsd : null,
      high_24h: null,
      low_24h: null,
      price_change_percentage_24h: isQuote ? token.change24hPct : changeOver(points, i, 1),
      price_change_percentage_7d_in_currency: isQuote ? token.change7dPct : changeOver(points, i, 7),
      circulating_supply: null,
      total_supply: null,
      max_supply: null,
      ath: null,
      ath_change_percentage: null,
      last_updated: observedAt,
    };

    rows.push({
      provider: CAPTURE_PROVIDER,
      endpoint: `/coins/${token.coingeckoId}/market_chart?vs_currency=usd&days=90`,
      observedAt,
      retrievedAt,
      payload,
      priceUsd: payload.current_price ?? price,
      isQuote,
    });
  }

  return rows;
}

/** The last daily close in the capture, which the live quote sits after. */
export function lastCloseMs(token: CapturedToken): number | null {
  const points = [...token.dailyCloses].sort((a, b) => a[0] - b[0]);
  return points.length > 0 ? points[points.length - 1][0] : null;
}

/** True when the capture's closes are one per UTC day, oldest first. */
export function isDailySeries(token: CapturedToken): boolean {
  const points = [...token.dailyCloses].sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < points.length; i++) {
    const gap = points[i][0] - points[i - 1][0];
    // The last point is the live quote, so it may sit inside the final day.
    const isFinal = i === points.length - 1;
    if (isFinal ? gap <= 0 || gap > DAY_MS : gap !== DAY_MS) return false;
  }
  return true;
}
