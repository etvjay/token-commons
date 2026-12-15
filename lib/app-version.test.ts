import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveAppVersion, type ReadFile } from "./app-version";

/**
 * `/api/health` reports this string, and a deploy gate reads it. It must name
 * the code that is running, and it must say "unknown" rather than invent one.
 */

function reader(files: Record<string, string>): ReadFile {
  return (p) => {
    if (p in files) return files[p];
    throw new Error(`ENOENT: ${p}`);
  };
}

const cwd = "/app";
const noEnv: Record<string, string | undefined> = {};

test("APP_VERSION wins, so an operator can label a running container", () => {
  const v = resolveAppVersion({
    readFile: reader({ "/app/VERSION": "0.2.0\n", "/app/package.json": '{"version":"0.1.0"}' }),
    cwd,
    env: { APP_VERSION: "canary-7" },
  });
  assert.equal(v, "canary-7");
});

test("the VERSION file written at build time beats package.json", () => {
  const v = resolveAppVersion({
    readFile: reader({ "/app/VERSION": "0.1.0\n", "/app/package.json": '{"version":"9.9.9"}' }),
    cwd,
    env: noEnv,
  });
  assert.equal(v, "0.1.0");
});

test("an unbuilt checkout still answers from package.json", () => {
  const v = resolveAppVersion({
    readFile: reader({ "/app/package.json": '{"name":"token-commons","version":"0.1.0"}' }),
    cwd,
    env: noEnv,
  });
  assert.equal(v, "0.1.0");
});

test("nothing readable is reported as unknown, never guessed", () => {
  assert.equal(resolveAppVersion({ readFile: reader({}), cwd, env: noEnv }), "unknown");
  assert.equal(
    resolveAppVersion({ readFile: reader({ "/app/package.json": "{not json" }), cwd, env: noEnv }),
    "unknown",
  );
  assert.equal(
    resolveAppVersion({ readFile: reader({ "/app/package.json": '{"version":""}' }), cwd, env: noEnv }),
    "unknown",
  );
});

test("an empty VERSION file falls through instead of reporting a blank version", () => {
  const v = resolveAppVersion({
    readFile: reader({ "/app/VERSION": "\n", "/app/package.json": '{"version":"0.1.0"}' }),
    cwd,
    env: noEnv,
  });
  assert.equal(v, "0.1.0");
});

test("a relative cwd and a trailing separator resolve the same files", () => {
  const v = resolveAppVersion({
    readFile: reader({ "/app/VERSION": "1.2.3" }),
    cwd: "/app/",
    env: { APP_VERSION: "" },
  });
  assert.equal(v, "1.2.3");
});
