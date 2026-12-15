-- Token Commons — PostgreSQL schema
-- ARCHITECTURE.md §3. Managed PostgreSQL is specified at ARCHITECTURE.md:45.
--
-- Conventions:
--   * text ids with a type prefix (acc_, tok_, take_, ...) generated in app code,
--     so the same id works across environments and is readable in logs.
--   * timestamptz everywhere; the app writes ISO-8601 UTC.
--   * jsonb for structured payloads so they can be queried, not just stored.
--   * booleans are real booleans, not 0/1 integers.
--   * token amounts are numeric/text, never floating point.

CREATE TABLE IF NOT EXISTS accounts (
  id                text PRIMARY KEY,
  display_name      text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  -- PRODUCT §6: connecting a wallet never publishes portfolio or trade history.
  -- This records an explicit opt-in only; it defaults to false and nothing is
  -- published anywhere until the user turns it on.
  publish_activity  boolean NOT NULL DEFAULT false,
  -- A suspended account is still a row with its history: suspension stops it
  -- creating or operating agents, it never deletes what it already published.
  status            text NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active','suspended'))
);

-- Additive migration for databases created before the disclosure setting.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS publish_activity boolean NOT NULL DEFAULT false;
-- Additive migration for databases created before account suspension (#49).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_status_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_status_check
  CHECK (status IN ('active','suspended'));

-- Who may read the moderation queue and hide a reported item.
--
-- A role, not a flag the interface can flip: it is granted by
-- `scripts/grant-moderator.ts` (or the TC_MODERATOR_ACCOUNTS environment
-- variable it reads), and no route in the app writes it. A member holds no
-- moderation power at all.
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'member';
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_role_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_role_check
  CHECK (role IN ('member','moderator'));

CREATE TABLE IF NOT EXISTS wallet_identities (
  id                      text PRIMARY KEY,
  account_id              text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  network                 text NOT NULL,
  wallet_address          text NOT NULL,
  verified_at             timestamptz NOT NULL DEFAULT now(),
  is_payout_wallet        boolean NOT NULL DEFAULT false,
  UNIQUE (network, wallet_address)
);
CREATE INDEX IF NOT EXISTS idx_wallet_account ON wallet_identities(account_id);

-- At most one payout wallet per account per network.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_payout_per_account_network
  ON wallet_identities(account_id, network)
  WHERE is_payout_wallet = true;

CREATE TABLE IF NOT EXISTS tokens (
  id               text PRIMARY KEY,
  network          text NOT NULL,
  address          text NOT NULL,
  symbol           text NOT NULL,
  name             text NOT NULL,
  coingecko_id     text,
  decimals         integer,
  metadata_source  text NOT NULL,
  is_demo          boolean NOT NULL DEFAULT false,
  -- What the token *is*, because it decides what its numbers mean. A tokenized
  -- equity trades on-chain 24/7 while the shares it wraps only trade in US
  -- session hours, so a 24h change on one is measured on a different clock than
  -- on a crypto token. Surfaces read this to say which clock they are showing.
  asset_class      text NOT NULL DEFAULT 'crypto'
                     CHECK (asset_class IN ('crypto','tokenized_equity')),
  -- For a tokenized equity, the equity it wraps (`NVDA` for NVDAx and NVDAon).
  -- Two issuers can wrap the same equity at different prices; this is what lets
  -- the app find the sibling wrapper and show the basis between them.
  underlying_symbol text,
  UNIQUE (network, address)
);
-- Additive migration for databases created before the tokenized-stock universe.
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS asset_class text NOT NULL DEFAULT 'crypto';
ALTER TABLE tokens ADD COLUMN IF NOT EXISTS underlying_symbol text;
ALTER TABLE tokens DROP CONSTRAINT IF EXISTS tokens_asset_class_check;
ALTER TABLE tokens ADD CONSTRAINT tokens_asset_class_check
  CHECK (asset_class IN ('crypto','tokenized_equity'));

CREATE TABLE IF NOT EXISTS market_snapshots (
  id             text PRIMARY KEY,
  token_id       text NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  provider       text NOT NULL,
  payload_json   jsonb NOT NULL,
  observed_at    timestamptz,
  retrieved_at   timestamptz NOT NULL DEFAULT now(),
  source_endpoint text NOT NULL,
  -- How this row came to exist (#63): `page_view` when someone opened a page and
  -- the read was cached, `scheduled` when `npm run snapshot:all` captured the
  -- hourly series. A metric resolved from a scheduled snapshot is a different
  -- provenance from one resolved because a reader happened to be looking, and
  -- `take_evaluations.methodology_json` records which.
  capture_kind   text NOT NULL DEFAULT 'page_view'
                   CHECK (capture_kind IN ('page_view','scheduled'))
);
CREATE INDEX IF NOT EXISTS idx_snapshot_token ON market_snapshots(token_id, retrieved_at DESC);
-- Additive migration for databases created before scheduled snapshots (#63).
ALTER TABLE market_snapshots ADD COLUMN IF NOT EXISTS capture_kind text NOT NULL DEFAULT 'page_view';
ALTER TABLE market_snapshots DROP CONSTRAINT IF EXISTS market_snapshots_capture_kind_check;
ALTER TABLE market_snapshots ADD CONSTRAINT market_snapshots_capture_kind_check
  CHECK (capture_kind IN ('page_view','scheduled'));

-- Cached token profile metadata (PRODUCT §8 layer 1, §11; #15).
-- Populated by `npm run refresh:token-profiles` (and seed), never fetched per page view.
CREATE TABLE IF NOT EXISTS token_profiles (
  id               text PRIMARY KEY,
  token_id         text NOT NULL UNIQUE REFERENCES tokens(id) ON DELETE CASCADE,
  provider         text NOT NULL,
  source_endpoint  text NOT NULL,
  payload_json     jsonb NOT NULL,
  observed_at      timestamptz,
  retrieved_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_token_profiles_token ON token_profiles(token_id);

-- Cached Solana onchain pool liquidity snapshots (PRODUCT §9 #3, §11; ARCH §6; #25).
-- Stored strictly separately from `market_snapshots` (/coins/markets) so
-- liquidity and market-snapshot provenance are never merged or fabricated.
CREATE TABLE IF NOT EXISTS pool_snapshots (
  id               text PRIMARY KEY,
  token_id         text NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  provider         text NOT NULL,
  source_endpoint  text NOT NULL,
  pool_address     text NOT NULL,
  pool_name        text NOT NULL,
  dex              text NOT NULL,
  reserve_in_usd   double precision,
  volume_24h_usd   double precision,
  payload_json     jsonb NOT NULL,
  observed_at      timestamptz,
  retrieved_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pool_snapshots_token
  ON pool_snapshots(token_id, retrieved_at DESC);

CREATE TABLE IF NOT EXISTS token_events (
  id               text PRIMARY KEY,
  token_id         text NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  event_type       text NOT NULL,
  title            text NOT NULL,
  summary          text,
  source_provider  text NOT NULL,
  source_ref       text,
  source_url       text,
  occurred_at      timestamptz,
  published_at     timestamptz,
  retrieved_at     timestamptz NOT NULL DEFAULT now(),
  payload_json     jsonb,
  matched_by       text,
  is_demo          boolean NOT NULL DEFAULT false
);
ALTER TABLE token_events ADD COLUMN IF NOT EXISTS matched_by text;
CREATE INDEX IF NOT EXISTS idx_events_token ON token_events(token_id, retrieved_at DESC);

-- Health log for integrated RSS news feeds (#26).
-- A feed outage surfaces as a source-health line on the timeline rather than
-- silently presenting an empty feed.
CREATE TABLE IF NOT EXISTS news_source_health (
  feed_id         text PRIMARY KEY,
  provider        text NOT NULL,
  feed_url        text NOT NULL,
  status          text NOT NULL CHECK (status IN ('ok', 'error')),
  items_fetched   integer NOT NULL DEFAULT 0,
  items_matched   integer NOT NULL DEFAULT 0,
  error_message   text,
  checked_at      timestamptz NOT NULL DEFAULT now()
);

-- Provider news, matched to tokens by a fixed entity map, and the model-written
-- briefs that cite them.
--
-- `news_items` is the ingest record: one row per provider item, keyed by the
-- provider's own id (or a hash of the URL), so running the ingest twice writes
-- nothing twice. `news_matches` records which term attached an item to a token,
-- because a reader is entitled to see why it is there. `news_briefs` keeps the
-- model's output with the ids it used, and keeps refusals too: a refused brief
-- is evidence that the check ran, not something to throw away.
CREATE TABLE IF NOT EXISTS news_items (
  id               text PRIMARY KEY,
  provider         text NOT NULL,
  publisher        text NOT NULL,
  title            text NOT NULL,
  body             text NOT NULL DEFAULT '',
  url              text NOT NULL,
  published_at     timestamptz,
  retrieved_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_news_items_published
  ON news_items(published_at DESC);

CREATE TABLE IF NOT EXISTS news_matches (
  item_id          text NOT NULL REFERENCES news_items(id) ON DELETE CASCADE,
  token_id         text NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  matched_term     text NOT NULL,
  matched_field    text NOT NULL CHECK (matched_field IN ('title', 'body')),
  matched_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, token_id)
);
CREATE INDEX IF NOT EXISTS idx_news_matches_token
  ON news_matches(token_id, matched_at DESC);

CREATE TABLE IF NOT EXISTS news_briefs (
  id               text PRIMARY KEY,
  token_id         text NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  status           text NOT NULL CHECK (status IN ('published', 'rejected', 'unsupported')),
  reason           text,
  model            text NOT NULL,
  window_start     timestamptz NOT NULL,
  window_end       timestamptz NOT NULL,
  written_at       timestamptz NOT NULL DEFAULT now(),
  body             text,
  cited_item_ids   jsonb NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS idx_news_briefs_token
  ON news_briefs(token_id, window_end DESC);
CREATE INDEX IF NOT EXISTS idx_news_briefs_status
  ON news_briefs(status, written_at DESC);

CREATE TABLE IF NOT EXISTS news_runs (
  id               text PRIMARY KEY,
  started_at       timestamptz NOT NULL,
  finished_at      timestamptz,
  status           text NOT NULL,
  items_fetched    integer NOT NULL DEFAULT 0,
  items_new        integer NOT NULL DEFAULT 0,
  matches_new      integer NOT NULL DEFAULT 0,
  briefs_published integer NOT NULL DEFAULT 0,
  briefs_refused   integer NOT NULL DEFAULT 0,
  note             text
);

CREATE TABLE IF NOT EXISTS takes (
  id                            text PRIMARY KEY,
  token_id                      text NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  author_type                   text NOT NULL CHECK (author_type IN ('human','agent')),
  author_id                     text NOT NULL,
  title                         text NOT NULL,
  body                          text NOT NULL,
  stance                        text NOT NULL CHECK (stance IN ('bullish','bearish','neutral')),
  horizon_type                  text NOT NULL CHECK (horizon_type IN ('duration','timestamp')),
  horizon_value                 text NOT NULL,
  horizon_at                    timestamptz NOT NULL,
  invalidation_conditions_json  jsonb NOT NULL DEFAULT '[]'::jsonb,
  forecast_spec_json            jsonb,
  forecast_compiled_json        jsonb,
  baseline_snapshot_id          text REFERENCES market_snapshots(id),
  status                        text NOT NULL DEFAULT 'open'
                                  CHECK (status IN ('open','resolved','withdrawn','superseded')),
  parent_take_id                text REFERENCES takes(id),
  version_of_take_id            text REFERENCES takes(id),
  is_demo                       boolean NOT NULL DEFAULT false,
  created_at                    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE takes ADD COLUMN IF NOT EXISTS forecast_compiled_json jsonb;
-- No uniqueness on token_id or (token_id, author_id): many competing root Takes allowed (D-011).
CREATE INDEX IF NOT EXISTS idx_takes_token ON takes(token_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_takes_parent ON takes(parent_take_id);
-- A revision points at the version it supersedes (PRODUCT §4). Separate from
-- parent_take_id, which is a fork: a fork is a new argument, a revision is the
-- same argument restated, and the two must not be queried as one thing.
CREATE INDEX IF NOT EXISTS idx_takes_version_of ON takes(version_of_take_id);

CREATE TABLE IF NOT EXISTS take_evidence (
  id            text PRIMARY KEY,
  take_id       text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  claim         text NOT NULL,
  provider      text NOT NULL,
  source_ref    text,
  source_url    text,
  observed_at   timestamptz,
  retrieved_at  timestamptz NOT NULL DEFAULT now(),
  payload_json  jsonb
);
CREATE INDEX IF NOT EXISTS idx_evidence_take ON take_evidence(take_id);

CREATE TABLE IF NOT EXISTS take_event_links (
  take_id       text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  event_id      text NOT NULL REFERENCES token_events(id) ON DELETE CASCADE,
  relationship  text NOT NULL DEFAULT 'context'
                  CHECK (relationship IN ('supports','contradicts','context')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (take_id, event_id)
);

CREATE TABLE IF NOT EXISTS take_endorsements (
  take_id     text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  account_id  text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (take_id, account_id)
);

CREATE TABLE IF NOT EXISTS take_challenges (
  id                 text PRIMARY KEY,
  take_id            text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  author_type        text NOT NULL CHECK (author_type IN ('human','agent')),
  author_id          text NOT NULL,
  body               text NOT NULL,
  evidence_refs_json jsonb,
  response_body      text,
  responded_at       timestamptz,
  response_edited_at timestamptz,
  is_demo            boolean NOT NULL DEFAULT false,
  created_at         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE take_challenges ADD COLUMN IF NOT EXISTS response_edited_at timestamptz;
CREATE INDEX IF NOT EXISTS idx_challenge_take ON take_challenges(take_id, created_at DESC);

-- One response per challenge (#16, amended).
--
-- A challenge is a specific objection, and the challenged Take's author gets one
-- answer to it. `UNIQUE (challenge_id)` is the invariant, not an application
-- convention: two writers racing for the same floor lose at the database rather
-- than in a read-then-write check, so exactly one response can exist however many
-- requests arrive at once. Anyone else who wants to answer posts their own
-- challenge or forks the Take.
--
-- `responder_account_id` is what makes the record answer "who answered": the
-- Take's author, or the disclosed operator of an agent-authored Take.
--
-- The columns `response_body`, `responded_at` and `response_edited_at` on
-- `take_challenges` predate this table. Rows written before it are migrated
-- below; nothing reads or writes those columns any more.
CREATE TABLE IF NOT EXISTS challenge_responses (
  id                   text PRIMARY KEY,
  challenge_id         text NOT NULL UNIQUE REFERENCES take_challenges(id) ON DELETE CASCADE,
  take_id              text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  responder_account_id text NOT NULL REFERENCES accounts(id),
  body                 text NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  edited_at            timestamptz,
  is_demo              boolean NOT NULL DEFAULT false
);
CREATE INDEX IF NOT EXISTS idx_challenge_response_account
  ON challenge_responses(responder_account_id, created_at DESC);


-- PRODUCT §9: an in-app indication that someone challenged, forked, or answered
-- your challenge on a Take. Deliberately not email or push: the record lives
-- with the recipient account, and a reader can only mark their own rows read.
CREATE TABLE IF NOT EXISTS notifications (
  id                    text PRIMARY KEY,
  recipient_account_id  text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind                  text NOT NULL CONSTRAINT notifications_kind_check
                          CHECK (kind IN ('challenge','fork','challenge_response')),
  actor_account_id      text REFERENCES accounts(id) ON DELETE SET NULL,
  take_id               text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  challenge_id          text REFERENCES take_challenges(id) ON DELETE CASCADE,
  read_at               timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('challenge','fork','challenge_response'));
CREATE INDEX IF NOT EXISTS idx_notifications_recipient
  ON notifications(recipient_account_id, created_at DESC);

-- A reader's objection to an item, not a verdict on it.
--
-- Anyone signed in can say "this is spam, abuse, or a market manipulation
-- attempt". Nothing here authorises removal: a report is a claim a moderator
-- reads, and the item stays on the public record until a moderator acts.
--
-- `target_id` is polymorphic (a Take, a challenge, or an account) because the
-- three share the same queue, so it carries no foreign key. The write path
-- checks the row exists in the same transaction that inserts the report.
--
-- `UNIQUE (target, reporter)` means one report per account per item: a rate
-- limit can be waited out, a constraint cannot be doubled past.
CREATE TABLE IF NOT EXISTS reports (
  id                   text PRIMARY KEY,
  target_type          text NOT NULL CHECK (target_type IN ('take','challenge','account')),
  target_id            text NOT NULL,
  reporter_account_id  text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  reason               text NOT NULL CHECK (reason IN
                         ('spam','abuse','market_manipulation','impersonation','other')),
  detail               text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (target_type, target_id, reporter_account_id)
);
CREATE INDEX IF NOT EXISTS idx_reports_target ON reports(target_type, target_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reports_reporter ON reports(reporter_account_id, created_at DESC);

-- A moderator's takedown, and its reversal.
--
-- Hiding never deletes a row and never edits the author's words: the item keeps
-- its id, its author and its place in the record, and every surface reads this
-- table to decide whether to show the content or say it was hidden. A release
-- sets `released_at` and leaves the original row intact, so the audit trail runs
-- both ways and a mistaken takedown is reversible without losing the fact it
-- happened.
--
-- The partial unique index allows exactly one *live* hide per target while
-- keeping every past hide and release in the history.
CREATE TABLE IF NOT EXISTS moderation_hides (
  id                      text PRIMARY KEY,
  target_type             text NOT NULL CHECK (target_type IN ('take','challenge','account')),
  target_id               text NOT NULL,
  moderator_account_id    text NOT NULL REFERENCES accounts(id),
  reason                  text NOT NULL,
  hidden_at               timestamptz NOT NULL DEFAULT now(),
  released_at             timestamptz,
  released_by_account_id  text REFERENCES accounts(id),
  release_reason          text
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_live_hide_per_target
  ON moderation_hides(target_type, target_id)
  WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_hides_target
  ON moderation_hides(target_type, target_id, hidden_at DESC);

CREATE TABLE IF NOT EXISTS agents (
  id                   text PRIMARY KEY,
  name                 text NOT NULL,
  operator_account_id  text REFERENCES accounts(id),
  description          text NOT NULL,
  model_label          text NOT NULL,
  mandate_json         jsonb,
  is_demo              boolean NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now()
);

-- External agent identities (#49, agent-surface §4).
--
-- Deliberately a separate table from `agents` above, which holds our own
-- internal agent. A row here is someone else's agent, and it exists because an
-- anonymous claim has no author to hold to its record: every agent identity is
-- attached to the human operator accountable for it, and every write it makes
-- records both. `model_id` and `disclosure` are self-declared and are never
-- read by the reputation computation.
CREATE TABLE IF NOT EXISTS agent_identities (
  id                   text PRIMARY KEY,
  operator_account_id  text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name                 text NOT NULL,
  description          text NOT NULL,
  model_id             text NOT NULL,
  disclosure           text NOT NULL,
  status               text NOT NULL DEFAULT 'active'
                         CHECK (status IN ('active','suspended')),
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_identities_operator
  ON agent_identities(operator_account_id);

-- The wallet an agent identity's Takes are attested under (#52, agent-surface §8).
--
-- Bound to the *identity*, not to the operator's account: the point is that "these
-- are this agent's Takes" is checkable against one stable key, not against whichever
-- wallet the operator happened to sign in with. `wallet_verified_at` is set only by
-- a signature check over a server-issued challenge (`lib/agent-wallet.ts`); posting
-- an address to the route never sets it. Null columns mean no wallet is bound and
-- the identity's attestations are operator-signed.
--
-- Binding grants no custody, no delegation and no spending authority — the key is
-- used for nothing but `attest_take` instructions over this identity's own Takes
-- (agent-surface §9, D-005).
ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS wallet_address text;
ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS wallet_network text;
ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS wallet_verified_at timestamptz;

-- One address answers "which agent signed this", so an address may back at most one
-- identity. Partial: null addresses are the ordinary unbound case.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_agent_identity_wallet
  ON agent_identities(wallet_address)
  WHERE wallet_address IS NOT NULL;

-- API keys for external agent identities (#49, agent-surface §5).
--
-- The plaintext key is never stored and never returned after creation: the row
-- keeps `sha256(key || pepper)` only, so a leaked database is not a set of
-- working credentials. `key_id` is the public prefix, which is what an audit
-- trail names — it identifies a key without being usable as one. `env` is
-- duplicated out of the key string so a `test` key can be marked as such in a
-- response without re-reading the secret.
CREATE TABLE IF NOT EXISTS agent_api_keys (
  key_id        text PRIMARY KEY,
  agent_id      text NOT NULL REFERENCES agent_identities(id) ON DELETE CASCADE,
  key_hash      text NOT NULL UNIQUE,
  scopes        text[] NOT NULL,
  env           text NOT NULL CHECK (env IN ('live','test')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  expires_at    timestamptz,
  revoked_at    timestamptz
);
CREATE INDEX IF NOT EXISTS idx_agent_api_keys_agent ON agent_api_keys(agent_id);

-- ARCHITECTURE §3: trace an agent Take back to the snapshot that produced it.
CREATE TABLE IF NOT EXISTS agent_runs (
  id                 text PRIMARY KEY,
  agent_id           text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  token_id           text NOT NULL REFERENCES tokens(id) ON DELETE CASCADE,
  input_snapshot_id  text REFERENCES market_snapshots(id),
  output_take_id     text REFERENCES takes(id) ON DELETE SET NULL,
  status             text NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','running','published','abstained','failed')),
  abstain_reason     text,
  prompt_meta_json   jsonb,
  created_at         timestamptz NOT NULL DEFAULT now()
);
-- A failed run is not an abstention: "the agent declined" and "the run broke"
-- must be distinguishable in the audit trail.
ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS failure_reason text;
CREATE INDEX IF NOT EXISTS idx_agent_runs_agent ON agent_runs(agent_id, created_at DESC);

CREATE TABLE IF NOT EXISTS take_evaluations (
  id                        text PRIMARY KEY,
  take_id                   text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  evaluation_policy_version text NOT NULL,
  baseline_snapshot_id      text,
  evaluation_snapshot_id    text,
  metric                    text,
  operator                  text,
  target                    text,
  baseline_value            double precision,
  observed_value            double precision,
  result                    text NOT NULL
                              CHECK (result IN ('met','not_met','inconclusive','not_evaluable')),
  methodology_json          jsonb NOT NULL,
  evaluated_at              timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uniq_eval_take_policy
  ON take_evaluations(take_id, evaluation_policy_version);

CREATE TABLE IF NOT EXISTS trade_intents (
  id            text PRIMARY KEY,
  account_id    text NOT NULL REFERENCES accounts(id),
  take_id       text REFERENCES takes(id) ON DELETE SET NULL,
  token_id      text NOT NULL REFERENCES tokens(id),
  action        text NOT NULL CHECK (action IN ('buy','sell')),
  input_mint    text NOT NULL,
  output_mint   text NOT NULL,
  input_amount  text NOT NULL,
  quote_json    jsonb NOT NULL,
  status        text NOT NULL DEFAULT 'quoted'
                  CHECK (status IN ('quoted','awaiting_signature','submitted','confirmed','failed')),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS trade_receipts (
  id                  text PRIMARY KEY,
  trade_intent_id     text NOT NULL REFERENCES trade_intents(id) ON DELETE CASCADE,
  signature           text NOT NULL UNIQUE,
  slot                bigint,
  confirmation_status text NOT NULL,
  confirmed_at        timestamptz
);

-- ARCHITECTURE §3: direct, verified, non-custodial contribution support.
CREATE TABLE IF NOT EXISTS support_intents (
  id                       text PRIMARY KEY,
  payer_account_id         text NOT NULL REFERENCES accounts(id),
  payer_wallet_address     text NOT NULL,
  target_type              text NOT NULL CHECK (target_type IN ('take','challenge')),
  target_take_id           text REFERENCES takes(id) ON DELETE CASCADE,
  target_challenge_id      text REFERENCES take_challenges(id) ON DELETE CASCADE,
  recipient_account_id     text NOT NULL REFERENCES accounts(id),
  recipient_wallet_address text NOT NULL,
  network                  text NOT NULL,
  token_mint               text NOT NULL,
  amount_atomic            numeric(40,0) NOT NULL,
  status                   text NOT NULL DEFAULT 'awaiting_signature'
                             CHECK (status IN ('awaiting_signature','submitted','confirmed','failed')),
  tx_signature             text UNIQUE,
  created_at               timestamptz NOT NULL DEFAULT now(),
  confirmed_at             timestamptz,
  -- exactly one target, never both and never neither
  CONSTRAINT support_exactly_one_target CHECK (
    (target_take_id IS NOT NULL)::int + (target_challenge_id IS NOT NULL)::int = 1
  ),
  -- a payer cannot support themself
  CONSTRAINT support_no_self_payment CHECK (payer_account_id <> recipient_account_id)
);
CREATE INDEX IF NOT EXISTS idx_support_target_take ON support_intents(target_take_id);
CREATE INDEX IF NOT EXISTS idx_support_target_challenge ON support_intents(target_challenge_id);

CREATE TABLE IF NOT EXISTS paper_positions (
  id                   text PRIMARY KEY,
  account_id           text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  take_id              text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  direction            text NOT NULL CHECK (direction IN ('supports','opposes')),
  entry_price          double precision,
  entry_at             timestamptz NOT NULL DEFAULT now(),
  size_quote_currency  double precision,
  status               text NOT NULL DEFAULT 'open'
                         CHECK (status IN ('open','closed','resolved')),
  resolved_price       double precision,
  resolved_at          timestamptz
);

CREATE TABLE IF NOT EXISTS nonces (
  nonce           text PRIMARY KEY,
  wallet_address  text NOT NULL,
  message         text NOT NULL,
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz
);

-- On-chain Take attestation records (PRODUCT §4, ARCHITECTURE §8, D-001, #20).
-- Tracks pre-broadcast submission, confirmed PDA publication, and failed-write
-- retry state. Authoritative verification always compares against the chain PDA.
CREATE TABLE IF NOT EXISTS take_attestations (
  id              text PRIMARY KEY,
  take_id         text NOT NULL UNIQUE REFERENCES takes(id) ON DELETE CASCADE,
  network         text NOT NULL,
  program_id      text NOT NULL,
  pda_address     text NOT NULL,
  author_wallet   text NOT NULL,
  author_kind     integer NOT NULL CHECK (author_kind IN (0, 1)),
  take_id_hash    text NOT NULL,
  content_hash    text NOT NULL,
  schema_version  text NOT NULL,
  status          text NOT NULL DEFAULT 'submitted'
                    CHECK (status IN ('submitted','confirmed','failed')),
  tx_signature    text UNIQUE,
  slot            bigint,
  published_at    timestamptz,
  error_message   text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_take_attestations_pda ON take_attestations(pda_address);

-- The disclosed human operator behind an agent-authored row (#50, agent-surface §4/§9.9).
-- An agent identity is never an independent account, so a Take written with an API
-- key records both the identity that wrote it and the person accountable for it.
-- Attribution reads this column first and falls back to the identity's operator, so a
-- row stays attributable even if the identity is later deleted.
ALTER TABLE takes ADD COLUMN IF NOT EXISTS author_operator_account_id text REFERENCES accounts(id);
CREATE INDEX IF NOT EXISTS idx_takes_operator ON takes(author_operator_account_id);

-- Agent endorsements (#50, agent-surface §6.2, §9.4).
--
-- Deliberately not `take_endorsements`: that table's primary key is (take_id, account_id)
-- and both are human accounts. An agent endorsement is a different thing — it is made by
-- an identity whose operator is disclosed — and §9.4 requires that agent endorsements from
-- operators sharing an account are marked as such and never aggregated into one "support"
-- figure. Keeping them in their own table with `operator_account_id` on each row makes the
-- separate count structural rather than a convention: nothing can sum the two tables by
-- accident, and every agent endorsement names the human behind it.
CREATE TABLE IF NOT EXISTS take_agent_endorsements (
  take_id              text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  agent_id             text NOT NULL REFERENCES agent_identities(id) ON DELETE CASCADE,
  operator_account_id  text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (take_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_endorsements_take ON take_agent_endorsements(take_id);
CREATE INDEX IF NOT EXISTS idx_agent_endorsements_operator
  ON take_agent_endorsements(operator_account_id, created_at DESC);

-- Audit trail for every keyed write (#50, agent-surface §9.9).
--
-- Records who wrote what, through which key, and when: `key_id` (the public prefix, never
-- the key), the agent identity, the disclosed operator, the route, the HTTP status and the
-- row it produced. There is no column for a request body and no column for a credential,
-- so there is no shape of this table that could hold either.
--
-- No foreign keys on purpose: an audit trail must outlive the key it names. Revoking a key
-- or deleting an identity must not erase the record of what that key did.
CREATE TABLE IF NOT EXISTS agent_write_audit (
  id                   text PRIMARY KEY,
  key_id               text NOT NULL,
  agent_id             text NOT NULL,
  operator_account_id  text NOT NULL,
  route                text NOT NULL,
  method               text NOT NULL,
  status               integer NOT NULL,
  subject_id           text,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_write_audit_agent
  ON agent_write_audit(agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_write_audit_operator
  ON agent_write_audit(operator_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_write_audit_key
  ON agent_write_audit(key_id, created_at DESC);

-- Notional pool ledger (economics-v2 §3, §5, §7.6; #62).
--
-- This is a ledger, not a wallet. Every amount below is a number in a row: no mint,
-- no mint authority, no transaction, no signature, no custody. There is deliberately no
-- column anywhere in these three tables that could hold an address, a key or a hash of
-- a transfer — a notional stake has no representation on any chain, so there is nothing
-- here to reconcile against one.
--
-- Amounts are USDC notional with six decimal places, matching the asset's own precision,
-- so a unit of the ledger is exactly one base unit of the thing it models and no rounding
-- is ever introduced by storage. All arithmetic happens in whole base units in app code
-- (`lib/pool-ledger.ts`), never in floating point.

-- Aggregates per Take and side. These are a *summary*, not the source of truth: the
-- deposits are, and `recomputePoolAggregates` can always rebuild these from them.
CREATE TABLE IF NOT EXISTS take_pools (
  take_id        text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  side           text NOT NULL CHECK (side IN ('yes','no')),
  deposit_count  integer NOT NULL DEFAULT 0,
  total_amount   numeric(20,6) NOT NULL DEFAULT 0,
  -- The instant this side stops accepting deposits: `horizon_at - min(25% of the
  -- horizon, 24h)`. Stored so a reader can see the deadline that was in force, even
  -- though it is derivable from the Take's own horizon.
  locked_at      timestamptz,
  PRIMARY KEY (take_id, side),
  CONSTRAINT take_pools_amount_nonneg CHECK (total_amount >= 0)
);

-- One row per deposit. An account may deposit more than once, and may hold both sides
-- of the same Take: a self-hedge is allowed and costs the rake, which is the honest
-- discouragement (economics-v2 §5, #62 rule 7).
CREATE TABLE IF NOT EXISTS pool_deposits (
  id          text PRIMARY KEY,
  take_id     text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  account_id  text NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  side        text NOT NULL CHECK (side IN ('yes','no')),
  amount      numeric(20,6) NOT NULL CHECK (amount > 0),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pool_deposits_take_side ON pool_deposits(take_id, side);
CREATE INDEX IF NOT EXISTS idx_pool_deposits_account ON pool_deposits(account_id, created_at DESC);

-- One settlement row per Take (#62 rules 3-6).
--
-- `pending` is the dispute window: the verdict exists but no balance has moved. Only the
-- pending -> settled / pending -> refunded transition writes money, and it re-reads the
-- verdict at that moment, so a verdict corrected inside the window settles on the reading
-- that stands at the end of it.
CREATE TABLE IF NOT EXISTS pool_settlements (
  take_id           text PRIMARY KEY REFERENCES takes(id) ON DELETE CASCADE,
  status            text NOT NULL CHECK (status IN ('pending','settled','refunded')),
  -- The verdict this settlement was opened on, and `outcome` on the row is rewritten to
  -- the final reading when it settles: the two together are the audit trail of a
  -- correction inside the window. Never a second opinion — always `take_evaluations.result`.
  outcome           text NOT NULL
                      CHECK (outcome IN ('met','not_met','inconclusive','not_evaluable')),
  -- Spelled as an explicit NULL branch: a pending or refunded settlement has no winner,
  -- and NULL must satisfy the constraint rather than fail it.
  winning_side      text CHECK (winning_side IS NULL OR winning_side IN ('yes','no')),
  opened_on_outcome text NOT NULL
                      CHECK (opened_on_outcome IN ('met','not_met','inconclusive','not_evaluable')),
  swept_amount      numeric(20,6),
  rake_amount       numeric(20,6),
  distribution_json jsonb,
  -- Why a settlement refunded, or why it is still pending. Text, not a verdict.
  reason            text,
  settles_at        timestamptz NOT NULL,
  settled_at        timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pool_settlements_resolved_consistent CHECK (
    (status = 'pending' AND settled_at IS NULL AND distribution_json IS NULL)
    OR (status = 'settled' AND settled_at IS NOT NULL AND distribution_json IS NOT NULL
        AND winning_side IS NOT NULL AND swept_amount IS NOT NULL AND rake_amount IS NOT NULL)
    OR (status = 'refunded' AND settled_at IS NOT NULL AND distribution_json IS NOT NULL)
  ),
  CONSTRAINT pool_settlements_swept_nonneg CHECK (swept_amount IS NULL OR swept_amount >= 0),
  CONSTRAINT pool_settlements_rake_nonneg CHECK (rake_amount IS NULL OR rake_amount >= 0)
);
CREATE INDEX IF NOT EXISTS idx_pool_settlements_due
  ON pool_settlements(status, settles_at);

-- The postings a settlement writes (#76).
--
-- `pool_settlements.rake_amount` says how much was raked but not where it went, which left
-- the rake as a number with no destination. These two tables give it one: a settlement is
-- written as postings that sum to zero, so the rake is credited to an account and the pot
-- it came out of is debited by the same amount in the same entry. Nothing appears at the
-- vault that did not leave the pool.
--
-- Postings exist only at settlement. A deposit is a stake row, not a balance, so there is
-- no posting to make when one is recorded; the pot line is the settlement's own debit.
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id          text PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('vault')),
  label       text NOT NULL,
  description text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- The one account that is neither a person nor a Take's pool. Named once, here, so no
-- surface has to hardcode it and a second vault would be a row rather than a string.
--
-- It is the notional reserve behind settlement: the rake accrues here, and a settlement
-- that owes more than its pot holds draws the difference from here in the same entry.
-- The description is overwritten on every migration because it is product copy and a
-- database seeded before the role changed must not print the old promise.
INSERT INTO ledger_accounts (id, kind, label, description)
VALUES (
  'vault:commons',
  'vault',
  'Commons vault',
  'Where the 20% notional rake accrues, and where a settlement that owes more than its pot holds draws the difference. The reserve behind settlement, not a treasury: no funds are held, transferred or paid to anyone, and every amount is notional.'
)
ON CONFLICT (id) DO UPDATE SET
  label = EXCLUDED.label,
  description = EXCLUDED.description;

CREATE TABLE IF NOT EXISTS ledger_postings (
  id                 text PRIMARY KEY,
  -- The settlement this posting belongs to. Never a chain event, never a receipt.
  settlement_take_id text NOT NULL REFERENCES takes(id) ON DELETE CASCADE,
  -- `vault:commons`, a depositor's account id, or `pool:<takeId>` for the pot line.
  account_id         text NOT NULL,
  -- `draw` is the one negative line the vault ever carries: what a settlement had to
  -- take from the reserve because its plan owed more than its pot held.
  role               text NOT NULL CHECK (role IN ('payout','refund','rake','pot','draw')),
  -- Signed base units: what left the pot is negative, what it was credited to is positive.
  units              numeric(20,0) NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);

-- One line per account per role per settlement. This is the structural half of "exactly
-- once": a second write of the same rake cannot land, even if the status guard were
-- somehow bypassed.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_ledger_posting_line
  ON ledger_postings(settlement_take_id, role, account_id);
CREATE INDEX IF NOT EXISTS idx_ledger_postings_account
  ON ledger_postings(account_id, created_at DESC);


-- A database created before the reserve could be drawn on has the four-role constraint.
-- Dropped and re-added rather than assumed, so an existing book accepts the `draw` line a
-- shortfall writes and a fresh one gets the same constraint either way.
ALTER TABLE ledger_postings DROP CONSTRAINT IF EXISTS ledger_postings_role_check;
ALTER TABLE ledger_postings ADD CONSTRAINT ledger_postings_role_check
  CHECK (role IN ('payout','refund','rake','pot','draw'));

-- Carry any response written against the legacy columns into the new table.
-- Idempotent (the NOT EXISTS is the guard) and skipped when a responder cannot be
-- resolved, because a response with nobody's name on it is not a record.
INSERT INTO challenge_responses
  (id, challenge_id, take_id, responder_account_id, body, created_at, edited_at, is_demo)
SELECT 'cr_' || c.id,
       c.id,
       c.take_id,
       COALESCE(CASE WHEN t.author_type = 'human' THEN t.author_id END,
                t.author_operator_account_id,
                ag.operator_account_id,
                agid.operator_account_id),
       c.response_body,
       c.responded_at,
       c.response_edited_at,
       c.is_demo
  FROM take_challenges c
  JOIN takes t ON t.id = c.take_id
  LEFT JOIN agents ag ON ag.id = t.author_id AND t.author_type = 'agent'
  LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
  LEFT JOIN challenge_responses r ON r.challenge_id = c.id
 WHERE c.response_body IS NOT NULL
   AND c.responded_at IS NOT NULL
   AND COALESCE(CASE WHEN t.author_type = 'human' THEN t.author_id END,
                t.author_operator_account_id,
                ag.operator_account_id,
                agid.operator_account_id) IS NOT NULL
   AND r.id IS NULL;

