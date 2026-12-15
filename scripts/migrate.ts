/**
 * Apply `lib/schema.sql` to the database in `DATABASE_URL`.
 *
 *   npm run db:migrate            apply, and say what changed
 *   npm run db:migrate -- --check apply and roll back, to prove the file is valid
 *
 * This is the command a deployment runs, instead of letting the app apply the
 * schema on its first query. Three reasons, all of them about a real deployment:
 *
 *   - it runs once, from an operator machine, not once per cold function start;
 *   - it can run as a role that may change the schema, so the role the app uses
 *     never needs DDL privileges;
 *   - two attempts cannot interleave, because the whole file is applied inside one
 *     transaction holding an advisory lock.
 *
 * Every statement in the file is `CREATE ... IF NOT EXISTS` or an equivalent
 * idempotent `ALTER`, so running it against an already migrated database changes
 * nothing and is the supported way to pick up a new table.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import fs from "node:fs";
import path from "node:path";

/**
 * The app's own first-query migration must not fire underneath this command: the
 * env read happens when the pool is first used, so setting it here is early
 * enough, and it keeps the schema application to one pass under one lock.
 */
process.env.TOKEN_COMMONS_AUTO_MIGRATE = "off";

const LOCK_KEY = 1618567245; // "tcom", as a number. Any constant works as long as it does not move.

function schemaPath(): string {
  const candidates = [path.join(process.cwd(), "lib", "schema.sql"), path.join(process.cwd(), "token-commons", "lib", "schema.sql")];
  for (const p of candidates) if (fs.existsSync(p)) return p;
  throw new Error(`lib/schema.sql not found under ${process.cwd()}; run this from the repository root.`);
}

async function main() {
  const check = process.argv.includes("--check");
  const { applyMigrations, closePool, queryOne, transaction } = await import("../lib/db");

  const sql = fs.readFileSync(/*turbopackIgnore: true*/ schemaPath(), "utf8");
  const statements = sql.split(";").filter((s) => s.trim().length > 0 && !/^\s*--/.test(s.trim())).length;

  const before = await queryOne<{ tables: string }>(
    "SELECT COUNT(*)::text AS tables FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  );
  const version = await queryOne<{ v: string }>("SELECT current_setting('server_version') AS v");
  console.log(`→ ${process.env.DATABASE_URL ? "connected" : "no DATABASE_URL"}; PostgreSQL ${version?.v ?? "unknown"}; ${before?.tables ?? "?"} table(s) before`);

  let migrated: string[] = [];
  await transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock($1)", [LOCK_KEY]);
    await client.query(sql);
    // `lib/schema.sql` is also loaded into pg-mem by the unit suite, so it can only
    // hold SQL a test database understands. Anything PostgreSQL-only (the full text
    // search indexes) lives in `lib/migrations/`, and a deployment that applied only
    // the schema would serve a database with no search index. Same runner the app
    // and `db:init` use, inside this transaction so `--check` rolls it back too.
    migrated = await applyMigrations(client, { insideTransaction: true });
    if (check) {
      // Rolling back is what makes this a check rather than an apply: the file has
      // to parse and every statement has to succeed against the real schema.
      throw new Rollback();
    }
  }).catch((err) => {
    if (!(err instanceof Rollback)) throw err;
  });

  if (check) {
    console.log(`✓ schema applied and rolled back cleanly: ${statements} statement(s) in lib/schema.sql plus ${migrated.length} pending migration(s) are valid against this database`);
    await closePool();
    return;
  }

  const after = await queryOne<{ tables: string }>(
    "SELECT COUNT(*)::text AS tables FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'",
  );
  const seeded = await queryOne<{ n: string }>("SELECT COUNT(*)::text AS n FROM tokens").catch(() => undefined);
  console.log(`✓ migrated: ${after?.tables ?? "?"} table(s) after, ${statements} statement(s) applied, safe to run again`);
  console.log(
    migrated.length === 0
      ? "  migrations: none pending (schema_migrations records every file already applied)"
      : `  migrations: applied ${migrated.join(", ")}`,
  );
  console.log(
    seeded && Number(seeded.n) > 0
      ? `  ${seeded.n} token(s) already present. To reset the demo data: npm run seed (destructive). To load the captured market data into an existing database: npm run db:load-capture.`
      : "  The database is empty. Next: npm run seed (demo content) or npm run db:load-capture (captured market data only).",
  );
  await closePool();
}

class Rollback extends Error {}

main().catch(async (e) => {
  console.error(`migration failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
