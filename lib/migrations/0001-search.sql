-- Search across the record (issue: search that finds arguments, not just tickers).
--
-- Why this is a migration file and not another `CREATE TABLE IF NOT EXISTS` block in
-- `lib/schema.sql`: these columns use `tsvector`, which is PostgreSQL's own full text
-- type. `lib/schema.sql` is also loaded into pg-mem by eighteen test suites, and pg-mem
-- has no `tsvector`, so putting these statements there would take the whole unit suite
-- down for a type the test database cannot represent. `lib/db.ts` applies this file
-- once per database, in one transaction, with an advisory lock, and records the
-- filename in `schema_migrations`.
--
-- Every statement is additive and idempotent: adding a generated column to an existing
-- table backfills it from the rows already there, and `IF NOT EXISTS` means a second
-- boot is a no-op rather than a table rewrite.
--
-- Weights, chosen once here so every reader agrees what a match is worth:
--   A  the name of a thing: a Take's title, a token's symbol or mint, a person's or
--      agent's name. Someone typing a name means that name.
--   B  the body it is argued in: Take prose, a challenge's text and its answer, a
--      token's name, an agent's description, an evidence claim.
--   C  provenance text that is worth finding but is not the subject: source refs.
--   D  unused.
--
-- A mint address is deliberately NOT in any text index. It is an identifier, not
-- English: stemming it would let two different addresses collapse onto one lexeme, and
-- keeping it unstemmed would need a second query configuration that then failed to match
-- the prose. `lib/record-search.ts` matches a mint by equality and by a base58 prefix
-- instead, which is both exact and what someone pasting an address means.

/* ----------------------------------------------------------------- takes */

ALTER TABLE takes ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(body, '')), 'B')
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_takes_search ON takes USING gin (search_tsv);

/* ------------------------------------------------------------ challenges */

ALTER TABLE take_challenges ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(body, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(response_body, '')), 'C')
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_challenges_search ON take_challenges USING gin (search_tsv);

/* ------------------------------------------------------------------ takes' evidence */

-- The stored claim text behind a Take (`take_evidence.claim`): "NVDAx trades 0.31%
-- below NVDAon" is a sentence a reader can search for, and it is stored, so it is
-- searchable. Nothing here is synthesised: a Take with no evidence row has no evidence
-- text to match, which is the honest outcome.
ALTER TABLE take_evidence ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(claim, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(source_ref, '')), 'C')
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_evidence_search ON take_evidence USING gin (search_tsv);

/* ----------------------------------------------------------------- tokens */

ALTER TABLE tokens ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(symbol, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(name, '')), 'B')
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_tokens_search ON tokens USING gin (search_tsv);

/* ---------------------------------------------------------------- accounts */

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(display_name, '')), 'A')
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_accounts_search ON accounts USING gin (search_tsv);

/* ------------------------------------------------------------------ agents */

-- Both agent tables: our own internal agent (`agents`) and an external identity
-- (`agent_identities`). An operator's name is not in either column: `lib/record-search.ts`
-- matches it through the operator's `accounts.search_tsv`, so a person renaming
-- themselves does not need the index rebuilt.
ALTER TABLE agents ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B')
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_agents_search ON agents USING gin (search_tsv);

ALTER TABLE agent_identities ADD COLUMN IF NOT EXISTS search_tsv tsvector
  GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(name, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'B')
  ) STORED;
CREATE INDEX IF NOT EXISTS idx_agent_identities_search ON agent_identities USING gin (search_tsv);
