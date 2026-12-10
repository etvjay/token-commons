import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

const DB_PATH = process.env.DATABASE_PATH
  ? path.resolve(process.cwd(), process.env.DATABASE_PATH)
  : path.join(process.cwd(), "data", "token-commons.db");

let _db: Database.Database | null = null;

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  display_name TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_identities (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  network TEXT NOT NULL,
  wallet_address TEXT NOT NULL,
  verified_at TEXT NOT NULL,
  is_payout_wallet INTEGER NOT NULL DEFAULT 0,
  UNIQUE (network, wallet_address)
);
CREATE INDEX IF NOT EXISTS idx_wallet_account ON wallet_identities(account_id);

-- At most one payout wallet per account per network.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_payout_per_account_network
  ON wallet_identities(account_id, network)
  WHERE is_payout_wallet = 1;

CREATE TABLE IF NOT EXISTS tokens (
  id TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  address TEXT NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  coingecko_id TEXT,
  decimals INTEGER,
  metadata_source TEXT NOT NULL,
  UNIQUE (network, address)
);

CREATE TABLE IF NOT EXISTS market_snapshots (
  id TEXT PRIMARY KEY,
  token_id TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  observed_at TEXT,
  retrieved_at TEXT NOT NULL,
  source_endpoint TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_snapshot_token ON market_snapshots(token_id, retrieved_at DESC);

CREATE TABLE IF NOT EXISTS token_events (
  id TEXT PRIMARY KEY,
  token_id TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT,
  source_provider TEXT NOT NULL,
  source_ref TEXT,
  source_url TEXT,
  occurred_at TEXT,
  published_at TEXT,
  retrieved_at TEXT NOT NULL,
  payload_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_token ON token_events(token_id, retrieved_at DESC);

CREATE TABLE IF NOT EXISTS takes (
  id TEXT PRIMARY KEY,
  token_id TEXT NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  author_type TEXT NOT NULL CHECK (author_type IN ('human','agent')),
  author_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  stance TEXT NOT NULL CHECK (stance IN ('bullish','bearish','neutral')),
  horizon_type TEXT NOT NULL CHECK (horizon_type IN ('duration','timestamp')),
  horizon_value TEXT NOT NULL,
  horizon_at TEXT NOT NULL,
  invalidation_conditions_json TEXT NOT NULL,
  forecast_spec_json TEXT,
  baseline_snapshot_id TEXT REFERENCES market_snapshots(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','withdrawn','superseded')),
  parent_take_id TEXT REFERENCES takes(id),
  version_of_take_id TEXT REFERENCES takes(id),
  created_at TEXT NOT NULL
);
-- No uniqueness on token_id or (token_id, author_id): many competing root Takes are allowed.
CREATE INDEX IF NOT EXISTS idx_takes_token ON takes(token_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_takes_parent ON takes(parent_take_id);

CREATE TABLE IF NOT EXISTS take_evidence (
  id TEXT PRIMARY KEY,
  take_id TEXT NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  claim TEXT NOT NULL,
  provider TEXT NOT NULL,
  source_ref TEXT,
  source_url TEXT,
  observed_at TEXT,
  retrieved_at TEXT NOT NULL,
  payload_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_evidence_take ON take_evidence(take_id);

CREATE TABLE IF NOT EXISTS take_event_links (
  take_id TEXT NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES token_events(id) ON DELETE CASCADE,
  relationship TEXT NOT NULL DEFAULT 'context',
  created_at TEXT NOT NULL,
  PRIMARY KEY (take_id, event_id)
);

CREATE TABLE IF NOT EXISTS take_endorsements (
  take_id TEXT NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (take_id, account_id)
);

CREATE TABLE IF NOT EXISTS take_challenges (
  id TEXT PRIMARY KEY,
  take_id TEXT NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  author_type TEXT NOT NULL CHECK (author_type IN ('human','agent')),
  author_id TEXT NOT NULL,
  body TEXT NOT NULL,
  evidence_refs_json TEXT,
  response_body TEXT,
  responded_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_challenge_take ON take_challenges(take_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  operator_account_id TEXT REFERENCES accounts(id),
  description TEXT NOT NULL,
  model_label TEXT NOT NULL,
  mandate_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS take_evaluations (
  id TEXT PRIMARY KEY,
  take_id TEXT NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  evaluation_policy_version TEXT NOT NULL,
  baseline_snapshot_id TEXT,
  evaluation_snapshot_id TEXT,
  metric TEXT,
  operator TEXT,
  target TEXT,
  baseline_value REAL,
  observed_value REAL,
  result TEXT NOT NULL CHECK (result IN ('met','not_met','inconclusive','not_evaluable')),
  methodology_json TEXT NOT NULL,
  evaluated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_eval_take_policy ON take_evaluations(take_id, evaluation_policy_version);

CREATE TABLE IF NOT EXISTS trade_intents (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  take_id TEXT REFERENCES takes(id) ON DELETE SET NULL,
  token_id TEXT NOT NULL REFERENCES tokens(id),
  action TEXT NOT NULL CHECK (action IN ('buy','sell')),
  input_mint TEXT NOT NULL,
  output_mint TEXT NOT NULL,
  input_amount TEXT NOT NULL,
  quote_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'quoted'
    CHECK (status IN ('quoted','awaiting_signature','submitted','confirmed','failed')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trade_receipts (
  id TEXT PRIMARY KEY,
  trade_intent_id TEXT NOT NULL REFERENCES trade_intents(id) ON DELETE CASCADE,
  signature TEXT NOT NULL UNIQUE,
  slot INTEGER,
  confirmation_status TEXT NOT NULL,
  confirmed_at TEXT
);

CREATE TABLE IF NOT EXISTS nonces (
  nonce TEXT PRIMARY KEY,
  wallet_address TEXT NOT NULL,
  message TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT
);
`;

export function db(): Database.Database {
  if (_db) return _db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  const instance = new Database(DB_PATH);
  instance.exec(SCHEMA);
  _db = instance;
  return instance;
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function isDbSeeded(): boolean {
  const row = db().prepare("SELECT COUNT(*) AS n FROM tokens").get() as { n: number };
  return row.n > 0;
}
