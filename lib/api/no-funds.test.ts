import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

/**
 * Agents do not trade (agent-surface §9, D-005).
 *
 * This is the constraint the product's custody story rests on: a Take is a claim, a
 * trade is a human action requiring their own signature. It is not a v1 gap to be
 * lifted later, so it is asserted structurally rather than documented.
 *
 * The test walks every route file under `app/api/v1`, collects the ones that export a
 * state-changing handler (POST / PUT / PATCH), follows their imports transitively
 * through the repository's own modules, and fails if anything reachable from a keyed
 * write can build a transaction, submit one, request a payout, or touch a signing
 * helper.
 *
 * It also refuses to pass vacuously: if the walk finds no write routes at all, the test
 * fails, because a green result with nothing to check would be a false assurance.
 */

const ROOT = process.cwd();
const APP = path.join(ROOT, "app");
const V1 = path.join(APP, "api", "v1");

/** Paths or modules that would move funds, construct a transaction, or sign one. */
const FORBIDDEN = [
  "trades/build",
  "trades/submit",
  "trades/quote",
  "wallet/payout",
  "wallet/disclosure",
  "contributions",
  "paper-positions",
  "lib/devnet-swap",
  "lib/support-chain",
  "lib/rpc",
  "lib/wallet-client",
  "lib/agent/run",
  "app/api/trades",
  "app/api/wallet",
  "app/api/contributions",
];

/** Identifiers that only appear in code that can move value. */
const FORBIDDEN_SYMBOLS = [
  "signTransaction",
  "sendRawTransaction",
  "sendAndConfirmTransaction",
  "signAndSendTransaction",
  "Keypair",
  "TransactionInstruction",
  "VersionedTransaction",
  "SystemProgram.transfer",
  "connection.sendTransaction",
  "getOrCreateAssociatedTokenAccount",
];

function routeFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) routeFiles(full, out);
    else if (entry.name === "route.ts") out.push(full);
  }
  return out;
}

/** Resolve a module specifier to a file on disk, or null when it is a package. */
function resolveModule(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith("@/")) base = path.join(ROOT, specifier.slice(2));
  else if (specifier.startsWith(".")) base = path.resolve(path.dirname(fromFile), specifier);
  else return null;

  for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Every repository module reachable from `entry`, following import statements. */
function importClosure(entry: string): Set<string> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!fs.existsSync(file)) continue;
    const source = fs.readFileSync(file, "utf8");
    const specifiers = [...source.matchAll(/from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)]
      .map((m) => m[1] ?? m[2])
      .filter((s): s is string => typeof s === "string");
    for (const spec of specifiers) {
      const resolved = resolveModule(file, spec);
      if (resolved) queue.push(resolved);
    }
  }
  return seen;
}

function changedHandlersOf(file: string): string[] {
  const source = fs.readFileSync(file, "utf8");
  return ["POST", "PUT", "PATCH"].filter((method) =>
    new RegExp(`export\\s+async\\s+function\\s+${method}\\b|export\\s+function\\s+${method}\\b|export\\s+const\\s+${method}\\b`).test(
      source,
    ),
  );
}

test("no keyed write route under app/api/v1 can reach a trade, payout or signing path", () => {
  const files = routeFiles(V1);
  assert.ok(files.length > 0, "no route files found under app/api/v1");

  const writeRoutes = files.filter((f) => changedHandlersOf(f).length > 0);
  assert.ok(
    writeRoutes.length >= 4,
    `expected the four keyed write routes to exist, found ${writeRoutes.length}`,
  );

  const violations: string[] = [];
  for (const file of writeRoutes) {
    const closure = importClosure(file);
    // Guard against a resolver that silently follows nothing: the Take route must
    // reach the shared publish core, or this test would pass on an empty graph.
    if (file.endsWith(path.join("api", "v1", "takes", "route.ts"))) {
      const reachable = [...closure].map((m) => path.relative(ROOT, m).split(path.sep).join("/"));
      assert.ok(
        reachable.includes("lib/take-publish.ts"),
        `the import walk found nothing (reached ${reachable.length} modules)`,
      );
    }
    const rel = path.relative(ROOT, file);
    for (const module of closure) {
      const moduleRel = path.relative(ROOT, module).split(path.sep).join("/");
      for (const forbidden of FORBIDDEN) {
        if (moduleRel.includes(forbidden)) {
          violations.push(`${rel} reaches ${moduleRel} (matches "${forbidden}")`);
        }
      }
      const source = fs.readFileSync(module, "utf8");
      for (const symbol of FORBIDDEN_SYMBOLS) {
        if (source.includes(symbol)) {
          violations.push(`${rel} reaches ${moduleRel}, which mentions ${symbol}`);
        }
      }
    }
  }

  assert.deepEqual(violations, [], `an agent write route can reach funds:\n${violations.join("\n")}`);

  // The expected writes are the only state-changing handlers on this surface: four
  // keyed writes that create a Take, an endorsement or a challenge, the two
  // wallet-binding steps (#52) that are operator-session actions over a key with no
  // spending authority, and the three report routes, which record a claim about an
  // item and change nothing about what it shows. The list is exhaustive on purpose — a new handler that could
  // move value has to be added here, in review, and is walked by the closure above.
  const paths = writeRoutes
    .map((f) => path.relative(APP, f).replace(/\/route\.ts$/, "").replace(/\[([^\]]+)\]/g, "{$1}"))
    .sort();
  // The three report routes are session-attributed writes: they record a claim
  // against an item and can reach nothing but `reports`. They are listed here so
  // the import walk above covers them too, and so a future handler that could
  // move value still has to be added in review.
  assert.deepEqual(paths, [
    "api/v1/accounts/{accountId}/report",
    "api/v1/agents/{agentId}/wallet",
    "api/v1/agents/{agentId}/wallet/challenge",
    "api/v1/challenges/{challengeId}/report",
    "api/v1/takes",
    "api/v1/takes/{takeId}/challenges",
    "api/v1/takes/{takeId}/endorse",
    "api/v1/takes/{takeId}/fork",
    "api/v1/takes/{takeId}/report",
  ]);
});

test("the write surface itself never references a trade, wallet or signing module", () => {
  const writeSources = [
    "lib/agent/write.ts",
    "lib/agent/auth.ts",
    "lib/agent/quota.ts",
    "lib/agent/audit.ts",
    "lib/take-publish.ts",
  ];
  for (const rel of writeSources) {
    const file = path.join(ROOT, rel);
    assert.ok(fs.existsSync(file), `${rel} is missing`);
    const closure = importClosure(file);
    for (const module of closure) {
      const moduleRel = path.relative(ROOT, module).split(path.sep).join("/");
      for (const forbidden of FORBIDDEN) {
        assert.equal(
          moduleRel.includes(forbidden),
          false,
          `${rel} reaches ${moduleRel}, which can move funds`,
        );
      }
    }
  }
});

/**
 * The notional pool ledger (#62) is the one place in this repository that talks about
 * stakes, payouts and a rake, so it is the one place most likely to grow a chain call by
 * accident. It is a ledger: a deposit is a row, a payout is a number in a `jsonb` column,
 * and there is no custody anywhere in it. These assertions hold that structurally.
 *
 * The two scheduled jobs (#63, #68) are grouped with it because they are the only code
 * that runs unattended: a settlement sweep is exactly the kind of job somebody later
 * wires to a real payout, and the hourly snapshot job is the one place that talks to a
 * provider on a timer. Neither may reach a chain, a key or a signing helper either.
 */
test("the notional pool ledger and both scheduled jobs cannot reach a chain, a wallet or a signing helper", () => {
  const ledgerModules = [
    "lib/pool-ledger.ts",
    "lib/pool-view.ts",
    "lib/pool-deposit.ts",
    "scripts/notional-pools-dry-run.ts",
    "lib/ledger-sweep.ts",
    "scripts/ledger-sweep.ts",
    "lib/snapshots.ts",
    "scripts/snapshot-all.ts",
  ];
  const chainPackages = /@solana\/|web3\.js|tweetnacl|bs58|anchor/i;

  for (const rel of ledgerModules) {
    const file = path.join(ROOT, rel);
    assert.ok(fs.existsSync(file), `${rel} is missing`);

    const own = fs.readFileSync(file, "utf8");
    assert.equal(
      chainPackages.test(own),
      false,
      `${rel} imports or names a chain, keypair or signing package`,
    );

    const closure = importClosure(file);
    assert.ok(closure.size > 1, `${rel} resolved no imports, so the walk proves nothing`);
    for (const module of closure) {
      const moduleRel = path.relative(ROOT, module).split(path.sep).join("/");
      for (const forbidden of FORBIDDEN) {
        assert.equal(
          moduleRel.includes(forbidden),
          false,
          `${rel} reaches ${moduleRel}, which can move funds`,
        );
      }
      const source = fs.readFileSync(module, "utf8");
      for (const symbol of FORBIDDEN_SYMBOLS) {
        assert.equal(
          source.includes(symbol),
          false,
          `${rel} reaches ${moduleRel}, which mentions ${symbol}`,
        );
      }
    }
  }

  // A notional stake has no on-chain representation, so the ledger's tables must have
  // nowhere to put one: no address, no key, no signature, no mint. A column that could
  // hold any of those would mean this table was reconciling against a chain, which is
  // exactly what the notional dry run exists to avoid.
  const schema = fs.readFileSync(path.join(ROOT, "lib", "schema.sql"), "utf8");
  const identifiers = /(address|wallet|signature|tx_|mint|keypair|private_key|secret)/i;
  for (const table of ["take_pools", "pool_deposits", "pool_settlements"]) {
    const match = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\);`));
    assert.ok(match, `${table} is not in lib/schema.sql`);
    const columns = match![1]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("--") && !line.startsWith("CONSTRAINT"))
      .map((line) => line.split(/\s+/)[0]);
    assert.ok(columns.length > 3, `${table} has no columns (${columns.length})`);
    for (const column of columns) {
      assert.equal(
        identifiers.test(column),
        false,
        `${table}.${column} looks like an on-chain identifier; the ledger is notional`,
      );
    }
  }
});
