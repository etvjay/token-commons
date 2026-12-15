/**
 * Data attribution for the two providers whose data this app displays.
 *
 * CoinGecko's attribution guide (`https://brand.coingecko.com/resources/attribution-guide`)
 * requires a visible, hyperlinked sentence close to the data — above or below the
 * data set — and permits exactly these forms. Market data: "Data provided by
 * CoinGecko". On-chain data, which is a separate section of the same guide
 * because it comes from a different product: "On-chain data provided by
 * GeckoTerminal", linked to `https://www.geckoterminal.com/`. The guide is
 * explicit that on-chain data must not be attributed to CoinGecko ("Do not
 * attribute us to the wrong data source"), so the two variants are not
 * interchangeable — pools and DEX volume are GeckoTerminal data.
 *
 * The permitted form is text plus a hyperlink, so this ships no logo asset and
 * downloads or modifies none. The copy names the source and nothing else: no
 * partnership, endorsement, or sponsorship is implied, because none exists.
 *
 * One line per data surface, not one per number: the guide asks for
 * attributions that are "minimal yet clear and concise", so a card that shows
 * price, market cap, volume and supply carries one sentence, not four.
 */
export type AttributionSource = "market" | "onchain" | "news";

const ATTRIBUTION: Record<AttributionSource, { lead: string; name: string; href: string }> = {
  market: {
    lead: "Data provided by",
    name: "CoinGecko",
    href: "https://www.coingecko.com/",
  },
  onchain: {
    lead: "On-chain data provided by",
    name: "GeckoTerminal",
    href: "https://www.geckoterminal.com/",
  },
  // The news items arrive through CoinGecko's news endpoint. Each headline is
  // the publisher's own and links to the publisher; this sentence credits the
  // provider the items were read through, which its terms require.
  news: {
    lead: "News provided by",
    name: "CoinGecko",
    href: "https://www.coingecko.com/",
  },
};

export const ATTRIBUTION_PROVIDERS = {
  market: { name: ATTRIBUTION.market.name, href: ATTRIBUTION.market.href },
  onchain: { name: ATTRIBUTION.onchain.name, href: ATTRIBUTION.onchain.href },
  news: { name: ATTRIBUTION.news.name, href: ATTRIBUTION.news.href },
} as const;

/** The attribution as one plain sentence, for tests and non-HTML surfaces. */
export function attributionText(source: AttributionSource): string {
  const a = ATTRIBUTION[source];
  return `${a.lead} ${a.name}.`;
}

/**
 * `tone` picks the ink for the surface the sentence sits on. The dark interior
 * sets it in the muted ramp it shipped with; the ceramic floor needs the palette
 * that `lib/contrast-tokens.test.ts` measured, where fine print clears 4.5:1 on
 * the floor. The sentence and the link are identical in both.
 */
export function DataAttribution({
  source,
  className,
  tone = "dark",
}: {
  source: AttributionSource;
  className?: string;
  tone?: "dark" | "ceramic";
}) {
  const a = ATTRIBUTION[source];
  const paint =
    tone === "ceramic"
      ? {
          text: "cja-attr",
          link: "cja-attr-link",
        }
      : {
          text: "text-[10.5px] leading-relaxed text-ink-500",
          link: "text-ink-300 underline decoration-ink-600 underline-offset-2 hover:text-ink-100",
        };
  return (
    <p data-attribution={source} className={`${paint.text} ${className ?? ""}`}>
      {a.lead}{" "}
      <a href={a.href} target="_blank" rel="noreferrer noopener" className={paint.link}>
        {a.name}
      </a>
      .
    </p>
  );
}
