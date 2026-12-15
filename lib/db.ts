import { Pool, type PoolClient, type QueryResultRow } from "pg";
import fs from "node:fs";
import path from "node:path";

/**
 * PostgreSQL access.
 *
 * ARCHITECTURE.md specifies a managed PostgreSQL database; this module is the
 * only place that knows about the connection. Everything above it speaks SQL and
 * receives plain objects.
 *
 * The schema is applied idempotently on first use so a fresh database boots from
 * an empty instance, which is what makes the demo reproducible (§9).
 */

/**
 * The connection string comes from the environment, always.
 *
 * There is no hardcoded fallback: a credential baked into source is one
 * `git push` away from being public, and a silent default hides a
 * misconfigured deployment behind a database nobody meant to connect to.
 */
function connectionString(): string {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env and fill it in, or set it in the deployment environment.",
    );
  }
  return url;
}

/**
 * What a migration runner needs from a connection: both `pg.Client` (the deploy
 * step) and `pg.PoolClient` (the app) satisfy it, so there is one implementation
 * of "apply each file once" rather than one per entry point.
 */
export interface MigrationClient {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

let _pool: Pool | null = null;
let _schemaReady: Promise<void> | null = null;

function pool(): Pool {
  if (_pool) return _pool;
  _pool = new Pool({
    connectionString: connectionString(),
    max: 10,
    // A short timeout keeps a misconfigured database from hanging a page render.
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });
  return _pool;
}

function schemaSql(): string {
  // Resolve relative to this module so the schema is found regardless of cwd.
  const candidates = [
    path.join(process.cwd(), "lib", "schema.sql"),
    path.join(process.cwd(), "token-commons", "lib", "schema.sql"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return fs.readFileSync(/*turbopackIgnore: true*/ p, "utf8");
  }
  throw new Error("lib/schema.sql not found");
}

/**
 * The migrations directory, or null when this build does not carry one.
 *
 * `lib/schema.sql` holds the tables every environment has had since the first
 * commit, and it is loaded into pg-mem by the unit suite, so it can only ever
 * contain SQL that pg-mem understands. Statements that need a real PostgreSQL
 * feature (full text search's `tsvector`, for instance) live here instead, and
 * `ensureSchema` applies them once per database.
 */
function migrationsDir(): string | null {
  const candidates = [
    path.join(process.cwd(), "lib", "migrations"),
    path.join(process.cwd(), "token-commons", "lib", "migrations"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return p;
  }
  return null;
}

/**
 * Apply every migration file once, in filename order, under an advisory lock.
 *
 * Three properties matter more than speed here:
 *
 *   - **Safe on an existing database.** Each file is additive and idempotent, and
 *     a generated column backfills from the rows already stored, so the first boot
 *     after a deploy indexes everything that exists without a manual step.
 *   - **Once.** The filename is recorded in `schema_migrations` in the same
 *     transaction as the statements, so a crash mid-migration leaves neither the
 *     rows nor the claim that it ran.
 *   - **One runner at a time.** `pg_advisory_xact_lock` is held for the whole
 *     transaction, so two instances booting together run the migration once
 *     rather than racing on the same `ALTER TABLE`.
 */
const MIGRATION_LOCK_ID = 4_712_991_331;

export async function applyMigrations(client: MigrationClient): Promise<string[]> {
  const dir = migrationsDir();
  if (!dir) return [];
  const files = fs
    .readdirSync(/*turbopackIgnore: true*/ dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (files.length === 0) return [];

  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_ID]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name       text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const done = new Set(
      (
        await client.query<{ name: string }>("SELECT name FROM schema_migrations")
      ).rows.map((row) => row.name),
    );
    const ran: string[] = [];
    for (const name of files) {
      if (done.has(name)) continue;
      const sql = fs.readFileSync(/*turbopackIgnore: true*/ path.join(dir, name), "utf8");
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT (name) DO NOTHING",
        [name],
      );
      ran.push(name);
    }
    await client.query("COMMIT");
    return ran;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

/**
 * Apply the schema once per process.
 *
 * Every statement is `CREATE ... IF NOT EXISTS`, so this is safe to run on an
 * already-migrated database and safe when two requests race.
 */
async function ensureSchema(): Promise<void> {
  if (!_schemaReady) {
    _schemaReady = (async () => {
      const sql = schemaSql();
      const client = await pool().connect();
      try {
        await client.query(sql);
        await applyMigrations(client);
      } finally {
        client.release();
      }
    })();
  }
  return _schemaReady;
}

/** Run a parameterised query and return the rows as typed objects. */
export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  await ensureSchema();
  const res = await pool().query<T>(sql, params as unknown[]);
  return res.rows;
}

/** Return the first row, or undefined. Reads better than `rows[0]` at call sites. */
export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T | undefined> {
  const rows = await query<T>(sql, params);
  return rows[0];
}

/** Number of rows affected by an INSERT/UPDATE/DELETE. */
export async function execute(sql: string, params: unknown[] = []): Promise<number> {
  await ensureSchema();
  const res = await pool().query(sql, params as unknown[]);
  return res.rowCount ?? 0;
}

/**
 * Run several statements in one transaction.
 *
 * Used for Take creation (take + evidence atomically) so a partial Take can
 * never exist.
 */
export async function transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  await ensureSchema();
  const client = await pool().connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export async function isDbSeeded(): Promise<boolean> {
  const row = await queryOne<{ n: string }>("SELECT COUNT(*)::text AS n FROM tokens");
  return Number(row?.n ?? "0") > 0;
}

/** Close the pool. Used by one-shot scripts so they exit instead of hanging. */
export async function closePool(): Promise<void> {
  if (_pool) {
    await _pool.end();
    _pool = null;
    _schemaReady = null;
  }
}
