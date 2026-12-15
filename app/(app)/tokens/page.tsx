import { DataAttribution } from "@/components/data-attribution";
import { MarketHoursListNote } from "@/components/market-hours-note";
import { AppShell } from "@/components/ceramic/app-shell";
import { IndexProvenance, TokenIndexBody } from "@/components/ceramic/token-index-view";
import { NewsBriefFeed } from "@/components/ceramic/news-brief-feed";
import { newestBriefs } from "@/lib/news-read";
import { parseIndexQuery, tokenIndexView } from "@/lib/token-index";

export const dynamic = "force-dynamic";

/**
 * The token feed at `/tokens`, page one of the interior rebuild.
 *
 * The page reads what is stored and nothing else: every figure below is a row in
 * `market_snapshots`, `pool_snapshots` or `takes`. It makes no provider call, so a
 * view cannot spend a rate limit and cannot imply a live read it did not make.
 *
 * Filter, sort and search are query parameters rather than client state, so a
 * view is a URL a reader can send to somebody, the back button works, and none of
 * it depends on JavaScript. `tokenIndexView` turns a failed read into an absence
 * with its own wording rather than throwing, which keeps the route answering.
 */
export default async function TokensPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [params, view, briefs] = await Promise.all([
    searchParams,
    tokenIndexView(),
    newestBriefs(4).catch(() => []),
  ]);
  const query = parseIndexQuery(params);

  return (
    <AppShell current="/tokens" search={query.q}>
      <TokenIndexBody
        view={view}
        query={query}
        briefs={briefs.length > 0 ? <NewsBriefFeed briefs={briefs} /> : null}
      >
        <IndexProvenance facts={view.facts} capturedAt={view.capturedAt}>
          <DataAttribution source="market" tone="ceramic" />
          <DataAttribution source="onchain" tone="ceramic" />
        </IndexProvenance>
        {/* The list mixes tokenized equities with a crypto contrast, so the two
            clocks have to be named before the reader compares a day change to a
            day change. One sentence covers the list rather than one per row. */}
        {view.facts.instruments.equities > 0 ? (
          <div className="cja-hours">
            <MarketHoursListNote />
          </div>
        ) : null}
      </TokenIndexBody>
    </AppShell>
  );
}
