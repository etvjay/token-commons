import { randomBytes } from "node:crypto";
import { after } from "node:test";
import { Client } from "pg";

/**
 * A PostgreSQL schema per harness, so the database-backed suites can run concurrently
 * against one database without ever reading rows another harness wrote.
 *
 * The defect this exists for: eight suites run their assertions against real
 * PostgreSQL, `npm test` runs files in parallel, and plenty of those assertions are
 * whole-table reads (the vault's balance, the sum of the rake, the book total, a count
 * of stored snapshots). Sharing one `public` schema meant the first file to write
 * decided what the second file read, so the vault page failed with a drawn total that
 * belonged to another suite. Every one of those files passed on its own, which is what
 * made the failure look like a product bug instead of a harness bug.
 *
 * Four decisions, all deliberate:
 *
 *   1. **A schema, not a database.** Creating a schema needs no privilege beyond
 *      `CREATE` on the database, so it works with the ordinary application role and
 *      needs no `CREATEDB` grant, no second database, and no container per file. The
 *      schema is reached through `search_path`, which is set on the connection string
 *      so every connection a pooled harness opens lands in it, including the ones
 *      opened after the first.
 *
 *   2. **A schema per harness, not per file.** A file-scoped schema is enough for
 *      files that only read their own ids back, but three suites here assert a whole
 *      table's total (`the reserve holds the whole rake`, `the book totals zero`), and
 *      those totals are only the harness's own if nothing else in the file has written
 *      before it. One schema per harness makes a test independent of the order its
 *      file's tests run in, which is the property a rerun and a shuffle both need.
 *
 *   3. **`search_path` names the schema alone, not `schema, public`.** A suite whose
 *      table was never created fails with `relation does not exist` instead of
 *      silently reading the application's own rows in `public`. Isolation that falls
 *      back to the shared data is not isolation. Nothing in `lib/schema.sql` or
 *      `lib/migrations/` calls a function outside `pg_catalog`, so nothing is lost.
 *
 *   4. **No database configured skips with a printed reason, unless
 *      `REQUIRE_TEST_DATABASE` is set, in which case the file fails.** CI sets the flag
 *      and collapses the variable to `DATABASE_URL`, so the database half of the suite
 *      cannot go missing there the way it did when it silently skipped in every run.
 *      A developer with no PostgreSQL still gets the `pg-mem` half of every suite,
 *      which is the same assertions over an in-process database.
 *
 * Schema names carry the process id and four random bytes, so two copies of the same
 * file running at once (a rerun, a second checkout, a concurrent CI job on one
 * database) never share one. Any schema this process creates is dropped when the file
 * finishes, including one a failing test never got to drop.
 */

/** The one variable a person sets to point the database-backed suites somewhere. */
export const TEST_DATABASE_VARIABLE = "TOKEN_COMMONS_TEST_DATABASE_URL";

/**
 * Names the suites used before there was one. Still read, in this order, because
 * commands and notes written against them should keep working, but they are aliases of
 * one mechanism now: each of them selects a database, not a shared schema.
 */
export const LEGACY_DATABASE_VARIABLES = [
  "POOL_LEDGER_TEST_DATABASE_URL",
  "SEARCH_TEST_DATABASE_URL",
  "SNAPSHOT_TEST_DATABASE_URL",
  "SWEEP_TEST_DATABASE_URL",
  "TEST_DATABASE_URL",
] as const;

/** Set by CI. With no database configured, a database-backed file fails instead of skipping. */
export const REQUIRE_DATABASE_VARIABLE = "REQUIRE_TEST_DATABASE";

export interface TestSchema {
  /** Connection string whose connections all land in this schema. */
  url: string;
  /** The schema name, for a read that has to name it. */
  name: string;
  /** Drop the schema and everything in it. Safe to call twice. */
  drop(): Promise<void>;
}

export interface TestDatabase {
  /** True when there is a database to run against, so the caller takes its real-database branch. */
  configured: boolean;
  /** What to pass as `{ skip: ... }`: `false` to run, otherwise the reason, which the runner prints. */
  skip: false | string;
  /** A schema nothing else is using. Dropped when the file ends even if the caller forgets. */
  schema(): Promise<TestSchema>;
}

/** The database the suites should use, or `null` when none was configured. */
export function testDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const name of [TEST_DATABASE_VARIABLE, ...LEGACY_DATABASE_VARIABLES]) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  // The application's own variable, which CI and a dev machine already carry. The
  // suites only ever touch the schema they created, never `public`.
  const fallback = env.DATABASE_URL?.trim();
  return fallback ? fallback : null;
}

/** True for the spellings people actually type in front of a command. */
function enabled(value: string | undefined): boolean {
  if (!value) return false;
  return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

/**
 * Put `-c search_path=<schema>` on the connection string.
 *
 * `options` is the one channel libpq and node-postgres both honour for a session
 * setting, and it applies to every connection the pool opens. An `options` already on
 * the string is kept and ours is appended, because a later `-c` wins.
 */
export function connectionStringForSchema(url: string, schema: string): string {
  const q = url.indexOf("?");
  const base = q < 0 ? url : url.slice(0, q);
  const params = new URLSearchParams(q < 0 ? "" : url.slice(q + 1));
  const existing = params.get("options")?.trim();
  params.delete("options");
  params.append("options", existing ? `${existing} -c search_path=${schema}` : `-c search_path=${schema}`);
  return `${base}?${params.toString()}`;
}

/** A schema-safe slug of a test file name: `lib/vault-page.test.ts` becomes `vault_page`. */
export function schemaSlug(file: string): string {
  const base = file.replace(/\\/g, "/").split("/").pop() ?? file;
  const slug = base
    .replace(/\.test\.[cm]?[jt]sx?$/i, "")
    .replace(/[^a-z0-9]+/gi, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return slug.slice(0, 24) || "file";
}

/** Unique per process and per call, so two runs of one file cannot share a schema. */
function uniqueToken(): string {
  return `${process.pid.toString(36)}_${randomBytes(4).toString("hex")}`;
}

async function withAdminClient<T>(url: string, run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

export function testDatabase(file: string): TestDatabase {
  const baseUrl = testDatabaseUrl();
  const required = enabled(process.env[REQUIRE_DATABASE_VARIABLE]);
  const slug = schemaSlug(file);
  const live = new Set<string>();

  const missing = () =>
    new Error(
      `${REQUIRE_DATABASE_VARIABLE} is set, but no database is configured: set ` +
        `${TEST_DATABASE_VARIABLE} or DATABASE_URL to run the database-backed assertions in ${file}.`,
    );

  // Registered here, at module load, so it runs after the file's tests whether or not a
  // harness remembered to drop. Only schemas this process created are touched.
  if (baseUrl) {
    after(async () => {
      const names = [...live];
      live.clear();
      if (names.length === 0) return;
      await withAdminClient(baseUrl, async (client) => {
        for (const name of names) await client.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
      });
    });
  }

  return {
    configured: Boolean(baseUrl) || required,
    skip: baseUrl || required
      ? false
      : `no database configured: set ${TEST_DATABASE_VARIABLE} or DATABASE_URL to run the database-backed assertions`,
    async schema() {
      if (!baseUrl) throw missing();
      const name = `tc_${slug}_${uniqueToken()}`;
      await withAdminClient(baseUrl, async (client) => {
        // The identifier is generated here from a slug and random bytes, so it never
        // carries a caller's text into SQL and never needs quoting.
        await client.query(`CREATE SCHEMA ${name}`);
      });
      live.add(name);
      let dropped: Promise<void> | null = null;
      return {
        url: connectionStringForSchema(baseUrl, name),
        name,
        drop: () => {
          if (!dropped) {
            live.delete(name);
            dropped = withAdminClient(baseUrl, async (client) => {
              await client.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
            });
          }
          return dropped;
        },
      };
    },
  };
}
