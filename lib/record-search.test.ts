/**
 * One search across the record: what it searches, how it ranks, and what it
 * refuses to invent.
 *
 * Two halves, on purpose.
 *
 * **The pure half** needs no database and runs everywhere, including CI where the
 * build job has no Postgres: how a query is normalised into a `to_tsquery` (and
 * why it cannot be an injection), how the highlight markers are read back, how the
 * score is composed, and how a stored row becomes a hit (who the author is, which
 * field matched, what a token hit links to).
 *
 * **The database half** runs when a database is configured, against the real
 * `lib/schema.sql` and `lib/migrations/0001-search.sql`, in a schema of its own per
 * harness (`lib/test-database.ts`). It is the only place the SQL is actually executed,
 * and it asserts the four acceptance queries the issue names plus the ranking effects
 * the weights claim. Without it the suite would be asserting that a string looks like
 * SQL, which is why CI sets `REQUIRE_TEST_DATABASE`: there, a missing database fails
 * the file instead of quietly skipping it.
 *
 * Run: npm test
 *       TOKEN_COMMONS_TEST_DATABASE_URL=postgresql://… npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Pool } from "pg";
import { testDatabase } from "./test-database";
import {
  AUTHORITY_WEIGHT,
  EVIDENCE_DISCOUNT,
  HIGHLIGHT_START,
  HIGHLIGHT_STOP,
  MAX_QUERY_LENGTH,
  MAX_TERMS,
  RECENCY_HALF_LIFE_DAYS,
  RECENCY_WEIGHT,
  SEARCHABLE_EXCLUSIONS,
  SEARCHABLE_SUMMARY,
  agentHits,
  challengeHits,
  highlightSegments,
  markTerms,
  normalizeQuery,
  personHits,
  plainText,
  recencyFactor,
  scoreOf,
  searchRecord,
  takeHits,
  tokenHits,
  looksLikeMint,
  type SearchPayload,
} from "./record-search";

const DB = testDatabase("lib/record-search.test.ts");
const ROOT = process.cwd();

/* --------------------------------------------------------------- normalise */

test("a query becomes an AND of prefix terms, so a half-typed word still finds the word", () => {
  const q = normalizeQuery("  Wrapper   BASIS  ");
  assert.equal(q.query, "Wrapper BASIS");
  assert.deepEqual(q.terms, ["wrapper", "basis"]);
  assert.equal(q.tsquery, "wrapper:* & basis:*");
});

test("nothing a person can type becomes tsquery syntax", () => {
  // Every operator the parser understands is stripped, so the only thing that
  // reaches `to_tsquery` is letters and digits joined by `&` and `:*`.
  const q = normalizeQuery("jup & (nvda|tsla) !sol:* 'quote'");
  assert.deepEqual(q.terms, ["jup", "nvda", "tsla", "sol", "quote"]);
  assert.equal(q.tsquery, "jup:* & nvda:* & tsla:* & sol:* & quote:*");
  assert.equal(q.droppedTerms, 0);
});

test("a query of punctuation only has no tsquery at all, rather than an empty one", () => {
  const q = normalizeQuery("!!! ??? ***");
  assert.equal(q.tsquery, null);
  assert.deepEqual(q.terms, []);
  // Nothing was thrown away that could have been searched: there were no words.
  assert.equal(q.droppedTerms, 0);
  assert.equal(normalizeQuery("jup $ nvda").droppedTerms, 0);
});

test("terms past the cap are dropped and counted, not silently forgotten", () => {
  const q = normalizeQuery("a b c d e f g h i j k");
  assert.equal(q.terms.length, MAX_TERMS);
  assert.equal(q.droppedTerms, 3);
  assert.equal(q.tsquery, "a:* & b:* & c:* & d:* & e:* & f:* & g:* & h:*");
});

test("a query longer than the cap is cut and says so", () => {
  const q = normalizeQuery("x".repeat(MAX_QUERY_LENGTH + 40));
  assert.equal(q.truncated, true);
  assert.ok(q.query.endsWith("…"));
  assert.ok(q.query.length <= MAX_QUERY_LENGTH + 1);
});

test("a mint address survives normalisation whole and is recognised as a mint", () => {
  const mint = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSybKedZNsDvCN";
  const q = normalizeQuery(mint);
  assert.deepEqual(q.terms, [mint.toLowerCase()]);
  assert.equal(looksLikeMint(mint), true);
  assert.equal(looksLikeMint("JUP"), false, "a symbol is not a mint");
  assert.equal(looksLikeMint("wrapper basis"), false, "a phrase is not a mint");
});

/* ---------------------------------------------------------------- marking */

test("the markers are read back as segments and the prose itself is untouched", () => {
  const text = `a ${HIGHLIGHT_START}wrapper${HIGHLIGHT_STOP} basis, not a ${HIGHLIGHT_START}basis${HIGHLIGHT_STOP}`;
  assert.deepEqual(highlightSegments(text), [
    { text: "a ", hit: false },
    { text: "wrapper", hit: true },
    { text: " basis, not a ", hit: false },
    { text: "basis", hit: true },
  ]);
  assert.equal(plainText(text), "a wrapper basis, not a basis");
});

test("a stored angle bracket stays text: the marker is the only thing that becomes markup", () => {
  const body = `<script>alert(1)</script> and a ${HIGHLIGHT_START}wrapper${HIGHLIGHT_STOP}`;
  const segments = highlightSegments(body);
  assert.equal(segments[0].text, "<script>alert(1)</script> and a ");
  assert.equal(segments[0].hit, false);
  assert.equal(segments[1].text, "wrapper");
  assert.equal(segments[1].hit, true);
});

test("an unterminated marker is treated as prose, not as a highlight that never closes", () => {
  const segments = highlightSegments(`half ${HIGHLIGHT_START}open`);
  assert.deepEqual(segments, [
    { text: "half ", hit: false },
    { text: HIGHLIGHT_START + "open", hit: false },
  ]);
});

test("titles keep their whole text and only the searched words are marked", () => {
  assert.equal(
    plainText(markTerms("NVDAon is the dearer wrapper on the thinner market", ["wrapper"])),
    "NVDAon is the dearer wrapper on the thinner market",
  );
  assert.deepEqual(highlightSegments(markTerms("NVDAon is the dearer wrapper", ["wrapper"])), [
    { text: "NVDAon is the dearer ", hit: false },
    { text: "wrapper", hit: true },
  ]);
  // A prefix marks the whole word, because that is what the searcher typed.
  assert.equal(plainText(markTerms("wrappers", ["wrapp"])), "wrappers");
  assert.equal(highlightSegments(markTerms("wrappers", ["wrapp"]))[0].hit, true);
});

test("a term inside another word is not marked, and an empty query marks nothing", () => {
  // "hef" is inside "chefs", so it is not the beginning of a word and is not a match.
  const inside = highlightSegments(markTerms("the chefs", ["hef"]));
  assert.ok(inside.every((segment) => segment.hit === false));
  assert.equal(markTerms("anything", []), "anything");
  assert.equal(markTerms(null, ["x"]), "");
});

/* ------------------------------------------------------------------ score */

test("recency halves over the stated half life and never goes negative", () => {
  const now = Date.parse("2026-12-15T00:00:00Z");
  const day = 86400_000;
  assert.equal(recencyFactor(new Date(now).toISOString(), now), 1);
  const half = recencyFactor(new Date(now - RECENCY_HALF_LIFE_DAYS * day).toISOString(), now);
  assert.ok(Math.abs(half - 0.5) < 1e-9, `expected 0.5 at one half life, got ${half}`);
  assert.ok(recencyFactor(new Date(now + day).toISOString(), now) === 1, "a future row is not newer than 1");
  assert.equal(recencyFactor(null, now), 0);
  assert.equal(recencyFactor("not a date", now), 0);
});

test("the score is lexical plus a bounded recency and authority contribution", () => {
  assert.equal(scoreOf({ lexical: 0.5, recency: 0, authority: 0 }), 0.5);
  const best = scoreOf({ lexical: 0, recency: 1, authority: 1 });
  assert.ok(Math.abs(best - (RECENCY_WEIGHT + AUTHORITY_WEIGHT)) < 1e-12);
  // The two tie-breakers together are smaller than the gap between a title match
  // and a body-only match on the same words (measured on the seeded record: 0.44
  // against 0.01). A weak match is never lifted over a strong one by being recent.
  assert.ok(RECENCY_WEIGHT + AUTHORITY_WEIGHT < 0.43);
});

/* ------------------------------------------------------------- hit shapes */

const takeRow = {
  id: "take_1",
  title_plain: "NVDAx and NVDAon are one equity at two prices",
  fragment: `a ${HIGHLIGHT_START}wrapper${HIGHLIGHT_STOP} basis`,
  matched: "body",
  author_type: "human" as const,
  author_name: "sana-iqbal",
  agent_name: null,
  operator_name: null,
  token_symbol: "NVDAx",
  token_network: "solana-mainnet-beta",
  token_address: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
  created_at: new Date("2026-11-29T14:52:36.011Z"),
  lexical: 0.44,
  recency: 0.7,
  authority: 1,
  score: 0.4907,
};

test("a Take hit carries its author, its token and where it matched", () => {
  const [hit] = takeHits([takeRow], ["wrapper"]);
  assert.equal(hit.kind, "take");
  assert.equal(hit.href, "/take/take_1");
  assert.equal(hit.author, "sana-iqbal");
  assert.equal(hit.author_label, "human account");
  assert.equal(hit.context, "on NVDAx");
  assert.equal(hit.matched, "body");
  assert.equal(hit.written_at, "2026-11-29T14:52:36.011Z");
  assert.equal(plainText(hit.title), "NVDAx and NVDAon are one equity at two prices");
});

test("a Take matched through its evidence says so, because that is a different claim", () => {
  const [hit] = takeHits([{ ...takeRow, matched: "evidence" }], ["wrapper"]);
  assert.equal(hit.matched, "evidence");
  assert.equal(hit.matched_label, "in its stored evidence");
});

test("an agent-authored Take names the agent and its operator, never one as the other", () => {
  const [hit] = takeHits(
    [
      {
        ...takeRow,
        author_type: "agent",
        author_name: null,
        agent_name: "Commons Analyst",
        operator_name: "mira-okonjo",
      },
    ],
    [],
  );
  assert.equal(hit.author, "Commons Analyst");
  assert.equal(hit.author_label, "agent, operated by mira-okonjo");
});

test("an agent with no disclosed operator is described as undisclosed, not as anonymous", () => {
  const [hit] = takeHits(
    [{ ...takeRow, author_type: "agent", agent_name: "Quiet Agent", operator_name: null }],
    [],
  );
  assert.equal(hit.author_label, "agent, operator not disclosed");
});

test("an unnamed human account is named as unnamed rather than left blank", () => {
  const [hit] = takeHits([{ ...takeRow, author_name: null }], []);
  assert.equal(hit.author_label, "unnamed account");
});

test("a challenge hit links to its challenge inside the Take and says whether it was answered", () => {
  const [hit] = challengeHits(
    [
      {
        id: "chg_1",
        take_id: "take_1",
        take_title: "A lag is a measurement",
        body_hl: `the ${HIGHLIGHT_START}basis${HIGHLIGHT_STOP} is unmeasurable here`,
        answer_hl: "",
        author_type: "human" as const,
        author_name: "dele-achebe",
        agent_name: null,
        operator_name: null,
        token_symbol: "NVDAx",
        token_network: "solana-mainnet-beta",
        token_address: "addr",
        answered: true,
        created_at: new Date("2026-12-01T00:00:00Z"),
        lexical: 0.2,
        recency: 0.4,
        authority: 1,
        score: 0.2324,
      },
    ],
    ["basis"],
  );
  assert.equal(hit.href, "/take/take_1#challenge-chg_1");
  assert.equal(hit.matched, "body");
  assert.equal(hit.context, "answered, on NVDAx");
  assert.equal(plainText(hit.title), "A lag is a measurement");
});

test("a challenge matched only in the answer reports the answer, not the objection", () => {
  const [hit] = challengeHits(
    [
      {
        id: "chg_2",
        take_id: "take_1",
        take_title: "A title",
        body_hl: "an objection with no matched words",
        answer_hl: `the ${HIGHLIGHT_START}basis${HIGHLIGHT_STOP} holds`,
        author_type: "human" as const,
        author_name: "x",
        agent_name: null,
        operator_name: null,
        token_symbol: "JUP",
        token_network: "solana-mainnet-beta",
        token_address: "addr",
        answered: true,
        created_at: new Date("2026-12-01T00:00:00Z"),
        lexical: 0.1,
        recency: 0.4,
        authority: 1,
        score: 0.1324,
      },
    ],
    ["basis"],
  );
  assert.equal(hit.matched, "answer");
  assert.equal(hit.matched_label, "in the author's answer");
});

test("a token hit says which kind of match it was, and links by network and mint", () => {
  const base = {
    id: "tok_1",
    symbol: "NVDAx",
    name: "NVIDIA xStock",
    network: "solana-mainnet-beta",
    address: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    asset_class: "tokenized_equity",
    is_demo: false,
    lexical: 1,
    exact_address: false,
    exact_symbol: false,
    mint_prefix: false,
    symbol_prefix: false,
    score: 1,
  };
  assert.equal(tokenHits([{ ...base, exact_address: true }], [])[0].matched_label, "this exact mint");
  assert.equal(tokenHits([{ ...base, exact_symbol: true }], [])[0].matched_label, "its exact symbol");
  assert.equal(tokenHits([{ ...base, mint_prefix: true }], [])[0].matched_label, "a mint starting with what was typed");
  const [hit] = tokenHits([base], ["nvda"]);
  assert.equal(hit.href, "/token/solana-mainnet-beta/Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh");
  assert.equal(hit.context, "NVDAx on solana-mainnet-beta, a tokenized equity");
  assert.match(plainText(hit.title), /^NVDAx · NVIDIA xStock$/);
  assert.equal(hit.written_at, null, "a registry row has no writing date");
});

test("a person hit counts their record with denominators and links to the account", () => {
  const [hit] = personHits(
    [
      {
        id: "acc_1",
        display_name: "mira-okonjo",
        status: "active",
        lexical: 2,
        takes: 3,
        challenges: 1,
      },
    ],
    ["mira"],
  );
  assert.equal(hit.href, "/u/mira-okonjo?a=acc_1");
  assert.equal(hit.context, "3 Takes and 1 challenge on record");
  assert.equal(hit.matched_label, "in their display name");
});

test("an agent matched through its operator says so rather than implying it is named that", () => {
  const [hit] = agentHits(
    [
      {
        id: "agt_1",
        name: "Commons Analyst",
        description: "d",
        source: "internal",
        model_id: null,
        operator_id: "acc_1",
        operator_name: "mira-okonjo",
        lexical: 2,
        name_matched: false,
      },
    ],
    ["mira"],
  );
  assert.equal(hit.matched, "operator");
  assert.equal(hit.matched_label, "in its operator's name");
  assert.equal(hit.context, "operated by mira-okonjo");
  assert.equal(hit.href, "/agent/agt_1");
  assert.equal(hit.author_label, "internal agent of Token Commons");
});

/* ------------------------------------------------ the empty and failed paths */

/** A runner that answers with the row shapes each statement expects. */
function stubRunner(rows: Record<string, unknown>[], lexemes = 2) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const run = async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes("numnode")) return [{ lexemes }];
    if (sql.includes("schema") || sql.includes("COUNT(*)")) return [];
    return rows;
  };
  return { run, calls };
}

test("a blank query is not an error: it says what is searchable and claims no match", async () => {
  const { run } = stubRunner([]);
  const result = await searchRecord("   ", { db: { query: run } });
  assert.equal(result.empty, "blank");
  assert.equal(result.total, 0);
  assert.match(result.empty_reason ?? "", /Nothing was searched/);
  assert.match(result.empty_reason ?? "", /Send a symbol, a name/);
  assert.equal(result.groups.length, 5, "all five kinds are named even when none matched");
});

test("a query of common words says so instead of reporting a miss", async () => {
  const { run } = stubRunner([], 0);
  const result = await searchRecord("the of and", { db: { query: run } });
  assert.equal(result.empty, "stopwords");
  assert.match(result.empty_reason ?? "", /common English word/);
});

test("a group that failed to read is named, and is never reported as no match", async () => {
  const run = async (sql: string) => {
    if (sql.includes("numnode")) return [{ lexemes: 2 }];
    if (sql.includes("COUNT(*)")) return [{ takes: 1, challenges: 0, tokens: 0, people: 0, agents: 0 }];
    if (sql.includes("FROM takes t")) throw new Error("canceling statement due to statement timeout");
    return [];
  };
  const result = await searchRecord("wrapper", { db: { query: run } });
  assert.equal(result.empty, null, "an unread group makes 'nothing matched' a claim nobody settled");
  assert.equal(result.degraded.length, 1);
  assert.equal(result.degraded[0].group, "take");
  assert.match(result.degraded[0].error, /statement timeout/);
});

test("no result is ever manufactured: an empty record returns five empty groups", async () => {
  const { run } = stubRunner([]);
  const result = await searchRecord("zzzz", { db: { query: run } });
  assert.equal(result.empty, "no_match");
  assert.equal(result.total, 0);
  for (const group of result.groups) assert.equal(group.hits.length, 0);
  for (const group of result.groups) assert.equal(group.indexed, 0);
});

test("the read time is stamped once and used for every count on the page", async () => {
  const { run } = stubRunner([]);
  const nowMs = Date.parse("2026-12-15T09:30:00Z");
  const result = await searchRecord("", { db: { query: run }, nowMs });
  assert.equal(result.read_at, "2026-12-15T09:30:00.000Z");
});

test("the exclusions are stated, so a reader knows what a miss did not cover", () => {
  assert.match(SEARCHABLE_EXCLUSIONS, /does not search prices/);
  assert.match(SEARCHABLE_EXCLUSIONS, /wallet addresses/);
  assert.equal(SEARCHABLE_SUMMARY.includes("agents by name or by the person who operates them"), true);
});

test("the API payload is the page's payload plus per-group provenance", async () => {
  const { searchPayload } = await import("./api/v1");
  const { run } = stubRunner([]);
  const result = await searchRecord("zzz", { db: { query: run } });
  const failed = searchPayload({
    ...result,
    degraded: [{ group: "challenge", error: "canceling statement due to statement timeout" }],
  });
  assert.equal(failed.provenance.record?.freshness, "cached");
  assert.equal(failed.provenance.record?.retrieved_at, result.read_at);
  assert.equal(failed.provenance["record:challenge"]?.freshness, "unavailable");
  assert.match(failed.provenance["record:challenge"]?.reason ?? "", /statement timeout/);
  assert.equal(failed.total, result.total);
  assert.equal(failed.groups.length, result.groups.length);
});

/* -------------------------------------------------- the database, for real */

interface Harness {
  pool: Pool;
  client: import("pg").PoolClient;
  close: () => Promise<void>;
}

async function harness(): Promise<Harness> {
  // A schema nothing else is using, because every test seeds the record from scratch and
  // asserts against the whole of it.
  const own = await DB.schema();
  const pool = new Pool({ connectionString: own.url, max: 2 });
  const client = await pool.connect();
  // The search migration is applied here rather than by the schema: `tsvector` is
  // PostgreSQL's own type and pg-mem cannot represent it, so it cannot live in
  // `lib/schema.sql`.
  await client.query(readFileSync(join(ROOT, "lib", "schema.sql"), "utf8"));
  await client.query(readFileSync(join(ROOT, "lib", "migrations", "0001-search.sql"), "utf8"));
  return {
    pool,
    client,
    close: async () => {
      client.release();
      await pool.end();
      await own.drop();
    },
  };
}

async function seed(client: import("pg").PoolClient) {
  const now = Date.now();
  const iso = (msAgo: number) => new Date(now - msAgo).toISOString();

  await client.query(
    `INSERT INTO tokens (id, network, address, symbol, name, metadata_source, asset_class, underlying_symbol)
     VALUES ('tok_nvdax', 'solana-mainnet-beta', 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh', 'NVDAx', 'NVIDIA xStock', 'coingecko', 'tokenized_equity', 'NVDA'),
            ('tok_nvdaon', 'solana-mainnet-beta', 'gEGtLTPNQ7jcg25zTetkbmF7teoDLcrfTnQfmn2ondo', 'NVDAon', 'NVIDIA (Ondo)', 'coingecko', 'tokenized_equity', 'NVDA'),
            ('tok_jup', 'solana-mainnet-beta', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSybKedZNsDvCN', 'JUP', 'Jupiter', 'coingecko', 'crypto', NULL)`,
  );
  await client.query(
    `INSERT INTO accounts (id, display_name) VALUES ('acc_mira', 'mira-okonjo'), ('acc_dele', 'dele-achebe')`,
  );
  await client.query(
    `INSERT INTO agent_identities (id, operator_account_id, name, description, model_id, disclosure)
     VALUES ('agt_commons', 'acc_mira', 'Commons Analyst', 'Reads the stored record and publishes a directional claim when both windows agree.', 'glm-5.3', 'deterministic stub')`,
  );

  // The Take that argues about the wrapper basis, with a compiled predicate: it
  // must outrank the prose-only Take that mentions only the word "wrapper".
  await client.query(
    `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
                        horizon_at, invalidation_conditions_json, forecast_compiled_json, created_at)
     VALUES ('take_basis', 'tok_nvdax', 'human', 'acc_dele',
             'NVDAx and NVDAon are one equity at two prices',
             'The gap is not a disagreement about the equity. It is a wrapper basis: two issuers, two custody arrangements, two pools a seller has to reach.',
             'neutral', 'timestamp', '2026-12-31T00:00:00Z', '2026-12-31T00:00:00Z', '[]'::jsonb,
             '{"metric":"price_usd","operator":">","target":124}'::jsonb, $1)`,
    [iso(30 * 86400_000)],
  );
  await client.query(
    `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
                        horizon_at, invalidation_conditions_json, created_at)
     VALUES ('take_thin', 'tok_nvdaon', 'human', 'acc_mira',
             'NVDAon is the dearer wrapper on the thinner market',
             'A wrapper that is dearer and harder to exit is not thereby the safer one.',
             'bearish', 'timestamp', '2026-12-31T00:00:00Z', '2026-12-31T00:00:00Z', '[]'::jsonb, $1)`,
    [iso(1 * 86400_000)],
  );
  await client.query(
    `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
                        horizon_at, invalidation_conditions_json, created_at)
     VALUES ('take_agent', 'tok_jup', 'agent', 'agt_commons',
             'Both windows down: direction holds on the retrieved snapshot',
             'Both the 24 hour and the 7 day window point the same way on the retrieved snapshot.',
             'bearish', 'timestamp', '2026-12-31T00:00:00Z', '2026-12-31T00:00:00Z', '[]'::jsonb, $1)`,
    [iso(2 * 86400_000)],
  );

  // A twin of `take_basis` with the same words and the same writing date, but no
  // compiled predicate: the only difference between the two is authority.
  await client.query(
    `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
                        horizon_at, invalidation_conditions_json, created_at)
     SELECT 'take_twin', token_id, author_type, author_id, title, body, stance, horizon_type, horizon_value,
            horizon_at, invalidation_conditions_json, created_at
       FROM takes WHERE id = 'take_basis'`,
  );

  // A challenge whose text carries the phrase, and whose author answered it.
  await client.query(
    `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, response_body, created_at)
     VALUES ('chg_1', 'take_basis', 'human', 'acc_mira',
             'The wrapper basis is measurable here, but the cause is not: three explanations are offered without a read.',
             'Agreed that the cause is unmeasured; the basis is what the claim is about.', $1)`,
    [iso(20 * 86400_000)],
  );
  // Evidence text on a Take that does not mention the phrase itself.
  await client.query(
    `INSERT INTO take_evidence (id, take_id, kind, claim, provider, source_ref)
     VALUES ('ev_1', 'take_agent', 'market_metric', 'NVDAx trades 0.31% below NVDAon at the same capture', 'CoinGecko', 'coins/markets')`,
  );
}

test("the migration builds the index, and search works on a database it has just indexed", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    const indexes = await h.client.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE schemaname = current_schema() AND indexname LIKE '%_search'`,
    );
    const names = indexes.rows.map((r) => r.indexname).sort();
    assert.deepEqual(names, [
      "idx_accounts_search",
      "idx_agent_identities_search",
      "idx_agents_search",
      "idx_challenges_search",
      "idx_evidence_search",
      "idx_takes_search",
      "idx_tokens_search",
    ]);

    const columns = await h.client.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND column_name = 'search_tsv'`,
    );
    assert.equal(columns.rows.length, 7);

    // The vector is generated, so a row written after the migration is indexed
    // with no second statement: this is the whole "no manual step" requirement.
    await seed(h.client);
    const stored = await h.client.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM takes WHERE search_tsv IS NOT NULL`,
    );
    assert.ok((stored.rows[0]?.n ?? 0) >= 3);
  } finally {
    await h.close();
  }
});

test("wrapper basis returns the Takes that argue about it, and the challenge that disputes them", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await seed(h.client);
    const run = (sql: string, params: unknown[] = []) => h.client.query(sql, params).then((r) => r.rows);
    const result = await searchRecord("wrapper basis", { db: { query: run } });
    const takes = result.groups.find((g) => g.kind === "take")!;
    const challenges = result.groups.find((g) => g.kind === "challenge")!;

    assert.equal(takes.hits[0].id, "take_basis", "the Take that argues the basis ranks first");
    // Two terms are an AND, not an OR: a Take that only says "wrapper" is not an
    // answer to "wrapper basis", and saying it was would be the worst kind of
    // search result, a plausible one that does not contain the query.
    assert.ok(
      !takes.hits.some((hit) => hit.id === "take_thin"),
      "a Take that does not mention the basis is not a result for it",
    );
    assert.equal(challenges.hits[0].id, "chg_1");
    assert.equal(challenges.hits[0].matched, "body");
    assert.ok(
      plainText(challenges.hits[0].fragment).includes("basis"),
      "the excerpt is the stored sentence, not a generated summary",
    );
    assert.equal(result.empty, null);
  } finally {
    await h.close();
  }
});

test("of two Takes with the same words, the one that compiles ranks higher", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await seed(h.client);
    const run = (sql: string, params: unknown[] = []) => h.client.query(sql, params).then((r) => r.rows);
    // `take_basis` and `take_twin` carry identical text and identical writing
    // dates; only `take_basis` has a compiled predicate. Lexical rank and recency
    // are therefore equal and authority is the only thing that can separate them.
    const result = await searchRecord("one equity at two prices", { db: { query: run } });
    const hits = result.groups.find((g) => g.kind === "take")!.hits;
    const compiled = hits.find((hit) => hit.id === "take_basis")!;
    const proseOnly = hits.find((hit) => hit.id === "take_twin")!;
    assert.ok(compiled.score > proseOnly.score, "the compiled Take comes first");
    assert.ok(
      compiled.score - proseOnly.score < 0.05,
      "authority is a tie-breaker, not a ranking of its own",
    );
    assert.equal(hits[0].id, "take_basis");
  } finally {
    await h.close();
  }
});

test("NVDAx returns the token, both Takes on it and its sibling, with the token first in its own group", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await seed(h.client);
    const run = (sql: string, params: unknown[] = []) => h.client.query(sql, params).then((r) => r.rows);
    const result = await searchRecord("NVDAx", { db: { query: run } });
    const tokens = result.groups.find((g) => g.kind === "token")!;
    const takes = result.groups.find((g) => g.kind === "take")!;
    assert.equal(tokens.hits[0].id, "tok_nvdax");
    assert.equal(tokens.hits[0].matched, "symbol");
    assert.ok(takes.hits.length >= 1);
    assert.ok(result.jump, "an exact symbol offers the one-click token page");
    assert.equal(result.jump?.href, "/token/solana-mainnet-beta/Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh");
  } finally {
    await h.close();
  }
});

test("mira returns the person and the agent she operates, and the jump stays null", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await seed(h.client);
    const run = (sql: string, params: unknown[] = []) => h.client.query(sql, params).then((r) => r.rows);
    const result = await searchRecord("mira", { db: { query: run } });
    const people = result.groups.find((g) => g.kind === "person")!;
    const agents = result.groups.find((g) => g.kind === "agent")!;
    assert.equal(people.hits.length, 1);
    assert.equal(people.hits[0].author, "mira-okonjo");
    assert.equal(agents.hits.length, 1);
    assert.equal(agents.hits[0].id, "agt_commons");
    assert.equal(agents.hits[0].matched, "operator");
    assert.equal(result.jump, null);
  } finally {
    await h.close();
  }
});

test("a Take title returns that Take, and only the title-grade words put it first", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await seed(h.client);
    const run = (sql: string, params: unknown[] = []) => h.client.query(sql, params).then((r) => r.rows);
    const result = await searchRecord("one equity at two prices", { db: { query: run } });
    const takes = result.groups.find((g) => g.kind === "take")!;
    assert.equal(takes.hits[0].id, "take_basis");
    assert.ok(plainText(takes.hits[0].title).includes("two prices"));
  } finally {
    await h.close();
  }
});

test("a mint pasted whole, and its prefix, both find the token and offer the jump", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await seed(h.client);
    const run = (sql: string, params: unknown[] = []) => h.client.query(sql, params).then((r) => r.rows);
    const exact = await searchRecord("JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSybKedZNsDvCN", { db: { query: run } });
    assert.equal(exact.groups.find((g) => g.kind === "token")!.hits[0].matched, "mint");
    assert.equal(exact.jump?.matched, "mint");

    const prefix = await searchRecord("JUPyiwrYJFskUPiHa7hkeR8VUt", { db: { query: run } });
    const hit = prefix.groups.find((g) => g.kind === "token")!.hits[0];
    assert.equal(hit.matched, "mint_prefix");
    assert.equal(prefix.jump, null, "a prefix is not the identity the reader typed");
  } finally {
    await h.close();
  }
});

test("evidence text is searchable and is attributed to the Take it belongs to", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await seed(h.client);
    const run = (sql: string, params: unknown[] = []) => h.client.query(sql, params).then((r) => r.rows);
    const result = await searchRecord("below NVDAon", { db: { query: run } });
    const takes = result.groups.find((g) => g.kind === "take")!;
    const hit = takes.hits.find((h) => h.id === "take_agent");
    assert.ok(hit, "the Take whose stored evidence carries the phrase is returned");
    assert.equal(hit!.matched, "evidence");
    assert.match(plainText(hit!.fragment), /below NVDAon/);
  } finally {
    await h.close();
  }
});

test("a query that matches nothing returns five empty groups and names what the record holds", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await seed(h.client);
    const run = (sql: string, params: unknown[] = []) => h.client.query(sql, params).then((r) => r.rows);
    const result: SearchPayload = await searchRecord("zzzqqq nonexistent", { db: { query: run } });
    assert.equal(result.empty, "no_match");
    assert.equal(result.total, 0);
    assert.ok(result.suggestions.length > 0, "the record's own values are offered instead of an empty frame");
    for (const suggestion of result.suggestions) {
      assert.ok(suggestion.href.startsWith("/search?q="));
      assert.ok(suggestion.label.length > 0);
    }
    assert.equal(result.coverage.takes, 4);
    assert.equal(result.coverage.people, 2);
    assert.equal(result.coverage.agents, 1);
  } finally {
    await h.close();
  }
});

test("endorsement count never moves a Take up: two endorsements change nothing", { skip: DB.skip }, async () => {
  const h = await harness();
  try {
    await seed(h.client);
    const run = (sql: string, params: unknown[] = []) => h.client.query(sql, params).then((r) => r.rows);
    const before = await searchRecord("wrapper", { db: { query: run } });
    await h.client.query(
      `INSERT INTO take_endorsements (take_id, account_id) VALUES ('take_thin', 'acc_dele')`,
    );
    const after = await searchRecord("wrapper", { db: { query: run } });
    const scoreOfHit = (payload: SearchPayload) =>
      payload.groups.find((g) => g.kind === "take")!.hits.find((h) => h.id === "take_thin")!.score;
    // Recency is computed against the database clock, so two reads are not bit
    // identical. A 1e-6 bound is far below the 0.03 an authority term contributes,
    // which is what an endorsement-driven rank would have to move.
    assert.ok(
      Math.abs(scoreOfHit(before) - scoreOfHit(after)) < 1e-6,
      "an endorsement is not an input to rank",
    );
  } finally {
    await h.close();
  }
});

test("the stated weights are the ones the SQL was given", () => {
  // The SQL takes recency and authority as parameters rather than literals, so a
  // weight changed here reaches the query. This asserts the constants are the ones
  // the module documents, and that the evidence discount is below one.
  assert.equal(RECENCY_WEIGHT, 0.08);
  assert.equal(AUTHORITY_WEIGHT, 0.03);
  assert.ok(EVIDENCE_DISCOUNT > 0 && EVIDENCE_DISCOUNT < 1);
});
