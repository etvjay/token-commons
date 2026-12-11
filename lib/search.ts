import {
  fetchSolanaPlatformIndex,
  getJson,
  type PlatformIndexEntry,
} from "./coingecko";
import { searchLocalTokens } from "./repo";
import { TEST_MINT_ADDRESS, TEST_TOKEN_NAME, TEST_TOKEN_SYMBOL } from "./swap-config";

/**
 * Token search across the local registry and CoinGecko (§9 item 2).
 *
 * Every result carries a network and a mint address. A ticker is never an
 * identifier (§11): a CoinGecko candidate is shown only when it resolves to a
 * Solana mint, and the number dropped for having no mint is reported so the
 * omission is visible rather than silent.
 *
 * Search does not write. Registering every candidate would grow the registry
 * with whatever a keystroke matched; a token is registered only when someone
 * actually opens it (`resolveTokenForPage`).
 *
 * Resolution uses one cached `/coins/list?include_platform=true` read rather
 * than a request per candidate, because the demo tier rate-limits per-coin
 * lookups hard enough that a symbol search would otherwise return nothing.
 */

export interface TokenSearchResult {
  /** Present only when the token is already in the local registry. */
  tokenId: string | null;
  network: string;
  address: string;
  symbol: string;
  name: string;
  coingeckoId: string | null;
  marketCapRank: number | null;
  isDemo: boolean;
  /** Which index produced this row. */
  match: "registry" | "coingecko";
  /** The query was this exact mint address. */
  exactAddress: boolean;
  /** The query was this token's exact ticker. */
  exactSymbol: boolean;
}

export interface SearchDegradation {
  source: string;
  error: string;
}

export interface TokenSearchPayload {
  query: string;
  results: TokenSearchResult[];
  /** Candidates seen but not shown because they resolve to no Solana mint. */
  droppedUnresolved: number;
  degraded: SearchDegradation[];
  retrievedAt: string;
}

const BASE58_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Process-level memo so a burst of keystrokes does not refetch the index. */
let indexCache: { at: number; entries: PlatformIndexEntry[] } | null = null;
const INDEX_TTL_MS = 60 * 60 * 1000;

async function solanaIndex(): Promise<PlatformIndexEntry[]> {
  if (indexCache && Date.now() - indexCache.at < INDEX_TTL_MS) return indexCache.entries;
  const entries = await fetchSolanaPlatformIndex();
  indexCache = { at: Date.now(), entries };
  return entries;
}

/** Fallback ranker when the ranked search endpoint is unavailable. */
function scanIndex(index: PlatformIndexEntry[], q: string, limit = 6): PlatformIndexEntry[] {
  const term = q.toLowerCase();
  const scored: Array<{ e: PlatformIndexEntry; score: number }> = [];
  for (const e of index) {
    const sym = e.symbol.toLowerCase();
    const name = e.name.toLowerCase();
    if (sym === term) scored.push({ e, score: 0 });
    else if (sym.startsWith(term)) scored.push({ e, score: 1 });
    else if (name === term) scored.push({ e, score: 2 });
    else if (name.startsWith(term)) scored.push({ e, score: 3 });
    else if (sym.includes(term) || name.includes(term)) scored.push({ e, score: 4 });
  }
  scored.sort((a, b) => a.score - b.score || a.e.symbol.length - b.e.symbol.length);
  return scored.slice(0, limit).map((s) => s.e);
}

export async function searchTokens(q: string): Promise<TokenSearchPayload> {
  const query = q.trim().slice(0, 80);
  const degraded: SearchDegradation[] = [];
  const retrievedAt = new Date().toISOString();
  const normalized = query.toUpperCase();

  if (!query) {
    return { query, results: [], droppedUnresolved: 0, degraded, retrievedAt };
  }

  const local = await searchLocalTokens(query, 8);
  const results: TokenSearchResult[] = local.map((t) => ({
    tokenId: t.id,
    network: t.network,
    address: t.address,
    symbol: t.symbol,
    name: t.name,
    coingeckoId: t.coingecko_id,
    marketCapRank: null,
    isDemo: t.is_demo,
    match: "registry",
    exactAddress: t.address === query,
    exactSymbol: t.symbol.toUpperCase() === normalized,
  }));
  const known = new Set(results.map((r) => r.address));

  let index: PlatformIndexEntry[] | null = null;
  try {
    index = await solanaIndex();
  } catch (err) {
    degraded.push({
      source: "CoinGecko coin list",
      error:
        err instanceof Error && err.message.includes("429")
          ? "CoinGecko is rate-limiting external search — registry matches only"
          : err instanceof Error
            ? err.message.slice(0, 140)
            : String(err),
    });
  }

  let droppedUnresolved = 0;

  if (BASE58_ADDRESS.test(query)) {
    const hit = index?.find((e) => e.address === query);
    if (hit && !known.has(hit.address)) {
      known.add(hit.address);
      results.unshift(fromIndex(hit, true));
    }
  } else if (index) {
    const ranked: Array<{ entry: PlatformIndexEntry; rank: number | null }> = [];
    try {
      const json = await getJson<{
        coins?: Array<{ id: string; market_cap_rank?: number | null }>;
      }>(`/search?query=${encodeURIComponent(query)}`, 120);
      const byId = new Map(index.map((e) => [e.id, e]));
      for (const coin of (json.coins ?? []).slice(0, 20)) {
        const entry = byId.get(coin.id);
        if (entry) ranked.push({ entry, rank: coin.market_cap_rank ?? null });
        else droppedUnresolved += 1;
      }
    } catch (err) {
      degraded.push({
        source: "CoinGecko search",
        error:
          err instanceof Error && err.message.includes("429")
            ? "CoinGecko ranked search is rate-limited — using the cached Solana index"
            : err instanceof Error
              ? err.message.slice(0, 140)
              : String(err),
      });
      for (const entry of scanIndex(index, query, 6)) ranked.push({ entry, rank: null });
    }

    if (ranked.length === 0 && !degraded.some((d) => d.source === "CoinGecko search")) {
      for (const entry of scanIndex(index, query, 6)) ranked.push({ entry, rank: null });
    }

    for (const { entry, rank } of ranked.slice(0, 8)) {
      if (known.has(entry.address)) continue;
      known.add(entry.address);
      results.push({ ...fromIndex(entry, entry.address === query), marketCapRank: rank });
    }
  }

  // Exact mint, then exact ticker, then ranked by market cap (unknown last).
  results.sort((a, b) => {
    if (a.exactAddress !== b.exactAddress) return a.exactAddress ? -1 : 1;
    if (a.exactSymbol !== b.exactSymbol) return a.exactSymbol ? -1 : 1;
    const ra = a.marketCapRank ?? Number.MAX_SAFE_INTEGER;
    const rb = b.marketCapRank ?? Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });

  return { query, results, droppedUnresolved, degraded, retrievedAt };
}

function fromIndex(e: PlatformIndexEntry, exactAddress: boolean): TokenSearchResult {
  return {
    tokenId: null,
    network: "solana-mainnet-beta",
    address: e.address,
    symbol: e.symbol,
    name: e.name,
    coingeckoId: e.id,
    marketCapRank: null,
    isDemo: false,
    match: "coingecko",
    exactAddress,
    exactSymbol: false,
  };
}

/**
 * Resolve a token page request, registering the token on first visit.
 *
 * A search result must open; the registry is a cache of tokens someone has
 * actually looked at, not a gate. Unknown mints are resolved from CoinGecko's
 * contract endpoint (one call) and only then persisted. If that lookup fails
 * the page 404s rather than inventing metadata.
 */
export async function resolveTokenForPage(
  network: string,
  address: string,
): Promise<import("./types").Token | null> {
  const { getToken, upsertToken } = await import("./repo");
  const existing = await getToken(network, address);
  if (existing) return existing;

  // The devnet pool's token has no CoinGecko id and no mainnet listing, so it is
  // registered from the known mint rather than resolved from an index. It is
  // marked `is_demo` and its metadata_source says where it came from: this is
  // the token the swap panel trades, and it is only ever presented that way.
  if (network === "solana-devnet" && address === TEST_MINT_ADDRESS) {
    return upsertToken({
      network,
      address,
      symbol: TEST_TOKEN_SYMBOL,
      name: TEST_TOKEN_NAME,
      coingecko_id: null,
      decimals: null,
      metadata_source: "devnet-cpmm-pool",
      is_demo: true,
    });
  }

  if (network !== "solana-mainnet-beta") return null;

  try {
    const coin = await getJson<{
      id?: string;
      name?: string;
      symbol?: string;
      platforms?: Record<string, string>;
      detail_platforms?: Record<string, { decimal_place?: number | null }>;
    }>(`/coins/solana/contract/${encodeURIComponent(address)}`, 300);
    if (!coin?.id || coin.platforms?.solana !== address) return null;
    return upsertToken({
      network,
      address,
      symbol: (coin.symbol ?? "?").toUpperCase(),
      name: coin.name ?? address,
      coingecko_id: coin.id,
      decimals: coin.detail_platforms?.solana?.decimal_place ?? null,
      metadata_source: "coingecko",
    });
  } catch {
    return null;
  }
}
