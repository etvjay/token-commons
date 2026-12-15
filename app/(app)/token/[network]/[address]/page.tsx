import { notFound } from "next/navigation";
import { AppShell } from "@/components/ceramic/app-shell";
import { TokenPageBody } from "@/components/ceramic/token-page-view";
import {
  loadConvictionModel,
  parseConvictionSeries,
  parseConvictionWindow,
} from "@/lib/conviction";
import { buildTokenFeed } from "@/lib/feed";
import { readTakeCounts } from "@/lib/counts";
import { latestBriefForToken } from "@/lib/news-read";
import { priceSeriesForToken } from "@/lib/market";
import { poolsForToken } from "@/lib/pools";
import {
  latestEvaluationsForTakes,
  listRootTakesForToken,
  notionalTotalsForToken,
} from "@/lib/repo";
import { resolveTokenForPage } from "@/lib/search";
import { getCachedTokenProfile } from "@/lib/token-profile";
import { assembleTokenPage, parseTakeSort } from "@/lib/token-page";
import { readTimelinePopulations } from "@/lib/market-population";
import { query as dbQuery } from "@/lib/db";
import { wrapperComparisonForToken } from "@/lib/wrapper-comparison";

export const dynamic = "force-dynamic";

/**
 * `/token/[network]/[address]`, page two of the interior rebuild.
 *
 * A token is identified by network and mint, never by ticker alone (§11), so
 * both segments are part of the route and an address on the wrong network is a
 * different token, not a redirect.
 *
 * Every read below is either the app's own database or the same provider path
 * the page already used: the market read comes from `marketForToken` through
 * `buildTokenFeed` (a live read with a 60 second stored fallback, labelled with
 * its freshness), the pool context from GeckoTerminal on the same cache, and
 * everything else from stored rows. Nothing is fetched to fill a gap in a
 * figure: a figure with no read prints its absence.
 */
export default async function TokenPage({
  params,
  searchParams,
}: {
  params: Promise<{ network: string; address: string }>;
  searchParams?: Promise<{ sort?: string; window?: string; series?: string }>;
}) {
  const [{ network, address }, query] = await Promise.all([
    params,
    searchParams ?? Promise.resolve({} as { sort?: string; window?: string; series?: string }),
  ]);

  const token = await resolveTokenForPage(
    decodeURIComponent(network),
    decodeURIComponent(address),
  );
  if (!token) notFound();

  const sort = parseTakeSort(query.sort);

  const [feed, series, profile, pools, roots, wrapper, pots, conviction, takeCounts] = await Promise.all([
    buildTokenFeed(token.network, token.address, sort, { limit: 25 }),
    priceSeriesForToken(token.id, 7),
    getCachedTokenProfile(token),
    poolsForToken(token.id),
    listRootTakesForToken(token.id),
    wrapperComparisonForToken(token),
    notionalTotalsForToken(token.id),
    // The chart reads stored observations only, on the window the reader chose.
    // It is mounted below the Takes and above the record: the arguments, then
    // how the room responded to them over time, then what happened.
    loadConvictionModel(token.id, parseConvictionWindow(query.window), {
      series: parseConvictionSeries(query.series),
    }),
    // This token's Take figures, from the one definition, in a query of their own.
    readTakeCounts(undefined, token.id),
  ]);
  if (!feed) notFound();

  // The Takes on the page are every root Take on the token, and the evaluation
  // chip beside each one is that Take's own latest row.
  const latest = await latestEvaluationsForTakes(roots.map((t) => t.id));

  // The brief is read from stored rows only: a token with no matched news item
  // has no brief, and the strip says so rather than carrying an empty card.
  const [news, marketPopulations] = await Promise.all([
    latestBriefForToken(token.id, Date.now()),
    readTimelinePopulations(dbQuery, token.id),
  ]);

  const droppedNote =
    series.fixtureObservationsDropped > 0
      ? ` ${series.fixtureObservationsDropped} earlier demo fixture observation${series.fixtureObservationsDropped === 1 ? "" : "s"} are not joined to it, because a line through a fixture and a provider read would show a move that neither record contains.`
      : "";
  const seriesNote =
    series.source === "stored"
      ? `The 7 day line is drawn from stored observations${series.observedFrom ? ` from ${series.observedFrom.slice(0, 10)}` : ""}, because the live refresh failed. A stored line records past observations; it is not a current price.${droppedNote}`
      : null;

  const view = assembleTokenPage({
    token,
    nowMs: Date.now(),
    market: {
      provider: feed.market.provider,
      freshness: feed.market.freshness,
      retrievedAt: feed.market.retrievedAt,
      observedAt: feed.market.observedAt,
      error: feed.market.error,
      priceUsd: feed.market.priceUsd,
      change24hPct: feed.market.change24hPct,
      change7dPct: feed.market.change7dPct,
      marketCapUsd: feed.market.marketCapUsd,
      volume24hUsd: feed.market.volume24hUsd,
    },
    series: series.series,
    seriesNote,
    takes: roots,
    takeCounts,
    counts: feed.counts,
    evaluations: latest,
    pots,
    timeline: feed.timeline,
    marketRowsOmitted: feed.page.marketRowsOmitted,
    marketPopulations,
    news,
    pools,
    wrapper,
    profile,
    sort,
  });

  // One URL carries the sort, the chart window and the engagement mode, so
  // every control on the page builds its link through this function.
  const base = `/token/${token.network}/${token.address}`;
  const hrefFor = (patch: { sort?: string; window?: string; series?: string }) => {
    const params = new URLSearchParams();
    const current = {
      sort: sort === "latest" ? undefined : sort,
      window: query.window,
      series: query.series,
      ...patch,
    };
    for (const [key, value] of Object.entries(current)) {
      if (value) params.set(key, String(value));
    }
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  };

  return (
    <AppShell current={`/token/${token.network}/${token.address}`}>
      <TokenPageBody view={view} conviction={conviction} hrefFor={hrefFor} />
    </AppShell>
  );
}
