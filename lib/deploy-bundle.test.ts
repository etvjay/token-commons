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

test("the database publishes no port at all", () => {
  const db = serviceBlock(composeText, "db");
  assert.ok(!/^\s+ports:/m.test(db), "the db service must not have a ports: key");
  assert.ok(!db.includes("5432:"), "no host-side binding of 5432");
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

test("the database network has no route off the host", () => {
  assert.match(composeText, /internal:\s*\n?\s*internal:\s*true/);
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
