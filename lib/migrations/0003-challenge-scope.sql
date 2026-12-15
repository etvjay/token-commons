-- Scope a wallet challenge to an agent identity, and index the row a consume reads.
--
-- `nonces` was created for sign-in challenges, where the address alone identifies the
-- row. A wallet binding challenge belongs to an agent identity as well, so two
-- identities can each have a challenge open for the same address without the second
-- issue overwriting the first. `lib/challenge-store.ts` reads and writes this column.
--
-- Additive and idempotent: `ADD COLUMN IF NOT EXISTS` and `CREATE INDEX IF NOT
-- EXISTS` change nothing on a database that already has them, so this file is safe to
-- apply twice and safe on a table whose rows were written before the column existed
-- (they are sign-in challenges, and null is exactly what they mean).
--
-- The index is what a consume query needs: it looks a row up by address, and finds it
-- by nonce, which is already the primary key.

ALTER TABLE nonces ADD COLUMN IF NOT EXISTS agent_id text;

CREATE INDEX IF NOT EXISTS nonces_wallet_address_idx ON nonces (wallet_address);
