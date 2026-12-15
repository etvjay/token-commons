import { notFound } from "next/navigation";
import { AppShell } from "@/components/ceramic/app-shell";
import { TokenPageBody } from "@/components/ceramic/token-page-view";
import { buildTokenFeed } from "@/lib/feed";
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
  searchParams?: Promise<{ sort?: string }>;
}) {
  const [{ network, address }, query] = await Promise.all([
    params,
    searchParams ?? Promise.resolve({} as { sort?: string }),
  ]);

  const token = await resolveTokenForPage(
    decodeURIComponent(network),
    decodeURIComponent(address),
  );
  if (!token) notFound();

  const sort = parseTakeSort(query.sort);

  const [feed, series, profile, pools, roots, wrapper, pots] = await Promise.all([
    buildTokenFeed(token.network, token.address, sort, { limit: 25 }),
    priceSeriesForToken(token.id, 7),
    getCachedTokenProfile(token),
    poolsForToken(token.id),
    listRootTakesForToken(token.id),
    wrapperComparisonForToken(token),
    notionalTotalsForToken(token.id),
  ]);
  if (!feed) notFound();

  // The Takes on the page are every root Take on the token, and the evaluation
  // chip beside each one is that Take's own latest row.
  const latest = await latestEvaluationsForTakes(roots.map((t) => t.id));

  const seriesNote =
    series.source === "stored"
      ? `The 7 day line is drawn from stored observations${series.observedFrom ? ` from ${series.observedFrom.slice(0, 10)}` : ""}, because the live refresh failed. A stored line records past observations; it is not a current price.`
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
    counts: feed.counts,
    evaluations: latest,
    pots,
    timeline: feed.timeline,
    marketRowsOmitted: feed.page.marketRowsOmitted,
    pools,
    wrapper,
    profile,
    sort,
  });

  return (
    <AppShell current={`/token/${token.network}/${token.address}`}>
      <TokenPageBody view={view} />
    </AppShell>
  );
}
