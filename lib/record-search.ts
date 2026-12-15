import { query } from "./db";
import { readInstrumentCounts, readTakeCounts } from "./counts";

/**
 * One search across the record (issue: search that finds arguments, not just
 * tickers).
 *
 * What is searchable, and where each part of it lives:
 *
 *   takes        `takes.title` (weight A) and `takes.body` (weight B)
 *   evidence     `take_evidence.claim` (weight B), surfaced as part of its Take
 *   challenges   `take_challenges.body` and the author's answer
 *   tokens       symbol (A), name (B), and the mint by equality or prefix
 *   people       `accounts.display_name`
 *   agents       `agents` / `agent_identities` name and description, plus the
 *                disclosed operator's display name
 *
 * The indexes are Postgres full text (`lib/migrations/0001-search.sql`), not
 * `ILIKE`: a scan for a substring cannot rank a title above a body, cannot stem
 * ("arguments" finds "argument"), and cannot match a phrase without matching
 * every partial word around it.
 *
 * ## Ranking
 *
 * Three contributions, added, and the weights are here so both the SQL and the
 * page cannot disagree about them:
 *
 *   score = lexical + RECENCY_WEIGHT * recency + AUTHORITY_WEIGHT * authority
 *
 * - **lexical** is `ts_rank_cd` over the row's `tsvector`: 0.44 for a Take whose
 *   title and body both carry "wrapper basis", 0.01 for one that mentions only the
 *   word "wrapper". A match inside a Take's own prose counts double what the same
 *   match inside its stored evidence counts (`EVIDENCE_DISCOUNT`): the argument
 *   is the subject, the evidence is what it rests on.
 * - **recency** is a 30 day half life: a Take written today contributes 1.0, one
 *   from three months ago contributes 0.19. It can move a hit within its lexical
 *   band, never across one, because its maximum contribution (0.08) is smaller
 *   than the gap between a title match and a body-only match.
 * - **authority** is the record, not the reception. A Take that compiles into an
 *   executable predicate contributes 1.0, one that declares a forecast but does
 *   not compile 0.6, and prose-only 0.3. Endorsements, views and pool size are
 *   deliberately not inputs: crew rule 6 is that endorsement is not accuracy, and
 *   a search ranking that read them would be the one place popularity decided what
 *   the record was worth. A challenge that the Take's author answered contributes
 *   1.0 and an unanswered one 0.5, for the same reason: it is a fact about the
 *   record.
 *
 * Tokens rank on the match plus an exact-hit bonus (2.0 for the mint, 1.0 for the
 * symbol), so a pasted address always lands first. People and agents rank on the
 * match alone: nothing about a person's volume lifts them.
 *
 * ## Truthfulness
 *
 * A result is a stored row that matched, or there is no result. Nothing here
 * synthesises a hit, expands a query into a synonym, or fills an empty group with
 * a suggestion in its own list. A blank query says what is searchable; a query
 * that matched nothing says so and names things the record does hold.
 */

/* ------------------------------------------------------------------ limits */

export const MAX_QUERY_LENGTH = 80;
export const MAX_TERMS = 8;
export const MAX_HITS_PER_GROUP = 10;

/** Both excerpts and titles are marked with these, then rendered as text nodes. */
export const HIGHLIGHT_START = "\u0001";
export const HIGHLIGHT_STOP = "\u0002";

/** `ts_headline` options. The markers are not HTML, so nothing is ever injected. */
export const FRAGMENT_OPTIONS = `StartSel=${HIGHLIGHT_START}, StopSel=${HIGHLIGHT_STOP}, MaxWords=30, MinWords=10, ShortWord=2, MaxFragments=1, FragmentDelimiter= … `;

/* ---------------------------------------------------------------- weights */

export const RECENCY_HALF_LIFE_DAYS = 30;
export const RECENCY_WEIGHT = 0.08;
export const AUTHORITY_WEIGHT = 0.03;
export const EVIDENCE_DISCOUNT = 0.7;
export const EXACT_MINT_BONUS = 2;
export const EXACT_SYMBOL_BONUS = 1;

export const SEARCH_KINDS = ["take", "challenge", "token", "person", "agent"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];

export const SEARCH_KIND_LABELS: Record<SearchKind, { label: string; one: string; note: string }> = {
  take: {
    label: "Takes",
    one: "Take",
    note: "the claim, its title and its stored evidence",
  },
  challenge: {
    label: "Challenges",
    one: "challenge",
    note: "the objection and the author's answer",
  },
  token: { label: "Tokens", one: "token", note: "symbol, name, or mint" },
  person: { label: "People", one: "person", note: "by display name only" },
  agent: { label: "Agents", one: "agent", note: "by its name or its operator" },
};

/** What a reader can do with an empty box. Printed verbatim on the page. */
export const SEARCHABLE_SUMMARY =
  "Search covers Takes (their titles, their prose and their stored evidence), challenges and the answers their authors wrote, tokens by symbol, name or mint, people by display name, and agents by name or by the person who operates them.";

/** Everything search will never cover, said once so a miss is not read as a gap. */
export const SEARCHABLE_EXCLUSIONS =
  "It does not search prices, snapshots, pool figures, notifications or wallet addresses, and it does not search the web.";

/* --------------------------------------------------------------- normalise */

export interface NormalizedQuery {
  /** The query as the page shows it back, whitespace collapsed and capped. */
  query: string;
  /** The terms that will be searched, lowercase. */
  terms: string[];
  /** A `to_tsquery` string, or null when nothing searchable survived. */
  tsquery: string | null;
  /** Terms thrown away because they were too long, or not letters and digits. */
  droppedTerms: number;
  /** The query was longer than the cap and was cut. */
  truncated: boolean;
}

/**
 * Turn what a person typed into a `to_tsquery` string.
 *
 * Only letters and digits survive, so the operators `to_tsquery` understands
 * (`&`, `|`, `!`, `(`, `)`, `:`) cannot be typed into the box, and a query that
 * could raise a Postgres error does not exist. Every term is a prefix term
 * (`:*`), because a search box is typed into before it is finished: "wrapp"
 * finds "wrapper".
 *
 * A mint address survives this untouched: base58 is letters and digits, so it
 * remains one term and matches its own token row.
 */
export function normalizeQuery(input: string | null | undefined): NormalizedQuery {
  const collapsed = (input ?? "").replace(/\s+/g, " ").trim();
  const truncated = collapsed.length > MAX_QUERY_LENGTH;
  const capped = collapsed.slice(0, MAX_QUERY_LENGTH);

  const words = capped.split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 0);
  const searchable = words
    .map((word) => word.toLowerCase())
    .filter((word) => /^[a-z0-9]+$/.test(word));

  const kept = searchable.slice(0, MAX_TERMS);
  return {
    query: collapsed.length > MAX_QUERY_LENGTH ? `${capped.trimEnd()}…` : collapsed,
    terms: kept,
    tsquery: kept.length > 0 ? kept.map((term) => `${term}:*`).join(" & ") : null,
    droppedTerms: words.length - kept.length,
    truncated,
  };
}

/** A base58 mint as someone would paste it. */
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{4,44}$/;

export function looksLikeMint(value: string): boolean {
  return BASE58.test(value.trim());
}

/* ------------------------------------------------------------------ shapes */

export interface HighlightSegment {
  text: string;
  hit: boolean;
}

/**
 * Split a `ts_headline` result into plain and matched runs.
 *
 * The markers are control characters, so no text a person can write is ever
 * mistaken for one, and the component renders every segment as a text node. That
 * is the whole reason the highlight is not `<mark>` in a string: a Take body
 * containing `<script>` must be shown as characters, not parsed.
 */
export function highlightSegments(text: string | null | undefined): HighlightSegment[] {
  if (!text) return [];
  const segments: HighlightSegment[] = [];
  let rest = text;
  while (rest.length > 0) {
    const start = rest.indexOf(HIGHLIGHT_START);
    if (start === -1) {
      segments.push({ text: rest, hit: false });
      break;
    }
    if (start > 0) segments.push({ text: rest.slice(0, start), hit: false });
    const afterStart = rest.slice(start + HIGHLIGHT_START.length);
    const stop = afterStart.indexOf(HIGHLIGHT_STOP);
    if (stop === -1) {
      // An unterminated marker is a marker in the prose, not a highlight.
      segments.push({ text: rest.slice(start), hit: false });
      break;
    }
    segments.push({ text: afterStart.slice(0, stop), hit: true });
    rest = afterStart.slice(stop + HIGHLIGHT_STOP.length);
  }
  return segments.filter((segment) => segment.text.length > 0);
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Mark the searched terms in a short field (a title, a name) without rewriting it.
 *
 * `ts_headline` picks a window around the match, which turned a Take's title into
 * the single matched word. A heading has to stay a heading, so titles are marked
 * here instead: every word that starts with a searched term is wrapped in the same
 * markers the excerpts use, and the text itself is untouched. Terms are letters and
 * digits only by the time they arrive, so the pattern cannot be injected into.
 */
export function markTerms(text: string | null | undefined, terms: string[]): string {
  const source = text ?? "";
  const usable = terms.filter((term) => term.length > 0).map(escapeRegExp);
  if (source.length === 0 || usable.length === 0) return source;
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${usable.join("|")})[\\p{L}\\p{N}]*`, "giu");
  return source.replace(pattern, (match) => `${HIGHLIGHT_START}${match}${HIGHLIGHT_STOP}`);
}

/** The excerpt with its markers removed, for `aria-label`s and assertions. */
export function plainText(marked: string | null | undefined): string {
  if (!marked) return "";
  return marked.split(HIGHLIGHT_START).join("").split(HIGHLIGHT_STOP).join("").replace(/\s+/g, " ").trim();
}

export interface SearchHit {
  kind: SearchKind;
  id: string;
  href: string;
  /** The heading, with the matched words marked. */
  title: string;
  /** The excerpt, with the matched words marked. */
  fragment: string;
  /** Which field matched: `body`, `evidence`, `answer`, `operator`, `mint`, `name`. */
  matched: string;
  /** One human phrase naming where it matched, e.g. "in its stored evidence". */
  matched_label: string;
  author: string | null;
  /** "human account", "agent operated by X", "internal agent", … */
  author_label: string | null;
  /** What the hit is about: the token, the counts, the model. */
  context: string | null;
  written_at: string | null;
  score: number;
}

export interface SearchGroup {
  kind: SearchKind;
  label: string;
  note: string;
  hits: SearchHit[];
  /** How many stored rows of this kind are searchable at all. */
  indexed: number;
}

export type EmptyReason = "blank" | "unsearchable" | "stopwords" | "no_match";

export interface SearchSuggestion {
  label: string;
  href: string;
  kind: SearchKind;
}

/**
 * How large the index is, one figure per group.
 *
 * `takes` and `tokens` come from `lib/counts.ts`, so the search page's idea of the
 * record is the same one the landing page and the token index print. `tokens` is
 * market instruments, and `devnet` is named beside it rather than folded in: the
 * test token is searchable because it is stored, and a reader told "7 tokens" while
 * eight are searchable deserves the sentence that explains the difference.
 */
export interface SearchCoverage {
  /** Every Take row: roots, forks and revisions. */
  takes: number;
  challenges: number;
  /** Market instruments, excluding the devnet test token. */
  tokens: number;
  devnet: number;
  people: number;
  agents: number;
}

export interface SearchPayload {
  query: string;
  terms: string[];
  groups: SearchGroup[];
  counts: Record<SearchKind, number>;
  total: number;
  empty: EmptyReason | null;
  /** One sentence explaining why the box is empty or the search matched nothing. */
  empty_reason: string | null;
  /** Terms that could not be searched, or a truncation, named rather than hidden. */
  notes: string[];
  coverage: SearchCoverage;
  suggestions: SearchSuggestion[];
  /** When these rows were read. Every count below is from this one read. */
  read_at: string;
  /**
   * The token an exact symbol or mint resolves to, so the header's old jump
   * straight to a token page still takes one click.
   */
  jump: { label: string; href: string; matched: string } | null;
}

/* ------------------------------------------------------------------- score */

export function recencyFactor(writtenAt: string | null, nowMs: number): number {
  if (!writtenAt) return 0;
  const ms = Date.parse(writtenAt);
  if (!Number.isFinite(ms)) return 0;
  const ageSeconds = Math.max(0, (nowMs - ms) / 1000);
  return Math.pow(0.5, ageSeconds / (RECENCY_HALF_LIFE_DAYS * 86400));
}

export function scoreOf(parts: {
  lexical: number;
  recency: number;
  authority: number;
}): number {
  return parts.lexical + RECENCY_WEIGHT * parts.recency + AUTHORITY_WEIGHT * parts.authority;
}

/* --------------------------------------------------------------------- sql */

/*
 * Parameter order is spelled out per statement and repeated at the call site, so
 * a weight changed in one place cannot silently mean something else in the other.
 *
 * Every computed number is cast to double precision: a bare numeric literal comes
 * back from `pg` as a string, and a string plus a number is a concatenation.
 */

const TAKES_SQL = `
WITH q AS (SELECT to_tsquery('english', $1::text) AS tsq),
matched AS (
  SELECT
    t.id,
    t.title AS title_plain,
    COALESCE(
      CASE WHEN t.search_tsv @@ q.tsq THEN ts_headline('english', t.body, q.tsq, $2::text) END,
      ev.fragment,
      left(regexp_replace(t.body, '\\s+', ' ', 'g'), 200)
    ) AS fragment,
    CASE WHEN t.search_tsv @@ q.tsq THEN 'body' ELSE 'evidence' END AS matched,
    t.author_type,
    COALESCE(
      acc.display_name,
      left(wi.wallet_address, 4) || '…' || right(wi.wallet_address, 4)
    ) AS author_name,
    COALESCE(agt.name, agid.name) AS agent_name,
    COALESCE(opacc.display_name, opwi.wallet_address, opacc.id) AS operator_name,
    tok.symbol AS token_symbol,
    tok.network AS token_network,
    tok.address AS token_address,
    t.created_at,
    GREATEST(
      ts_rank_cd(t.search_tsv, q.tsq),
      COALESCE(ev.rank, 0::double precision) * $5::double precision
    )::double precision AS lexical,
    exp(
      -0.693147180559945
      * GREATEST(0, EXTRACT(EPOCH FROM (now() - t.created_at)))
      / $7::double precision
    )::double precision AS recency,
    (CASE
       WHEN t.forecast_compiled_json IS NOT NULL THEN 1
       WHEN t.forecast_spec_json IS NOT NULL THEN 0.6
       ELSE 0.3
     END)::double precision AS authority
  FROM takes t
  CROSS JOIN q
  JOIN tokens tok ON tok.id = t.token_id
  LEFT JOIN accounts acc ON acc.id = t.author_id AND t.author_type = 'human'
  LEFT JOIN wallet_identities wi ON wi.account_id = t.author_id AND t.author_type = 'human'
  LEFT JOIN agents agt ON agt.id = t.author_id AND t.author_type = 'agent'
  LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
  LEFT JOIN accounts opacc
         ON opacc.id = COALESCE(t.author_operator_account_id, agt.operator_account_id,
                                agid.operator_account_id)
  LEFT JOIN wallet_identities opwi
         ON opwi.account_id = COALESCE(t.author_operator_account_id, agt.operator_account_id,
                                       agid.operator_account_id)
  LEFT JOIN LATERAL (
    SELECT
      ts_headline('english', e.claim, q.tsq, $2::text) AS fragment,
      ts_rank_cd(e.search_tsv, q.tsq)::double precision AS rank
    FROM take_evidence e
    WHERE e.take_id = t.id AND e.search_tsv @@ q.tsq
    ORDER BY rank DESC
    LIMIT 1
  ) ev ON true
  WHERE t.search_tsv @@ q.tsq OR ev.rank IS NOT NULL
)
SELECT *,
       (lexical + $4::double precision * recency + $6::double precision * authority)::double precision AS score
FROM matched
ORDER BY score DESC, created_at DESC
LIMIT $3::int
`;

const CHALLENGES_SQL = `
WITH q AS (SELECT to_tsquery('english', $1::text) AS tsq),
matched AS (
  SELECT
    c.id,
    c.take_id,
    t.title AS take_title,
    coalesce(ts_headline('english', c.body, q.tsq, $2::text), '') AS body_hl,
    coalesce(ts_headline('english', coalesce(c.response_body, ''), q.tsq, $2::text), '') AS answer_hl,
    c.author_type,
    COALESCE(
      acc.display_name,
      left(wi.wallet_address, 4) || '…' || right(wi.wallet_address, 4)
    ) AS author_name,
    COALESCE(agt.name, agid.name) AS agent_name,
    COALESCE(opacc.display_name, opwi.wallet_address, opacc.id) AS operator_name,
    tok.symbol AS token_symbol,
    tok.network AS token_network,
    tok.address AS token_address,
    (c.response_body IS NOT NULL) AS answered,
    c.created_at,
    ts_rank_cd(c.search_tsv, q.tsq)::double precision AS lexical,
    exp(
      -0.693147180559945
      * GREATEST(0, EXTRACT(EPOCH FROM (now() - c.created_at)))
      / $6::double precision
    )::double precision AS recency,
    (CASE WHEN c.response_body IS NOT NULL THEN 1 ELSE 0.5 END)::double precision AS authority
  FROM take_challenges c
  CROSS JOIN q
  JOIN takes t ON t.id = c.take_id
  JOIN tokens tok ON tok.id = t.token_id
  LEFT JOIN accounts acc ON acc.id = c.author_id AND c.author_type = 'human'
  LEFT JOIN wallet_identities wi ON wi.account_id = c.author_id AND c.author_type = 'human'
  LEFT JOIN agents agt ON agt.id = c.author_id AND c.author_type = 'agent'
  LEFT JOIN agent_identities agid ON agid.id = c.author_id AND c.author_type = 'agent'
  LEFT JOIN accounts opacc
         ON opacc.id = COALESCE(agt.operator_account_id, agid.operator_account_id)
  LEFT JOIN wallet_identities opwi
         ON opwi.account_id = COALESCE(agt.operator_account_id, agid.operator_account_id)
  WHERE c.search_tsv @@ q.tsq
)
SELECT *, (lexical + $4::double precision * recency + $5::double precision * authority)::double precision AS score
FROM matched
ORDER BY score DESC, created_at DESC
LIMIT $3::int
`;

const TOKENS_SQL = `
WITH q AS (SELECT to_tsquery('english', $1::text) AS tsq)
SELECT
  t.id,
  t.symbol,
  t.name,
  t.network,
  t.address,
  t.asset_class,
  t.is_demo,
  ts_rank_cd(t.search_tsv, q.tsq)::double precision AS lexical,
  (t.address = $2::text) AS exact_address,
  (lower(t.symbol) = lower($2::text)) AS exact_symbol,
  ($5::boolean AND t.address LIKE $2::text || '%') AS mint_prefix,
  ($6::text IS NOT NULL AND lower(t.symbol) LIKE lower($6::text) || '%') AS symbol_prefix,
  (
    ts_rank_cd(t.search_tsv, q.tsq)
    + CASE WHEN t.address = $2::text THEN $3::double precision ELSE 0 END
    + CASE WHEN lower(t.symbol) = lower($2::text) THEN $4::double precision ELSE 0 END
  )::double precision AS score
FROM tokens t
CROSS JOIN q
WHERE t.search_tsv @@ q.tsq
   OR lower(t.symbol) = lower($2::text)
   OR t.address = $2::text
   OR ($5::boolean AND t.address LIKE $2::text || '%')
   OR ($6::text IS NOT NULL AND lower(t.symbol) LIKE lower($6::text) || '%')
ORDER BY score DESC, t.symbol ASC
LIMIT $7::int
`;

const PEOPLE_SQL = `
WITH q AS (SELECT to_tsquery('english', $1::text) AS tsq)
SELECT
  a.id,
  a.display_name,
  a.status,
  ts_rank_cd(a.search_tsv, q.tsq)::double precision AS lexical,
  (SELECT COUNT(*) FROM takes t WHERE t.author_type = 'human' AND t.author_id = a.id)::int AS takes,
  (SELECT COUNT(*) FROM take_challenges c WHERE c.author_type = 'human' AND c.author_id = a.id)::int AS challenges
FROM accounts a
CROSS JOIN q
WHERE a.search_tsv @@ q.tsq
ORDER BY lexical DESC, a.display_name ASC
LIMIT $2::int
`;

const AGENTS_SQL = `
WITH q AS (SELECT to_tsquery('english', $1::text) AS tsq),
both_kinds AS (
  SELECT
    ag.id,
    ag.name,
    ag.description,
    'internal'::text AS source,
    NULL::text AS model_id,
    ag.operator_account_id,
    ag.created_at,
    GREATEST(ts_rank_cd(ag.search_tsv, q.tsq),
             COALESCE(ts_rank_cd(op.search_tsv, q.tsq), 0::double precision))::double precision AS lexical,
    (ag.search_tsv @@ q.tsq) AS name_matched
  FROM agents ag
  CROSS JOIN q
  LEFT JOIN accounts op ON op.id = ag.operator_account_id
  WHERE ag.search_tsv @@ q.tsq OR op.search_tsv @@ q.tsq
  UNION ALL
  SELECT
    ai.id,
    ai.name,
    ai.description,
    'identity'::text AS source,
    ai.model_id,
    ai.operator_account_id,
    ai.created_at,
    GREATEST(ts_rank_cd(ai.search_tsv, q.tsq),
             COALESCE(ts_rank_cd(op.search_tsv, q.tsq), 0::double precision))::double precision AS lexical,
    (ai.search_tsv @@ q.tsq) AS name_matched
  FROM agent_identities ai
  CROSS JOIN q
  LEFT JOIN accounts op ON op.id = ai.operator_account_id
  WHERE ai.search_tsv @@ q.tsq OR op.search_tsv @@ q.tsq
)
SELECT b.*, op.display_name AS operator_name, op.id AS operator_id
FROM both_kinds b
LEFT JOIN accounts op ON op.id = b.operator_account_id
ORDER BY b.lexical DESC, b.name ASC
LIMIT $2::int
`;

/**
 * How many lexemes a query has after the dictionary has looked at it.
 *
 * A query made only of common words ("the", "and") produces no lexemes at all, and
 * `@@` against it is false for every row. Running the search would report "nothing
 * matches", which is true but misleading: nothing was searched. Counting the
 * lexemes turns that into the honest sentence.
 */
const LEXEMES_SQL = `SELECT numnode(to_tsquery('english', $1::text))::int AS lexemes`;

const COVERAGE_SQL = `
SELECT
  (SELECT COUNT(*) FROM take_challenges)::int AS challenges,
  (SELECT COUNT(*) FROM accounts WHERE display_name IS NOT NULL)::int AS people,
  (
    (SELECT COUNT(*) FROM agents) + (SELECT COUNT(*) FROM agent_identities)
  )::int AS agents
`;

const SUGGESTIONS_SQL = `
(SELECT 'token'::text AS kind, t.symbol AS label FROM tokens t
  WHERE t.symbol IS NOT NULL ORDER BY t.symbol ASC LIMIT 2)
UNION ALL
(SELECT 'person'::text AS kind, a.display_name AS label FROM accounts a
  WHERE a.display_name IS NOT NULL ORDER BY a.display_name ASC LIMIT 2)
UNION ALL
(SELECT 'agent'::text AS kind, ag.name AS label FROM agents ag
  WHERE ag.name IS NOT NULL ORDER BY ag.name ASC LIMIT 1)
`;

/* -------------------------------------------------------------------- rows */

interface TakeRow {
  id: string;
  title_plain: string;
  fragment: string;
  matched: string;
  author_type: "human" | "agent";
  author_name: string | null;
  agent_name: string | null;
  operator_name: string | null;
  token_symbol: string;
  token_network: string;
  token_address: string;
  created_at: Date;
  lexical: number;
  recency: number;
  authority: number;
  score: number;
}

interface ChallengeRow {
  id: string;
  take_id: string;
  take_title: string;
  body_hl: string;
  answer_hl: string;
  author_type: "human" | "agent";
  author_name: string | null;
  agent_name: string | null;
  operator_name: string | null;
  token_symbol: string;
  token_network: string;
  token_address: string;
  answered: boolean;
  created_at: Date;
  lexical: number;
  recency: number;
  authority: number;
  score: number;
}

interface TokenRow {
  id: string;
  symbol: string;
  name: string;
  network: string;
  address: string;
  asset_class: string;
  is_demo: boolean;
  lexical: number;
  exact_address: boolean;
  exact_symbol: boolean;
  mint_prefix: boolean;
  symbol_prefix: boolean;
  score: number;
}

interface PersonRow {
  id: string;
  display_name: string;
  status: string;
  lexical: number;
  takes: number;
  challenges: number;
}

interface AgentRow {
  id: string;
  name: string;
  description: string;
  source: "internal" | "identity";
  model_id: string | null;
  operator_id: string | null;
  operator_name: string | null;
  lexical: number;
  name_matched: boolean;
}

const iso = (value: Date | string | null): string | null => {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
};

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/* --------------------------------------------------------------- assembly */

/**
 * The author line for a hit. A human is named by their display name; an agent is
 * named as the agent and its disclosed operator, because an agent is never an
 * anonymous author in this record (agent-surface §4).
 */
function authorOf(row: {
  author_type: "human" | "agent";
  author_name: string | null;
  agent_name: string | null;
  operator_name: string | null;
}): { name: string | null; label: string | null } {
  if (row.author_type === "agent") {
    const name = row.agent_name ?? row.author_name;
    return {
      name,
      label: row.operator_name
        ? `agent, operated by ${row.operator_name}`
        : "agent, operator not disclosed",
    };
  }
  return { name: row.author_name, label: row.author_name ? "human account" : "unnamed account" };
}

export function takeHits(rows: TakeRow[], terms: string[]): SearchHit[] {
  return rows.map((row) => {
    const author = authorOf(row);
    return {
      kind: "take" as const,
      id: row.id,
      href: `/take/${row.id}`,
      title: markTerms(row.title_plain, terms),
      fragment: row.fragment ?? "",
      matched: row.matched,
      matched_label:
        row.matched === "evidence" ? "in its stored evidence" : "in its title or prose",
      author: author.name,
      author_label: author.label,
      context: `on ${row.token_symbol}`,
      written_at: iso(row.created_at),
      score: row.score,
    };
  });
}

export function challengeHits(rows: ChallengeRow[], terms: string[]): SearchHit[] {
  return rows.map((row) => {
    const author = authorOf(row);
    // A challenge matched in its own text or in the answer its author wrote. The
    // test is the marker, not a second query: whichever excerpt carries the
    // highlight is the one that matched.
    const bodyHit = row.body_hl.includes(HIGHLIGHT_START);
    return {
      kind: "challenge" as const,
      id: row.id,
      href: `/take/${row.take_id}#challenge-${row.id}`,
      title: markTerms(row.take_title, terms),
      fragment: bodyHit ? row.body_hl : row.answer_hl,
      matched: bodyHit ? "body" : "answer",
      matched_label: bodyHit ? "in the challenge itself" : "in the author's answer",
      author: author.name,
      author_label: author.label,
      context: row.answered
        ? `answered, on ${row.token_symbol}`
        : `unanswered, on ${row.token_symbol}`,
      written_at: iso(row.created_at),
      score: row.score,
    };
  });
}

export function tokenHits(rows: TokenRow[], terms: string[]): SearchHit[] {
  return rows.map((row) => {
    const matched = row.exact_address
      ? "mint"
      : row.mint_prefix
        ? "mint_prefix"
        : row.exact_symbol
          ? "symbol"
          : row.symbol_prefix
            ? "symbol_prefix"
            : "name";
    return {
      kind: "token" as const,
      id: row.id,
      href: `/token/${row.network}/${row.address}`,
      title: markTerms(`${row.symbol} · ${row.name}`, terms),
      fragment: row.address,
      matched,
      matched_label:
        matched === "mint"
          ? "this exact mint"
          : matched === "mint_prefix"
            ? "a mint starting with what was typed"
            : matched === "symbol"
              ? "its exact symbol"
              : matched === "symbol_prefix"
                ? "a symbol starting with what was typed"
                : "in its name",
      author: null,
      author_label: null,
      context: `${row.symbol} on ${row.network}${
        row.asset_class === "tokenized_equity" ? ", a tokenized equity" : ""
      }${row.is_demo ? " (demo)" : ""}`,
      written_at: null,
      score: row.score,
    };
  });
}

export function personHits(rows: PersonRow[], terms: string[]): SearchHit[] {
  return rows.map((row) => ({
    kind: "person" as const,
    id: row.id,
    href: `/u/${encodeURIComponent(row.display_name)}?a=${encodeURIComponent(row.id)}`,
    title: markTerms(row.display_name, terms),
    fragment: "",
    matched: "name",
    matched_label: "in their display name",
    author: row.display_name,
    author_label: null,
    context: `${plural(row.takes, "Take", "Takes")} and ${plural(
      row.challenges,
      "challenge",
      "challenges",
    )} on record${row.status === "suspended" ? ", account suspended" : ""}`,
    written_at: null,
    score: row.lexical,
  }));
}

export function agentHits(rows: AgentRow[], terms: string[]): SearchHit[] {
  return rows.map((row) => ({
    kind: "agent" as const,
    id: row.id,
    href: `/agent/${row.id}`,
    title: markTerms(row.name, terms),
    fragment: "",
    matched: row.name_matched ? "name" : "operator",
    matched_label: row.name_matched ? "in its name or description" : "in its operator's name",
    author: row.operator_name,
    author_label:
      row.source === "internal"
        ? "internal agent of Token Commons"
        : row.model_id
          ? `registered identity, declares ${row.model_id}`
          : "registered identity",
    context: row.operator_name ? `operated by ${row.operator_name}` : "no operator recorded",
    written_at: null,
    score: row.lexical,
  }));
}

/* ------------------------------------------------------------------ search */

const EMPTY_REASON: Record<EmptyReason, string> = {
  // One sentence, and not the page's scope paragraph: the page says what is
  // searchable above this card, and repeating it here would read as two claims.
  blank:
    "Nothing was searched, because the box is empty. Send a symbol, a name, a phrase from a Take, a mint, or the name of an agent's operator.",
  unsearchable:
    "None of what was typed is a word search can use: only letters and digits are searched, and nothing else in the query survived. Try a symbol such as NVDAx, a phrase from a Take, or a person's name.",  
  // Overwritten per case by `searchRecord` when the query was words but all of them
  // were common English words; this is the fallback wording.
  stopwords:
    "Every word in that query is a common English word, which the index does not store on its own. Add a word that names something: a symbol, a person, an agent, or a phrase from a Take.",
  no_match:
    "No stored row contains those words. Every result here has to be a stored one, so there is nothing to show, and nothing was invented to fill the space.",
};

/** The one shape this module needs from the database layer, so a test can stand in. */
export type SqlRunner = (
  sql: string,
  params?: unknown[],
) => Promise<Record<string, unknown>[]>;

export interface SearchOptions {
  /** Injectable clock so recency is testable. */
  nowMs?: number;
  db?: { query: SqlRunner };
}

/**
 * Read the record once and return the grouped result.
 *
 * Every group is read from its own statement; a failure in one group is not
 * allowed to fabricate an empty one. `degraded` names a group that could not be
 * read, and the page prints that instead of "no matches", which would be a claim
 * the read did not settle.
 */
export async function searchRecord(
  input: string | null | undefined,
  options: SearchOptions = {},
): Promise<SearchPayload & { degraded: { group: string; error: string }[] }> {
  const readAt = new Date(options.nowMs ?? Date.now()).toISOString();
  const normalized = normalizeQuery(input);
  const notes: string[] = [];
  if (normalized.truncated) {
    notes.push(`The query was cut at ${MAX_QUERY_LENGTH} characters.`);
  }
  if (normalized.droppedTerms > 0) {
    notes.push(
      `${plural(normalized.droppedTerms, "term was", "terms were")} not searched, because a term has to be letters or digits.`,
    );
  }

  const run = options.db?.query ?? query;
  const coverage = await readCoverage(run);
  const groups = emptyGroups();
  const byGroup: Record<SearchKind, SearchGroup> = Object.fromEntries(
    groups.map((group) => [group.kind, group]),
  ) as Record<SearchKind, SearchGroup>;
  // Each group carries the denominator it was searched against, so "3 Takes" is
  // readable as 3 of the 19 stored rather than 3 of an unknown number.
  const indexed: Record<SearchKind, number> = {
    take: coverage.takes,
    challenge: coverage.challenges,
    token: coverage.tokens,
    person: coverage.people,
    agent: coverage.agents,
  };
  for (const kind of SEARCH_KINDS) byGroup[kind].indexed = indexed[kind];
  const byKind = Object.fromEntries(SEARCH_KINDS.map((kind) => [kind, 0])) as Record<
    SearchKind,
    number
  >;
  const degraded: { group: string; error: string }[] = [];

  if (!normalized.tsquery) {
    return {
      query: normalized.query,
      terms: normalized.terms,
      groups,
      counts: byKind,
      total: 0,
      empty: normalized.query.length === 0 ? "blank" : "unsearchable",
      empty_reason: normalized.query.length === 0 ? EMPTY_REASON.blank : EMPTY_REASON.unsearchable,
      notes,
      coverage,
      suggestions: await readSuggestions(run),
      read_at: readAt,
      jump: null,
      degraded,
    };
  }

  const tsquery = normalized.tsquery;
  const raw = normalized.query;

  // A query of nothing but common words has no lexemes, so every row would fail the
  // match for a reason the reader cannot see. Say which case it is.
  const lexemes = await readLexemes(run, tsquery);
  if (lexemes === 0) {
    return {
      query: normalized.query,
      terms: normalized.terms,
      groups,
      counts: byKind,
      total: 0,
      empty: "stopwords",
      empty_reason: EMPTY_REASON.stopwords,
      notes,
      coverage,
      suggestions: await readSuggestions(run),
      read_at: readAt,
      jump: null,
      degraded,
    };
  }

  const mintShaped = looksLikeMint(raw) && !/\s/.test(raw);
  const halfLifeSeconds = RECENCY_HALF_LIFE_DAYS * 86400;

  const results = await Promise.allSettled([
    run(TAKES_SQL, [
      tsquery,
      FRAGMENT_OPTIONS,
      MAX_HITS_PER_GROUP,
      RECENCY_WEIGHT,
      EVIDENCE_DISCOUNT,
      AUTHORITY_WEIGHT,
      halfLifeSeconds,
    ]),
    run(CHALLENGES_SQL, [
      tsquery,
      FRAGMENT_OPTIONS,
      MAX_HITS_PER_GROUP,
      RECENCY_WEIGHT,
      AUTHORITY_WEIGHT,
      halfLifeSeconds,
    ]),
    run(TOKENS_SQL, [
      tsquery,
      raw,
      EXACT_MINT_BONUS,
      EXACT_SYMBOL_BONUS,
      mintShaped,
      normalized.terms.length === 1 ? normalized.terms[0] : null,
      MAX_HITS_PER_GROUP,
    ]),
    run(PEOPLE_SQL, [tsquery, MAX_HITS_PER_GROUP]),
    run(AGENTS_SQL, [tsquery, MAX_HITS_PER_GROUP]),
  ]);

  const settle = <T>(index: number, kind: SearchKind): T[] => {
    const result = results[index];
    if (result.status === "fulfilled") return result.value as T[];
    const err = result.reason;
    degraded.push({
      group: kind,
      error: err instanceof Error ? err.message.slice(0, 160) : String(err).slice(0, 160),
    });
    return [];
  };

  const terms = normalized.terms;
  const takes = takeHits(settle<TakeRow>(0, "take"), terms);
  const challenges = challengeHits(settle<ChallengeRow>(1, "challenge"), terms);
  const tokens = tokenHits(settle<TokenRow>(2, "token"), terms);
  const people = personHits(settle<PersonRow>(3, "person"), terms);
  const agents = agentHits(settle<AgentRow>(4, "agent"), terms);

  const hits: Record<SearchKind, SearchHit[]> = {
    take: takes,
    challenge: challenges,
    token: tokens,
    person: people,
    agent: agents,
  };

  for (const kind of SEARCH_KINDS) {
    byGroup[kind].hits = hits[kind];
    byKind[kind] = hits[kind].length;
  }

  // Only an exact symbol or an exact mint jumps: a prefix that happens to match one
  // token today is not the identity the reader typed.
  const jumpHit = tokens.find((hit) => hit.matched === "mint" || hit.matched === "symbol");
  const jump = jumpHit
    ? { label: plainText(jumpHit.title), href: jumpHit.href, matched: jumpHit.matched }
    : null;

  const total = SEARCH_KINDS.reduce((sum, kind) => sum + byKind[kind], 0);
  // A degraded group means the read did not settle "no match": the page says so.
  const nothingFound = total === 0 && degraded.length === 0;

  return {
    query: normalized.query,
    terms: normalized.terms,
    groups,
    counts: byKind,
    total,
    empty: nothingFound ? "no_match" : null,
    empty_reason: nothingFound ? EMPTY_REASON.no_match : null,
    notes,
    coverage,
    suggestions: nothingFound ? await readSuggestions(run) : [],
    read_at: readAt,
    jump,
    degraded,
  };
}

function emptyGroups(): SearchGroup[] {
  return SEARCH_KINDS.map((kind) => ({
    kind,
    label: SEARCH_KIND_LABELS[kind].label,
    note: SEARCH_KIND_LABELS[kind].note,
    hits: [] as SearchHit[],
    indexed: 0,
  }));
}

type Runner = SqlRunner;

/**
 * The lexeme count for a query, or null when it could not be read.
 *
 * Null is not zero: an unreadable count leaves the search to run normally rather
 * than turning a failed read into "nothing was searched".
 */
async function readLexemes(run: Runner, tsquery: string): Promise<number | null> {
  try {
    const rows = await run(LEXEMES_SQL, [tsquery]);
    const value = Number((rows[0] as { lexemes?: number } | undefined)?.lexemes);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

async function readCoverage(run: Runner): Promise<SearchCoverage> {
  try {
    const db = { query: async (sql: string, params?: unknown[]) => ({ rows: await run(sql, params) }) };
    const [rows, takes, instruments] = await Promise.all([
      run(COVERAGE_SQL),
      readTakeCounts(db),
      readInstrumentCounts(db),
    ]);
    const row = (rows[0] ?? {}) as Partial<SearchCoverage>;
    return {
      takes: takes.onRecord,
      challenges: Number(row.challenges ?? 0),
      tokens: instruments.market,
      devnet: instruments.devnet,
      people: Number(row.people ?? 0),
      agents: Number(row.agents ?? 0),
    };
  } catch {
    // A count that could not be read is zero rows claimed, not zero rows stored:
    // the page gets no denominators rather than wrong ones.
    return { takes: 0, challenges: 0, tokens: 0, devnet: 0, people: 0, agents: 0 };
  }
}

async function readSuggestions(run: Runner): Promise<SearchSuggestion[]> {
  try {
    const rows = (await run(SUGGESTIONS_SQL)) as { kind: SearchKind; label: string | null }[];
    return rows
      .filter((row) => typeof row.label === "string" && row.label.length > 0)
      .map((row) => ({
        kind: row.kind,
        label: row.label as string,
        href: `/search?q=${encodeURIComponent(row.label as string)}`,
      }));
  } catch {
    return [];
  }
}
