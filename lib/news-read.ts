import { query, queryOne } from "./db";
import type { EntityMatch } from "./news-match";
import type { BriefSource } from "./news-brief";
import { buildBriefView, type NewsBriefView } from "./news-view";

/**
 * The two reads the surfaces need, and nothing else.
 *
 * Both read stored rows: a brief is printed only when it was published, and its
 * sources are printed only from the items that were stored with it. There is no
 * provider call here, so a page cannot spend a rate limit and cannot imply a
 * live read it did not make.
 */

export interface BriefTokenRef {
  symbol: string;
  name: string;
  network: string;
  address: string;
}

interface BriefReadRow {
  id: string;
  token_id: string;
  body: string | null;
  model: string;
  window_start: Date | string;
  window_end: Date | string;
  written_at: Date | string;
  cited_item_ids: unknown;
  symbol?: string;
  name?: string;
  network?: string;
  address?: string;
}

interface ItemRow {
  id: string;
  title: string;
  publisher: string;
  url: string;
  published_at: Date | string | null;
}

interface MatchRow {
  item_id: string;
  token_id: string;
  matched_term: string;
  matched_field: string;
}

function asIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function parseIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === "string");
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
    } catch {
      return [];
    }
  }
  return [];
}

function toSource(row: ItemRow, match: EntityMatch | null): BriefSource {
  return {
    id: row.id,
    publisher: row.publisher,
    title: row.title,
    body: "",
    url: row.url,
    publishedAt: row.published_at === null ? null : asIso(row.published_at),
    term: match?.term,
  };
}

function toMatch(row: MatchRow): EntityMatch {
  return {
    tokenId: row.token_id,
    symbol: "",
    term: row.matched_term,
    field: row.matched_field === "title" ? "title" : "body",
  };
}

async function itemsForBriefs(rows: BriefReadRow[]): Promise<Map<string, ItemRow>> {
  const ids = [...new Set(rows.flatMap((r) => parseIds(r.cited_item_ids)))];
  if (ids.length === 0) return new Map();
  const items = await query<ItemRow>(
    `SELECT id, title, publisher, url, published_at FROM news_items WHERE id = ANY($1::text[])`,
    [ids],
  );
  return new Map(items.map((i) => [i.id, i]));
}

async function matchesFor(rows: BriefReadRow[], idToItem: Map<string, ItemRow>): Promise<Map<string, EntityMatch>> {
  const tokenIds = [...new Set(rows.map((r) => r.token_id))];
  const itemIds = [...idToItem.keys()];
  if (tokenIds.length === 0 || itemIds.length === 0) return new Map();
  const matches = await query<MatchRow>(
    `SELECT item_id, token_id, matched_term, matched_field
       FROM news_matches
      WHERE token_id = ANY($1::text[]) AND item_id = ANY($2::text[])`,
    [tokenIds, itemIds],
  );
  const map = new Map<string, EntityMatch>();
  for (const m of matches) map.set(`${m.token_id}:${m.item_id}`, toMatch(m));
  return map;
}

/**
 * The newest published brief for one token, or null when there is none.
 *
 * Null is a real answer: a token with no matched item has no brief, and the
 * page says so rather than printing an empty card.
 */
export async function latestBriefForToken(
  tokenId: string,
  nowMs: number = Date.now(),
): Promise<NewsBriefView | null> {
  const row = await queryOne<BriefReadRow>(
    `SELECT * FROM news_briefs
      WHERE token_id = $1 AND status = 'published'
      ORDER BY window_end DESC
      LIMIT 1`,
    [tokenId],
  );
  if (!row || !row.body) return null;

  const items = await itemsForBriefs([row]);
  const matches = await matchesFor([row], items);
  const sources = parseIds(row.cited_item_ids)
    .map((id) => {
      const item = items.get(id);
      return item ? toSource(item, matches.get(`${row.token_id}:${id}`) ?? null) : null;
    })
    .filter((s): s is BriefSource => s !== null);

  return buildBriefView(
    {
      id: row.id,
      body: row.body,
      model: row.model,
      window_start: asIso(row.window_start),
      window_end: asIso(row.window_end),
      written_at: asIso(row.written_at),
      cited_item_ids: parseIds(row.cited_item_ids),
    },
    sources.map((s) => ({
      id: s.id,
      title: s.title,
      publisher: s.publisher,
      url: s.url,
      publishedAt: s.publishedAt,
      match: matches.get(`${row.token_id}:${s.id}`) ?? null,
    })),
    nowMs,
  );
}

export interface FeedBrief {
  brief: NewsBriefView;
  token: BriefTokenRef;
}

/** The newest published briefs across tokens, for the reader's feed. */
export async function newestBriefs(
  limit = 5,
  nowMs: number = Date.now(),
): Promise<FeedBrief[]> {
  const rows = await query<BriefReadRow>(
    `SELECT b.id, b.token_id, b.body, b.model, b.window_start, b.window_end, b.written_at,
            b.cited_item_ids, t.symbol, t.name, t.network, t.address
       FROM news_briefs b
       JOIN tokens t ON t.id = b.token_id
      WHERE b.status = 'published' AND b.body IS NOT NULL
      ORDER BY b.written_at DESC
      LIMIT $1`,
    [limit],
  );
  if (rows.length === 0) return [];

  const items = await itemsForBriefs(rows);
  const matches = await matchesFor(rows, items);

  return rows.map((row) => {
    const ids = parseIds(row.cited_item_ids);
    const sourceInputs = ids
      .map((id) => {
        const item = items.get(id);
        if (!item) return null;
        return {
          id: item.id,
          title: item.title,
          publisher: item.publisher,
          url: item.url,
          publishedAt: item.published_at === null ? null : asIso(item.published_at),
          match: matches.get(`${row.token_id}:${item.id}`) ?? null,
        };
      })
      .filter((s): s is NonNullable<typeof s> => s !== null);

    return {
      brief: buildBriefView(
        {
          id: row.id,
          body: row.body ?? "",
          model: row.model,
          window_start: asIso(row.window_start),
          window_end: asIso(row.window_end),
          written_at: asIso(row.written_at),
          cited_item_ids: ids,
        },
        sourceInputs,
        nowMs,
      ),
      token: {
        symbol: row.symbol ?? "",
        name: row.name ?? "",
        network: row.network ?? "",
        address: row.address ?? "",
      },
    };
  });
}
