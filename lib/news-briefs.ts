import { createHash } from "node:crypto";
import type { QueryResultRow } from "pg";
import { execute, newId, nowIso, query, queryOne } from "./db";
import { resolveCoinGeckoConfig, buildCoinGeckoHeaders } from "./coingecko";
import {
  buildBriefPrompt,
  marketSourceText,
  marketReadAgeOk,
  verifyBriefOutput,
  MARKET_SOURCE_ID,
  type BriefMarketRead,
  type BriefSource,
} from "./news-brief";
import { matchNewsToTokens } from "./news-match";
import { openAiCompatibleAdapter } from "./agent/model";
import { latestSnapshotForToken } from "./repo";
import type { Token } from "./types";

/**
 * Provider news, matched to our tokens, summarised into a brief that cites the
 * items it used.
 *
 * Why this shape: the provider's news endpoint has no per-token feed. A request
 * with `coin_ids` is accepted and ignored, and the token endpoint returns an
 * empty `status_updates` list for our tokenized equities. So the feed we can
 * honestly use is the global one, and the step that decides relevance is a
 * fixed entity map (`news-match.ts`), never a model.
 *
 * The model is given the matched items and nothing else. Its output is checked
 * against exactly what it was given (`news-brief.ts`), and a brief that cites
 * an item it was not given, or states a number that is not in the item it
 * cites, is refused and recorded rather than published.
 */

export interface ProviderNewsItem {
  id: string;
  provider: string;
  publisher: string;
  title: string;
  body: string;
  url: string;
  publishedAt: string | null;
}

export interface StoredNewsItem extends ProviderNewsItem {
  retrievedAt: string;
}

export interface NewsMatchRow {
  itemId: string;
  tokenId: string;
  term: string;
  field: "title" | "body";
}

export interface StoredBrief {
  id: string;
  token_id: string;
  status: "published" | "rejected" | "unsupported";
  reason: string | null;
  model: string;
  window_start: string;
  window_end: string;
  written_at: string;
  body: string | null;
  cited_item_ids: string[];
}

export interface NewsBriefStore {
  insertItems(items: ProviderNewsItem[]): Promise<number>;
  listItemsSince(sinceIso: string): Promise<StoredNewsItem[]>;
  insertMatches(matches: NewsMatchRow[]): Promise<number>;
  listTokens(): Promise<Token[]>;
  listMatchedItemsForToken(
    tokenId: string,
    sinceIso: string,
    limit: number,
  ): Promise<{ item: StoredNewsItem; term: string; field: "title" | "body" }[]>;
  latestPublishedBriefForToken(tokenId: string): Promise<StoredBrief | undefined>;
  insertBrief(brief: {
    tokenId: string;
    status: StoredBrief["status"];
    reason: string | null;
    model: string;
    windowStart: string;
    windowEnd: string;
    body: string | null;
    citedItemIds: string[];
    writtenAt: string;
  }): Promise<string>;
  recordRun(run: {
    startedAt: string;
    finishedAt: string;
    status: string;
    itemsFetched: number;
    itemsNew: number;
    matchesNew: number;
    briefsPublished: number;
    briefsRefused: number;
    note: string | null;
  }): Promise<void>;
}

/* ------------------------------------------------------------- provider read */

/**
 * Normalise the provider's news payload.
 *
 * The endpoint returns a JSON list; older shapes and proxies wrap it in
 * `{ data: [...] }`. Items are keyed by the provider's own id when it sends
 * one, otherwise by a hash of the URL, so a re-run of the ingest writes the
 * same row id and the unique key does the deduplication.
 */
export function normalizeProviderNews(raw: unknown, provider = "CoinGecko"): ProviderNewsItem[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { data?: unknown }).data)
      ? ((raw as { data: unknown[] }).data)
      : [];

  const out: ProviderNewsItem[] = [];
  const seen = new Set<string>();

  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const title = typeof row.title === "string" ? row.title.trim() : "";
    const url = typeof row.url === "string" ? row.url.trim() : "";
    if (!title || !url) continue;
    if (!/^https?:\/\//i.test(url)) continue;

    // `source_name` is the outlet in the live payload; `author` is the person.
    // Credit the outlet when there is one, and the person when there is not.
    const publisher =
      (typeof row.source_name === "string" && row.source_name.trim()) ||
      (typeof row.news_site === "string" && row.news_site.trim()) ||
      (typeof row.source === "string" && row.source.trim()) ||
      (typeof row.author === "string" && row.author.trim()) ||
      provider;

    // The live endpoint sends `posted_at`; older shapes and mirrors send
    // `published_at`. Both are read, and neither is guessed at.
    const rawPublished =
      typeof row.posted_at === "string"
        ? row.posted_at
        : typeof row.published_at === "string"
          ? row.published_at
          : typeof row.publishedAt === "string"
            ? row.publishedAt
            : null;
    const publishedAt =
      rawPublished && Number.isFinite(Date.parse(rawPublished))
        ? new Date(rawPublished).toISOString()
        : null;

    const providerId = typeof row.id === "string" || typeof row.id === "number" ? String(row.id) : "";
    const id = providerId ? `news_${providerId}` : `news_${hashUrl(url)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    out.push({
      id,
      provider,
      publisher,
      title: title.slice(0, 280),
      body: (typeof row.description === "string"
        ? row.description
        : typeof row.body === "string"
          ? row.body
          : ""
      )
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 4000),
      url,
      publishedAt,
    });
  }

  return out;
}

function hashUrl(url: string): string {
  return createHash("sha256").update(url.trim(), "utf8").digest("hex").slice(0, 32);
}

/**
 * How many pages of the feed one run reads.
 *
 * The endpoint returns ten items a page with no date filter, so one page is
 * less than a day of news and a token can sit on page two while its headline is
 * still inside the window. Three pages covers a day at this cadence; the loop
 * stops early on an empty page, and the seen-set makes overlapping pages
 * harmless.
 */
export const NEWS_PAGES_PER_RUN = 3;

export async function fetchProviderNews(
  env: Record<string, string | undefined> = process.env,
  pages: number = NEWS_PAGES_PER_RUN,
): Promise<ProviderNewsItem[]> {
  const config = resolveCoinGeckoConfig(env);
  const out: ProviderNewsItem[] = [];
  const seen = new Set<string>();

  for (let page = 1; page <= Math.max(1, pages); page++) {
    const res = await fetch(`${config.baseUrl}/news${page === 1 ? "" : `?page=${page}`}`, {
      headers: buildCoinGeckoHeaders(config, env),
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`provider news ${res.status}${body ? `: ${body.slice(0, 160)}` : ""}`);
    }
    const items = normalizeProviderNews(await res.json());
    if (items.length === 0) break;
    for (const item of items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      out.push(item);
    }
  }

  return out;
}

/* ---------------------------------------------------------------- postgres */

const defaultStore: NewsBriefStore = {
  async insertItems(items) {
    let inserted = 0;
    for (const item of items) {
      const rows = await query<{ id: string }>(
        `INSERT INTO news_items (id, provider, publisher, title, body, url, published_at, retrieved_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO NOTHING
         RETURNING id`,
        [item.id, item.provider, item.publisher, item.title, item.body, item.url, item.publishedAt, nowIso()],
      );
      inserted += rows.length;
    }
    return inserted;
  },

  async listItemsSince(sinceIso) {
    const rows = await query<StoredNewsItem & { published_at: Date | string | null; retrieved_at: Date | string }>(
      `SELECT id, provider, publisher, title, body, url, published_at, retrieved_at
         FROM news_items
        WHERE COALESCE(published_at, retrieved_at) >= $1
        ORDER BY COALESCE(published_at, retrieved_at) DESC
        LIMIT 500`,
      [sinceIso],
    );
    return rows.map((r) => ({
      id: r.id,
      provider: r.provider,
      publisher: r.publisher,
      title: r.title,
      body: r.body,
      url: r.url,
      publishedAt: r.published_at === null ? null : asIso(r.published_at),
      retrievedAt: asIso(r.retrieved_at),
    }));
  },

  async insertMatches(matches) {
    let inserted = 0;
    for (const m of matches) {
      inserted += await execute(
        `INSERT INTO news_matches (item_id, token_id, matched_term, matched_field, matched_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (item_id, token_id) DO NOTHING`,
        [m.itemId, m.tokenId, m.term, m.field, nowIso()],
      );
    }
    return inserted;
  },

  async listTokens() {
    return query<Token>("SELECT * FROM tokens ORDER BY symbol ASC");
  },

  async listMatchedItemsForToken(tokenId, sinceIso, limit) {
    const rows = await query<
      QueryResultRow & {
        item_id: string;
        provider: string;
        publisher: string;
        title: string;
        body: string;
        url: string;
        published_at: Date | string | null;
        retrieved_at: Date | string;
        matched_term: string;
        matched_field: string;
      }
    >(
      `SELECT i.id AS item_id, i.provider, i.publisher, i.title, i.body, i.url,
              i.published_at, i.retrieved_at, m.matched_term, m.matched_field
         FROM news_matches m
         JOIN news_items i ON i.id = m.item_id
        WHERE m.token_id = $1
          AND COALESCE(i.published_at, i.retrieved_at) > $2
        ORDER BY COALESCE(i.published_at, i.retrieved_at) DESC
        LIMIT $3`,
      [tokenId, sinceIso, limit],
    );
    return rows.map((r) => ({
      item: {
        id: r.item_id,
        provider: r.provider,
        publisher: r.publisher,
        title: r.title,
        body: r.body,
        url: r.url,
        publishedAt: r.published_at === null ? null : asIso(r.published_at),
        retrievedAt: asIso(r.retrieved_at),
      },
      term: r.matched_term,
      field: r.matched_field === "title" ? "title" : "body",
    }));
  },

  async latestPublishedBriefForToken(tokenId) {
    const row = await queryOne<BriefRow>(
      `SELECT * FROM news_briefs
        WHERE token_id = $1 AND status = 'published'
        ORDER BY window_end DESC
        LIMIT 1`,
      [tokenId],
    );
    return row ? toStoredBrief(row) : undefined;
  },

  async insertBrief(brief) {
    const id = newId("brief");
    await execute(
      `INSERT INTO news_briefs
         (id, token_id, status, reason, model, window_start, window_end, written_at, body, cited_item_ids)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
      [
        id,
        brief.tokenId,
        brief.status,
        brief.reason,
        brief.model,
        brief.windowStart,
        brief.windowEnd,
        brief.writtenAt,
        brief.body,
        JSON.stringify(brief.citedItemIds),
      ],
    );
    return id;
  },

  async recordRun(run) {
    await execute(
      `INSERT INTO news_runs
         (id, started_at, finished_at, status, items_fetched, items_new, matches_new,
          briefs_published, briefs_refused, note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        newId("newsrun"),
        run.startedAt,
        run.finishedAt,
        run.status,
        run.itemsFetched,
        run.itemsNew,
        run.matchesNew,
        run.briefsPublished,
        run.briefsRefused,
        run.note,
      ],
    );
  },
};

interface BriefRow extends QueryResultRow {
  id: string;
  token_id: string;
  status: string;
  reason: string | null;
  model: string;
  window_start: Date | string;
  window_end: Date | string;
  written_at: Date | string;
  body: string | null;
  cited_item_ids: unknown;
}

function asIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function parseIdList(value: unknown): string[] {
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

export function toStoredBrief(row: BriefRow | QueryResultRow): StoredBrief {
  const r = row as BriefRow;
  return {
    id: r.id,
    token_id: r.token_id,
    status: r.status === "published" ? "published" : r.status === "rejected" ? "rejected" : "unsupported",
    reason: r.reason,
    model: r.model,
    window_start: asIso(r.window_start),
    window_end: asIso(r.window_end),
    written_at: asIso(r.written_at),
    body: r.body,
    cited_item_ids: parseIdList(r.cited_item_ids),
  };
}

/* -------------------------------------------------------------------- run */

export interface BriefOutcome {
  tokenId: string;
  symbol: string;
  status: "published" | "rejected" | "unsupported" | "skipped";
  reason: string | null;
  briefId: string | null;
  citedIds: string[];
  body: string | null;
  windowStart: string;
  windowEnd: string;
}

export interface NewsBriefRunReport {
  status: "completed" | "empty" | "ingest_failed" | "model_skipped";
  startedAt: string;
  finishedAt: string;
  itemsFetched: number;
  itemsNew: number;
  matchesNew: number;
  briefsPublished: number;
  briefsRefused: number;
  outcomes: BriefOutcome[];
  note: string | null;
}

export interface NewsBriefDeps {
  store: NewsBriefStore;
  fetchItems: () => Promise<ProviderNewsItem[]>;
  /** Null when no model is configured: the run records the reason and writes nothing. */
  generate: ((req: { system: string; prompt: string }) => Promise<string>) | null;
  modelLabel: string | null;
  now?: () => Date;
  /** How far back a brief may reach. Also the window when a token has no brief yet. */
  lookbackHours?: number;
  maxItemsPerBrief?: number;
  marketFor?: (token: Token) => Promise<BriefMarketRead | null>;
}

export async function runNewsBriefs(deps: NewsBriefDeps): Promise<NewsBriefRunReport> {
  const now = deps.now?.() ?? new Date();
  const startedAt = now.toISOString();
  const lookbackHours = deps.lookbackHours ?? 24;
  const maxItems = deps.maxItemsPerBrief ?? 12;
  const sinceIso = new Date(now.getTime() - lookbackHours * 3_600_000).toISOString();

  const base = {
    startedAt,
    itemsFetched: 0,
    itemsNew: 0,
    matchesNew: 0,
    briefsPublished: 0,
    briefsRefused: 0,
    outcomes: [] as BriefOutcome[],
  };

  const finish = async (
    status: NewsBriefRunReport["status"],
    note: string | null,
    extra: Partial<NewsBriefRunReport> = {},
  ): Promise<NewsBriefRunReport> => {
    const report: NewsBriefRunReport = {
      ...base,
      ...extra,
      status,
      note,
      finishedAt: new Date().toISOString(),
    };
    await deps.store
      .recordRun({
        startedAt: report.startedAt,
        finishedAt: report.finishedAt,
        status: report.status,
        itemsFetched: report.itemsFetched,
        itemsNew: report.itemsNew,
        matchesNew: report.matchesNew,
        briefsPublished: report.briefsPublished,
        briefsRefused: report.briefsRefused,
        note: report.note,
      })
      .catch(() => undefined);
    return report;
  };

  let items: ProviderNewsItem[];
  try {
    items = await deps.fetchItems();
  } catch (err) {
    return finish("ingest_failed", `the provider news read failed: ${messageOf(err)}`);
  }
  base.itemsFetched = items.length;

  if (items.length === 0) {
    return finish("empty", "the provider returned no news items, so no brief was written");
  }

  base.itemsNew = await deps.store.insertItems(items);

  const tokens = await deps.store.listTokens();
  const recent = await deps.store.listItemsSince(sinceIso);
  const matches: NewsMatchRow[] = [];
  for (const item of recent) {
    for (const match of matchNewsToTokens(item, tokens)) {
      matches.push({ itemId: item.id, tokenId: match.tokenId, term: match.term, field: match.field });
    }
  }
  base.matchesNew = await deps.store.insertMatches(matches);

  if (!deps.generate || !deps.modelLabel) {
    return finish(
      "model_skipped",
      "no model is configured (AGENT_MODEL_API_KEY, AGENT_MODEL_BASE_URL and AGENT_MODEL_ID), so the news was stored and matched but no brief was written",
    );
  }

  for (const token of tokens) {
    const last = await deps.store.latestPublishedBriefForToken(token.id);
    const lastMs = last ? Date.parse(last.window_end) : Number.NaN;
    const windowStartMs = Math.max(
      Number.isFinite(lastMs) ? lastMs : 0,
      now.getTime() - lookbackHours * 3_600_000,
    );
    const windowStart = new Date(windowStartMs).toISOString();
    const windowEnd = now.toISOString();

    const matched = await deps.store.listMatchedItemsForToken(token.id, windowStart, maxItems);
    if (matched.length === 0) {
      base.outcomes.push({
        tokenId: token.id,
        symbol: token.symbol,
        status: "skipped",
        reason: "no new matched item in the window, so no brief was written",
        briefId: null,
        citedIds: [],
        body: null,
        windowStart,
        windowEnd,
      });
      continue;
    }

    const sources: BriefSource[] = matched.map((m) => ({
      id: m.item.id,
      publisher: m.item.publisher,
      title: m.item.title,
      body: m.item.body,
      url: m.item.url,
      publishedAt: m.item.publishedAt,
      term: m.term,
    }));

    const market = deps.marketFor ? await deps.marketFor(token).catch(() => null) : null;
    const { system, prompt } = buildBriefPrompt({
      token: {
        symbol: token.symbol,
        name: token.name,
        underlying: token.underlying_symbol ?? null,
      },
      windowStart,
      windowEnd,
      sources,
      market,
    });

    let raw: string;
    try {
      raw = await deps.generate({ system, prompt });
    } catch (err) {
      const reason = `the model call failed: ${messageOf(err)}`;
      const briefId = await deps.store.insertBrief({
        tokenId: token.id,
        status: "rejected",
        reason,
        model: deps.modelLabel,
        windowStart,
        windowEnd,
        body: null,
        citedItemIds: [],
        writtenAt: new Date().toISOString(),
      });
      base.briefsRefused += 1;
      base.outcomes.push({
        tokenId: token.id,
        symbol: token.symbol,
        status: "rejected",
        reason,
        briefId,
        citedIds: [],
        body: null,
        windowStart,
        windowEnd,
      });
      continue;
    }

    const byId = new Map<string, string>();
    for (const source of sources) byId.set(source.id, `${source.title}. ${source.body}`);
    if (market) byId.set(MARKET_SOURCE_ID, marketSourceText(market));

    const checked = verifyBriefOutput(raw, (id) => byId.get(id) ?? null);
    if (!checked.ok) {
      const briefId = await deps.store.insertBrief({
        tokenId: token.id,
        status: checked.status,
        reason: checked.reason,
        model: deps.modelLabel,
        windowStart,
        windowEnd,
        body: null,
        citedItemIds: [],
        writtenAt: new Date().toISOString(),
      });
      base.briefsRefused += 1;
      base.outcomes.push({
        tokenId: token.id,
        symbol: token.symbol,
        status: checked.status,
        reason: checked.reason,
        briefId,
        citedIds: [],
        body: null,
        windowStart,
        windowEnd,
      });
      continue;
    }

    const citedIds = checked.citedIds.filter((id) => id !== MARKET_SOURCE_ID);
    const briefId = await deps.store.insertBrief({
      tokenId: token.id,
      status: "published",
      reason: null,
      model: deps.modelLabel,
      windowStart,
      windowEnd,
      body: checked.body,
      citedItemIds: citedIds,
      writtenAt: new Date().toISOString(),
    });
    base.briefsPublished += 1;
    base.outcomes.push({
      tokenId: token.id,
      symbol: token.symbol,
      status: "published",
      reason: null,
      briefId,
      citedIds,
      body: checked.body,
      windowStart,
      windowEnd,
    });
  }

  const note =
    base.briefsPublished === 0
      ? base.outcomes.some((o) => o.status !== "skipped")
        ? "no brief was published: every attempt was refused by the source checks"
        : `no brief was written: none of the ${matches.length} match(es) in this window was new, or none was mapped to a token`
      : null;

  return finish("completed", note);
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The stored read a brief may cite, or null when the token has no snapshot or
 * the snapshot is older than the window it would be printed in.
 */
export async function marketReadForToken(token: Token): Promise<BriefMarketRead | null> {
  const snapshot = await latestSnapshotForToken(token.id);
  if (!snapshot) return null;
  if (!marketReadAgeOk(snapshot.retrieved_at ?? null)) return null;
  const payload =
    typeof snapshot.payload_json === "string"
      ? (JSON.parse(snapshot.payload_json) as Record<string, unknown>)
      : snapshot.payload_json;
  const price = Number(payload?.current_price);
  const change = Number(payload?.price_change_percentage_24h);
  if (!Number.isFinite(price)) return null;
  return {
    symbol: token.symbol,
    priceUsd: price,
    change24hPct: Number.isFinite(change) ? change : null,
    retrievedAt: snapshot.retrieved_at ?? null,
  };
}

export const defaultNewsBriefDeps: Omit<NewsBriefDeps, "generate" | "modelLabel"> = {
  store: defaultStore,
  fetchItems: () => fetchProviderNews(),
  marketFor: marketReadForToken,
};

export interface EnvGate {
  ready: boolean;
  missing: { name: string; why: string }[];
}

/**
 * What the ingest needs: a database to store items in and a provider key that
 * may read the news endpoint (it is a Pro-only route).
 */
export function newsIngestEnvGate(env: Record<string, string | undefined>): EnvGate {
  const missing: EnvGate["missing"] = [];
  if (!env.DATABASE_URL?.trim()) {
    missing.push({ name: "DATABASE_URL", why: "there is no database to record news items in" });
  }
  if (!env.COINGECKO_API_KEY?.trim()) {
    missing.push({ name: "COINGECKO_API_KEY", why: "the provider news endpoint is Pro-only and needs the key" });
  }
  return { ready: missing.length === 0, missing };
}

/**
 * What the brief needs: the same `AGENT_MODEL_*` variables the agent runner
 * reads. Absent, the run still ingests and matches, then says which variable
 * was missing rather than writing a brief nobody can attribute.
 */
export function briefModelEnvGate(env: Record<string, string | undefined>): EnvGate {
  const missing: EnvGate["missing"] = [];
  if (!env.AGENT_MODEL_API_KEY?.trim()) {
    missing.push({ name: "AGENT_MODEL_API_KEY", why: "there is no model credential to write a brief with" });
  }
  if (!env.AGENT_MODEL_BASE_URL?.trim()) {
    missing.push({ name: "AGENT_MODEL_BASE_URL", why: "there is no model endpoint to send the brief to" });
  }
  if (!env.AGENT_MODEL_ID?.trim()) {
    missing.push({ name: "AGENT_MODEL_ID", why: "there is no model id to ask for a brief" });
  }
  return { ready: missing.length === 0, missing };
}

/** The generator the run uses, or null with the gate saying why it is null. */
export function resolveBriefGenerator(
  env: Record<string, string | undefined> = process.env,
): { generate: (req: { system: string; prompt: string }) => Promise<string>; label: string } | null {
  const gate = briefModelEnvGate(env);
  if (!gate.ready) return null;
  const adapter = openAiCompatibleAdapter({
    baseUrl: env.AGENT_MODEL_BASE_URL!.trim(),
    apiKey: env.AGENT_MODEL_API_KEY!.trim(),
    model: env.AGENT_MODEL_ID!.trim(),
  });
  return {
    label: adapter.label,
    generate: async (req) => (await adapter.generate({ ...req, allowedNumbers: [] })).text,
  };
}

export { defaultStore as newsBriefPostgresStore };
