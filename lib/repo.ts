import type { QueryResultRow } from "pg";
import type { PoolClient } from "pg";
import { execute, newId, nowIso, query, queryOne, transaction } from "./db";
import {
  buildChallengeResponse,
  parseChallengeEvidenceRefs,
  type Challenge,
  type ChallengeEvidenceRef,
  type ChallengeResponse,
  type Evaluation,
  type Evidence,
  type ForecastSpec,
  type Stance,
  type PaperDirection,
  type PaperPosition,
  type PaperPositionWithAuthor,
  type Take,
  type TakeEventLinkInput,
  type TakeWithMeta,
  type Token,
  type TokenEvent,
  type TokenEventType,
} from "./types";

/**
 * Repository layer over PostgreSQL.
 *
 * Every read that could be stale is read at call time; nothing is cached here.
 * Functions are async because the driver is, and callers must await.
 */

/* ------------------------------------------------------------------ tokens */

export async function getToken(network: string, address: string): Promise<Token | undefined> {
  return queryOne<Token>("SELECT * FROM tokens WHERE network = $1 AND address = $2", [
    network,
    address,
  ]);
}

export async function getTokenById(id: string): Promise<Token | undefined> {
  return queryOne<Token>("SELECT * FROM tokens WHERE id = $1", [id]);
}

export async function listTokens(): Promise<Token[]> {
  return query<Token>("SELECT * FROM tokens ORDER BY symbol ASC");
}

export async function upsertToken(
  t: Omit<Token, "id" | "is_demo"> & { id?: string; is_demo?: boolean },
): Promise<Token> {
  const existing = await getToken(t.network, t.address);
  if (existing) return existing;
  const id = t.id ?? newId("tok");
  await execute(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo, asset_class, underlying_symbol)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      id,
      t.network,
      t.address,
      t.symbol,
      t.name,
      t.coingecko_id,
      t.decimals,
      t.metadata_source,
      t.is_demo ?? false,
      t.asset_class ?? "crypto",
      t.underlying_symbol ?? null,
    ],
  );
  return (await getToken(t.network, t.address))!;
}

/* --------------------------------------------------------------- snapshots */

export interface StoredSnapshot {
  id: string;
  token_id: string;
  provider: string;
  /** jsonb comes back already parsed from pg. */
  payload_json: Record<string, unknown> | string;
  observed_at: string | null;
  retrieved_at: string;
  source_endpoint: string;
  /** `page_view` or `scheduled` (#63). Defaults to `page_view` for older rows. */
  capture_kind: string;
}

/** Parse a jsonb column whether the driver hands back an object or a string. */
export function parseJsonColumn<T = Record<string, unknown>>(v: unknown): T | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return null;
    }
  }
  return v as T;
}

export async function listRecentSnapshots(tokenId: string, limit = 20): Promise<StoredSnapshot[]> {
  return query<StoredSnapshot>(
    "SELECT * FROM market_snapshots WHERE token_id = $1 ORDER BY retrieved_at DESC LIMIT $2",
    [tokenId, limit],
  );
}

/** Set a token's decimals from a verified on-chain read. */
export async function updateTokenDecimals(tokenId: string, decimals: number | null): Promise<void> {
  if (decimals === null) return;
  await execute("UPDATE tokens SET decimals = $2 WHERE id = $1 AND decimals IS DISTINCT FROM $2", [
    tokenId,
    decimals,
  ]);
}

/* ------------------------------------------------------------- token events */

export async function listEventsForToken(
  tokenId: string,
  limit = 50,
): Promise<TokenEvent[]> {
  return query<TokenEvent>(
    "SELECT * FROM token_events WHERE token_id = $1 ORDER BY COALESCE(occurred_at, published_at, retrieved_at) DESC LIMIT $2",
    [tokenId, limit],
  );
}

/**
 * News events matched to this token by the RSS router (`matched_by` set, #26).
 *
 * An event without `matched_by` is a direct source observation, not a headline,
 * so the news route excludes it by contract. Kept in the repository layer so
 * the read API and the news UI cannot grow different definitions of "matched".
 */
export async function listMatchedNewsEventsForToken(
  tokenId: string,
  limit = 50,
): Promise<TokenEvent[]> {
  return query<TokenEvent>(
    `SELECT * FROM token_events
      WHERE token_id = $1 AND matched_by IS NOT NULL
      ORDER BY COALESCE(published_at, occurred_at, retrieved_at) DESC
      LIMIT $2`,
    [tokenId, limit],
  );
}

export async function listEventsForTokenIds(
  tokenIds: string[],
  limit = 50,
): Promise<TokenEvent[]> {
  if (tokenIds.length === 0) return [];
  return query<TokenEvent>(
    `SELECT * FROM token_events WHERE token_id = ANY($1::text[])
     ORDER BY COALESCE(occurred_at, published_at, retrieved_at) DESC LIMIT $2`,
    [tokenIds, limit],
  );
}

export interface InsertTokenEventInput {
  tokenId: string;
  eventType: TokenEventType;
  title: string;
  summary: string | null;
  sourceProvider: string;
  sourceRef: string | null;
  sourceUrl: string | null;
  occurredAt: string | null;
  publishedAt: string | null;
  payload: unknown;
  /** Routing provenance when matched from a news feed (e.g. `model:<id>` or `rules`). */
  matchedBy?: string | null;
  isDemo: boolean;
}

/**
 * Insert one event, deduplicated on (token, provider, source_ref).
 *
 * A re-run of an ingest must not stack duplicates of the same source record,
 * so the insert is conditional rather than a plain INSERT.
 */
export async function insertTokenEvent(e: InsertTokenEventInput): Promise<boolean> {
  if (e.sourceRef) {
    const existing = await queryOne<{ id: string }>(
      "SELECT id FROM token_events WHERE token_id = $1 AND source_provider = $2 AND source_ref = $3 LIMIT 1",
      [e.tokenId, e.sourceProvider, e.sourceRef],
    );
    if (existing) return false;
  }
  await execute(
    `INSERT INTO token_events
       (id, token_id, event_type, title, summary, source_provider, source_ref, source_url,
        occurred_at, published_at, retrieved_at, payload_json, matched_by, is_demo)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14)`,
    [
      newId("evt"),
      e.tokenId,
      e.eventType,
      e.title,
      e.summary,
      e.sourceProvider,
      e.sourceRef,
      e.sourceUrl,
      e.occurredAt,
      e.publishedAt,
      nowIso(),
      e.payload ? JSON.stringify(e.payload) : null,
      e.matchedBy ?? null,
      e.isDemo,
    ],
  );
  return true;
}

/* ------------------------------------------------------------------ search */

export interface TokenSearchRow {
  id: string;
  network: string;
  address: string;
  symbol: string;
  name: string;
  coingecko_id: string | null;
  is_demo: boolean;
}

/**
 * Local search over the registry.
 *
 * The address is matched exactly or by prefix so a pasted mint resolves even
 * when the ticker is unknown. Symbol and name matches are case-insensitive
 * contains, ranked ticker-first: a symbol hit is a stronger signal than a
 * description hit.
 */
export async function searchLocalTokens(q: string, limit = 10): Promise<TokenSearchRow[]> {
  const term = q.trim();
  if (!term) return [];
  const like = `%${term}%`;
  return query<TokenSearchRow>(
    `SELECT id, network, address, symbol, name, coingecko_id, is_demo
     FROM tokens
     WHERE address = $1
        OR address ILIKE $2
        OR symbol ILIKE $3
        OR name ILIKE $2
     ORDER BY
       (address = $1) DESC,
       (lower(symbol) = lower($4)) DESC,
       (symbol ILIKE $5) DESC,
       symbol ASC
     LIMIT $6`,
    [term, like, like, term, `${term}%`, limit],
  );
}

export async function insertSnapshot(args: {
  tokenId: string;
  provider: string;
  payload: unknown;
  observedAt: string | null;
  endpoint: string;
  /** Optional override for backdated demo fixtures; defaults to now(). */
  retrievedAt?: string;
}): Promise<string> {
  const id = newId("snap");
  await execute(
    `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)`,
    [
      id,
      args.tokenId,
      args.provider,
      JSON.stringify(args.payload),
      args.observedAt,
      args.retrievedAt ?? nowIso(),
      args.endpoint,
    ],
  );
  return id;
}

export async function getSnapshot(id: string | null): Promise<StoredSnapshot | undefined> {
  if (!id) return undefined;
  return queryOne<StoredSnapshot>("SELECT * FROM market_snapshots WHERE id = $1", [id]);
}

/**
 * The token's most recent snapshot.
 *
 * `observed_at` breaks ties on `retrieved_at` because one retrieval can hold a
 * whole series: the seeded tokenized-stock capture stores 90 daily closes and a
 * live quote from a single fetch, all sharing that fetch's `retrieved_at`. Ordering
 * on `retrieved_at` alone would let a 90-day-old close come back as "latest"; the
 * observation time is what actually distinguishes them.
 */
export async function latestSnapshotForToken(tokenId: string): Promise<StoredSnapshot | undefined> {
  return queryOne<StoredSnapshot>(
    "SELECT * FROM market_snapshots WHERE token_id = $1 ORDER BY retrieved_at DESC, observed_at DESC NULLS LAST LIMIT 1",
    [tokenId],
  );
}

/** What the composer needs to compile a claim: a level, and where it came from. */
export interface TokenPriceRead {
  tokenId: string;
  priceUsd: number | null;
  provider: string | null;
  retrievedAt: string | null;
  /** Why there is no figure, when there is not one. Null when there is. */
  absent: string | null;
}

/**
 * The latest stored price per token, for the composer's compiler.
 *
 * Read from `market_snapshots`, never from a provider: opening `/new` must not
 * spend a rate limit or imply a live quote. The `retrieved_at` travels with the
 * figure so the preview can say how old the level is, which is the difference
 * between compiling against a price and compiling against this morning's price.
 */
export async function latestPrices(tokens: Token[]): Promise<Map<string, TokenPriceRead>> {
  const out = new Map<string, TokenPriceRead>();
  const snaps = await Promise.all(tokens.map((t) => latestSnapshotForToken(t.id)));
  tokens.forEach((token, index) => {
    const snap = snaps[index];
    if (!snap) {
      out.set(token.id, {
        tokenId: token.id,
        priceUsd: null,
        provider: null,
        retrievedAt: null,
        absent: "no market read is stored for this token",
      });
      return;
    }
    const payload = parseJsonColumn<{ current_price?: unknown }>(snap.payload_json);
    const raw = payload?.current_price;
    const price = typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
    out.set(token.id, {
      tokenId: token.id,
      priceUsd: price,
      provider: snap.provider,
      retrievedAt: snap.retrieved_at,
      absent: price === null ? "the stored read carries no price" : null,
    });
  });
  return out;
}

/**
 * The stored snapshot nearest `atIso`, within `windowMs` either side (#24).
 *
 * Used to score a metric that CoinGecko publishes no history series for — the
 * snapshot actually taken at the horizon is the only honest source for it, and
 * a spot read at evaluation time is not a substitute.
 */
export async function snapshotNearest(
  tokenId: string,
  atIso: string,
  windowMs: number,
): Promise<StoredSnapshot | undefined> {
  const at = new Date(atIso).getTime();
  if (Number.isNaN(at)) return undefined;
  const fromIso = new Date(at - windowMs).toISOString();
  const toIso = new Date(at + windowMs).toISOString();
  return queryOne<StoredSnapshot>(
    `SELECT * FROM market_snapshots
      WHERE token_id = $1 AND retrieved_at >= $2 AND retrieved_at <= $3
      ORDER BY ABS(EXTRACT(EPOCH FROM (retrieved_at - $4::timestamptz))) ASC
      LIMIT 1`,
    [tokenId, fromIso, toIso, new Date(at).toISOString()],
  );
}

/* ------------------------------------------------------------------- takes */

const TAKE_META_SELECT = `
  SELECT t.*,
         COALESCE(acc.display_name,
                  left(wi.wallet_address, 4) || '…' || right(wi.wallet_address, 4)) AS author_name,
         wi.wallet_address AS author_wallet,
         tok.symbol AS token_symbol,
         tok.name AS token_name,
         tok.address AS token_address,
         tok.network AS token_network,
         tok.coingecko_id AS coingecko_id,
         COALESCE(agt.name, agid.name) AS agent_name,
         COALESCE(opacc.display_name, opwi.wallet_address) AS agent_operator_name,
         -- The operator's account, resolved the same way the name is: the row may
         -- leave the column empty and still name the operator through its agent.
         opacc.id AS author_operator_account_id_resolved,
         (SELECT COUNT(*) FROM take_endorsements e WHERE e.take_id = t.id)::int AS endorsement_count,
         (SELECT COUNT(*) FROM take_agent_endorsements ae WHERE ae.take_id = t.id)::int AS agent_endorsement_count,
         (SELECT COUNT(*) FROM take_challenges c WHERE c.take_id = t.id)::int AS challenge_count,
         (SELECT COUNT(*) FROM takes f WHERE f.parent_take_id = t.id)::int AS fork_count,
         (SELECT (s.payload_json->>'current_price')::double precision FROM market_snapshots s
            WHERE s.id = t.baseline_snapshot_id) AS baseline_price,
         (SELECT s.retrieved_at FROM market_snapshots s
            WHERE s.id = t.baseline_snapshot_id) AS baseline_retrieved_at,
         GREATEST(
           t.created_at,
           COALESCE((SELECT MAX(c.created_at) FROM take_challenges c WHERE c.take_id = t.id), t.created_at),
           COALESCE((SELECT MAX(f.created_at) FROM takes f WHERE f.parent_take_id = t.id), t.created_at)
         ) AS last_activity_at
  FROM takes t
  JOIN tokens tok ON tok.id = t.token_id
  LEFT JOIN accounts acc ON acc.id = t.author_id AND t.author_type = 'human'
  LEFT JOIN wallet_identities wi ON wi.account_id = t.author_id AND t.author_type = 'human'
  LEFT JOIN agents agt ON agt.id = t.author_id AND t.author_type = 'agent'
  -- An external agent identity (#50) is a different table from our internal agent:
  -- both are agent authors, so attribution falls back to the identity's name and the
  -- disclosed operator recorded on the row.
  LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
  LEFT JOIN accounts opacc
         ON opacc.id = COALESCE(t.author_operator_account_id, agt.operator_account_id,
                                agid.operator_account_id)
  LEFT JOIN wallet_identities opwi
         ON opwi.account_id = COALESCE(t.author_operator_account_id, agt.operator_account_id,
                                       agid.operator_account_id)
`;

/**
 * A Take a moderator hid is out of the public record, not out of the database.
 *
 * Public lists filter on this, `getTake` does not: the Take page has to be able
 * to say "this was hidden" rather than 404 the record into silence.
 */
const NOT_HIDDEN = `t.id NOT IN (
  SELECT target_id FROM moderation_hides WHERE target_type = 'take' AND released_at IS NULL
)`;

export async function listTakesForToken(tokenId: string): Promise<TakeWithMeta[]> {
  return query<TakeWithMeta>(
    `${TAKE_META_SELECT} WHERE t.token_id = $1 AND ${NOT_HIDDEN} ORDER BY t.created_at DESC`,
    [tokenId],
  );
}

export async function listRootTakesForToken(tokenId: string): Promise<TakeWithMeta[]> {
  return query<TakeWithMeta>(
    `${TAKE_META_SELECT} WHERE t.token_id = $1 AND t.parent_take_id IS NULL AND ${NOT_HIDDEN} ORDER BY t.created_at DESC`,
    [tokenId],
  );
}

export async function recentTakes(limit = 20): Promise<TakeWithMeta[]> {
  return query<TakeWithMeta>(
    `${TAKE_META_SELECT} WHERE ${NOT_HIDDEN} ORDER BY t.created_at DESC LIMIT $1`,
    [limit],
  );
}

export async function getTake(id: string): Promise<TakeWithMeta | undefined> {
  return queryOne<TakeWithMeta>(`${TAKE_META_SELECT} WHERE t.id = $1`, [id]);
}

export async function listForks(takeId: string): Promise<TakeWithMeta[]> {
  return query<TakeWithMeta>(
    `${TAKE_META_SELECT} WHERE t.parent_take_id = $1 AND ${NOT_HIDDEN} ORDER BY t.created_at DESC`,
    [takeId],
  );
}

/**
 * Takes that restate this one (PRODUCT §4), oldest first. There is at most one
 * per version, because the API refuses a second revision of a version that
 * already has one.
 */
export async function listRevisions(takeId: string): Promise<TakeWithMeta[]> {
  return query<TakeWithMeta>(
    `${TAKE_META_SELECT} WHERE t.version_of_take_id = $1 ORDER BY t.created_at ASC`,
    [takeId],
  );
}

/** The Take this one revises, if it is a revision. */
export async function getRevisionOf(take: Pick<Take, "version_of_take_id">): Promise<TakeWithMeta | undefined> {
  if (!take.version_of_take_id) return undefined;
  return getTake(take.version_of_take_id);
}

/**
 * Every later version of this Take, oldest first.
 *
 * Revisions form a chain — revising a revision is allowed — so a page that only
 * looked one hop forward would call an intermediate version "the" successor.
 * The walk is bounded in case a bad row ever points back at an ancestor.
 */
export async function listLaterRevisions(takeId: string): Promise<TakeWithMeta[]> {
  const chain: TakeWithMeta[] = [];
  const seen = new Set<string>([takeId]);
  let cursor = takeId;
  for (let hop = 0; hop < 50; hop += 1) {
    const next = (await listRevisions(cursor))[0];
    if (!next || seen.has(next.id)) break;
    chain.push(next);
    seen.add(next.id);
    cursor = next.id;
  }
  return chain;
}

export interface CreateTakeInput {
  tokenId: string;
  authorType: "human" | "agent";
  authorId: string;
  /**
   * The human accountable for an agent-authored Take (#50, agent-surface §4).
   * Null for a human author, who is the accountable party themselves.
   */
  authorOperatorAccountId?: string | null;
  title: string;
  body: string;
  stance: Stance;
  horizonAt: string;
  invalidationConditions: string[];
  forecast: ForecastSpec | null;
  /** Pre-compiled executable predicate stored alongside forecast_spec_json (#33). */
  forecastCompiled?: unknown | null;
  baselineSnapshotId: string | null;
  parentTakeId?: string | null;
  /** Set when this Take restates a prior published version (PRODUCT §4). */
  versionOfTakeId?: string | null;
  evidence: Omit<Evidence, "id" | "take_id">[];
  /** Sourced token events cited by this Take (same token, max 8; #18). */
  eventLinks?: TakeEventLinkInput[];
  isDemo?: boolean;
  /** Optional override for backdated demo fixtures; defaults to now(). */
  createdAt?: string;
}

/**
 * Create a Take, its evidence, and its event links atomically.
 *
 * A Take with half its evidence or links would misrepresent the argument, so
 * all rows land in one transaction or none do.
 *
 * A revision additionally moves the prior version's status to `superseded` in
 * the same transaction. That is the only column it touches: the prior title,
 * body, stance, forecast, invalidations and evidence stay exactly as published,
 * because a revision restates an argument rather than overwriting the record of
 * one that was made.
 */
export async function createTake(input: CreateTakeInput): Promise<string> {
  const id = newId("take");
  const createdAt = input.createdAt ?? nowIso();

  await transaction(async (client) => {
    await insertTakeTx(client, input, id, createdAt);
  });

  return id;
}

/**
 * The body of `createTake`, isolated so it can be run against a real schema in
 * a test without a live server. Callers always reach it through `createTake`,
 * which supplies the transaction.
 */
export async function insertTakeTx(
  client: Pick<PoolClient, "query">,
  input: CreateTakeInput,
  id: string = newId("take"),
  now: string = nowIso(),
): Promise<string> {
  const versionOfTakeId = input.versionOfTakeId ?? null;

  await client.query(
    `INSERT INTO takes (
       id, token_id, author_type, author_id, author_operator_account_id, title, body, stance,
       horizon_type, horizon_value, horizon_at, invalidation_conditions_json,
       forecast_spec_json, forecast_compiled_json, baseline_snapshot_id, status,
       parent_take_id, version_of_take_id, is_demo, created_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'timestamp',$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14,'open',$15,$16,$17,$18)`,
    [
      id,
      input.tokenId,
      input.authorType,
      input.authorId,
      input.authorOperatorAccountId ?? null,
      input.title,
      input.body,
      input.stance,
      input.horizonAt,
      input.horizonAt,
      JSON.stringify(input.invalidationConditions),
      input.forecast ? JSON.stringify(input.forecast) : null,
      input.forecastCompiled ? JSON.stringify(input.forecastCompiled) : null,
      input.baselineSnapshotId,
      input.parentTakeId ?? null,
      versionOfTakeId,
      input.isDemo ?? false,
      now,
    ],
  );

  if (versionOfTakeId) {
    await client.query(
      "UPDATE takes SET status = 'superseded' WHERE id = $1 AND status <> 'superseded'",
      [versionOfTakeId],
    );
  }

  for (const e of input.evidence) {
    await client.query(
      `INSERT INTO take_evidence (id, take_id, kind, claim, provider, source_ref, source_url, observed_at, retrieved_at, payload_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb)`,
      [
        newId("ev"),
        id,
        e.kind,
        e.claim,
        e.provider,
        e.source_ref ?? null,
        e.source_url ?? null,
        e.observed_at ?? null,
        e.retrieved_at ?? now,
        e.payload_json ?? null,
      ],
    );
  }

  for (const link of input.eventLinks ?? []) {
    await client.query(
      `INSERT INTO take_event_links (take_id, event_id, relationship, created_at)
       VALUES ($1,$2,$3,$4)`,
      [id, link.eventId, link.relationship, now],
    );
  }

  return id;
}

/**
 * Which of these Take ids are on the record.
 *
 * An evidence row may cite another Take. That citation links only when the Take
 * exists, because a link to a 404 is a worse answer than a sentence saying the
 * cited Take is not in the record.
 */
export async function existingTakeIds(ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Set();
  const placeholders = unique.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await query<{ id: string }>(`SELECT id FROM takes WHERE id IN (${placeholders})`, unique);
  return new Set(rows.map((r) => String(r.id)));
}

export async function listEvidence(takeId: string): Promise<Evidence[]> {
  return query<Evidence>(
    "SELECT * FROM take_evidence WHERE take_id = $1 ORDER BY retrieved_at ASC",
    [takeId],
  );
}

/* -------------------------------------------------------------- endorsements */

export async function hasEndorsed(takeId: string, accountId: string): Promise<boolean> {
  const row = await queryOne<{ x: number }>(
    "SELECT 1 AS x FROM take_endorsements WHERE take_id = $1 AND account_id = $2",
    [takeId, accountId],
  );
  return !!row;
}

/**
 * Idempotent per account: a second endorsement is a no-op, not an error.
 *
 * Returns true only when this call actually inserted the row.
 */
export async function endorse(takeId: string, accountId: string): Promise<boolean> {
  const changed = await execute(
    `INSERT INTO take_endorsements (take_id, account_id, created_at)
     VALUES ($1, $2, $3) ON CONFLICT (take_id, account_id) DO NOTHING`,
    [takeId, accountId, nowIso()],
  );
  return changed > 0;
}

/**
 * An agent identity endorsing a Take (#50, agent-surface §6.2, §9.4).
 *
 * Idempotent per agent, like the human path is per account. The operator is stored on
 * the row because an agent endorsement has to stay attributable to the human behind it,
 * and because §9.4 requires that support from agents sharing one operator is visible as
 * such rather than aggregated. A separate table from `take_endorsements` means the two
 * counts cannot be summed by accident.
 *
 * Returns true only when this call actually inserted the row.
 */
export async function endorseAsAgent(
  takeId: string,
  agentId: string,
  operatorAccountId: string,
): Promise<boolean> {
  const changed = await execute(
    `INSERT INTO take_agent_endorsements (take_id, agent_id, operator_account_id, created_at)
     VALUES ($1, $2, $3, $4) ON CONFLICT (take_id, agent_id) DO NOTHING`,
    [takeId, agentId, operatorAccountId, nowIso()],
  );
  return changed > 0;
}

export async function hasAgentEndorsed(takeId: string, agentId: string): Promise<boolean> {
  const row = await queryOne<{ x: number }>(
    "SELECT 1 AS x FROM take_agent_endorsements WHERE take_id = $1 AND agent_id = $2",
    [takeId, agentId],
  );
  return !!row;
}

/** Ids of Takes on `tokenId` that `accountId` has already endorsed. */
export async function listEndorsedTakeIdsForToken(
  accountId: string,
  tokenId: string,
): Promise<string[]> {
  const rows = await query<{ take_id: string }>(
    `SELECT e.take_id
       FROM take_endorsements e
       JOIN takes t ON t.id = e.take_id
      WHERE e.account_id = $1 AND t.token_id = $2`,
    [accountId, tokenId],
  );
  return rows.map((r) => r.take_id);
}

/** Agent ids whose disclosed operator is `accountId` (for author-only response auth). */
export async function listOperatedAgentIds(accountId: string): Promise<string[]> {
  const rows = await query<{ id: string }>(
    "SELECT id FROM agents WHERE operator_account_id = $1",
    [accountId],
  );
  return rows.map((r) => r.id);
}

export interface OperatedAgent {
  id: string;
  name: string;
  /** `internal` is our own agent; `external` is an agent identity a person registered. */
  kind: "internal" | "external";
  /** The model the agent declares. Self-declared, and never used for a verdict. */
  modelLabel: string;
}

/**
 * Every agent this account is the disclosed operator of.
 *
 * Two tables hold agents: `agents` for the build's own agent and
 * `agent_identities` for independently registered ones (#49). Both disclose an
 * operator, so the wallet page asks both; an account that operates neither gets
 * an empty list rather than a guessed one.
 */
export async function listOperatedAgents(accountId: string): Promise<OperatedAgent[]> {
  return query<OperatedAgent>(
    `SELECT id, name, 'internal' AS kind, model_label AS "modelLabel"
       FROM agents WHERE operator_account_id = $1
     UNION ALL
     SELECT id, name, 'external' AS kind, model_id AS "modelLabel"
       FROM agent_identities WHERE operator_account_id = $1
     ORDER BY name ASC`,
    [accountId],
  );
}

export interface IdentityCounts {
  takes: number;
  challenges: number;
  endorsements: number;
}

/**
 * What this account has already put on the record.
 *
 * Three counted reads rather than one with a join, because an endorsement and a
 * challenge have no Take in common: joining them would multiply the counts.
 */
export async function identityCounts(accountId: string): Promise<IdentityCounts> {
  const row = await queryOne<{ takes: string; challenges: string; endorsements: string }>(
    `SELECT
       (SELECT count(*) FROM takes WHERE author_type = 'human' AND author_id = $1) AS takes,
       (SELECT count(*) FROM take_challenges WHERE author_type = 'human' AND author_id = $1) AS challenges,
       (SELECT count(*) FROM take_endorsements WHERE account_id = $1) AS endorsements`,
    [accountId],
  );
  return {
    takes: Number(row?.takes ?? 0),
    challenges: Number(row?.challenges ?? 0),
    endorsements: Number(row?.endorsements ?? 0),
  };
}

/** Set or clear the display name on the account the session belongs to. */
export async function setDisplayName(accountId: string, name: string): Promise<boolean> {
  const rows = await execute("UPDATE accounts SET display_name = $2 WHERE id = $1", [accountId, name]);
  return rows === 1;
}

/* --------------------------------------------------------------- challenges */

export interface CreateChallengeInput {
  takeId: string;
  authorType: "human" | "agent";
  authorId: string;
  body: string;
  evidenceRefs: ChallengeEvidenceRef[];
}

export async function insertChallengeTx(
  client: Pick<PoolClient, "query">,
  args: CreateChallengeInput,
  id: string = newId("chal"),
  now: string = nowIso(),
): Promise<string> {
  await client.query(
    `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, created_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
    [
      id,
      args.takeId,
      args.authorType,
      args.authorId,
      args.body,
      JSON.stringify(args.evidenceRefs),
      now,
    ],
  );
  return id;
}

export async function createChallenge(args: CreateChallengeInput): Promise<string> {
  const id = newId("chal");
  await execute(
    `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, created_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
    [
      id,
      args.takeId,
      args.authorType,
      args.authorId,
      args.body,
      JSON.stringify(args.evidenceRefs),
      nowIso(),
    ],
  );
  return id;
}

type ChallengeListRow = Challenge & {
  author_name: string | null;
  resp_body: string | null;
  resp_created_at: Date | string | null;
  resp_edited_at: Date | string | null;
  resp_account_id: string | null;
  resp_name: string | null;
  hidden_reason: string | null;
  hidden_at: Date | string | null;
};

export interface ChallengeListQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

/**
 * One challenge read, with its one response and its live hide attached.
 *
 * The response is joined from `challenge_responses` rather than read off the
 * challenge row, so a reply is never anonymous and a second one cannot exist.
 * The hide join is `released_at IS NULL`, so a released challenge reads as
 * visible again with its content intact.
 */
const CHALLENGE_LIST_SELECT = `
  SELECT c.*,
         COALESCE(acc.display_name,
                  left(wi.wallet_address, 4) || '…' || right(wi.wallet_address, 4),
                  agid.name) AS author_name,
         cr.body AS resp_body,
         cr.created_at AS resp_created_at,
         cr.edited_at AS resp_edited_at,
         cr.responder_account_id AS resp_account_id,
         COALESCE(racc.display_name, rwi.wallet_address, ragid.name) AS resp_name,
         mh.reason AS hidden_reason,
         mh.hidden_at AS hidden_at
    FROM take_challenges c
    LEFT JOIN accounts acc ON acc.id = c.author_id AND c.author_type = 'human'
    LEFT JOIN wallet_identities wi ON wi.account_id = c.author_id AND c.author_type = 'human'
    LEFT JOIN agent_identities agid ON agid.id = c.author_id AND c.author_type = 'agent'
    LEFT JOIN challenge_responses cr ON cr.challenge_id = c.id
    LEFT JOIN accounts racc ON racc.id = cr.responder_account_id
    LEFT JOIN (
      SELECT account_id, MIN(wallet_address) AS wallet_address
        FROM wallet_identities GROUP BY account_id
    ) rwi ON rwi.account_id = cr.responder_account_id
    LEFT JOIN agent_identities ragid ON ragid.operator_account_id = cr.responder_account_id
    LEFT JOIN moderation_hides mh
           ON mh.target_type = 'challenge' AND mh.target_id = c.id AND mh.released_at IS NULL
   WHERE c.take_id = $1
   ORDER BY c.created_at ASC`;

export async function listChallenges(
  takeId: string,
  db?: ChallengeListQueryable,
): Promise<
  (Challenge & {
    author_name: string | null;
    evidenceRefs: ChallengeEvidenceRef[];
    response: ChallengeResponse | null;
    hidden: { reason: string; hiddenAt: string } | null;
  })[]
> {
  const rows = db
    ? (await db.query<ChallengeListRow>(CHALLENGE_LIST_SELECT, [takeId])).rows
    : await query<ChallengeListRow>(CHALLENGE_LIST_SELECT, [takeId]);
  return rows.map((row) => ({
    ...row,
    evidenceRefs: parseChallengeEvidenceRefs(row.evidence_refs_json),
    response: buildChallengeResponse(row),
    hidden:
      row.hidden_at && row.hidden_reason
        ? {
            reason: row.hidden_reason,
            hiddenAt: row.hidden_at instanceof Date ? row.hidden_at.toISOString() : String(row.hidden_at),
          }
        : null,
  }));
}

/* -------------------------------------------------------------- evaluations */

export async function getEvaluation(takeId: string): Promise<Evaluation | undefined> {
  return queryOne<Evaluation>(
    "SELECT * FROM take_evaluations WHERE take_id = $1 ORDER BY evaluated_at DESC LIMIT 1",
    [takeId],
  );
}

/**
 * The latest evaluation of each of these Takes, by id.
 *
 * One read for a page of Takes rather than one query per card: a token page can
 * carry every root Take on the token, and the outcome chip beside each one has
 * to come from its own row. A Take with no row is absent from the map, which is
 * the difference between "open" and "evaluated as inconclusive".
 */
export async function latestEvaluationsForTakes(
  takeIds: string[],
): Promise<Map<string, Evaluation>> {
  if (takeIds.length === 0) return new Map();
  const rows = await query<Evaluation>(
    `SELECT DISTINCT ON (take_id) *
       FROM take_evaluations
      WHERE take_id = ANY($1::text[])
      ORDER BY take_id, evaluated_at DESC`,
    [takeIds],
  );
  return new Map(rows.map((row) => [row.take_id, row]));
}

/**
 * Notional totals per Take on one token, in whole USDC per side.
 *
 * `take_pools` is the aggregate of the deposit ledger, and the page reads it the
 * same way the landing page does. A Take with no deposits has no row and is
 * absent here, so the page can say "no position" rather than print a zero.
 */
export async function notionalTotalsForToken(
  tokenId: string,
): Promise<Map<string, { total: number; yes: number; no: number }>> {
  const rows = await query<{ take_id: string; side: string; total: string | null }>(
    `SELECT p.take_id, p.side, p.total_amount::text AS total
       FROM take_pools p
       JOIN takes t ON t.id = p.take_id
      WHERE t.token_id = $1 AND p.total_amount > 0`,
    [tokenId],
  );
  const out = new Map<string, { total: number; yes: number; no: number }>();
  for (const row of rows) {
    const amount = Number(row.total);
    if (!Number.isFinite(amount)) continue;
    const current = out.get(row.take_id) ?? { total: 0, yes: 0, no: 0 };
    if (row.side === "yes") current.yes += amount;
    else current.no += amount;
    current.total = current.yes + current.no;
    out.set(row.take_id, current);
  }
  return out;
}

export async function upsertEvaluation(e: Omit<Evaluation, "id" | "evaluated_at">): Promise<void> {
  await execute(
    `INSERT INTO take_evaluations
       (id, take_id, evaluation_policy_version, baseline_snapshot_id, evaluation_snapshot_id,
        metric, operator, target, baseline_value, observed_value, result, methodology_json, evaluated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13)
     ON CONFLICT (take_id, evaluation_policy_version) DO UPDATE SET
       baseline_snapshot_id = EXCLUDED.baseline_snapshot_id,
       evaluation_snapshot_id = EXCLUDED.evaluation_snapshot_id,
       metric = EXCLUDED.metric,
       operator = EXCLUDED.operator,
       target = EXCLUDED.target,
       baseline_value = EXCLUDED.baseline_value,
       observed_value = EXCLUDED.observed_value,
       result = EXCLUDED.result,
       methodology_json = EXCLUDED.methodology_json,
       evaluated_at = EXCLUDED.evaluated_at`,
    [
      newId("eval"),
      e.take_id,
      e.evaluation_policy_version,
      e.baseline_snapshot_id,
      e.evaluation_snapshot_id,
      e.metric,
      e.operator,
      e.target,
      e.baseline_value,
      e.observed_value,
      e.result,
      e.methodology_json,
      nowIso(),
    ],
  );
}

/* ----------------------------------------------------------------- accounts */

export async function findAccountByWallet(network: string, address: string) {
  return queryOne<{ id: string; display_name: string | null; wallet_address: string }>(
    `SELECT a.*, w.wallet_address FROM accounts a
     JOIN wallet_identities w ON w.account_id = a.id
     WHERE w.network = $1 AND w.wallet_address = $2`,
    [network, address],
  );
}

export async function createAccountWithWallet(
  network: string,
  address: string,
  displayName: string | null,
): Promise<string> {
  const accountId = newId("acc");
  const now = nowIso();

  await transaction(async (client) => {
    await client.query(
      "INSERT INTO accounts (id, display_name, created_at) VALUES ($1, $2, $3)",
      [accountId, displayName, now],
    );
    await client.query(
      `INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at, is_payout_wallet)
       VALUES ($1,$2,$3,$4,$5,true)`,
      [newId("wid"), accountId, network, address, now],
    );
  });

  return accountId;
}

export async function getAccount(id: string) {
  return queryOne<{ id: string; display_name: string | null; wallet_address: string | null }>(
    `SELECT a.*, w.wallet_address FROM accounts a
     LEFT JOIN wallet_identities w ON w.account_id = a.id
     WHERE a.id = $1 LIMIT 1`,
    [id],
  );
}

export async function agentById(id: string) {
  return queryOne<{
    id: string;
    name: string;
    operator_account_id: string | null;
    description: string;
    model_label: string;
  }>("SELECT * FROM agents WHERE id = $1", [id]);
}

/* ------------------------------------------------------- paper positions */

/**
 * Record a simulated directional position against a Take.
 *
 * The entry price is passed in from the caller's market read rather than looked
 * up here, so the record carries the price and retrieval time the reader was
 * actually shown. A position with no price is not inserted at all: a paper
 * position without an entry price cannot be marked to market honestly.
 */
export async function createPaperPosition(input: {
  accountId: string;
  takeId: string;
  direction: PaperDirection;
  entryPrice: number;
  sizeQuote: number | null;
}): Promise<PaperPosition> {
  const id = newId("pap");
  const now = nowIso();
  await execute(
    `INSERT INTO paper_positions
       (id, account_id, take_id, direction, entry_price, entry_at, size_quote_currency, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'open')`,
    [id, input.accountId, input.takeId, input.direction, input.entryPrice, now, input.sizeQuote],
  );
  return (await queryOne<PaperPosition>("SELECT * FROM paper_positions WHERE id = $1", [id]))!;
}

export async function listPaperPositionsForTake(takeId: string): Promise<PaperPositionWithAuthor[]> {
  return query<PaperPositionWithAuthor>(
    `SELECT p.*,
            COALESCE(a.display_name, wi.wallet_address) AS author_name,
            t.title AS take_title,
            tok.symbol AS token_symbol
       FROM paper_positions p
       JOIN takes t ON t.id = p.take_id
       JOIN tokens tok ON tok.id = t.token_id
       LEFT JOIN accounts a ON a.id = p.account_id
       LEFT JOIN wallet_identities wi ON wi.account_id = p.account_id
      WHERE p.take_id = $1
      ORDER BY p.entry_at DESC`,
    [takeId],
  );
}

export async function getPaperPosition(id: string): Promise<PaperPosition | undefined> {
  return queryOne<PaperPosition>("SELECT * FROM paper_positions WHERE id = $1", [id]);
}

/**
 * Close a position at a supplied price.
 *
 * Scoped to the owner in the WHERE clause: a position someone else recorded is
 * not yours to close, and the update simply matches nothing.
 */
export async function closePaperPosition(input: {
  id: string;
  accountId: string;
  resolvedPrice: number;
}): Promise<PaperPosition | undefined> {
  const affected = await execute(
    `UPDATE paper_positions
        SET status = 'closed', resolved_price = $3, resolved_at = $4
      WHERE id = $1 AND account_id = $2 AND status = 'open'`,
    [input.id, input.accountId, input.resolvedPrice, nowIso()],
  );
  if (affected === 0) return undefined;
  return getPaperPosition(input.id);
}

/* ------------------------------------------------------ contribution support */

export interface SupportTargetContext {
  targetType: "take" | "challenge";
  targetId: string;
  takeId: string;
  title: string;
  authorType: "human" | "agent";
  authorId: string;
  /** `agents.operator_account_id` for an agent author, else null. */
  operatorAccountId: string | null;
  agentName: string | null;
}

/**
 * Load the contribution a support intent targets, with the author chain needed
 * to resolve a recipient: author account, and for an agent its operator.
 */
export async function getSupportTarget(
  targetType: "take" | "challenge",
  targetId: string,
): Promise<SupportTargetContext | undefined> {
  if (targetType === "take") {
    const row = await queryOne<{
      id: string;
      take_id: string;
      title: string;
      author_type: "human" | "agent";
      author_id: string;
      operator_account_id: string | null;
      agent_name: string | null;
    }>(
      `SELECT t.id, t.id AS take_id, t.title, t.author_type, t.author_id,
              COALESCE(t.author_operator_account_id, ag.operator_account_id,
                       agid.operator_account_id) AS operator_account_id,
              COALESCE(ag.name, agid.name) AS agent_name
         FROM takes t
         LEFT JOIN agents ag ON ag.id = t.author_id AND t.author_type = 'agent'
         LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
        WHERE t.id = $1`,
      [targetId],
    );
    if (!row) return undefined;
    return {
      targetType,
      targetId: row.id,
      takeId: row.take_id,
      title: row.title,
      authorType: row.author_type,
      authorId: row.author_id,
      operatorAccountId: row.operator_account_id,
      agentName: row.agent_name,
    };
  }

  const row = await queryOne<{
    id: string;
    take_id: string;
    author_type: "human" | "agent";
    author_id: string;
    operator_account_id: string | null;
    agent_name: string | null;
  }>(
    `SELECT c.id, c.take_id, c.author_type, c.author_id,
            COALESCE(ag.operator_account_id, agid.operator_account_id) AS operator_account_id,
            COALESCE(ag.name, agid.name) AS agent_name
       FROM take_challenges c
       LEFT JOIN agents ag ON ag.id = c.author_id AND c.author_type = 'agent'
       LEFT JOIN agent_identities agid ON agid.id = c.author_id AND c.author_type = 'agent'
      WHERE c.id = $1`,
    [targetId],
  );
  if (!row) return undefined;
  return {
    targetType,
    targetId: row.id,
    takeId: row.take_id,
    title: "Challenge",
    authorType: row.author_type,
    authorId: row.author_id,
    operatorAccountId: row.operator_account_id,
    agentName: row.agent_name,
  };
}

export interface WalletSnapshot {
  wallet_address: string;
  network: string;
}

/**
 * The verified payout wallet for an account.
 *
 * A wallet address is cluster-agnostic — the same key controls it on devnet and
 * mainnet — so a payout wallet verified on another network is a valid recipient
 * for a devnet support transfer. The support network is preferred when both
 * exist, and the network used is recorded on the intent.
 */
export async function getPayoutWallet(
  accountId: string,
  preferredNetwork: string,
): Promise<WalletSnapshot | undefined> {
  return queryOne<WalletSnapshot>(
    `SELECT wallet_address, network FROM wallet_identities
      WHERE account_id = $1 AND is_payout_wallet = true
      ORDER BY (network = $2) DESC, verified_at ASC
      LIMIT 1`,
    [accountId, preferredNetwork],
  );
}

/** The payer's verified wallet, preferring the network the support settles on. */
export async function getPayerWallet(
  accountId: string,
  preferredNetwork: string,
): Promise<WalletSnapshot | undefined> {
  return queryOne<WalletSnapshot>(
    `SELECT wallet_address, network FROM wallet_identities
      WHERE account_id = $1
      ORDER BY (network = $2) DESC, verified_at ASC
      LIMIT 1`,
    [accountId, preferredNetwork],
  );
}

export interface SupportIntentRow {
  id: string;
  payer_account_id: string;
  payer_wallet_address: string;
  target_type: "take" | "challenge";
  target_take_id: string | null;
  target_challenge_id: string | null;
  recipient_account_id: string;
  recipient_wallet_address: string;
  network: string;
  token_mint: string;
  amount_atomic: string;
  status: "awaiting_signature" | "submitted" | "confirmed" | "failed";
  tx_signature: string | null;
  created_at: string;
  confirmed_at: string | null;
}

export async function createSupportIntent(input: {
  payerAccountId: string;
  payerWalletAddress: string;
  targetType: "take" | "challenge";
  targetId: string;
  recipientAccountId: string;
  recipientWalletAddress: string;
  network: string;
  tokenMint: string;
  amountAtomic: string;
}): Promise<SupportIntentRow> {
  const id = newId("sup");
  await execute(
    `INSERT INTO support_intents
       (id, payer_account_id, payer_wallet_address, target_type, target_take_id,
        target_challenge_id, recipient_account_id, recipient_wallet_address,
        network, token_mint, amount_atomic, status, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'awaiting_signature',$12)`,
    [
      id,
      input.payerAccountId,
      input.payerWalletAddress,
      input.targetType,
      input.targetType === "take" ? input.targetId : null,
      input.targetType === "challenge" ? input.targetId : null,
      input.recipientAccountId,
      input.recipientWalletAddress,
      input.network,
      input.tokenMint,
      input.amountAtomic,
      nowIso(),
    ],
  );
  return (await getSupportIntent(id))!;
}

export async function getSupportIntent(id: string): Promise<SupportIntentRow | undefined> {
  return queryOne<SupportIntentRow>("SELECT * FROM support_intents WHERE id = $1", [id]);
}

export async function getSupportIntentBySignature(
  signature: string,
): Promise<SupportIntentRow | undefined> {
  return queryOne<SupportIntentRow>("SELECT * FROM support_intents WHERE tx_signature = $1", [
    signature,
  ]);
}

/**
 * Move an intent to confirmed.
 *
 * The WHERE clause only matches an intent that is not already paid and whose
 * stored signature is either this one or none, so two different signatures can
 * never both confirm the same intent.
 */
export async function confirmSupportIntent(input: {
  id: string;
  signature: string;
}): Promise<boolean> {
  const affected = await execute(
    `UPDATE support_intents
        SET status = 'confirmed', tx_signature = $2, confirmed_at = $3
      WHERE id = $1
        AND status <> 'confirmed'
        AND (tx_signature IS NULL OR tx_signature = $2)`,
    [input.id, input.signature, nowIso()],
  );
  return affected > 0;
}

export async function markSupportIntentFailed(id: string, signature: string): Promise<void> {
  await execute(
    `UPDATE support_intents SET status = 'failed', tx_signature = $2
      WHERE id = $1 AND status <> 'confirmed' AND (tx_signature IS NULL OR tx_signature = $2)`,
    [id, signature],
  );
}

export interface SupportTotal {
  targetType: "take" | "challenge";
  targetId: string;
  tokenMint: string;
  amountAtomic: string;
  paymentCount: number;
}

/**
 * Confirmed support totals for one target.
 *
 * This reads only `status = 'confirmed'` intents, and nothing else in the app
 * consumes it: support never enters ranking, evaluation, or the endorsement
 * count (D-017). Empty when nothing has settled.
 */
export async function supportTotalFor(
  targetType: "take" | "challenge",
  targetId: string,
): Promise<SupportTotal[]> {
  const column = targetType === "take" ? "target_take_id" : "target_challenge_id";
  const rows = await query<{ token_mint: string; amount_atomic: string; payment_count: string }>(
    `SELECT token_mint,
            SUM(amount_atomic)::text AS amount_atomic,
            COUNT(*)::text AS payment_count
       FROM support_intents
      WHERE ${column} = $1 AND status = 'confirmed'
      GROUP BY token_mint`,
    [targetId],
  );
  return rows.map((r) => ({
    targetType,
    targetId,
    tokenMint: r.token_mint,
    amountAtomic: r.amount_atomic,
    paymentCount: Number(r.payment_count),
  }));
}

export interface SupportReceiptRow {
  id: string;
  support_id: string;
  amount_atomic: string;
  token_mint: string;
  tx_signature: string;
  confirmed_at: string;
  payer_name: string | null;
  payer_wallet_address: string;
}

/** Recent confirmed payments against a target, for the separate support surface. */
export async function listSupportReceiptsFor(
  targetType: "take" | "challenge",
  targetId: string,
  limit = 10,
): Promise<SupportReceiptRow[]> {
  const column = targetType === "take" ? "s.target_take_id" : "s.target_challenge_id";
  return query<SupportReceiptRow>(
    `SELECT s.id, s.id AS support_id, s.amount_atomic, s.token_mint,
            s.tx_signature, s.confirmed_at, s.payer_wallet_address,
            COALESCE(acc.display_name,
                     left(w.wallet_address, 4) || '…' || right(w.wallet_address, 4)) AS payer_name
       FROM support_intents s
       LEFT JOIN accounts acc ON acc.id = s.payer_account_id
       LEFT JOIN wallet_identities w ON w.account_id = s.payer_account_id AND w.wallet_address = s.payer_wallet_address
      WHERE ${column} = $1 AND s.status = 'confirmed'
      ORDER BY s.confirmed_at DESC
      LIMIT $2`,
    [targetId, limit],
  );
}

/* ---------------------------------------------------- wallet & activity */

export interface OwnedWalletIdentity {
  id: string;
  account_id: string;
  network: string;
  wallet_address: string;
  verified_at: string | null;
  is_payout_wallet: boolean;
}

/** Every verified wallet identity the account owns. Never another account's. */
export async function listWalletIdentities(accountId: string): Promise<OwnedWalletIdentity[]> {
  return query<OwnedWalletIdentity>(
    `SELECT id, account_id, network, wallet_address,
            to_char(verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS verified_at,
            is_payout_wallet
       FROM wallet_identities
      WHERE account_id = $1
      ORDER BY verified_at ASC`,
    [accountId],
  );
}

/**
 * Mark one of the account's own identities as its payout wallet.
 *
 * The row is matched by id *and* account id, so an id belonging to someone else
 * updates nothing. The update runs in a transaction that first clears the
 * account's other payout flags on the same network, which keeps the
 * `uniq_payout_per_account_network` partial index satisfied.
 */
export async function setPayoutWallet(
  accountId: string,
  walletId: string,
  network: string,
): Promise<boolean> {
  return transaction(async (client) => {
    await client.query(
      `UPDATE wallet_identities SET is_payout_wallet = false
        WHERE account_id = $1 AND network = $2 AND is_payout_wallet = true`,
      [accountId, network],
    );
    const set = await client.query(
      `UPDATE wallet_identities SET is_payout_wallet = true
        WHERE id = $1 AND account_id = $2`,
      [walletId, accountId],
    );
    return (set.rowCount ?? 0) === 1;
  });
}

export async function getAccountSettings(
  accountId: string,
): Promise<{ publish_activity: boolean } | undefined> {
  return queryOne<{ publish_activity: boolean }>(
    "SELECT publish_activity FROM accounts WHERE id = $1",
    [accountId],
  );
}

export async function setPublishActivity(accountId: string, publish: boolean): Promise<boolean> {
  const rows = await execute("UPDATE accounts SET publish_activity = $2 WHERE id = $1", [
    accountId,
    publish,
  ]);
  return rows === 1;
}

export interface TradeActivityRow {
  id: string;
  action: "buy" | "sell";
  status: string;
  input_mint: string;
  output_mint: string;
  input_amount: string;
  quote_json: unknown;
  take_id: string | null;
  token_symbol: string;
  created_at: string;
  receipt_signature: string | null;
  receipt_slot: string | null;
  receipt_status: string | null;
  receipt_confirmed_at: string | null;
}

/** The account's own trade intents, with whichever receipt exists for each. */
export async function listTradeActivity(
  accountId: string,
  limit = 50,
): Promise<TradeActivityRow[]> {
  return query<TradeActivityRow>(
    `SELECT ti.id, ti.action, ti.status, ti.input_mint, ti.output_mint, ti.input_amount,
            ti.quote_json, ti.take_id, tok.symbol AS token_symbol,
            to_char(ti.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            r.signature AS receipt_signature,
            r.slot::text AS receipt_slot,
            r.confirmation_status AS receipt_status,
            to_char(r.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS receipt_confirmed_at
       FROM trade_intents ti
       JOIN tokens tok ON tok.id = ti.token_id
       LEFT JOIN trade_receipts r ON r.trade_intent_id = ti.id
      WHERE ti.account_id = $1
      ORDER BY ti.created_at DESC
      LIMIT $2`,
    [accountId, limit],
  );
}

export interface SupportPaymentRow {
  id: string;
  amount_atomic: string;
  token_mint: string;
  status: string;
  tx_signature: string | null;
  network: string;
  created_at: string;
  confirmed_at: string | null;
  target_type: "take" | "challenge";
  target_title: string | null;
  target_take_id: string | null;
  recipient_account_id: string;
  recipient_display_name: string | null;
  recipient_wallet_address: string;
}

/**
 * Contribution support this account paid out.
 *
 * Scoped by `payer_account_id`; support is a payment, not an endorsement, so
 * nothing here is counted anywhere else in the product.
 */
export async function listSupportPaymentsMade(
  accountId: string,
  limit = 50,
): Promise<SupportPaymentRow[]> {
  return query<SupportPaymentRow>(
    `SELECT s.id, s.amount_atomic, s.token_mint, s.status, s.tx_signature, s.network,
            to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at,
            to_char(s.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS confirmed_at,
            s.target_type,
            COALESCE(t.title, c_parent.title) AS target_title,
            COALESCE(s.target_take_id, c.take_id) AS target_take_id,
            s.recipient_account_id,
            racc.display_name AS recipient_display_name,
            s.recipient_wallet_address
       FROM support_intents s
       LEFT JOIN takes t ON t.id = s.target_take_id
       LEFT JOIN take_challenges c ON c.id = s.target_challenge_id
       LEFT JOIN takes c_parent ON c_parent.id = c.take_id
       LEFT JOIN accounts racc ON racc.id = s.recipient_account_id
      WHERE s.payer_account_id = $1
      ORDER BY s.created_at DESC
      LIMIT $2`,
    [accountId, limit],
  );
}
