import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

/**
 * Guards on the deployment artefacts themselves.
 *
 * These are static reads, and that is deliberate: the rules they hold are the
 * ones a future edit is most likely to break silently. A published database port
 * or an environment file copied into an image layer produces a working deploy
 * and a security defect at the same time, so the check lives beside the tests
 * rather than in a reviewer's memory.
 */

const root = process.cwd();
const composeText = readFileSync(path.join(root, "docker-compose.yml"), "utf8");
const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");
const nextConfig = readFileSync(path.join(root, "next.config.ts"), "utf8");
const dockerignore = readFileSync(path.join(root, ".dockerignore"), "utf8");

/** The indented block for one service, from `services:` to the next top-level key. */
function serviceBlock(text: string, name: string): string {
  const lines = text.split("\n");
  const servicesAt = lines.findIndex((l) => l.trim() === "services:" && !l.startsWith(" "));
  assert.ok(servicesAt >= 0, "docker-compose.yml has a services: key");
  const end = lines.findIndex(
    (l, i) => i > servicesAt && /^[a-zA-Z]/.test(l) && l.trim().endsWith(":"),
  );
  const section = lines.slice(servicesAt + 1, end === -1 ? undefined : end);
  const start = section.findIndex((l) => new RegExp(`^  ${name}:\\s*$`).test(l));
  assert.ok(start >= 0, `docker-compose.yml defines the ${name} service`);
  const rest = section.slice(start + 1);
  const nextService = rest.findIndex((l) => /^  [a-zA-Z0-9_-]+:\s*$/.test(l));
  return (nextService === -1 ? rest : rest.slice(0, nextService)).join("\n");
}

/**
 * The database publishes its port, and every part of why that is safe is in this
 * one tracked file. It used to be the opposite rule ("no published port") held by
 * this test, and the Vercel deployment needed the port, so the settings lived in a
 * host-local override that a redeploy silently dropped. These assertions replace
 * that one with the arrangement that actually ships.
 */
test("the database publishes 5432 because the Vercel deployment reaches it over the internet", () => {
  const db = serviceBlock(composeText, "db");
  assert.match(db, /^\s+ports:/m, "the db service publishes a port");
  assert.match(db, /- "\$\{DB_PORT:-5432\}:5432"/, "the published port is the database port");
  assert.match(composeText, /DB_PORT/, "the port can be moved without editing the file");
});

test("the database serves TLS with a named certificate from certs/", () => {
  const db = serviceBlock(composeText, "db");
  assert.match(db, /^\s+- ssl=on$/m, "ssl=on is a server flag, not an image default");
  assert.match(db, /ssl_cert_file=\/certs\//, "the certificate is mounted, not baked in");
  assert.match(db, /ssl_key_file=\/certs\//, "the key is mounted, not baked in");
  assert.match(db, /listen_addresses=\*/, "the server accepts the published connection");
  assert.match(db, /- \.\/certs:\/certs:ro/, "certs/ is mounted read only");
});

test("the database acl is a tracked file, and it requires TLS off loopback", () => {
  const db = serviceBlock(composeText, "db");
  assert.match(db, /hba_file=\/etc\/token-commons\/pg_hba\.conf/, "a non-default hba file is selected");
  assert.match(db, /- \.\/deploy\/postgres\/pg_hba\.conf:/, "it is mounted from the repository");

  const hba = readFileSync(path.join(root, "deploy/postgres/pg_hba.conf"), "utf8");
  const rules = hba
    .split("\n")
    .map((l) => l.trim().replace(/\s+/g, " "))
    .filter((l) => /^(local|host|hostssl)\s/.test(l));

  // Loopback is allowed in plaintext; everything else has to be TLS.
  assert.ok(rules.some((r) => /^host\s+all\s+all\s+127\.0\.0\.1\/32\s+scram-sha-256$/.test(r)));
  assert.ok(rules.some((r) => /^hostssl\s+all\s+all\s+0\.0\.0\.0\/0\s+scram-sha-256$/.test(r)));

  // A plaintext client must land on a reject, and the reject has to come after
  // the hostssl record for the same address or it would never be reached.
  const reject = rules.findIndex((r) => r === "host all all 0.0.0.0/0 reject");
  assert.ok(reject > 0, "a plaintext connection from anywhere is refused");
  assert.ok(
    rules.indexOf("hostssl all all 0.0.0.0/0 scram-sha-256") < reject,
    "the TLS record is matched before the reject",
  );
  assert.ok(
    !rules.some((r) => /^host\s+all\s+all\s+0\.0\.0\.0\/0\s+(trust|scram-sha-256|md5)$/.test(r)),
    "no record accepts a plaintext password from a non-loopback address",
  );
});

test("the app and the tools container reach the database over TLS too", () => {
  for (const name of ["app", "tools"]) {
    const block = serviceBlock(composeText, name);
    const url = block.split("\n").find((l) => l.includes("DATABASE_URL:"));
    assert.ok(url, `${name} builds a DATABASE_URL`);
    assert.match(url, /\?sslmode=require$/, `${name} asks for TLS on the private hop`);
  }
});

test("no key can reach a commit or an image", () => {
  assert.match(dockerignore, /^certs$/m, ".dockerignore keeps certs/ out of the build context");
  const gitignore = readFileSync(path.join(root, ".gitignore"), "utf8");
  assert.match(gitignore, /^certs\/$/m, ".gitignore keeps certs/ out of the repository");
  assert.ok(!composeText.includes("ca.key"), "the CA key is not mounted into any service");
});

test("the app is published on loopback only, never on every interface", () => {
  const app = serviceBlock(composeText, "app");
  const bindings = app.split("\n").filter((l) => /^\s+- "?[\d.]+:\$\{?APP_PORT/.test(l) || /\d+:\d+$/.test(l.trim()));
  assert.ok(bindings.length > 0, "the app publishes a port for the proxy to reach");
  for (const binding of bindings) {
    assert.match(binding, /127\.0\.0\.1:/, `binding must be loopback-bound: ${binding.trim()}`);
  }
});

test("the app waits for a healthy database and restarts on failure", () => {
  const app = serviceBlock(composeText, "app");
  assert.match(app, /condition: service_healthy/);
  assert.match(app, /restart: unless-stopped/);
  const db = serviceBlock(composeText, "db");
  assert.match(db, /pg_isready/, "the database reports its own health");
  assert.match(db, /restart: unless-stopped/);
});

test("the database network has no route off the host, and the publish has its own network", () => {
  assert.match(composeText, /internal:\s*\n?\s*internal:\s*true/);
  const db = serviceBlock(composeText, "db");
  // Docker refuses to publish a port for a container that is attached to an
  // internal network alone, so the service joins `edge` as well.
  assert.match(db, /^\s+- internal$/m);
  assert.match(db, /^\s+- edge$/m);
});

test("no environment file is copied into an image", () => {
  for (const pattern of [/^\.env$/m, /^\.env\.\*$/m]) {
    assert.match(dockerignore, pattern, ".dockerignore excludes every environment file");
  }
  assert.match(dockerignore, /!\.env\.example/, "the example file stays in the context for reference");
  assert.ok(!/COPY\s+(--\S+\s+)*\.env/.test(dockerfile), "Dockerfile never copies .env");
  assert.match(dockerfile, /rm -f \.next\/standalone\/\.env/, "a build-produced .env is deleted from the output");
});

test("the runtime image runs as a non-root user with NODE_ENV=production", () => {
  const runner = dockerfile.slice(dockerfile.indexOf(" AS runner"));
  assert.match(runner, /NODE_ENV=production/);
  assert.match(runner, /^USER nextjs$/m);
  assert.match(runner, /^HEALTHCHECK/m, "the container reports its own health");
});

test("the image ships the traced standalone server, not a toolchain install", () => {
  assert.match(nextConfig, /output:\s*"standalone"/);
  const runner = dockerfile.slice(dockerfile.indexOf(" AS runner"));
  assert.match(runner, /COPY --from=builder[^\n]*\.next\/standalone/);
  assert.ok(!/npm ci|npm install/.test(runner), "no dependency install in the runtime layer");
  assert.match(runner, /lib\/schema\.sql/, "lib/db.ts reads the schema from disk at runtime");
});
