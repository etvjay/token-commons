import {
  LIST_MARKET_HOURS_NOTE,
  isTokenizedEquity,
  marketHoursNote,
} from "@/lib/tokenized-equity";
import type { Token } from "@/lib/types";

/**
 * The market-hours disclosure a tokenized equity's numbers require.
 *
 * The token trades around the clock; the shares it wraps do not. A reader who is
 * told "24h: -2.86%" without being told *which* 24 hours — on-chain, or an equity
 * session — has been told something they cannot check. So the sentence travels
 * with the number, next to it, in words.
 *
 * A crypto token has no second clock and renders nothing.
 */
export function MarketHoursNote({
  token,
  className,
}: {
  token: Pick<Token, "symbol" | "asset_class" | "underlying_symbol">;
  className?: string;
}) {
  const note = marketHoursNote(token);
  if (!note) return null;
  return (
    <p
      data-market-hours="tokenized_equity"
      className={`max-w-3xl text-[11px] leading-relaxed text-ink-500 ${className ?? ""}`}
    >
      {note}
    </p>
  );
}

/**
 * The same disclosure for a list that mixes asset classes, where there is no
 * single symbol to name. Rendered once for the list rather than once per row.
 */
export function MarketHoursListNote({ className }: { className?: string }) {
  return (
    <p
      data-market-hours="list"
      className={`max-w-3xl text-[11px] leading-relaxed text-ink-500 ${className ?? ""}`}
    >
      {LIST_MARKET_HOURS_NOTE}
    </p>
  );
}

/** True when any token in `tokens` is a tokenized equity. */
export function hasTokenizedEquity(tokens: Array<Pick<Token, "asset_class">>): boolean {
  return tokens.some(isTokenizedEquity);
}
