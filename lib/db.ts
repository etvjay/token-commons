import { Pool, type PoolClient, type QueryResultRow } from "pg";
import fs from "node:fs";
import path from "node:path";
import { autoMigrate, poolLimits, resolveTls, splitTlsParams } from "./db-config";

/**
 * PostgreSQL access.
 *
 * ARCHITECTURE.md specifies a managed PostgreSQL database; this module is the
 * only place that knows about the connection. Everything above it speaks SQL and
 * receives plain objects.
 *
 * The schema is applied idempotently on first use so a fresh database boots from
 * an empty instance, which is what makes the demo reproducible (§9). A production
 * deployment turns that off (`TOKEN_COMMONS_AUTO_MIGRATE=off`) and runs
 * `npm run db:migrate` as a role that may change the schema, so the role this
 * process runs as never needs DDL.
 *
 * The pool is built once per process and kept on `globalThis`, because the module
 * scope is re-evaluated on a dev hot reload while the previously opened sockets
 * are still alive. On a serverless platform that same pool is what a warm
 * instance reuses between requests, which is the point: one pool per process, never
 * one per request.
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
 * Raised when the database cannot be reached or the connection it was using died.
 *
 * The distinction matters at the edge: this is a 503 (the deployment is up, the
 * dependency is not), not a 500 which would read as a bug in the app.
 */
export class DatabaseUnavailableError extends Error {
  readonly cause: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "DatabaseUnavailableError";
    this.cause = cause;
  }
}

/**
 * Error codes that mean "there is no usable connection", split by whether the
 * statement could have reached the server.
 *
 * Before the connection: the pool never got a socket, so nothing was executed and
 * repeating the statement is safe. After the connection: the server may have run
 * it, so a write must never be repeated automatically. This is why only reads are
 * retried, and only on the first list.
 */
const CONNECT_FAILURE_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT", "EAI_AGAIN"]);
const SESSION_ENDED_CODES = new Set(["ECONNRESET", "EPIPE", "57P01", "57P02", "57P03", "08000", "08003", "08006", "08001", "08004"]);

function errorCode(err: unknown): string {
  const code = (err as { code?: unknown })?.code;
  return typeof code === "string" ? code : "";
}

/**
 * What a migration runner needs from a connection: `pg.Client` (the `db:*` scripts)
 * and `pg.PoolClient` (the app) both satisfy it, so "apply each file once" has one
 * implementation rather than one per entry point.
 */
export interface MigrationClient {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

export function isConnectFailure(err: unknown): boolean {
  return CONNECT_FAILURE_CODES.has(errorCode(err));
}

/** True when an established connection went away, so the pool must be rebuilt. */
export function isSessionFailure(err: unknown): boolean {
  if (SESSION_ENDED_CODES.has(errorCode(err))) return true;
  const message = err instanceof Error ? err.message : String(err);
  return /connection terminated|Connection terminated|client has encountered a connection error|server closed the connection/i.test(message);
}

type PoolState = { pool: Pool | null; schemaReady: Promise<void> | null };

/**
 * One state object per process, reachable across module re-evaluation.
 *
 * `Symbol.for` is a registry keyed by string, so a second copy of this module (a
 * dev hot reload, or the same app bundled twice) finds the pool that already
 * exists instead of opening a second one.
 */
const STATE_KEY = Symbol.for("token-commons.db.pool");

function state(): PoolState {
  const bag = globalThis as typeof globalThis & { [STATE_KEY]?: PoolState };
  if (!bag[STATE_KEY]) bag[STATE_KEY] = { pool: null, schemaReady: null };
  return bag[STATE_KEY];
}

/**
 * The connection options for any client built from `DATABASE_URL`.
 *
 * Exported because the operator scripts open their own clients (`scripts/db-init.ts`
 * does, so a seed failure cannot look like success here). Without this they would
 * reach the database with the driver's own reading of `sslmode`, which ignores
 * `DATABASE_SSL_CA` and treats `require` as a full verification. There is one TLS
 * decision in this repository and this is it.
 */
export function connectionOptions(url?: string): { connectionString: string; ssl: ReturnType<typeof resolveTls>["ssl"] } {
  const raw = url ?? connectionString();
  const tls = resolveTls(process.env, { exists: fs.existsSync, read: (p) => fs.readFileSync(/*turbopackIgnore: true*/ p, "utf8") });
  if (tls.warning) console.warn(`[db] ${tls.warning}`);
  const { connectionString: cleaned } = splitTlsParams(raw);
  return { connectionString: cleaned, ssl: tls.ssl };
}

function buildPool(): Pool {
  const limits = poolLimits(process.env);
  const pool = new Pool({
    ...connectionOptions(),
    max: limits.max,
    idleTimeoutMillis: limits.idleTimeoutMillis,
    connectionTimeoutMillis: limits.connectionTimeoutMillis,
    statement_timeout: limits.statementTimeoutMs,
    query_timeout: limits.queryTimeoutMs,
    allowExitOnIdle: limits.allowExitOnIdle,
    keepAlive: true,
  });

  // A pool emits this for a connection that failed while idle, which has no
  // request to carry the error to. Without a listener it is an unhandled `error`
  // event and the process dies. If it happens outside `pg_advisory` land the fix is
  // to forget the pool so the next query dials a fresh one.
  pool.on("error", (err) => {
    console.error(`[db] idle connection failed (${errorCode(err) || "no code"}): ${err.message}`);
    resetPool();
  });

  return pool;
}

/**
 * Drop the pool. The next query builds a new one.
 *
 * Called when a connection turned out to be dead, and by scripts before exit.
 * `end()` on a pool with open clients resolves only once they are released, so it
 * is deliberately not awaited here; the failed sockets are already unusable.
 */
export function resetPool(): void {
  const s = state();
  const stale = s.pool;
  s.pool = null;
  s.schemaReady = null;
  if (stale) void stale.end().catch(() => undefined);
}

function pool(): Pool {
  const s = state();
  if (!s.pool) s.pool = buildPool();
  return s.pool;
}

function schemaSql(): string {
  // Resolve relative to this module so the schema is found regardless of cwd.
  // A serverless bundle has to carry this file explicitly (next.config.ts
  // `outputFileTracingIncludes`); when it does not, this is the message that says so.
  const candidates = [
    path.join(process.cwd(), "lib", "schema.sql"),
    path.join(process.cwd(), "token-commons", "lib", "schema.sql"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return fs.readFileSync(/*turbopackIgnore: true*/ p, "utf8");
  }
  throw new Error(
    `lib/schema.sql not found under ${process.cwd()}. The app must run with the project root as its working directory. ` +
      "On a bundled platform this also means the file was not traced into the build " +
      "(see outputFileTracingIncludes in next.config.ts). Run `npm run db:migrate` from a checkout instead.",
  );
}

/**
 * The migrations directory, or null when this build does not carry one.
 *
 * `lib/schema.sql` holds the tables every environment has had since the first
 * commit and is also loaded into pg-mem by the unit suite, so it can only contain
 * SQL a test database understands. Statements that need a real PostgreSQL feature
 * (full text search's `tsvector`, for instance) live in `lib/migrations/` and are
 * applied here, after the schema, by the app, by `npm run db:migrate` and by
 * `npm run db:init`.
 */
function migrationsDir(): string | null {
  const candidates = [
    path.join(process.cwd(), "lib", "migrations"),
    path.join(process.cwd(), "token-commons", "lib", "migrations"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) return p;
  }
  // Silently applying nothing is how a database ends up without a search index and
  // nobody notices. The app still serves (a deployment normally runs `db:migrate`
  // from a checkout, where the directory exists), but the gap is said out loud.
  console.warn(
    `[db] lib/migrations not found under ${process.cwd()}; no migration was applied, so a feature that needs one (search) will not work here. Run "npm run db:migrate" from a checkout.`,
  );
  return null;
}

/** A constant, so two runners lock the same thing. It must never move. */
const MIGRATION_LOCK_ID = 4_712_991_331;

/**
 * Apply every migration file once, in filename order.
 *
 * Three properties matter more than speed here:
 *
 *   - **Safe on an existing database.** Each file is additive and idempotent, and
 *     a generated column backfills from the rows already stored, so the first boot
 *     after a deploy indexes everything that exists without a manual step.
 *   - **Once.** The filename is recorded in `schema_migrations` in the same
 *     transaction as the statements, so a crash mid-migration leaves neither the
 *     rows nor the claim that it ran.
 *   - **One runner at a time.** The advisory lock is held for the whole
 *     transaction, so two instances booting together migrate once rather than
 *     race on the same `ALTER TABLE`.
 *
 * Pass `insideTransaction` when the caller already opened one (`db:migrate` does,
 * so `--check` can roll the whole thing back): the lock is then transaction-scoped
 * and this function neither begins nor commits. It returns the filenames it ran,
 * so a caller can say what changed instead of claiming success.
 */
export async function applyMigrations(
  client: MigrationClient,
  options: { insideTransaction?: boolean } = {},
): Promise<string[]> {
  const dir = migrationsDir();
  if (!dir) return [];
  const files = fs
    .readdirSync(/*turbopackIgnore: true*/ dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (files.length === 0) return [];

  const inside = options.insideTransaction === true;
  if (!inside) await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [MIGRATION_LOCK_ID]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         name       text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const done = new Set(
      (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(
        (row) => row.name,
      ),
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
    if (!inside) await client.query("COMMIT");
    return ran;
  } catch (err) {
    if (!inside) await client.query("ROLLBACK");
    throw err;
  }
}

/**
 * Apply the schema once per process.
 *
 * Every statement is `CREATE ... IF NOT EXISTS`, so this is safe to run on an
 * already-migrated database and safe when two requests race. `db:migrate` runs the
 * same file inside a transaction under an advisory lock, which is what a
 * deployment should use; this in-process path exists so a fresh local database
 * boots without a separate command.
 */
async function ensureSchema(): Promise<void> {
  if (!autoMigrate(process.env)) return;
  const s = state();
  if (!s.schemaReady) {
    s.schemaReady = (async () => {
      const sql = schemaSql();
      const client = await pool().connect();
      try {
        await client.query(sql);
        await applyMigrations(client);
      } finally {
        client.release();
      }
    })();
    // A failed apply must not be cached: the next request should try again rather
    // than remember a transient failure forever.
    s.schemaReady.catch(() => {
      s.schemaReady = null;
    });
  }
  return s.schemaReady;
}

function unavailable(what: string, err: unknown): DatabaseUnavailableError {
  const detail = err instanceof Error ? err.message : String(err);
  return new DatabaseUnavailableError(`database unavailable while running ${what}: ${detail}`, err);
}

/**
 * Only a connection failure becomes `DatabaseUnavailableError`. A constraint
 * violation, a bad cast or a rejected statement is the caller's error and travels
 * unchanged, because the code above this module branches on those codes.
 */
function classify(what: string, err: unknown): never {
  if (isSessionFailure(err) || isConnectFailure(err)) {
    resetPool();
    throw unavailable(what, err);
  }
  throw err;
}

/**
 * Run a parameterised query and return the rows as typed objects.
 *
 * One retry, and only when the pool never established a connection: nothing was
 * sent, so repeating it cannot apply a statement twice. A query that failed after
 * the socket was up is reported, never retried, because a `SELECT` may call a
 * function and the driver cannot know that.
 */
export async function query<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  try {
    await ensureSchema();
    const res = await pool().query<T>(sql, params as unknown[]);
    return res.rows;
  } catch (err) {
    if (isConnectFailure(err)) {
      resetPool();
      try {
        const res = await pool().query<T>(sql, params as unknown[]);
        return res.rows;
      } catch (retryErr) {
        classify("a read", retryErr);
      }
    }
    classify("a read", err);
  }
}

/** Return the first row, or undefined. Reads better than `rows[0]` at call sites. */
export async function queryOne<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params: unknown[] = [],
): Promise<T | undefined> {
  const rows = await query<T>(sql, params);
  return rows[0];
}

/**
 * Number of rows affected by an INSERT/UPDATE/DELETE.
 *
 * Not retried. A write whose connection died mid flight may have committed, and
 * repeating it is how a ledger gets two of everything.
 */
export async function execute(sql: string, params: unknown[] = []): Promise<number> {
  try {
    await ensureSchema();
    const res = await pool().query(sql, params as unknown[]);
    return res.rowCount ?? 0;
  } catch (err) {
    classify("a write", err);
  }
}

/**
 * Run several statements in one transaction.
 *
 * Used for Take creation (take + evidence atomically) so a partial Take can
 * never exist.
 */
export async function transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  let client: PoolClient;
  try {
    await ensureSchema();
    client = await pool().connect();
  } catch (err) {
    classify("a transaction", err);
  }
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection is what failed; there is nothing left to roll back on.
    }
    classify("a transaction", err);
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
  const s = state();
  if (s.pool) {
    const pool = s.pool;
    s.pool = null;
    s.schemaReady = null;
    await pool.end();
  }
}
