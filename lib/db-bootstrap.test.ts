import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "pg";
import { applyMigrations } from "./db";
import { testDatabase } from "./test-database";

/**
 * The bootstrap, run twice.
 *
 * A fresh database is brought up by `npm run db:migrate`, which applies
 * `lib/schema.sql` and then every file in `lib/migrations/`. That command is
 * documented as safe to run again, and a deployment depends on it: it is run
 * after any pull that adds a migration, against a database that already holds
 * rows, by a person who cannot afford to find out afterwards that the second run
 * dropped something.
 *
 * Two properties are asserted here rather than assumed:
 *
 *   1. **A second run changes nothing.** The first run reports the migration
 *      files it applied and the second reports none. The table set is identical,
 *      `schema_migrations` gains no row, and a row written between the two runs
 *      is still there afterwards.
 *   2. **A migration is what carries an existing database forward.** `CREATE TABLE
 *      IF NOT EXISTS` is a no-op on a table that already exists, so a column added
 *      to a long-lived table only reaches an old database through the migration
 *      file. The second test starts from the pre-change `nonces` table and proves
 *      the column arrives while the row that was already in it survives.
 *
 * It runs against real PostgreSQL only. The thing under test is the SQL these files
 * hold against a real server, and pg-mem is not that.
 */

const ROOT = process.cwd();
const schemaSql = fs.readFileSync(path.join(ROOT, "lib", "schema.sql"), "utf8");
const MIGRATIONS_DIR = path.join(ROOT, "lib", "migrations");
const migrationFiles = fs
  .readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort();

const DB = testDatabase("lib/db-bootstrap.test.ts");

async function withClient<T>(url: string, run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Every base table in the harness schema, sorted, so two runs can be compared. */
async function tables(client: Client, schema: string): Promise<string[]> {
  const res = await client.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables
      WHERE table_schema = $1 AND table_type = 'BASE TABLE'
      ORDER BY table_name`,
    [schema],
  );
  return res.rows.map((row) => row.table_name);
}

async function bootstrap(client: Client): Promise<string[]> {
  await client.query(schemaSql);
  return applyMigrations(client);
}

test("a second bootstrap applies nothing, drops nothing and renames nothing", { skip: DB.skip }, async () => {
  const harness = await DB.schema();
  try {
    await withClient(harness.url, async (client) => {
      const first = await bootstrap(client);
      assert.deepEqual(
        first,
        migrationFiles,
        "the first run applies every migration file, in filename order",
      );

      const tablesAfterFirst = await tables(client, harness.name);
      const appliedAfterFirst = await client.query<{ n: string }>(
        "SELECT COUNT(*)::text AS n FROM schema_migrations",
      );

      // A row written between the two runs. If the second bootstrap truncated or
      // recreated anything, this is what would notice.
      await client.query(
        `INSERT INTO nonces (nonce, wallet_address, message, expires_at)
         VALUES ('nonce_kept', 'wallet_kept', 'a challenge issued before the second run', now() + interval '5 minutes')`,
      );

      const second = await bootstrap(client);
      assert.deepEqual(second, [], "the second run has no migration left to apply");

      assert.deepEqual(await tables(client, harness.name), tablesAfterFirst, "the table set is unchanged");

      const appliedAfterSecond = await client.query<{ n: string }>(
        "SELECT COUNT(*)::text AS n FROM schema_migrations",
      );
      assert.equal(appliedAfterSecond.rows[0].n, appliedAfterFirst.rows[0].n, "no migration row was written again");

      const kept = await client.query<{ n: string }>(
        "SELECT COUNT(*)::text AS n FROM nonces WHERE nonce = 'nonce_kept'",
      );
      assert.equal(kept.rows[0].n, "1", "a row written before the second run is still there");
    });
  } finally {
    await harness.drop();
  }
});

test("the challenge migration reaches a database created before the column existed, and keeps its rows", { skip: DB.skip }, async () => {
  const harness = await DB.schema();
  try {
    await withClient(harness.url, async (client) => {
      // The table exactly as it was created before agent scoping: no agent_id.
      await client.query(
        `CREATE TABLE nonces (
           nonce           text PRIMARY KEY,
           wallet_address  text NOT NULL,
           message         text NOT NULL,
           expires_at      timestamptz NOT NULL,
           used_at         timestamptz
         )`,
      );
      await client.query(
        `INSERT INTO nonces (nonce, wallet_address, message, expires_at)
         VALUES ('nonce_old', 'wallet_old', 'a sign-in challenge from before the migration', now() + interval '5 minutes')`,
      );

      const applied = await bootstrap(client);
      assert.deepEqual(applied, migrationFiles);

      const column = await client.query<{ n: string }>(
        `SELECT COUNT(*)::text AS n FROM information_schema.columns
          WHERE table_name = 'nonces' AND column_name = 'agent_id' AND table_schema = $1`,
        [harness.name],
      );
      assert.equal(column.rows[0].n, "1", "the migration added agent_id to the existing table");

      const row = await client.query<{ agent_id: string | null; message: string }>(
        "SELECT agent_id, message FROM nonces WHERE nonce = 'nonce_old'",
      );
      assert.equal(row.rows.length, 1, "the row that was already there survived the migration");
      assert.equal(row.rows[0].agent_id, null, "a pre-existing row is a sign-in challenge, so its scope is null");
      assert.match(row.rows[0].message, /sign-in challenge/);
    });
  } finally {
    await harness.drop();
  }
});
