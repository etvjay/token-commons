/**
 * The run, end to end, against an in-memory store.
 *
 * These tests exist because the interesting failures are not in a single
 * function: they are "a second run duplicated a brief", "an empty feed produced
 * a sentence anyway", "a brief cited an id nobody gave it" and "no model was
 * configured, so something wrote anyway". Each is asserted as a read of the
 * stored rows and the run report.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeProviderNews,
  runNewsBriefs,
  type NewsBriefStore,
  type ProviderNewsItem,
  type StoredNewsItem,
} from "./news-briefs";
import { matchNewsToTokens } from "./news-match";
import type { Token } from "./types";

function token(over: Partial<Token> & Pick<Token, "id" | "symbol">): Token {
  return {
    network: "solana-mainnet-beta",
    address: `mint-${over.id}`,
    name: over.symbol,
    coingecko_id: null,
    decimals: 6,
    metadata_source: "coingecko",
    is_demo: false,
    asset_class: "tokenized_equity",
    underlying_symbol: null,
    ...over,
  };
}

const TOKENS: Token[] = [
  token({ id: "tok_nvdax", symbol: "NVDAx", name: "NVIDIA xStock", underlying_symbol: "NVDA" }),
  token({ id: "tok_mstrx", symbol: "MSTRx", name: "MicroStrategy xStock", underlying_symbol: "MSTR" }),
  token({ id: "tok_jup", symbol: "JUP", name: "Jupiter", asset_class: "crypto", underlying_symbol: null }),
];

interface BriefRow {
  tokenId: string;
  status: "published" | "rejected" | "unsupported";
  reason: string | null;
  model: string;
  windowStart: string;
  windowEnd: string;
  body: string | null;
  citedItemIds: string[];
  writtenAt: string;
}

class MemoryStore implements NewsBriefStore {
  items = new Map<string, StoredNewsItem>();
  matches = new Map<string, { term: string; field: "title" | "body" }>();
  briefs: (BriefRow & { id: string })[] = [];
  runs: { status: string; note: string | null; briefsPublished: number; briefsRefused: number }[] = [];
  private clock = 0;

  async insertItems(items: ProviderNewsItem[]): Promise<number> {
    let inserted = 0;
    for (const item of items) {
      if (this.items.has(item.id)) continue;
      this.items.set(item.id, { ...item, retrievedAt: new Date().toISOString() });
      inserted += 1;
    }
    return inserted;
  }

  async listItemsSince(sinceIso: string): Promise<StoredNewsItem[]> {
    const since = Date.parse(sinceIso);
    return [...this.items.values()]
      .filter((i) => Date.parse(i.publishedAt ?? i.retrievedAt) >= since)
      .sort((a, b) => Date.parse(b.publishedAt ?? b.retrievedAt) - Date.parse(a.publishedAt ?? a.retrievedAt));
  }

  async insertMatches(rows: { itemId: string; tokenId: string; term: string; field: "title" | "body" }[]) {
    let inserted = 0;
    for (const row of rows) {
      const key = `${row.itemId}:${row.tokenId}`;
      if (this.matches.has(key)) continue;
      this.matches.set(key, { term: row.term, field: row.field });
      inserted += 1;
    }
    return inserted;
  }

  async listTokens(): Promise<Token[]> {
    return TOKENS;
  }

  async listMatchedItemsForToken(tokenId: string, sinceIso: string, limit: number) {
    const since = Date.parse(sinceIso);
    const out: { item: StoredNewsItem; term: string; field: "title" | "body" }[] = [];
    for (const [key, match] of this.matches) {
      const [itemId, matchedToken] = key.split(":");
      if (matchedToken !== tokenId) continue;
      const item = this.items.get(itemId);
      if (!item) continue;
      if (Date.parse(item.publishedAt ?? item.retrievedAt) <= since) continue;
      out.push({ item, term: match.term, field: match.field });
    }
    return out
      .sort((a, b) => Date.parse(b.item.publishedAt ?? b.item.retrievedAt) - Date.parse(a.item.publishedAt ?? a.item.retrievedAt))
      .slice(0, limit);
  }

  async latestPublishedBriefForToken(tokenId: string) {
    return this.briefs
      .filter((b) => b.tokenId === tokenId && b.status === "published")
      .sort((a, b) => Date.parse(b.windowEnd) - Date.parse(a.windowEnd))
      .map((b) => ({
        id: b.id,
        token_id: b.tokenId,
        status: b.status,
        reason: b.reason,
        model: b.model,
        window_start: b.windowStart,
        window_end: b.windowEnd,
        written_at: b.writtenAt,
        body: b.body,
        cited_item_ids: b.citedItemIds,
      }))[0];
  }

  async insertBrief(brief: Omit<BriefRow, "id">) {
    const row = { ...brief, id: `brief_${++this.clock}` };
    this.briefs.push(row);
    return row.id;
  }

  async recordRun(run: {
    status: string;
    note: string | null;
    briefsPublished: number;
    briefsRefused: number;
  }) {
    this.runs.push(run);
  }
}

const NOW = new Date("2026-12-15T15:00:00Z");

function item(over: Partial<ProviderNewsItem> & Pick<ProviderNewsItem, "id" | "title">): ProviderNewsItem {
  return {
    provider: "CoinGecko",
    publisher: "The Block",
    body: "",
    url: `https://example.com/${over.id}`,
    publishedAt: "2026-12-15T12:00:00.000Z",
    ...over,
  };
}

/** A model that cites every id it was given, one sentence per item. */
function citingGenerator(calls: { prompt: string }[] = []) {
  return async ({ prompt }: { system: string; prompt: string }) => {
    calls.push({ prompt });
    const ids = [...prompt.matchAll(/### id: (news_[a-z0-9_]+)/g)].map((m) => m[1]);
    const sentences = ids.slice(0, 2).map((id) => {
      const title = new RegExp(`### id: ${id}\\n[\\s\\S]*?\\nTitle: (.+)`).exec(prompt)?.[1] ?? "";
      return { text: `The provider reported: ${title}.`, cites: [id] };
    });
    return JSON.stringify({ sentences });
  };
}

const FEED: ProviderNewsItem[] = [
  item({
    id: "news_1",
    title: "Nvidia gives Amazon 364 days to pay for AI chips",
    body: "Nvidia extended payment terms.",
  }),
  item({
    id: "news_2",
    title: "Strategy adds to its preferred share programme",
    body: "The company raised 500 million dollars.",
  }),
  item({ id: "news_3", title: "Solana memecoin volume climbs", body: "No company was named." }),
];

test("two matched items produce a published brief that cites them", async () => {
  const store = new MemoryStore();
  const report = await runNewsBriefs({
    store,
    fetchItems: async () => FEED,
    generate: citingGenerator(),
    modelLabel: "openai-compatible:test-model",
    now: () => NOW,
  });

  assert.equal(report.status, "completed");
  assert.equal(report.itemsFetched, 3);
  assert.equal(report.itemsNew, 3);
  assert.equal(report.briefsPublished, 2);

  const published = store.briefs.filter((b) => b.status === "published");
  assert.deepEqual(
    published.map((b) => b.tokenId).sort(),
    ["tok_mstrx", "tok_nvdax"],
  );

  const nvda = published.find((b) => b.tokenId === "tok_nvdax")!;
  assert.deepEqual(nvda.citedItemIds, ["news_1"]);
  assert.match(nvda.body ?? "", /Nvidia gives Amazon 364 days/);
  assert.equal(nvda.windowEnd, NOW.toISOString());
  assert.ok(nvda.windowStart < nvda.windowEnd);

  // The unrelated item is stored and matched to nothing, and JUP has no brief.
  assert.equal(store.matches.size, 2);
  const jup = report.outcomes.find((o) => o.symbol === "JUP")!;
  assert.equal(jup.status, "skipped");
  assert.match(jup.reason ?? "", /no new matched item/);
});

test("running the ingest twice adds nothing twice and writes no second brief", async () => {
  const store = new MemoryStore();
  const deps = {
    store,
    fetchItems: async () => FEED,
    generate: citingGenerator(),
    modelLabel: "openai-compatible:test-model",
    now: () => NOW,
  };
  const first = await runNewsBriefs(deps);
  const second = await runNewsBriefs(deps);

  assert.equal(first.itemsNew, 3);
  assert.equal(second.itemsNew, 0);
  assert.equal(second.matchesNew, 0);
  assert.equal(store.items.size, 3);
  assert.equal(store.matches.size, 2);
  assert.equal(store.briefs.length, 2, "a second run must not write a second brief");
  assert.equal(second.briefsPublished, 0);
  assert.match(second.note ?? "", /no brief was written/);
});

test("an empty feed writes no brief and says so", async () => {
  const store = new MemoryStore();
  const report = await runNewsBriefs({
    store,
    fetchItems: async () => [],
    generate: citingGenerator(),
    modelLabel: "openai-compatible:test-model",
    now: () => NOW,
  });
  assert.equal(report.status, "empty");
  assert.equal(report.briefsPublished, 0);
  assert.equal(store.briefs.length, 0);
  assert.match(report.note ?? "", /returned no news items/);
  assert.equal(store.runs[0].status, "empty");
});

test("with no model configured the items are still stored, and no brief is written", async () => {
  const store = new MemoryStore();
  const report = await runNewsBriefs({
    store,
    fetchItems: async () => FEED,
    generate: null,
    modelLabel: null,
    now: () => NOW,
  });
  assert.equal(report.status, "model_skipped");
  assert.equal(store.items.size, 3);
  assert.equal(store.matches.size, 2);
  assert.equal(store.briefs.length, 0);
  assert.match(report.note ?? "", /AGENT_MODEL_API_KEY/);
});

test("a model that cites an id it was not given is rejected, and the refusal is stored", async () => {
  const store = new MemoryStore();
  const report = await runNewsBriefs({
    store,
    fetchItems: async () => FEED,
    generate: async () =>
      JSON.stringify({
        sentences: [{ text: "Nvidia gave Amazon terms.", cites: ["news_1", "news_from_elsewhere"] }],
      }),
    modelLabel: "openai-compatible:test-model",
    now: () => NOW,
  });

  assert.equal(report.briefsPublished, 0);
  assert.equal(report.status, "completed");
  const refused = store.briefs.filter((b) => b.status === "rejected");
  assert.equal(refused.length, 2);
  assert.match(refused[0].reason ?? "", /news_from_elsewhere/);
  assert.equal(refused[0].body, null);
  assert.match(report.note ?? "", /refused/);
});

test("a model call that throws is recorded as a refusal, not published", async () => {
  const store = new MemoryStore();
  const report = await runNewsBriefs({
    store,
    fetchItems: async () => FEED,
    generate: async () => {
      throw new Error("endpoint 503");
    },
    modelLabel: "openai-compatible:test-model",
    now: () => NOW,
  });
  assert.equal(report.briefsPublished, 0);
  assert.equal(store.briefs.every((b) => b.status === "rejected" && b.body === null), true);
  assert.match(store.briefs[0].reason ?? "", /endpoint 503/);
});

test("a provider failure is reported as ingest_failed and writes nothing", async () => {
  const store = new MemoryStore();
  const report = await runNewsBriefs({
    store,
    fetchItems: async () => {
      throw new Error("provider news 401");
    },
    generate: citingGenerator(),
    modelLabel: "openai-compatible:test-model",
    now: () => NOW,
  });
  assert.equal(report.status, "ingest_failed");
  assert.match(report.note ?? "", /401/);
  assert.equal(store.briefs.length, 0);
});

test("the provider payload is normalised with a stable id either way", () => {
  const items = normalizeProviderNews([
    {
      id: 7,
      title: "  Nvidia signs a supply deal  ",
      description: "<p>Chips &amp; more</p>",
      url: "https://example.com/a",
      news_site: "The Block",
      published_at: "2026-12-15T09:00:00Z",
    },
    {
      title: "No provider id here",
      url: "https://example.com/b",
      author: "A Reporter",
      published_at: "not a date",
    },
    { title: "", url: "https://example.com/c" },
    { title: "Bad url", url: "javascript:alert(1)" },
  ]);

  assert.equal(items.length, 2);
  assert.equal(items[0].id, "news_7");
  assert.equal(items[0].title, "Nvidia signs a supply deal");
  assert.equal(items[0].publisher, "The Block");
  assert.equal(items[0].publishedAt, "2026-12-15T09:00:00.000Z");
  assert.match(items[1].id, /^news_[0-9a-f]{32}$/);
  assert.equal(items[1].publishedAt, null);
  assert.equal(items[1].publisher, "A Reporter");
});

test("the live payload shape is read: posted_at, source_name, no id, no body", () => {
  // Captured from the provider's /news on 15 Dec 2026, verbatim keys.
  const items = normalizeProviderNews([
    {
      title: "NVIDIA saw a short-term plunge, falling nearly 3% and currently trading near $178.",
      url: "https://lookonchain.com/feeds/86042",
      image: "https://assets.coingecko.com/articles/images/109046790/large/data.?1797349323",
      author: "Lookonchain",
      posted_at: "2026-12-15T15:42:03Z",
      type: "news",
      source_name: "Lookonchain",
      related_coin_ids: [],
    },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].publisher, "Lookonchain");
  assert.equal(items[0].publishedAt, "2026-12-15T15:42:03.000Z");
  assert.match(items[0].id, /^news_[0-9a-f]{32}$/);
  assert.equal(items[0].body, "", "the provider sends no article body, so none is invented");
});

test("the same URL yields the same id on a second read", () => {
  const raw = [{ title: "Same story", url: "https://example.com/same" }];
  assert.deepEqual(normalizeProviderNews(raw), normalizeProviderNews(raw));
});

test("matching the same item twice is a no-op on the store", async () => {
  const store = new MemoryStore();
  const item = FEED[0];
  const matches = matchNewsToTokens(item, TOKENS);
  assert.equal(await store.insertMatches([]), 0);
  const withIds = matches.map((m) => ({ itemId: item.id, tokenId: m.tokenId, term: m.term, field: m.field }));
  assert.equal(await store.insertMatches(withIds), 1);
  assert.equal(await store.insertMatches(withIds), 0);
});
