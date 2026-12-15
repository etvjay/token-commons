import { AppShell } from "@/components/ceramic/app-shell";
import { DataAttribution } from "@/components/data-attribution";
import { TakeFeedBody } from "@/components/ceramic/take-feed-view";
import { FEED_PATH, parseTakeFeedQuery, takeFeedPage } from "@/lib/take-feed";

export const dynamic = "force-dynamic";

/**
 * `/feed`, the reader's front page.
 *
 * The token index asks a reader to already know which token they care about, and
 * the product's most interesting fact was two clicks deep. This route answers the
 * five questions a claim raises and stops, so a stranger can read twenty of them
 * in two minutes without learning what a stance, a horizon or a falsifier is
 * called here.
 *
 * The filter and the page position are query parameters rather than client state,
 * so a view is a URL somebody can send, the back button works, and none of it
 * needs JavaScript to render. The page reads what is stored and calls no provider,
 * so opening it cannot spend a rate limit or imply a live read.
 */
export default async function FeedPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const query = parseTakeFeedQuery(params);
  const page = await takeFeedPage({
    filter: query.filter,
    cursor: query.cursor,
    nowMs: Date.now(),
  });

  return (
    <AppShell current={FEED_PATH}>
      <TakeFeedBody page={page} query={query} notice={query.notice} />
      {/* The rows print a stored price, so the provider is named once, below
          the list, rather than on every row. */}
      {page.facts.onRecord > 0 ? (
        <DataAttribution source="market" tone="ceramic" className="cjf-attr" />
      ) : null}
    </AppShell>
  );
}
