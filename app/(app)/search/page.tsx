import { AppShell } from "@/components/ceramic/app-shell";
import { SearchPageBody } from "@/components/ceramic/search-page-view";
import { searchRecord } from "@/lib/record-search";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Search · Token Commons",
};

/**
 * `/search`, one search across the record.
 *
 * The query is a URL parameter and the form is a plain `GET`, so a result is a
 * link someone can send, the back button works, and nothing here depends on
 * JavaScript.
 *
 * The search reads what is stored and nothing else: no provider call, no model,
 * and no result that is not a row. A failed read is reported as a group that could
 * not be read rather than as an empty result set.
 */
export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const raw = params.q;
  const q = Array.isArray(raw) ? (raw[0] ?? "") : (raw ?? "");
  const view = await searchRecord(q);

  return (
    <AppShell current="/search" search={view.query}>
      <SearchPageBody view={view} />
    </AppShell>
  );
}
