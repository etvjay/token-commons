import type { AssetClass, Token } from "./types";

/**
 * What a tokenized equity's numbers mean.
 *
 * A tokenized stock trades on-chain **24 hours a day**; the equity it wraps only
 * changes price in US session hours (09:30–16:00 ET, weekdays). Two consequences
 * this module exists to keep honest:
 *
 *   1. A "24h change" or a "daily close" on a stock token is measured on the
 *      on-chain clock, not on an equity session. Calling it a day's move in the
 *      equity would be a claim the data does not support, so every surface that
 *      prints one also says which window it measures and what the underlying does.
 *   2. Two issuers can wrap the same equity — NVDAx and NVDAon both wrap NVDA —
 *      and they do not trade at the same price. The gap is a *wrapper basis*
 *      between two tokens, not a disagreement about the equity, and neither
 *      token is "the" share price. The app shows the basis instead of implying
 *      the two are equal or that a token price is an equity price.
 *
 * Nothing here fetches a provider: the wording and the basis are derived from
 * stored CoinGecko observations.
 */

export const TOKENIZED_EQUITY: AssetClass = "tokenized_equity";
export const CRYPTO: AssetClass = "crypto";

/** The window the underlying equity actually trades. */
export const US_MARKET_SESSION = "09:30–16:00 ET";

/** The clock an on-chain daily change is measured on. */
export const ONCHAIN_DAY_CLOCK = "00:00 to 00:00 UTC";

export function assetClassOf(token: Pick<Token, "asset_class">): AssetClass {
  return token.asset_class === TOKENIZED_EQUITY ? TOKENIZED_EQUITY : CRYPTO;
}

export function isTokenizedEquity(token: Pick<Token, "asset_class">): boolean {
  return assetClassOf(token) === TOKENIZED_EQUITY;
}

/**
 * The label a daily change carries on screen. A stock token's move is on the
 * on-chain clock and says so; a crypto token's is unchanged.
 */
export function dailyChangeLabel(
  token: Pick<Token, "asset_class">,
  window: "24h" | "7d",
): string {
  return isTokenizedEquity(token) ? `${window} on-chain` : window;
}

function underlyingOf(token: Pick<Token, "symbol" | "underlying_symbol">): string {
  const underlying = token.underlying_symbol?.trim();
  return underlying && underlying.length > 0 ? underlying : token.symbol;
}

/**
 * The sentence a stock token's surface must carry wherever a daily change or
 * close is shown: which window the number measures, and what the underlying
 * does in that same window. Null for a token with no second clock.
 */
export function marketHoursNote(
  token: Pick<Token, "symbol" | "underlying_symbol" | "asset_class">,
): string | null {
  if (!isTokenizedEquity(token)) return null;
  const underlying = underlyingOf(token);
  return (
    `${token.symbol} trades on-chain 24 hours a day, so the 24h change and every ` +
    `daily close here are measured on the on-chain clock (${ONCHAIN_DAY_CLOCK}), ` +
    `not on an equity session. ${underlying} shares only trade in US market hours, ` +
    `${US_MARKET_SESSION} on market days, and sit still while the token keeps ` +
    `trading. The token price is not the share price — it can trade at a premium ` +
    `or a discount to it.`
  );
}

/**
 * The same disclosure for a list that mixes asset classes, where there is no
 * single symbol to name.
 */
export const LIST_MARKET_HOURS_NOTE =
  `Tokenized stocks trade on-chain 24 hours a day, so a 24h change on one is ` +
  `measured on the on-chain clock (${ONCHAIN_DAY_CLOCK}), not on an equity ` +
  `session: the shares they wrap only trade in US market hours, ${US_MARKET_SESSION} ` +
  `on market days. A token price is not the share price — it can trade at a ` +
  `premium or a discount to it.`;

/** The same disclosure, short enough for one timeline row. */
export function onchainCloseNote(
  token: Pick<Token, "symbol" | "underlying_symbol" | "asset_class">,
): string | null {
  if (!isTokenizedEquity(token)) return null;
  const underlying = underlyingOf(token);
  return (
    `on-chain observation — ${token.symbol} trades 24 hours a day, while ${underlying} ` +
    `shares only trade ${US_MARKET_SESSION} on market days`
  );
}

/* ---------------------------------------------------------- wrapper basis */

export interface WrapperQuote {
  symbol: string;
  name: string;
  priceUsd: number;
  observedAt: string | null;
  retrievedAt: string;
}

/**
 * How far `a` sits from `b`, in percent of `b`. Negative means `a` is cheaper.
 * Two observed prices in, one signed number out — never a provider estimate.
 */
export function wrapperBasisPct(aPriceUsd: number, bPriceUsd: number): number | null {
  if (!Number.isFinite(aPriceUsd) || !Number.isFinite(bPriceUsd) || bPriceUsd <= 0) return null;
  return ((aPriceUsd - bPriceUsd) / bPriceUsd) * 100;
}

/** Below this the two wrappers are described as level rather than above/below. */
const LEVEL_BASIS_PCT = 0.005;

/** `NVDAx trades 0.31% below NVDAon` — the direction is read off the sign. */
export function wrapperBasisSentence(
  a: Pick<WrapperQuote, "symbol" | "priceUsd">,
  b: Pick<WrapperQuote, "symbol" | "priceUsd">,
): string {
  const pct = wrapperBasisPct(a.priceUsd, b.priceUsd);
  if (pct === null) return `${a.symbol} and ${b.symbol} cannot be compared on the stored prices`;
  if (Math.abs(pct) < LEVEL_BASIS_PCT) return `${a.symbol} trades level with ${b.symbol}`;
  return `${a.symbol} trades ${Math.abs(pct).toFixed(2)}% ${pct < 0 ? "below" : "above"} ${b.symbol}`;
}

/**
 * What the gap is, in words: a basis between two issuers' tokens over the same
 * shares, not a second opinion about the equity and not a share price.
 */
export function wrapperBasisNote(
  a: Pick<WrapperQuote, "symbol">,
  b: Pick<WrapperQuote, "symbol">,
  underlying: string | null,
): string {
  const equity = underlying && underlying.trim().length > 0 ? `${underlying} shares` : "the same shares";
  return (
    `${a.symbol} and ${b.symbol} both wrap ${equity}. The gap between them is a wrapper ` +
    `basis — one issuer's token priced against the other's — not a difference in the ` +
    `equity, and neither figure is the ${underlying?.trim() || "equity"} share price. ` +
    `Both trade on-chain 24 hours a day while the equity only trades ${US_MARKET_SESSION}.`
  );
}

export interface WrapperComparison {
  underlying: string | null;
  self: WrapperQuote;
  /** Other wrappers over the same equity, deepest price first is not meaningful here: alphabetical. */
  siblings: WrapperQuote[];
}

/** Build the comparison from stored quotes; pure so the wording is testable. */
export function buildWrapperComparison(
  underlying: string | null,
  quotes: WrapperQuote[],
  selfSymbol: string,
): WrapperComparison | null {
  const self = quotes.find((q) => q.symbol === selfSymbol);
  if (!self) return null;
  const siblings = quotes.filter((q) => q.symbol !== selfSymbol && Number.isFinite(q.priceUsd));
  if (siblings.length === 0) return null;
  return { underlying, self, siblings };
}
