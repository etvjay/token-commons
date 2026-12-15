import Link from "next/link";
import { listTokens, recentTakes } from "@/lib/repo";
import { marketForToken } from "@/lib/market";
import { usd, pct, relativeTime, freshnessCaption } from "@/lib/format";
import { StancePill, Badge } from "@/components/ui";
import { DataAttribution } from "@/components/data-attribution";
import { MarketHoursListNote, hasTokenizedEquity } from "@/components/market-hours-note";
import { TakeRow } from "@/components/take-row";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const tokens = await listTokens();
  const takes = await recentTakes(30);

  const tokenCards = await Promise.all(
    tokens.map(async (t) => {
      const m = await marketForToken(t.id);
      return { token: t, market: m };
    }),
  );

  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-ink-50">
            Market theses, permanently on record.
          </h1>
          <p className="max-w-2xl text-[14px] leading-relaxed text-ink-300">
            A competing-claims network for Solana tokens. Every Take states a stance, a horizon, and
            what would prove it wrong. Nothing is scored until that horizon ends — and a Take is never
            edited after publication.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {tokenCards.map(({ token, market }) => {
            const px = market.payload?.current_price ?? null;
            const ch = market.payload?.price_change_percentage_24h ?? null;
            return (
              <Link
                key={token.id}
                href={`/token/${token.network}/${token.address}`}
                className="card card-hover group flex flex-col gap-3 p-4 transition"
              >
                <div className="flex items-start justify-between">
                  <div className="flex flex-col">
                    <span className="text-[13px] font-semibold text-ink-100">{token.symbol}</span>
                    <span className="text-[11px] text-ink-400">{token.name}</span>
                  </div>
                  <span
                    className={`tnum rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                      ch === null
                        ? "text-ink-500"
                        : ch >= 0
                          ? "bg-jade-500/10 text-jade-400"
                          : "bg-rose-500/10 text-rose-400"
                    }`}
                  >
                    {ch === null ? "—" : pct(ch)}
                  </span>
                </div>
                <div className="tnum text-[20px] font-semibold tracking-tight text-ink-50">
                  {px === null ? <span className="text-ink-500">unavailable</span> : usd(px)}
                </div>
                <div className="flex items-center justify-between text-[11px] text-ink-500">
                  <span>
                    {market.freshness === "unavailable"
                      ? "no market data"
                      : freshnessCaption(market.freshness, market.retrievedAt)}
                  </span>
                  <span className="group-hover:text-violet-400">view takes →</span>
                </div>
              </Link>
            );
          })}
        </div>

        {/* Every price and 24h change above is CoinGecko data; one line covers
            the list rather than one per card. */}
        {tokenCards.length > 0 ? <DataAttribution source="market" /> : null}
        {/* The list mixes crypto with tokenized equities, whose 24h change is an
            on-chain move while the wrapped shares are shut: one sentence covers
            the list rather than one per card. */}
        {hasTokenizedEquity(tokenCards.map((c) => c.token)) ? <MarketHoursListNote /> : null}
      </section>

      <section className="flex flex-col gap-4">
        <div className="flex items-end justify-between">
          <h2 className="text-[15px] font-semibold text-ink-100">Latest Takes</h2>
          <Link href="/new" className="text-[12px] text-violet-400 hover:text-violet-300">
            write one
          </Link>
        </div>

        {takes.length === 0 ? (
          <div className="card px-6 py-12 text-center text-[13px] text-ink-400">
            No Takes yet. Run <code className="rounded bg-ink-800 px-1.5 py-0.5">npm run seed</code> to
            load the demo set.
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-ink-800/70 overflow-hidden rounded-xl border border-ink-700/80 bg-ink-900">
            {takes.map((t) => (
              <TakeRow key={t.id} take={t} />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
