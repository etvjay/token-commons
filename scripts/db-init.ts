/**
 * The one database step a deployment runs: apply the schema, then seed the
 * captured dataset exactly once.
 *
 * Invoked by `deploy/deploy.sh` through `docker compose --profile tools run
 * --rm tools` (package script `db:init`), so it always runs beside the database
 * on the compose network with the same environment the app gets.
 *
 * Three guarantees, each visible in the output:
 *
 *   1. The schema is applied with every statement `CREATE ... IF NOT EXISTS`, so
 *      running this on an already-migrated database changes nothing and two
 *      concurrent deploys cannot collide.
 *   2. Seeding happens only when the database holds no tokens and no seed marker
 *      exists. A second deploy therefore touches no row. A database that already
 *      holds tokens without a marker (a restore) is never wiped: the marker is
 *      recorded and the seed is skipped, because truncating someone's data as a
 *      side effect of a deploy is not a decision this script may take.
 *   3. Before and after every decision it prints row counts and an id checksum
 *      per table, so "the second deploy changed nothing" is a measurement rather
 *      than a claim.
 *
 * Run: npm run db:init
 *
 * This is the only command that takes a blank database to a seeded one. Two
 * neighbours do different jobs and are not alternatives: `npm run db:migrate`
 * applies the schema alone, inside a transaction under an advisory lock, for a
 * deployment whose app role has no `CREATE`; `npm run db:load-capture` rewrites the
 * captured market rows in place on a database that already holds real accounts.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";
import { config as loadEnv } from "dotenv";
import { connectionOptions } from "../lib/db";
import { decideSeed, describeSeedDecision } from "../lib/deploy-guard";
import { applyMigrations } from "../lib/db";

loadEnv();

const SCHEMA_PATH = path.join(process.cwd(), "lib", "schema.sql");

/** Tables the seed owns, in a stable order, for the count and checksum report. */
const TABLES = [
  "accounts",
  "wallet_identities",
  "tokens",
  "market_snapshots",
  "pool_snapshots",
  "token_events",
  "token_profiles",
  "takes",
  "take_evidence",
  "take_endorsements",
  "take_challenges",
  "take_evaluations",
  "agent_runs",
] as const;

type Snapshot = { counts: Record<string, number>; checksums: Record<string, string> };

function connectionString(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set; the deploy step needs the same variable the app gets");
  return url;
}

async function connect(): Promise<Client> {
  // `connectionOptions` is the one place TLS is decided, so this step verifies the
  // database's certificate exactly the way the app does. It matters off the compose
  // network, where `sslmode=verify-ca` and `DATABASE_SSL_CA` are in play.
  const client = new Client({ ...connectionOptions(connectionString()), connectionTimeoutMillis: 15_000 });
  await client.connect();
  return client;
}

/** Row counts, plus an md5 of the sorted ids, so a reseed is distinguishable. */
async function measure(client: Client): Promise<Snapshot> {
  const counts: Record<string, number> = {};
  const checksums: Record<string, string> = {};
  for (const table of TABLES) {
    const column = await client.query<{ one: number }>(
      "SELECT 1 AS one FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'id'",
      [table],
    );
    const hasId = column.rows.length > 0;
    // Only tables with an `id` column can be digested by id; the rest report a
    // count alone, which is named as such rather than shown as a blank digest.
    const res = await client.query<{ n: string; digest: string | null }>(
      hasId
        ? `SELECT COUNT(*)::text AS n, md5(COALESCE(string_agg(id, ',' ORDER BY id), '')) AS digest FROM ${table}`
        : `SELECT COUNT(*)::text AS n, NULL::text AS digest FROM ${table}`,
    );
    const row = res.rows[0];
    counts[table] = Number(row?.n ?? "0");
    checksums[table] = hasId ? String(row?.digest ?? "") : "";
  }
  return { counts, checksums };
}

function report(label: string, s: Snapshot): void {
  const pairs = TABLES.map((t) => `${t}=${s.counts[t]}`).join(" ");
  console.log(`db-init: ${label} rows ${pairs}`);
  const digests = TABLES.filter((t) => s.checksums[t]).map((t) => `${t}=${s.checksums[t]!.slice(0, 12)}`);
  if (digests.length) console.log(`db-init: ${label} id-digest ${digests.join(" ")}`);
}

async function main(): Promise<void> {
  const schema = readFileSync(SCHEMA_PATH, "utf8");

  let client = await connect();
  try {
    await client.query(schema);
    await client.query(
      `CREATE TABLE IF NOT EXISTS deploy_state (
         key        text PRIMARY KEY,
         value      jsonb NOT NULL,
         updated_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    console.log("db-init: schema applied (every statement is CREATE ... IF NOT EXISTS)");

    // `lib/schema.sql` is also loaded into pg-mem by the unit suite, so it can only
    // hold SQL a test database understands. Anything PostgreSQL-only (the full text
    // search indexes) lives in `lib/migrations/`, and a deploy that skipped them
    // would serve a database without a search index. Same runner the app uses.
    const migrated = await applyMigrations(client);
    console.log(
      migrated.length > 0
        ? `db-init: migrations applied ${migrated.join(", ")}`
        : "db-init: migrations applied (none pending)",
    );

    const before = await measure(client);
    report("before", before);

    const marker = await client.query<{ value: unknown }>(
      "SELECT value FROM deploy_state WHERE key = 'seeded_at'",
    );
    const tokens = before.counts.tokens ?? 0;
    const decision = decideSeed({ hasMarker: marker.rows.length > 0, tokenCount: tokens });
    console.log(`db-init: ${describeSeedDecision(decision, tokens)}`);

    if (!decision.seed) {
      if (decision.reason === "pre-existing") {
        // Keep the rows and say so: truncating what someone else wrote is not a
        // decision a deploy may take.
        await client.query(
          "INSERT INTO deploy_state (key, value) VALUES ('seeded_at', $1::jsonb) ON CONFLICT (key) DO NOTHING",
          [JSON.stringify({ at: new Date().toISOString(), source: "pre-existing", counts: before.counts })],
        );
      } else if (marker.rows.length > 0) {
        console.log(`db-init: marker ${JSON.stringify(marker.rows[0].value)}`);
      }
      await client.end();
      return;
    }

    await client.end();
    client = await connect();

    // Seed in its own process: a seed failure must fail this step loudly, and one
    // `process.exit` from the seed should not be able to look like success here.
    console.log("db-init: database is empty, seeding the captured dataset (this takes a minute)");
    const seed = spawnSync("npm", ["run", "seed"], { stdio: "inherit", env: process.env });
    if (seed.status !== 0) {
      throw new Error(`seed exited with status ${seed.status ?? "signal " + String(seed.signal)}`);
    }

    const after = await measure(client);
    report("after", after);
    if ((after.counts.tokens ?? 0) === 0) {
      throw new Error("the seed reported success but wrote no tokens; refusing to record a seed marker");
    }

    await client.query(
      "INSERT INTO deploy_state (key, value) VALUES ('seeded_at', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()",
      [JSON.stringify({ at: new Date().toISOString(), source: "seed", counts: after.counts })],
    );
    console.log("db-init: seed marker recorded; later deploys will skip the seed");
  } finally {
    await client.end().catch(() => {});
  }
}

main().catch((e) => {
  console.error(`db-init failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
