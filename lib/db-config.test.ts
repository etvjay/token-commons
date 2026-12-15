import assert from "node:assert/strict";
import { test } from "node:test";
import {
  autoMigrate,
  databaseHost,
  isLoopbackHost,
  isServerless,
  poolLimits,
  readCertificate,
  resolveTls,
  splitTlsParams,
  type DatabaseEnv,
} from "./db-config";

/**
 * The connection rules, tested without a database.
 *
 * Two of them are load bearing for a deployment and both are easy to get wrong in
 * a way that looks fine until an operator tries it:
 *
 *   - a `sslmode` an operator wrote into the connection string has to mean what
 *     libpq means, because that is the table in the manual they read;
 *   - a production process must not quietly open a plaintext connection to a
 *     database on the public internet.
 *
 * The driver's own merge order is why this module builds the `ssl` object itself:
 * `pg` spreads the parsed connection string over the config, so an explicit `ssl`
 * is replaced by whatever the URL said.
 */

const noFiles = { exists: () => false, read: () => "" };

function tls(env: DatabaseEnv) {
  return resolveTls(env, noFiles);
}

const PEM = ["-----BEGIN CERTIFICATE-----", "MIIB", "-----END CERTIFICATE-----", ""].join("\n");

test("the connection string handed to pg has the ssl parameters removed and nothing else touched", () => {
  const split = splitTlsParams("postgresql://u:p%40ss@db.internal:5432/tc?sslmode=verify-ca&sslrootcert=/tmp/ca.pem&application_name=tc");
  assert.equal(split.sslmode, "verify-ca");
  assert.equal(split.connectionString, "postgresql://u:p%40ss@db.internal:5432/tc?application_name=tc");

  const bare = splitTlsParams("postgresql://u:p@db.internal/tc");
  assert.equal(bare.sslmode, null);
  assert.equal(bare.connectionString, "postgresql://u:p@db.internal/tc");

  // Only the parameters this module owns are removed, and the head is byte for
  // byte what the operator wrote, so an escaped password survives.
  const onlyQuery = splitTlsParams("postgresql://u:p@h/db?sslmode=require");
  assert.equal(onlyQuery.connectionString, "postgresql://u:p@h/db");
});

test("pg's own ssl=true spelling is read as a request for a verified connection", () => {
  assert.equal(splitTlsParams("postgresql://u:p@h/db?ssl=true").sslmode, "verify-full");
});

test("the host is read out of the authority, including IPv6 and a socket", () => {
  assert.equal(databaseHost("postgresql://u:p@db.internal:5432/tc"), "db.internal");
  assert.equal(databaseHost("postgresql://u:p@db.internal/tc"), "db.internal");
  assert.equal(databaseHost("postgresql://u:p@[::1]:5432/tc"), "[::1]");
  assert.equal(databaseHost("postgresql:///tc"), null);
  assert.equal(databaseHost("postgresql://u:p@/tc"), null);

  for (const host of ["localhost", "127.0.0.1", "::1", "[::1]"]) {
    assert.equal(isLoopbackHost(host), true, `${host} is loopback`);
  }
  assert.equal(isLoopbackHost("db.internal"), false);
  assert.equal(isLoopbackHost(null), true, "a Unix socket is not a network hop");
});

test("no sslmode on a loopback host is a plaintext local connection", () => {
  const r = tls({ DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/tc", NODE_ENV: "production" });
  assert.equal(r.ssl, false);
  assert.equal(r.mode, "off");
  assert.equal(r.warning, null);
});

test("no sslmode anywhere else is refused in production, and names the fix", () => {
  assert.throws(
    () => tls({ DATABASE_URL: "postgresql://u:p@db.example.com:5432/tc", NODE_ENV: "production" }),
    /would be reached without TLS[\s\S]*sslmode=verify-ca|would be reached without TLS[\s\S]*sslmode=require/,
  );
  // The same URL outside production is allowed, so a local checkout against a
  // container on a docker network still runs.
  const dev = tls({ DATABASE_URL: "postgresql://u:p@db:5432/tc", NODE_ENV: "development" });
  assert.equal(dev.ssl, false);
});

test("sslmode=disable is refused in production unless the operator says DATABASE_TLS=off", () => {
  const url = "postgresql://u:p@db.example.com:5432/tc?sslmode=disable";
  assert.throws(() => tls({ DATABASE_URL: url, NODE_ENV: "production" }), /DATABASE_TLS=off/);

  const forced = tls({ DATABASE_URL: url, NODE_ENV: "production", DATABASE_TLS: "off" });
  assert.equal(forced.ssl, false);
  assert.equal(forced.mode, "off");
  assert.match(forced.warning ?? "", /unencrypted/);
});

test("sslmode=require encrypts but does not verify, and says so", () => {
  const r = tls({ DATABASE_URL: "postgresql://u:p@db.example.com/tc?sslmode=require", NODE_ENV: "production" });
  assert.notEqual(r.ssl, false);
  assert.equal(r.ssl === false ? null : r.ssl.rejectUnauthorized, false);
  assert.equal(r.verified, false);
  assert.match(r.warning ?? "", /not checked/);
});

test("sslmode=verify-ca verifies the chain against the supplied CA and skips the hostname", () => {
  const r = resolveTls(
    { DATABASE_URL: "postgresql://u:p@db.example.com/tc?sslmode=verify-ca", NODE_ENV: "production", DATABASE_SSL_CA: PEM },
    noFiles,
  );
  assert.equal(r.verified, true);
  assert.equal(r.warning, null);
  if (r.ssl === false) throw new Error("expected TLS");
  assert.equal(r.ssl.ca, PEM.trim());
  assert.equal(r.ssl.rejectUnauthorized, true);
  // libpq's verify-ca does not check the name, which is what makes it usable with
  // a certificate issued for an internal name behind a proxy.
  assert.equal(typeof r.ssl.checkServerIdentity, "function");
  assert.equal(r.ssl.checkServerIdentity?.(), undefined);
});

test("sslmode=verify-ca without a CA is refused rather than downgraded", () => {
  assert.throws(
    () => tls({ DATABASE_URL: "postgresql://u:p@db.example.com/tc?sslmode=verify-ca", NODE_ENV: "production" }),
    /needs the certificate to verify/,
  );
});

test("sslmode=verify-full verifies the name as well", () => {
  const r = resolveTls(
    { DATABASE_URL: "postgresql://u:p@db.example.com/tc?sslmode=verify-full", DATABASE_SSL_CA: PEM },
    noFiles,
  );
  if (r.ssl === false) throw new Error("expected TLS");
  assert.equal(r.ssl.rejectUnauthorized, true);
  assert.equal(r.ssl.checkServerIdentity, undefined);
  assert.match(String(r.mode), /verify-full/);
});

test("an unknown sslmode is refused, and prefer is named as the one that is not supported", () => {
  assert.throws(() => tls({ DATABASE_URL: "postgresql://u:p@h/tc?sslmode=bogus" }), /sslmode=bogus/);
  assert.throws(() => tls({ DATABASE_URL: "postgresql://u:p@h/tc?sslmode=prefer" }), /prefer is refused on purpose/);
});

test("a certificate arrives as PEM, as an escaped single-line PEM, or as a path", () => {
  const escaped = PEM.replace(/\n/g, "\\n");
  assert.equal(readCertificate(escaped, () => false, () => "")?.trim(), PEM.trim());
  assert.equal(readCertificate("/etc/ssl/ca.pem", (p) => p === "/etc/ssl/ca.pem", () => "FILE"), "FILE");
  assert.equal(readCertificate(undefined, () => false, () => ""), undefined);
  assert.throws(() => readCertificate("not a certificate", () => false, () => ""), /neither PEM text/);
});

test("a serverless process gets a small pool with short timeouts, a server keeps the larger one", () => {
  const lambda = poolLimits({ VERCEL: "1", NODE_ENV: "production" });
  assert.equal(isServerless({ VERCEL: "1" }), true);
  assert.equal(isServerless({ AWS_LAMBDA_FUNCTION_NAME: "fn" }), true);
  assert.equal(isServerless({ TOKEN_COMMONS_SERVERLESS: "1" }), true);
  assert.equal(lambda.max, 2);
  assert.equal(lambda.idleTimeoutMillis, 5_000);
  assert.equal(lambda.connectionTimeoutMillis, 5_000);
  assert.equal(lambda.allowExitOnIdle, true);
  assert.ok(lambda.statementTimeoutMs < 10_000, "a statement must not outlive the function that issued it");
  assert.ok(lambda.queryTimeoutMs > lambda.statementTimeoutMs, "the query budget outlasts the statement budget, so the statement error is the one reported");

  const server = poolLimits({ NODE_ENV: "production" });
  assert.equal(isServerless({ NODE_ENV: "production" }), false);
  assert.equal(server.max, 10);
  assert.equal(server.idleTimeoutMillis, 30_000);
  assert.equal(server.allowExitOnIdle, false);
  assert.ok(server.max > lambda.max, "the many-instance platform is the one that needs the smaller ceiling");
});

test("the pool ceiling comes from the environment when it is set, and is ignored when it is not a ceiling", () => {
  assert.equal(poolLimits({ VERCEL: "1", TOKEN_COMMONS_DB_POOL_MAX: "1" }).max, 1);
  assert.equal(poolLimits({ VERCEL: "1", TOKEN_COMMONS_DB_POOL_MAX: "3" }).max, 3, "an operator behind a pooler may raise it");
  assert.equal(poolLimits({ VERCEL: "1", TOKEN_COMMONS_DB_POOL_MAX: "nonsense" }).max, 2);
  assert.equal(poolLimits({ VERCEL: "1", TOKEN_COMMONS_DB_POOL_MAX: "0" }).max, 2);
  assert.equal(poolLimits({ TOKEN_COMMONS_DB_POOL_MAX: "4" }).max, 4, "the same variable applies to a long lived server");
  assert.equal(poolLimits({}).max, 10);
});

test("applying the schema on first use is on by default and off only when asked", () => {
  assert.equal(autoMigrate({}), true);
  assert.equal(autoMigrate({ TOKEN_COMMONS_AUTO_MIGRATE: "" }), true);
  for (const off of ["off", "0", "false", "no", "OFF"]) {
    assert.equal(autoMigrate({ TOKEN_COMMONS_AUTO_MIGRATE: off }), false, `${off} disables it`);
  }
  assert.equal(autoMigrate({ TOKEN_COMMONS_AUTO_MIGRATE: "yes" }), true);
});
