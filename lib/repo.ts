import { db, newId, nowIso } from "./db";
import type {
  Challenge,
  Evaluation,
  Evidence,
  ForecastSpec,
  Stance,
  Take,
  TakeWithMeta,
  Token,
} from "./types";

/* ------------------------------------------------------------------ tokens */

export function getToken(network: string, address: string): Token | undefined {
  return db()
    .prepare("SELECT * FROM tokens WHERE network = ? AND address = ?")
    .get(network, address) as Token | undefined;
}

export function listTokens(): Token[] {
  return db().prepare("SELECT * FROM tokens ORDER BY symbol ASC").all() as Token[];
}

export function upsertToken(t: Omit<Token, "id"> & { id?: string }): Token {
  const existing = getToken(t.network, t.address);
  if (existing) return existing;
  const id = t.id ?? newId("tok");
  db()
    .prepare(
      `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, t.network, t.address, t.symbol, t.name, t.coingecko_id, t.decimals, t.metadata_source);
  return getToken(t.network, t.address)!;
}

/* --------------------------------------------------------------- snapshots */

export interface StoredSnapshot {
  id: string;
  token_id: string;
  provider: string;
  payload_json: string;
  observed_at: string | null;
  retrieved_at: string;
  source_endpoint: string;
}

export function insertSnapshot(args: {
  tokenId: string;
  provider: string;
  payload: unknown;
  observedAt: string | null;
  endpoint: string;
}): string {
  const id = newId("snap");
  db()
    .prepare(
      `INSERT INTO market_snapshots (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      args.tokenId,
      args.provider,
      JSON.stringify(args.payload),
      args.observedAt,
      nowIso(),
      args.endpoint,
    );
  return id;
}

export function getSnapshot(id: string | null): StoredSnapshot | undefined {
  if (!id) return undefined;
  return db().prepare("SELECT * FROM market_snapshots WHERE id = ?").get(id) as
    | StoredSnapshot
    | undefined;
}

export function latestSnapshotForToken(tokenId: string): StoredSnapshot | undefined {
  return db()
    .prepare(
      "SELECT * FROM market_snapshots WHERE token_id = ? ORDER BY retrieved_at DESC LIMIT 1",
    )
    .get(tokenId) as StoredSnapshot | undefined;
}

/* ------------------------------------------------------------------- takes */

const TAKE_META_SELECT = `
  SELECT t.*,
         COALESCE(acc.display_name, substr(wi.wallet_address, 1, 4) || '…' || substr(wi.wallet_address, -4)) AS author_name,
         wi.wallet_address AS author_wallet,
         tok.symbol AS token_symbol,
         tok.name AS token_name,
         tok.address AS token_address,
         tok.coingecko_id AS coingecko_id,
         (SELECT COUNT(*) FROM take_endorsements e WHERE e.take_id = t.id) AS endorsement_count,
         (SELECT COUNT(*) FROM take_challenges c WHERE c.take_id = t.id) AS challenge_count,
         (SELECT COUNT(*) FROM takes f WHERE f.parent_take_id = t.id) AS fork_count,
         (SELECT json_extract(s.payload_json, '$.current_price') FROM market_snapshots s
            WHERE s.id = t.baseline_snapshot_id) AS baseline_price,
         (SELECT s.retrieved_at FROM market_snapshots s WHERE s.id = t.baseline_snapshot_id) AS baseline_retrieved_at
  FROM takes t
  JOIN tokens tok ON tok.id = t.token_id
  LEFT JOIN accounts acc ON acc.id = t.author_id AND t.author_type = 'human'
  LEFT JOIN wallet_identities wi ON wi.account_id = t.author_id AND t.author_type = 'human'
`;

export function listTakesForToken(tokenId: string): TakeWithMeta[] {
  return db()
    .prepare(`${TAKE_META_SELECT} WHERE t.token_id = ? ORDER BY t.created_at DESC`)
    .all(tokenId) as TakeWithMeta[];
}

export function listRootTakesForToken(tokenId: string): TakeWithMeta[] {
  return db()
    .prepare(
      `${TAKE_META_SELECT} WHERE t.token_id = ? AND t.parent_take_id IS NULL ORDER BY t.created_at DESC`,
    )
    .all(tokenId) as TakeWithMeta[];
}

export function recentTakes(limit = 20): TakeWithMeta[] {
  return db()
    .prepare(`${TAKE_META_SELECT} ORDER BY t.created_at DESC LIMIT ?`)
    .all(limit) as TakeWithMeta[];
}

export function getTake(id: string): TakeWithMeta | undefined {
  return db().prepare(`${TAKE_META_SELECT} WHERE t.id = ?`).get(id) as TakeWithMeta | undefined;
}

export function listForks(takeId: string): TakeWithMeta[] {
  return db()
    .prepare(`${TAKE_META_SELECT} WHERE t.parent_take_id = ? ORDER BY t.created_at DESC`)
    .all(takeId) as TakeWithMeta[];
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
}

export function createTake(input: CreateTakeInput): string {
  const id = newId("take");
  const now = nowIso();
  const tx = db().transaction(() => {
    db()
      .prepare(
        `INSERT INTO takes (
           id, token_id, author_type, author_id, title, body, stance,
           horizon_type, horizon_value, horizon_at, invalidation_conditions_json,
           forecast_spec_json, baseline_snapshot_id, status, parent_take_id,
           version_of_take_id, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, 'timestamp', ?, ?, ?, ?, ?, 'open', ?, NULL, ?)`,
      )
      .run(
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
        now,
      );

    const insEvidence = db().prepare(
      `INSERT INTO take_evidence (id, take_id, kind, claim, provider, source_ref, source_url, observed_at, retrieved_at, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const e of input.evidence) {
      insEvidence.run(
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
      );
    }
  });
  tx();
  return id;
}

export function listEvidence(takeId: string): Evidence[] {
  return db()
    .prepare("SELECT * FROM take_evidence WHERE take_id = ? ORDER BY retrieved_at ASC")
    .all(takeId) as Evidence[];
}

/* -------------------------------------------------------------- endorsements */

export function hasEndorsed(takeId: string, accountId: string): boolean {
  const row = db()
    .prepare("SELECT 1 AS x FROM take_endorsements WHERE take_id = ? AND account_id = ?")
    .get(takeId, accountId);
  return !!row;
}

/** Idempotent per account: a second endorsement is a no-op, not an error. */
export function endorse(takeId: string, accountId: string): boolean {
  const res = db()
    .prepare(
      "INSERT OR IGNORE INTO take_endorsements (take_id, account_id, created_at) VALUES (?, ?, ?)",
    )
    .run(takeId, accountId, nowIso());
  return res.changes > 0;
}

/* --------------------------------------------------------------- challenges */

export function createChallenge(args: {
  takeId: string;
  authorType: "human" | "agent";
  authorId: string;
  body: string;
  evidenceRefs: string[];
}): string {
  const id = newId("chal");
  db()
    .prepare(
      `INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      args.takeId,
      args.authorType,
      args.authorId,
      args.body,
      JSON.stringify(args.evidenceRefs),
      nowIso(),
    );
  return id;
}

export function listChallenges(takeId: string): (Challenge & { author_name: string | null })[] {
  return db()
    .prepare(
      `SELECT c.*,
              COALESCE(acc.display_name, substr(wi.wallet_address, 1, 4) || '…' || substr(wi.wallet_address, -4)) AS author_name
       FROM take_challenges c
       LEFT JOIN accounts acc ON acc.id = c.author_id AND c.author_type = 'human'
       LEFT JOIN wallet_identities wi ON wi.account_id = c.author_id AND c.author_type = 'human'
       WHERE c.take_id = ? ORDER BY c.created_at ASC`,
    )
    .all(takeId) as (Challenge & { author_name: string | null })[];
}

/* -------------------------------------------------------------- evaluations */

export function getEvaluation(takeId: string): Evaluation | undefined {
  return db()
    .prepare("SELECT * FROM take_evaluations WHERE take_id = ? ORDER BY evaluated_at DESC LIMIT 1")
    .get(takeId) as Evaluation | undefined;
}

export function upsertEvaluation(e: Omit<Evaluation, "id" | "evaluated_at">): void {
  db()
    .prepare(
      `INSERT INTO take_evaluations
         (id, take_id, evaluation_policy_version, baseline_snapshot_id, evaluation_snapshot_id,
          metric, operator, target, baseline_value, observed_value, result, methodology_json, evaluated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (take_id, evaluation_policy_version) DO UPDATE SET
         evaluation_snapshot_id = excluded.evaluation_snapshot_id,
         observed_value = excluded.observed_value,
         result = excluded.result,
         methodology_json = excluded.methodology_json,
         evaluated_at = excluded.evaluated_at`,
    )
    .run(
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
    );
}

/* ----------------------------------------------------------------- accounts */

export function findAccountByWallet(network: string, address: string) {
  return db()
    .prepare(
      `SELECT a.*, w.wallet_address FROM accounts a
       JOIN wallet_identities w ON w.account_id = a.id
       WHERE w.network = ? AND w.wallet_address = ?`,
    )
    .get(network, address) as
    | { id: string; display_name: string | null; wallet_address: string }
    | undefined;
}

export function createAccountWithWallet(
  network: string,
  address: string,
  displayName: string | null,
): string {
  const accountId = newId("acc");
  const now = nowIso();
  const tx = db().transaction(() => {
    db()
      .prepare("INSERT INTO accounts (id, display_name, created_at) VALUES (?, ?, ?)")
      .run(accountId, displayName, now);
    db()
      .prepare(
        `INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at, is_payout_wallet)
         VALUES (?, ?, ?, ?, ?, 1)`,
      )
      .run(newId("wid"), accountId, network, address, now);
  });
  tx();
  return accountId;
}

export function getAccount(id: string) {
  return db()
    .prepare(
      `SELECT a.*, w.wallet_address FROM accounts a
       LEFT JOIN wallet_identities w ON w.account_id = a.id
       WHERE a.id = ? LIMIT 1`,
    )
    .get(id) as { id: string; display_name: string | null; wallet_address: string | null } | undefined;
}

/** Author display name for a Take: human account name, or the agent's name. */
export function agentById(id: string) {
  return db().prepare("SELECT * FROM agents WHERE id = ?").get(id) as
    | { id: string; name: string; operator_account_id: string | null; description: string; model_label: string }
    | undefined;
}
