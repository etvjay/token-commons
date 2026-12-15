import { DataAttribution } from "@/components/data-attribution";
import { usd } from "@/lib/format";
import {
  wrapperBasisNote,
  wrapperBasisPct,
  wrapperBasisSentence,
  type WrapperComparison,
  type WrapperQuote,
} from "@/lib/tokenized-equity";

/**
 * Two wrappers over the same equity, priced against each other.
 *
 * NVDAx and NVDAon both wrap NVDA shares and do not trade at the same price. The
 * interesting, checkable fact is the gap between them — a wrapper basis between
 * two issuers — so that is what this shows: the two observed prices, the signed
 * basis, and a sentence saying what the gap is and is not. It never presents one
 * token's price as "the" equity price, and never averages them into a number
 * nobody traded at.
 */
export function EquityWrapperCompare({
  comparison,
  className,
}: {
  comparison: WrapperComparison;
  className?: string;
}) {
  const { self, siblings, underlying } = comparison;
  const comparable = siblings.filter((s) => wrapperBasisPct(self.priceUsd, s.priceUsd) !== null);
  if (comparable.length === 0) return null;

  return (
    <section
      data-wrapper-compare="tokenized_equity"
      className={`card flex flex-col gap-3 p-5 ${className ?? ""}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[13px] font-semibold text-ink-100">Same equity, two wrappers</h2>
        <span className="tnum text-[11px] text-ink-500">
          {underlying ? `${underlying} · CoinGecko` : "CoinGecko"}
        </span>
      </div>

      <div className="flex flex-col divide-y divide-ink-800/60">
        {[self, ...comparable].map((q) => (
          <WrapperRow key={q.symbol} quote={q} isSelf={q.symbol === self.symbol} />
        ))}
      </div>

      <div className="flex flex-col gap-1">
        {comparable.map((sibling) => (
          <p key={sibling.symbol} className="text-[12.5px] leading-relaxed text-ink-200">
            {wrapperBasisSentence(self, sibling)}.
          </p>
        ))}
        <p className="text-[11px] leading-relaxed text-ink-400">
          {wrapperBasisNote(self, comparable[0], underlying)}
        </p>
      </div>

      <DataAttribution source="market" className="border-t border-ink-800/60 pt-2" />
    </section>
  );
}

function WrapperRow({ quote, isSelf }: { quote: WrapperQuote; isSelf: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2 py-1.5">
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="text-[12.5px] font-semibold text-ink-100">{quote.symbol}</span>
        <span className="text-[11px] text-ink-500">{quote.name}</span>
        {isSelf ? (
          <span className="rounded-full border border-ink-600 bg-ink-800/60 px-1.5 text-[10px] uppercase tracking-wider text-ink-400">
            this page
          </span>
        ) : null}
      </div>
      <div className="flex items-baseline gap-2">
        <span className="tnum text-[13px] font-medium text-ink-100">{usd(quote.priceUsd)}</span>
        <span className="tnum text-[10.5px] text-ink-500">
          {quote.observedAt ? `observed ${quote.observedAt.slice(0, 16).replace("T", " ")}Z` : "observation time unknown"}
        </span>
      </div>
    </div>
  );
}
