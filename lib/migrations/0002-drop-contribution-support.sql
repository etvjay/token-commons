-- Drop contribution support (owner decision, 15 Dec 2026).
--
-- Contribution support let a reader transfer a token to the author of a Take. It
-- was built, tested, and never reachable: no page mounted the component and
-- nothing called either route. Every surface that described it has been removed,
-- so the product is notional end to end.
--
-- The tables and the column go too, and for the same reason. A surviving
-- `is_payout_wallet` flag would be a payout concept the schema can still express,
-- which is exactly what a later reader or agent finds and wires back up. The
-- promise is stronger when the data model cannot hold the payment, not only when
-- no page mentions it.
--
-- Nothing ever wrote an intent in production, so there are no rows to preserve
-- and no backfill to run. There is deliberately no down migration: recreating an
-- empty pair of objects would restore the shape of a feature that was withdrawn,
-- and the schema history should record the withdrawal rather than a reversible
-- detour.
--
-- `lib/schema.sql` no longer creates either object, so on a fresh database this
-- file is a no-op and only records that the decision was applied.

DROP TABLE IF EXISTS support_intents;

ALTER TABLE wallet_identities DROP COLUMN IF EXISTS is_payout_wallet;
