import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

/**
 * The deploy's TLS guard, and the parts of the deploy that have to stay in one
 * order.
 *
 * The guard exists because a redeploy once recreated the database with SSL off,
 * which took the Vercel data reads down while the site answered 200 to everyone
 * else. Nothing in the app's health check could see it, so the refusal has to
 * happen in the deploy and it has to happen before the app is touched.
 *
 * The decision is exercised through bash rather than reimplemented here: a test
 * that restates the rule can pass while the script disagrees with it. Each read
 * the guard makes is driven through the `--verdict` entry point, which takes the
 * three observations as arguments and needs no database.
 */

const root = process.cwd();
const guardPath = path.join(root, "deploy/check-db-tls.sh");
const deployScript = readFileSync(path.join(root, "deploy/deploy.sh"), "utf8");
const libScript = readFileSync(path.join(root, "deploy/lib.sh"), "utf8");

function verdict(showSsl: string, probeSsl: string, fingerprint: string) {
  return spawnSync("bash", [guardPath, "--verdict", showSsl, probeSsl, fingerprint], {
    cwd: root,
    encoding: "utf8",
  });
}

test("the guard passes only when the server, the session and the certificate all agree", () => {
  const ok = verdict("on", "t", "match");
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /ssl=on/);
  assert.match(ok.stdout, /certificate matches/);
});

test("ssl=off inside the container fails the deploy, whatever the port says", () => {
  // This is the exact state the redeploy produced: the published port still
  // answers, so a connection test alone would pass.
  const off = verdict("off", "t", "match");
  assert.equal(off.status, 1);
  assert.match(off.stderr, /ssl=off/);
  assert.match(off.stderr, /not serving TLS/);
  assert.doesNotMatch(off.stdout, /^ok:/m, "nothing is reported as ok");
});

test("an empty answer is treated as a failure, not as an absent check", () => {
  const empty = verdict("", "", "");
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /<empty>/);
});

test("a session that was not encrypted fails even when the server has TLS on", () => {
  const plaintext = verdict("on", "f", "match");
  assert.equal(plaintext.status, 1);
  assert.match(plaintext.stderr, /not in a TLS session/);
});

test("a certificate that is not the one this checkout deploys fails", () => {
  const other = verdict("on", "t", "mismatch");
  assert.equal(other.status, 1);
  assert.match(other.stderr, /does not match the one this checkout deploys/);

  const unreadable = verdict("on", "t", "unavailable");
  assert.equal(unreadable.status, 1);
});

test("the deploy refuses before it builds or restarts anything", () => {
  const dbUp = deployScript.indexOf("compose up -d db");
  const guard = deployScript.indexOf("deploy/check-db-tls.sh");
  const build = deployScript.indexOf("compose build app");
  const appUp = deployScript.lastIndexOf("--force-recreate app");

  assert.ok(dbUp > 0, "the database is started by the deploy");
  assert.ok(guard > dbUp, "the guard runs after the database is up");
  assert.ok(guard < build, "the guard runs before the image is built");
  assert.ok(guard < appUp, "the guard runs before the app is restarted");
  assert.match(
    deployScript.slice(guard, build),
    /die "/,
    "a failed guard ends the deploy instead of continuing",
  );
  // The running app is put on the new environment immediately after the guard,
  // before the build, because that environment is what the database's acl now
  // requires. Without this the old container reads plaintext into a reject for
  // the length of the build.
  const earlyAppUp = deployScript.indexOf("--force-recreate app");
  assert.ok(earlyAppUp > guard && earlyAppUp < build);
  assert.match(deployScript.slice(guard, build), /--no-build --force-recreate app/);
});

test("the deploy names a missing certificate instead of starting a database that cannot", () => {
  assert.match(deployScript, /require_database_certificates/);
  const check = deployScript.indexOf("require_database_certificates");
  assert.ok(check >= 0 && check < deployScript.indexOf("compose up -d db"));
  assert.match(libScript, /certs\/\$cert/);
  assert.match(libScript, /bash deploy\/certs\.sh/, "the failure names the command that fixes it");
});

test("the certificate script enforces the mode and owner PostgreSQL requires", () => {
  const certs = readFileSync(path.join(root, "deploy/certs.sh"), "utf8");
  assert.match(certs, /POSTGRES_UID="\$\{POSTGRES_UID:-70\}"/, "postgres:16-alpine runs as uid 70");
  assert.match(certs, /chown "\$POSTGRES_UID:\$POSTGRES_GID" "\$SRV_KEY"/);
  assert.match(certs, /chmod 0600 "\$SRV_KEY"/);
  assert.match(certs, /chmod 0600 "\$CA_KEY"/);
  assert.match(certs, /IP:127\.0\.0\.1/, "the guard probes loopback, so the certificate names it");
});

test("bootstrap leaves a new host with a certificate, so the first deploy can run", () => {
  const bootstrap = readFileSync(path.join(root, "deploy/bootstrap.sh"), "utf8");
  assert.match(bootstrap, /bash "\$APP_DIR\/deploy\/certs\.sh"/);
  assert.match(bootstrap, /DB_TLS_HOSTNAME/);
  const certsAt = bootstrap.indexOf("deploy/certs.sh");
  const deployAt = bootstrap.indexOf("bash deploy/deploy.sh");
  assert.ok(certsAt >= 0 && deployAt > certsAt, "the certificate exists before the deploy");
});
