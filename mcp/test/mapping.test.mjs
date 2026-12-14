import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

/**
 * The façade contract, proven over stdio against a recording origin.
 *
 * The stub plays `/api/v1`: it records the exact method, path and query of every
 * request and answers with a canary body. So each test asserts two things at
 * once — the tool called the route its description names, and the bytes it
 * returned are the server's, untransformed. If a rule ever moves out of a route
 * and into this package, one of these fails.
 */

const CLI = fileURLToPath(new URL("../bin/token-commons-mcp.js", import.meta.url));
const API_KEY = "tc_test_key_do_not_use_in_production";

/** @typedef {{ method: string, path: string, query: URLSearchParams, headers: Record<string, string | string[] | undefined> }} Recorded */

/** @type {Recorded[]} */ let recorded = [];
/** @type {import("node:http").Server} */ let origin;
/** @type {string} */ let baseUrl;

const CANARY = {
  canary: "the-origin-said-this",
  provenance: { tokens: { provider: "token-commons", retrieved_at: "2026-12-14T00:00:00.000Z", freshness: "cached" } },
};

before(async () => {
  origin = createServer((req, res) => {
    const url = new URL(req.url, "http://stub");
    recorded.push({ method: req.method ?? "", path: url.pathname, query: url.searchParams, headers: req.headers });

    if (url.pathname.includes("/teapot")) {
      res.writeHead(418, { "content-type": "text/html" });
      res.end("<html>not the API</html>");
      return;
    }
    if (url.pathname.includes("/unknown")) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          code: "unknown_token",
          error: "unknown token",
          detail: "no registered token for solana-mainnet-beta/NOPE",
          source: "token",
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ ...CANARY, path: url.pathname, query: Object.fromEntries(url.searchParams) }));
  });
  await new Promise((resolve) => origin.listen(0, "127.0.0.1", resolve));
  const address = origin.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
});

after(async () => {
  await new Promise((resolve) => origin.close(resolve));
});

/** @param {Record<string, string>} env */
async function connect(env = {}) {
  const client = new Client({ name: "token-commons-mapping", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI],
      env: { ...process.env, TOKEN_COMMONS_BASE_URL: baseUrl, ...env },
      stderr: "ignore",
    }),
  );
  return client;
}

/** @param {import("@modelcontextprotocol/sdk/client/index.js").Client} client @param {string} name @param {Record<string, unknown>} args */
async function call(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  const text = result.content?.find((c) => c.type === "text")?.text;
  return { isError: result.isError === true, text: text ?? "", parsed: safeJson(text) };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const NET = "solana-mainnet-beta";
const JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";

test("every tool calls exactly the /api/v1 route its description names", async () => {
  const client = await connect();
  try {
    recorded = [];
    /** @type {Array<[string, Record<string, unknown>, string]>} */
    const cases = [
      ["list_tokens", {}, "/api/v1/tokens"],
      ["get_token_thesis", { network: NET, address: JUP }, `/api/v1/tokens/${NET}/${JUP}/thesis`],
      ["get_token_feed", { network: NET, address: JUP }, `/api/v1/tokens/${NET}/${JUP}/feed`],
      ["get_take_evaluation", { takeId: "take_abc" }, "/api/v1/takes/take_abc/evaluation"],
      ["get_token_liquidity", { network: NET, address: JUP }, `/api/v1/tokens/${NET}/${JUP}/liquidity`],
      ["get_token_news", { network: NET, address: JUP }, `/api/v1/tokens/${NET}/${JUP}/news`],
      ["get_agent_record", { agentId: "agent_abc" }, "/api/v1/agents/agent_abc"],
    ];

    for (const [name, args, expectedPath] of cases) {
      const { isError, parsed } = await call(client, name, args);
      assert.equal(isError, false, `${name} failed: ${JSON.stringify(parsed)}`);
      const last = recorded.at(-1);
      assert.equal(last.method, "GET", `${name} must not write`);
      assert.equal(last.path, expectedPath, `${name} called the wrong route`);
      assert.equal(parsed?.canary, CANARY.canary, `${name} must return the origin's body unchanged`);
      assert.deepEqual(parsed?.query, {}, `${name} must not invent query parameters`);
    }
    assert.equal(recorded.length, cases.length);
  } finally {
    await client.close();
  }
});

test("feed and news pass only the query parameters the route accepts", async () => {
  const client = await connect();
  try {
    recorded = [];
    await call(client, "get_token_feed", { network: NET, address: JUP, sort: "active", limit: 5 });
    assert.equal(recorded.at(-1).path, `/api/v1/tokens/${NET}/${JUP}/feed`);
    assert.deepEqual(Object.fromEntries(recorded.at(-1).query), { sort: "active", limit: "5" });

    await call(client, "get_token_feed", { network: NET, address: JUP, cursor: "abc.def" });
    assert.deepEqual(Object.fromEntries(recorded.at(-1).query), { cursor: "abc.def" });

    await call(client, "get_token_feed", { network: NET, address: JUP, kind: "take" });
    assert.deepEqual(Object.fromEntries(recorded.at(-1).query), { kind: "take" });

    await call(client, "get_token_feed", { network: NET, address: JUP, kind: ["take", "fork"] });
    assert.deepEqual(
      Object.fromEntries(recorded.at(-1).query),
      { kind: "take,fork" },
      "a kind list travels as the comma form the route also accepts",
    );

    await call(client, "get_token_news", { network: NET, address: JUP, limit: 3 });
    assert.equal(recorded.at(-1).path, `/api/v1/tokens/${NET}/${JUP}/news`);
    assert.deepEqual(Object.fromEntries(recorded.at(-1).query), { limit: "3" });
  } finally {
    await client.close();
  }
});

test("an api key travels as a bearer token, and no key sends no authorization header", async () => {
  const withKey = await connect({ TOKEN_COMMONS_API_KEY: API_KEY });
  try {
    recorded = [];
    await call(withKey, "list_tokens", {});
    assert.equal(recorded.at(-1).headers.authorization, `Bearer ${API_KEY}`);
  } finally {
    await withKey.close();
  }

  const withoutKey = await connect({ TOKEN_COMMONS_API_KEY: "" });
  try {
    recorded = [];
    await call(withoutKey, "list_tokens", {});
    assert.equal(recorded.at(-1).headers.authorization, undefined, "public reads must not carry an empty bearer");
  } finally {
    await withoutKey.close();
  }
});

test("the route's error is what the agent is told, not a rewritten one", async () => {
  const client = await connect();
  try {
    const { isError, text } = await call(client, "get_token_thesis", { network: NET, address: "unknown" });
    assert.equal(isError, true);
    assert.match(text, /404/);
    assert.match(text, /unknown_token/);
    assert.match(text, /no registered token for solana-mainnet-beta\/NOPE/);
    assert.match(text, new RegExp(`/api/v1/tokens/${NET}/unknown/thesis`));
  } finally {
    await client.close();
  }
});

test("a response that is not JSON is reported as a misconfigured origin", async () => {
  const client = await connect();
  try {
    const { isError, text } = await call(client, "get_token_thesis", { network: NET, address: "teapot" });
    assert.equal(isError, true);
    assert.match(text, /not JSON/);
    assert.match(text, /non-Token-Commons origin/);
  } finally {
    await client.close();
  }
});

test("an unreachable instance fails fast with the base URL in the message", async () => {
  const client = await connect({ TOKEN_COMMONS_BASE_URL: "http://127.0.0.1:9" });
  try {
    const startedAt = Date.now();
    const { isError, text } = await call(client, "list_tokens", {});
    const elapsed = Date.now() - startedAt;
    assert.equal(isError, true);
    assert.match(text, /Could not reach Token Commons at http:\/\/127\.0\.0\.1:9/);
    assert.match(text, /TOKEN_COMMONS_BASE_URL/);
    assert.ok(elapsed < 15000, `a dead instance must not hang (took ${elapsed}ms)`);
  } finally {
    await client.close();
  }
});

test("a malformed base URL is an error on the call, not a broken server", async () => {
  const client = await connect({ TOKEN_COMMONS_BASE_URL: "not-a-url" });
  try {
    const tools = (await client.listTools()).tools;
    assert.equal(tools.length, 7, "listing tools must still work with a bad base URL");
    const { isError, text } = await call(client, "list_tokens", {});
    assert.equal(isError, true);
    assert.match(text, /TOKEN_COMMONS_BASE_URL is not a valid URL/);
  } finally {
    await client.close();
  }
});

test("input is validated before a request is made", async () => {
  const client = await connect();
  try {
    recorded = [];
    const badLimit = await call(client, "get_token_feed", { network: NET, address: JUP, limit: 500 });
    assert.equal(badLimit.isError, true);
    const missing = await call(client, "get_take_evaluation", {});
    assert.equal(missing.isError, true);
    assert.equal(recorded.length, 0, "an invalid call must never reach the origin");
  } finally {
    await client.close();
  }
});
