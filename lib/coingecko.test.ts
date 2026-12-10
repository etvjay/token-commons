import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildCoinGeckoHeaders,
  resolveCoinGeckoConfig,
  type CoinGeckoConfig,
} from "./coingecko";

/**
 * Tests for the one decision that a wrong pairing makes expensive: which host a
 * CoinGecko call goes to, and which auth header (if any) it carries.
 *
 * A Pro/Analyst key sent to the demo host — or a demo key to the Pro host — comes
 * back as a 401 indistinguishable from a bad key. So these assert the pairing,
 * not a string snapshot: plan decides host and header together, and no key ever
 * produces an auth header.
 *
 * Keys below are obviously fake. Nothing here talks to the network.
 */

const DEMO_HOST = "https://api.coingecko.com/api/v3";
const PRO_HOST = "https://pro-api.coingecko.com/api/v3";

const FAKE_KEY = "cg_test_key_0000000000";

function env(over: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    COINGECKO_PLAN: undefined,
    COINGECKO_BASE_URL: undefined,
    COINGECKO_API_KEY: undefined,
    ...over,
  };
}

/** Auth keys present on a header map (accept et al. excluded). */
function authKeys(headers: Record<string, string>): string[] {
  return Object.keys(headers).filter((k) => k.toLowerCase().includes("api-key"));
}

/* ---------------------------------------------------------------- plan -> host */

test("plan pro maps to the Pro host and the Pro auth header", () => {
  const c = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: "pro" }));
  assert.equal(c.plan, "pro");
  assert.equal(c.baseUrl, PRO_HOST);
  assert.equal(c.authHeaderName, "x-cg-pro-api-key");
});

test("analyst and paid are accepted aliases for plan pro", () => {
  for (const alias of ["analyst", "paid", "PRO", "  Pro  "]) {
    const c = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: alias }));
    assert.equal(c.plan, "pro", `alias ${JSON.stringify(alias)} should mean pro`);
    assert.equal(c.baseUrl, PRO_HOST);
    assert.equal(c.authHeaderName, "x-cg-pro-api-key");
  }
});

test("plan demo maps to the demo host and the demo auth header", () => {
  const c = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: "demo" }));
  assert.equal(c.plan, "demo");
  assert.equal(c.baseUrl, DEMO_HOST);
  assert.equal(c.authHeaderName, "x-cg-demo-api-key");
});

test("an unset plan defaults to demo", () => {
  const c = resolveCoinGeckoConfig(env());
  assert.equal(c.plan, "demo");
  assert.equal(c.baseUrl, DEMO_HOST);
  assert.equal(c.authHeaderName, "x-cg-demo-api-key");
});

test("an unrecognised plan falls back to demo, never pro", () => {
  for (const raw of ["", "free", "enterprise", "prox"]) {
    const c = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: raw }));
    assert.equal(c.plan, "demo", `plan ${JSON.stringify(raw)} should default to demo`);
    assert.equal(c.baseUrl, DEMO_HOST);
  }
});

/* ------------------------------------------------------- base-url escape hatch */

test("COINGECKO_BASE_URL overrides the host but keeps the demo header", () => {
  const c = resolveCoinGeckoConfig(
    env({ COINGECKO_PLAN: "demo", COINGECKO_BASE_URL: "https://proxy.internal/cg" }),
  );
  assert.equal(c.baseUrl, "https://proxy.internal/cg");
  assert.equal(c.authHeaderName, "x-cg-demo-api-key");
});

test("COINGECKO_BASE_URL overrides the host but keeps the Pro header", () => {
  const c = resolveCoinGeckoConfig(
    env({ COINGECKO_PLAN: "pro", COINGECKO_BASE_URL: "https://proxy.internal/cg" }),
  );
  assert.equal(c.baseUrl, "https://proxy.internal/cg");
  assert.equal(c.authHeaderName, "x-cg-pro-api-key");
});

test("a blank COINGECKO_BASE_URL is ignored, not treated as the host", () => {
  const c = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: "pro", COINGECKO_BASE_URL: "   " }));
  assert.equal(c.baseUrl, PRO_HOST);
});

/* ---------------------------------------------------- header pairing (the fix) */

test("a Pro key is sent only under the Pro header, never the demo header", () => {
  const c = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: "pro" }));
  const h = buildCoinGeckoHeaders(c, env({ COINGECKO_PLAN: "pro", COINGECKO_API_KEY: FAKE_KEY }));
  assert.equal(h["x-cg-pro-api-key"], FAKE_KEY);
  assert.equal(h["x-cg-demo-api-key"], undefined);
  assert.deepEqual(authKeys(h), ["x-cg-pro-api-key"]);
});

test("a demo key is sent only under the demo header, never the Pro header", () => {
  const c = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: "demo" }));
  const h = buildCoinGeckoHeaders(c, env({ COINGECKO_PLAN: "demo", COINGECKO_API_KEY: FAKE_KEY }));
  assert.equal(h["x-cg-demo-api-key"], FAKE_KEY);
  assert.equal(h["x-cg-pro-api-key"], undefined);
  assert.deepEqual(authKeys(h), ["x-cg-demo-api-key"]);
});

test("no key at all yields no auth header, on either plan", () => {
  for (const plan of ["demo", "pro", undefined]) {
    const c = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: plan }));
    const h = buildCoinGeckoHeaders(c, env({ COINGECKO_PLAN: plan }));
    assert.deepEqual(authKeys(h), [], `plan ${plan} must not send an auth header without a key`);
    assert.deepEqual(h, { accept: "application/json" });
  }
});

test("a too-short key is dropped rather than sent", () => {
  const c = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: "pro" }));
  const h = buildCoinGeckoHeaders(c, env({ COINGECKO_PLAN: "pro", COINGECKO_API_KEY: "short" }));
  assert.deepEqual(authKeys(h), []);
});

test("the two auth headers are never present at the same time, any plan", () => {
  const plans = [undefined, "demo", "pro", "analyst", "paid", "nonsense"];
  for (const plan of plans) {
    for (const key of [undefined, FAKE_KEY]) {
      const c: CoinGeckoConfig = resolveCoinGeckoConfig(env({ COINGECKO_PLAN: plan }));
      const h = buildCoinGeckoHeaders(c, env({ COINGECKO_PLAN: plan, COINGECKO_API_KEY: key }));
      const present = authKeys(h);
      assert.ok(present.length <= 1, `plan ${plan} key ${!!key} produced ${present.join(",")}`);
      assert.notEqual(
        h["x-cg-pro-api-key"] !== undefined && h["x-cg-demo-api-key"] !== undefined,
        true,
        "both CoinGecko auth headers were set at once",
      );
    }
  }
});

test("the host a key travels to always matches its plan", () => {
  for (const [plan, host, header] of [
    ["pro", PRO_HOST, "x-cg-pro-api-key"],
    ["analyst", PRO_HOST, "x-cg-pro-api-key"],
    ["paid", PRO_HOST, "x-cg-pro-api-key"],
    ["demo", DEMO_HOST, "x-cg-demo-api-key"],
  ] as const) {
    const e = env({ COINGECKO_PLAN: plan, COINGECKO_API_KEY: FAKE_KEY });
    const c = resolveCoinGeckoConfig(e);
    const h = buildCoinGeckoHeaders(c, e);
    assert.equal(c.baseUrl, host);
    assert.deepEqual(authKeys(h), [header], `plan ${plan}: a key must only ride the ${header}`);
  }
});
