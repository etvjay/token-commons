import { execute, newId, nowIso, query, queryOne, transaction } from "./db";
import type {
  Challenge,
  Evaluation,
  Evidence,
  ForecastSpec,
  Stance,
  PaperDirection,
  PaperPosition,
  PaperPositionWithAuthor,
  Take,
  TakeWithMeta,
  Token,
  TokenEvent,
  TokenEventType,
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
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [id, t.network, t.address, t.symbol, t.name, t.coingecko_id, t.decimals, t.metadata_source, t.is_demo ?? false],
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
        occurred_at, published_at, retrieved_at, payload_json, is_demo)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13)`,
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
}): Promise<string> {
  const id = newId("snap");
  await execute(
    `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)`,
    [id, args.tokenId, args.provider, JSON.stringify(args.payload), args.observedAt, nowIso(), args.endpoint],
  );
  return id;
}

export async function getSnapshot(id: string | null): Promise<StoredSnapshot | undefined> {
  if (!id) return undefined;
  return queryOne<StoredSnapshot>("SELECT * FROM market_snapshots WHERE id = $1", [id]);
}

export async function latestSnapshotForToken(tokenId: string): Promise<StoredSnapshot | undefined> {
  return queryOne<StoredSnapshot>(
    "SELECT * FROM market_snapshots WHERE token_id = $1 ORDER BY retrieved_at DESC LIMIT 1",
    [tokenId],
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
         agt.name AS agent_name,
         COALESCE(opacc.display_name, opwi.wallet_address) AS agent_operator_name,
         (SELECT COUNT(*) FROM take_endorsements e WHERE e.take_id = t.id)::int AS endorsement_count,
         (SELECT COUNT(*) FROM take_challenges c WHERE c.take_id = t.id)::int AS challenge_count,
         (SELECT COUNT(*) FROM takes f WHERE f.parent_take_id = t.id)::int AS fork_count,
         (SELECT (s.payload_json->>'current_price')::double precision FROM market_snapshots s
            WHERE s.id = t.baseline_snapshot_id) AS baseline_price,
         (SELECT s.retrieved_at FROM market_snapshots s
            WHERE s.id = t.baseline_snapshot_id) AS baseline_retrieved_at,
         GREATEST(
           t.created_at,
           COALESCE((SELECT MAX(e.created_at) FROM take_endorsements e WHERE e.take_id = t.id), t.created_at),
           COALESCE((SELECT MAX(c.created_at) FROM take_challenges c WHERE c.take_id = t.id), t.created_at),
           COALESCE((SELECT MAX(f.created_at) FROM takes f WHERE f.parent_take_id = t.id), t.created_at)
         ) AS last_activity_at
  FROM takes t
  JOIN tokens tok ON tok.id = t.token_id
  LEFT JOIN accounts acc ON acc.id = t.author_id AND t.author_type = 'human'
  LEFT JOIN wallet_identities wi ON wi.account_id = t.author_id AND t.author_type = 'human'
  LEFT JOIN agents agt ON agt.id = t.author_id AND t.author_type = 'agent'
  LEFT JOIN accounts opacc ON opacc.id = agt.operator_account_id
  LEFT JOIN wallet_identities opwi ON opwi.account_id = agt.operator_account_id
`;

export async function listTakesForToken(tokenId: string): Promise<TakeWithMeta[]> {
  return query<TakeWithMeta>(
    `${TAKE_META_SELECT} WHERE t.token_id = $1 ORDER BY t.created_at DESC`,
    [tokenId],
  );
}

export async function listRootTakesForToken(tokenId: string): Promise<TakeWithMeta[]> {
  return query<TakeWithMeta>(
    `${TAKE_META_SELECT} WHERE t.token_id = $1 AND t.parent_take_id IS NULL ORDER BY t.created_at DESC`,
    [tokenId],
  );
}

export async function recentTakes(limit = 20): Promise<TakeWithMeta[]> {
  return query<TakeWithMeta>(`${TAKE_META_SELECT} ORDER BY t.created_at DESC LIMIT $1`, [limit]);
}

export async function getTake(id: string): Promise<TakeWithMeta | undefined> {
  return queryOne<TakeWithMeta>(`${TAKE_META_SELECT} WHERE t.id = $1`, [id]);
}

export async function listForks(takeId: string): Promise<TakeWithMeta[]> {
  return query<TakeWithMeta>(
    `${TAKE_META_SELECT} WHERE t.parent_take_id = $1 ORDER BY t.created_at DESC`,
    [takeId],
  );
}

export interface CreateTakeInput {
  tokenId: string;
  authorType: "human" | "agent";
  authorId: string;
  title: string;
  body: string;
  stance: Stance;
  horizonAt: string;
  invalidationConditions: string[];
  forecast: ForecastSpec | null;
  baselineSnapshotId: string | null;
  parentTakeId?: string | null;
  evidence: Omit<Evidence, "id" | "take_id">[];
  isDemo?: boolean;
}

/**
 * Create a Take and its evidence atomically.
 *
 * A Take with half its evidence would misrepresent the argument, so both rows
 * land in one transaction or neither does.
 */
export async function createTake(input: CreateTakeInput): Promise<string> {
  const id = newId("take");
  const now = nowIso();

  await transaction(async (client) => {
    await client.query(
      `INSERT INTO takes (
         id, token_id, author_type, author_id, title, body, stance,
         horizon_type, horizon_value, horizon_at, invalidation_conditions_json,
         forecast_spec_json, baseline_snapshot_id, status, parent_take_id,
         version_of_take_id, is_demo, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,'timestamp',$8,$9,$10::jsonb,$11::jsonb,$12,'open',$13,NULL,$14,$15)`,
      [
        id,
        input.tokenId,
        input.authorType,
        input.authorId,
        input.title,
        input.body,
        input.stance,
        input.horizonAt,
        input.horizonAt,
        JSON.stringify(input.invalidationConditions),
        input.forecast ? JSON.stringify(input.forecast) : null,
        input.baselineSnapshotId,
        input.parentTakeId ?? null,
        input.isDemo ?? false,
        now,
      ],
    );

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
  });

  return id;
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

/* --------------------------------------------------------------- challenges */

export async function createChallenge(args: {
  takeId: string;
  authorType: "human" | "agent";
  authorId: string;
  body: string;
  evidenceRefs: string[];
}): Promise<string> {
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

export async function listChallenges(
  takeId: string,
): Promise<(Challenge & { author_name: string | null })[]> {
  return query<Challenge & { author_name: string | null }>(
    `SELECT c.*,
            COALESCE(acc.display_name,
                     left(wi.wallet_address, 4) || '…' || right(wi.wallet_address, 4)) AS author_name
     FROM take_challenges c
     LEFT JOIN accounts acc ON acc.id = c.author_id AND c.author_type = 'human'
     LEFT JOIN wallet_identities wi ON wi.account_id = c.author_id AND c.author_type = 'human'
     WHERE c.take_id = $1 ORDER BY c.created_at ASC`,
    [takeId],
  );
}

/* -------------------------------------------------------------- evaluations */

export async function getEvaluation(takeId: string): Promise<Evaluation | undefined> {
  return queryOne<Evaluation>(
    "SELECT * FROM take_evaluations WHERE take_id = $1 ORDER BY evaluated_at DESC LIMIT 1",
    [takeId],
  );
}

export async function upsertEvaluation(e: Omit<Evaluation, "id" | "evaluated_at">): Promise<void> {
  await execute(
    `INSERT INTO take_evaluations
       (id, take_id, evaluation_policy_version, baseline_snapshot_id, evaluation_snapshot_id,
        metric, operator, target, baseline_value, observed_value, result, methodology_json, evaluated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13)
     ON CONFLICT (take_id, evaluation_policy_version) DO UPDATE SET
       evaluation_snapshot_id = EXCLUDED.evaluation_snapshot_id,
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
