import type { Token } from "./types";
import { isTokenizedEquity } from "./tokenized-equity";

/**
 * Which names in a headline mean which of our tokens.
 *
 * The provider's news endpoint has no per-token feed: `/news?coin_ids=…` is
 * accepted and ignored, and `/coins/{id}` returns `status_updates: []` for a
 * tokenized equity. So the honest path is to take the global feed and attach an
 * item to a token only when a mapped name appears in its title or body.
 *
 * Three rules make that testable rather than plausible:
 *
 *   1. The map is fixed source, not a guess at run time. A token with no entry
 *      falls back to its own name and symbol, and an item that names none of
 *      them is attached to nothing.
 *   2. Matching is a whole-word string test over lowercased text. No model
 *      decides relevance; the same item and the same token always produce the
 *      same answer.
 *   3. The term that fired is returned with the match, so a reader can see why
 *      an item appeared beside a token.
 */

export interface EntityTerm {
  /** The canonical term, stored with the match when this term fires. */
  term: string;
  /**
   * Ordinary English words are matched case-sensitively: "strategy" in a
   * sentence is a plan, "Strategy" is MicroStrategy's name.
   */
  caseSensitive?: boolean;
  /**
   * When the word immediately before the match is one of these, the term is a
   * common noun in that sentence and is not counted. This is the guard that
   * keeps "a bitcoin strategy" off MSTR.
   */
  rejectPrecededBy?: readonly string[];
}

/** Words that turn "Strategy" back into a common noun. */
const STRATEGY_GUARD: readonly string[] = [
  "a",
  "an",
  "the",
  "this",
  "that",
  "its",
  "our",
  "their",
  "no",
  "new",
  "bitcoin",
  "btc",
  "yield",
  "growth",
  "hedging",
  "investment",
  "trading",
  "market",
  "token",
  "defi",
  "buying",
  "selling",
  "accumulation",
  "distribution",
  "long-term",
  "short-term",
  "big",
  "smart",
  "corporate",
  "treasury",
  "earning",
];

/**
 * The names a headline uses for the equity behind a tokenized stock, keyed by
 * the underlying symbol the token wraps.
 *
 * NVIDIA and NVDA cover both wrappers of the same equity (NVDAx, NVDAon): the
 * item is matched to each of them, because the news is about the shares both
 * tokens track, not about one issuer.
 */
export const EQUITY_ENTITY_TERMS: Record<string, readonly EntityTerm[]> = {
  NVDA: [{ term: "NVIDIA" }, { term: "NVDA" }],
  TSLA: [{ term: "Tesla" }, { term: "TSLA" }],
  GOOGL: [{ term: "Alphabet" }, { term: "Google" }, { term: "GOOGL" }],
  MSTR: [
    { term: "MicroStrategy" },
    { term: "Strategy", caseSensitive: true, rejectPrecededBy: STRATEGY_GUARD },
    { term: "MSTR" },
  ],
  CRCL: [{ term: "Circle" }, { term: "CRCL" }],
};

/** The same map for a crypto token, keyed by the token's own symbol. */
export const CRYPTO_ENTITY_TERMS: Record<string, readonly EntityTerm[]> = {
  JUP: [{ term: "Jupiter" }, { term: "JUP" }],
  SOL: [{ term: "Solana" }, { term: "SOL" }],
  JTO: [{ term: "Jito" }, { term: "JTO" }],
  PYTH: [{ term: "Pyth" }, { term: "PYTH" }],
  HNT: [{ term: "Helium" }, { term: "HNT" }],
};

/**
 * The terms that attach news to one token.
 *
 * An equity keyed by an underlying we have no map for still gets its own symbol
 * as a term, so a new wrapper is never silently unmatchable; it just has fewer
 * names than a curated entry. A crypto token likewise falls back to its symbol
 * and name.
 */
export function entityTermsFor(
  token: Pick<Token, "symbol" | "name" | "asset_class" | "underlying_symbol">,
): readonly EntityTerm[] {
  if (isTokenizedEquity(token)) {
    const underlying = token.underlying_symbol?.trim().toUpperCase();
    const mapped = underlying ? EQUITY_ENTITY_TERMS[underlying] : undefined;
    if (mapped) return mapped;
    return underlying ? [{ term: underlying }, { term: token.symbol }] : [{ term: token.symbol }];
  }
  const mapped = CRYPTO_ENTITY_TERMS[token.symbol.toUpperCase()];
  if (mapped) return mapped;
  return [{ term: token.symbol }, { term: token.name.trim() }].filter((t) => t.term.length > 1);
}

export type MatchField = "title" | "body";

export interface EntityMatch {
  tokenId: string;
  symbol: string;
  /** The canonical term that fired, as it is stored with the match. */
  term: string;
  /** Where it fired: a headline is the stronger claim, so it is checked first. */
  field: MatchField;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The word before `index`, lowercased, for the common-noun guard. */
function wordBefore(text: string, index: number): string {
  const head = text.slice(0, index).trimEnd();
  const parts = head.split(/\s+/);
  return (parts[parts.length - 1] ?? "").toLowerCase().replace(/[^a-z-]/g, "");
}

/**
 * Does one term fire in this text? Returns the canonical term, or null.
 *
 * Whole words only (`\b` on both sides), so "NVDA" does not match inside a mint
 * address's letters and "Tesla" does not match "Teslacoil". Case sensitivity
 * follows the term spec, not the caller.
 */
export function termFires(text: string, spec: EntityTerm): string | null {
  if (!text || spec.term.length < 2) return null;
  const re = new RegExp(`\\b${escapeRegExp(spec.term)}\\b`, spec.caseSensitive ? "g" : "gi");
  for (const match of text.matchAll(re)) {
    const at = match.index ?? 0;
    if (spec.rejectPrecededBy && spec.rejectPrecededBy.includes(wordBefore(text, at))) {
      continue;
    }
    return spec.term;
  }
  return null;
}

/**
 * Which of the longest terms fires. A headline naming "NVIDIA" should record
 * "NVIDIA" and not a shorter alias that also happens to be present.
 */
function firstTermIn(text: string, terms: readonly EntityTerm[]): string | null {
  const byLength = [...terms].sort((a, b) => b.term.length - a.term.length);
  for (const spec of byLength) {
    const fired = termFires(text, spec);
    if (fired) return fired;
  }
  return null;
}

/**
 * Attach one provider item to the tokens whose mapped names appear in it.
 *
 * Deterministic: the same item and the same token list always yield the same
 * matches in the same order (by symbol). At most one match per token, carrying
 * the strongest field (title beats body) and the longest term that fired.
 */
export function matchNewsToTokens(
  item: { title: string; body: string },
  tokens: readonly Pick<Token, "id" | "symbol" | "name" | "asset_class" | "underlying_symbol">[],
): EntityMatch[] {
  const out: EntityMatch[] = [];
  for (const token of tokens) {
    const terms = entityTermsFor(token);
    const inTitle = firstTermIn(item.title, terms);
    if (inTitle) {
      out.push({ tokenId: token.id, symbol: token.symbol, term: inTitle, field: "title" });
      continue;
    }
    const inBody = firstTermIn(item.body, terms);
    if (inBody) {
      out.push({ tokenId: token.id, symbol: token.symbol, term: inBody, field: "body" });
    }
  }
  return out.sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/** The sentence the token page prints beside a match, so its cause is visible. */
export function matchReasonSentence(match: EntityMatch): string {
  return match.field === "title"
    ? `Attached because "${match.term}" appears in the headline.`
    : `Attached because "${match.term}" appears in the article text.`;
}
