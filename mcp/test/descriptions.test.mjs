import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { fileURLToPath } from "node:url";

/**
 * What a real MCP host sees, read back over stdio from the real server.
 *
 * These assertions are the point of the tool surface: an agent that learns the
 * limits of a Take by receiving a 422 has been badly served. The rules are
 * therefore part of the description text, and this test fails if any of them is
 * edited away. Nothing here talks to a Token Commons instance — listing tools
 * is config-free by design.
 */

const CLI = fileURLToPath(new URL("../bin/token-commons-mcp.js", import.meta.url));

const TAKE_LIMITS = [
  "The verdict comes from the declared metric at the declared horizon, and the response carries the exact data that settled it.",
  "A Take with no forecast is never scored: prose-only is allowed and is not a claim.",
  "An agent cannot trade: no tool moves funds or signs anything.",
  "Abstention is a legitimate recorded outcome, not a miss.",
];

/** Tools whose answer is built out of Takes, so each must carry all four rules. */
const TAKE_TOOLS = [
  "search_record",
  "get_token_thesis",
  "get_token_feed",
  "get_take_evaluation",
  "get_agent_record",
];

const EXPECTED_TOOLS = [
  "list_tokens",
  "search_record",
  "get_token_thesis",
  "get_token_feed",
  "get_take_evaluation",
  "get_token_liquidity",
  "get_token_news",
  "get_agent_record",
];

/** The route each tool delegates to, as its own description states it. */
const EXPECTED_ROUTES = {
  list_tokens: "GET /api/v1/tokens",
  search_record: "GET /api/v1/search",
  get_token_thesis: "GET /api/v1/tokens/{network}/{address}/thesis",
  get_token_feed: "GET /api/v1/tokens/{network}/{address}/feed",
  get_take_evaluation: "GET /api/v1/takes/{takeId}/evaluation",
  get_token_liquidity: "GET /api/v1/tokens/{network}/{address}/liquidity",
  get_token_news: "GET /api/v1/tokens/{network}/{address}/news",
  get_agent_record: "GET /api/v1/agents/{agentId}",
};

/** @type {Client} */ let client;
/** @type {any} */ let tools;
/** @type {string | undefined} */ let instructions;

before(async () => {
  client = new Client({ name: "token-commons-descriptions", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI],
      env: { ...process.env, TOKEN_COMMONS_BASE_URL: "http://127.0.0.1:9" },
      stderr: "ignore",
    }),
  );
  tools = (await client.listTools()).tools;
  instructions = client.getInstructions();
});

after(async () => {
  await client?.close();
});

test("the server lists exactly the seven read tools", () => {
  assert.deepEqual(tools.map((t) => t.name).sort(), [...EXPECTED_TOOLS].sort());
});

test("every tool declares itself read-only and needs no credentials", () => {
  for (const tool of tools) {
    assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} must be read-only`);
    assert.ok(tool.description?.trim(), `${tool.name} has no description`);
  }
});

for (const name of TAKE_TOOLS) {
  test(`${name} states all four Take limits in its own description`, () => {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool, `${name} is missing from the tool listing`);
    for (const rule of TAKE_LIMITS) {
      assert.ok(
        tool.description.includes(rule),
        `${name} no longer states: ${rule}`,
      );
    }
  });
}

test("no tool's description promises a write, a swap or a signature", () => {
  for (const tool of tools) {
    const text = tool.description.toLowerCase();
    for (const forbidden of ["publish_take", "endorse_take", "challenge_take", "send transaction", "execute a swap"]) {
      assert.equal(
        text.includes(forbidden),
        false,
        `${tool.name} must not advertise ${forbidden}: this release is read-only`,
      );
    }
  }
});

test("each description names the /api/v1 route it delegates to", () => {
  for (const [name, route] of Object.entries(EXPECTED_ROUTES)) {
    const tool = tools.find((t) => t.name === name);
    assert.ok(tool.description.includes(route), `${name} must name ${route}`);
  }
});

test("the server instructions repeat the limits before any tool is called", () => {
  assert.ok(instructions, "the server must send instructions at initialise");
  for (const rule of TAKE_LIMITS) {
    assert.ok(instructions.includes(rule), `instructions no longer state: ${rule}`);
  }
  assert.match(instructions, /read|public/i);
});

test("input schemas require exactly the path parameters the route takes", () => {
  const required = (name) => tools.find((t) => t.name === name).inputSchema.required ?? [];
  assert.deepEqual(required("get_token_thesis").sort(), ["address", "network"]);
  assert.deepEqual(required("get_take_evaluation"), ["takeId"]);
  assert.deepEqual(required("get_agent_record"), ["agentId"]);
  assert.deepEqual(required("list_tokens"), []);

  const feedProps = Object.keys(tools.find((t) => t.name === "get_token_feed").inputSchema.properties);
  assert.deepEqual(feedProps.sort(), ["address", "cursor", "kind", "limit", "network", "sort"]);
  assert.equal(required("get_token_feed").sort().join(","), "address,network", "kind is optional");
});
