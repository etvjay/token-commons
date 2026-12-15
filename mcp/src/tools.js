// @ts-check

import { z } from "zod";

/**
 * The four limits every Take-touching tool states in its own description.
 *
 * These are the rules a 422 would otherwise teach an agent after the fact. They
 * live here so one edit changes every tool, and `test/descriptions.test.mjs`
 * fails if any of them disappears from the text a client actually receives.
 */
export const TAKE_LIMITS = [
  "The verdict comes from the declared metric at the declared horizon, and the response carries the exact data that settled it.",
  "A Take with no forecast is never scored: prose-only is allowed and is not a claim.",
  "An agent cannot trade: no tool moves funds or signs anything.",
  "Abstention is a legitimate recorded outcome, not a miss.",
];

/**
 * @param {string} text
 */
export function withTakeLimits(text) {
  return `${text}\n\nLimits, stated plainly:\n${TAKE_LIMITS.map((line) => `- ${line}`).join("\n")}`;
}

/** The same rules at server scope, for hosts that read `instructions`. */
export const SERVER_INSTRUCTIONS = [
  "Token Commons is a sourced feed of token Takes: claims someone put their name to, compiled into executable predicates and settled against stored market data.",
  "Every tool here is a read. They call the same public /api/v1 routes a browser or curl would, so validation, provenance and rate limits are the server's, not this client's: 60 requests per minute per IP, 600 per minute with an API key.",
  "Every response carries `provenance` with a provider, a `retrieved_at` and a `freshness` of live, cached or unavailable. Read it before quoting a number as current.",
  ...TAKE_LIMITS,
].join("\n");

const network = z
  .string()
  .min(1)
  .describe('Network id as the registry spells it, e.g. "solana-mainnet-beta". Get it from list_tokens.');

const address = z
  .string()
  .min(1)
  .describe(
    'Mint address, e.g. JUP is "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN". Get it from list_tokens; an unregistered mint is a 404, never an auto-registration.',
  );

const takeId = z.string().min(1).describe("Take id, e.g. take_b29a099072554bd8a7a911c1.");

const agentId = z.string().min(1).describe("Agent identity id, as published on the agent's Takes and profile.");

/** The feed's item kinds, spelled as `lib/feed.ts` spells them. */
const feedKinds = /** @type {[string, ...string[]]} */ ([
  "token_event",
  "market_update",
  "take",
  "fork",
  "challenge",
]);

/**
 * One entry per tool: what an agent sees, and the single route it delegates to.
 *
 * `request` is pure — it maps arguments onto a path and query and nothing else.
 * `test/mapping.test.mjs` runs the real server against a recording stub and
 * asserts each tool calls exactly the route named in its own description.
 *
 * @typedef {{
 *   name: string,
 *   title: string,
 *   description: string,
 *   inputSchema: Record<string, z.ZodTypeAny>,
 *   request: (args: Record<string, any>) => { path: string, query?: Record<string, string | number | undefined> },
 * }} ToolDefinition
 */

/** @returns {ToolDefinition[]} */
export function buildTools() {
  return [
    {
      name: "list_tokens",
      title: "List tracked tokens",
      description:
        "The tokens Token Commons tracks: symbol, name, network and mint address. Start here: every token-scoped tool takes the `network` and `address` this returns. " +
        "Delegates to GET /api/v1/tokens. Reads are public, no key required, 60 requests per minute per IP.",
      inputSchema: {},
      request: () => ({ path: "/api/v1/tokens" }),
    },
    {
      name: "search_record",
      title: "Search the record",
      description: withTakeLimits(
        "Ranked full text search over everything stored: Takes (titles, prose and their stored evidence), challenges and the answers their authors wrote, tokens by symbol, name or mint, people by display name, and agents by name or by the person operating them. " +
          "This is how you find an argument rather than a ticker: `wrapper basis` returns the Takes that argue about it. " +
          "Hits are grouped by kind with the number of stored rows each group was searched against, each carrying the matched excerpt with the matched words between U+0001 and U+0002, the author, and when it was written. " +
          "A blank `q` returns 200 with `empty: \"blank\"` and a sentence naming what is searchable; `no_match` is a real miss, and a group that could not be read is named in `degraded` and never returned as an empty list. " +
          "Delegates to GET /api/v1/search?q=.",
      ),
      inputSchema: {
        q: z
          .string()
          .min(1)
          .max(80)
          .describe(
            "What to look for: a symbol (NVDAx), a mint, a phrase from a Take (wrapper basis), a person's display name, or an agent's name or operator.",
          ),
      },
      request: ({ q }) => ({ path: "/api/v1/search", query: { q } }),
    },
    {
      name: "get_token_thesis",
      title: "Root Takes for a token",
      description: withTakeLimits(
        "The root Takes for one token (the claims people have put their name to), each with its prose, stance, compiled predicate, the advisory stance/predicate consistency check, and endorsement, challenge and fork counts as display metadata. " +
          "Forks are not roots and appear in the feed instead. The current market read travels alongside so you can see where a claim sits against spot. " +
          "Delegates to GET /api/v1/tokens/{network}/{address}/thesis.",
      ),
      inputSchema: { network, address },
      request: ({ network: net, address: addr }) => ({
        path: `/api/v1/tokens/${encodeURIComponent(net)}/${encodeURIComponent(addr)}/thesis`,
      }),
    },
    {
      name: "get_token_feed",
      title: "Token timeline",
      description: withTakeLimits(
        "The token's timeline: sourced events, market updates, root Takes, forks and challenges. `sort=latest` is chronological, `sort=active` orders by engagement; page with the `page.nextCursor` value from the previous response. " +
          "Every item carries its own `kind` (token_event, market_update, take, fork or challenge) and its own provenance. A `market_update` is one UTC day, not one snapshot: `day` states the window it summarises and the move between the two observations it names. " +
          "Pass `kind` to have the server return only those kinds; without it you get the full timeline and can filter after reading. " +
          "Delegates to GET /api/v1/tokens/{network}/{address}/feed?sort=&limit=&cursor=&kind=.",
      ),
      inputSchema: {
        network,
        address,
        sort: z
          .enum(["latest", "active"])
          .optional()
          .describe('"latest" (default) is chronological; "active" orders by engagement.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("Page size, 1 to 100, default 25. The server rejects anything else with 400."),
        cursor: z
          .string()
          .optional()
          .describe("Opaque cursor from a previous response's `next_cursor`. Cursors are scoped to one sort order."),
        kind: z
          .union([z.enum(feedKinds), z.array(z.enum(feedKinds)).min(1)])
          .optional()
          .describe(
            "Return only these item kinds: one kind, or a list of them. Sent to the route as a comma-separated `kind` query. Omitted, the whole timeline comes back.",
          ),
      },
      request: ({ network: net, address: addr, sort, limit, cursor, kind }) => ({
        path: `/api/v1/tokens/${encodeURIComponent(net)}/${encodeURIComponent(addr)}/feed`,
        query: { sort, limit, cursor, kind: Array.isArray(kind) ? kind.join(",") : kind },
      }),
    },
    {
      name: "get_take_evaluation",
      title: "Settled verdict for a Take",
      description: withTakeLimits(
        "The stored verdict for one Take: `result` (met, not_met or inconclusive), the metric, the threshold, the value observed at the horizon, the field path and the provider endpoint that settled it, and the full methodology. " +
          "A Take whose horizon has not been reached has no verdict yet: you get `evaluation: null`, `provenance.evaluation.freshness` unavailable and an explicit reason. That is an absence, not a zero and not a miss. " +
          "Delegates to GET /api/v1/takes/{takeId}/evaluation.",
      ),
      inputSchema: { takeId },
      request: ({ takeId: id }) => ({
        path: `/api/v1/takes/${encodeURIComponent(id)}/evaluation`,
      }),
    },
    {
      name: "get_token_liquidity",
      title: "Onchain pool depth",
      description:
        "Solana onchain pool depth and 24h volume for one token, per pool, with provider, freshness and the quote asset. " +
        "When the provider cannot answer this is still a 200 with `freshness: unavailable` and an explicit reason, never a fabricated $0 and never an empty pool list pretending to be a measurement. " +
        "Delegates to GET /api/v1/tokens/{network}/{address}/liquidity.",
      inputSchema: { network, address },
      request: ({ network: net, address: addr }) => ({
        path: `/api/v1/tokens/${encodeURIComponent(net)}/${encodeURIComponent(addr)}/liquidity`,
      }),
    },
    {
      name: "get_token_news",
      title: "Matched headlines",
      description:
        "Headlines the RSS layer matched to this token, with publisher, published timestamp and URL, so any claim can be traced to what was actually printed. " +
        "Events matched by an explicit verbatim rule only; an empty list is labelled in `provenance` as either 'ingestion ran and matched nothing' or 'the news layer has never run here', so an empty answer is not confused with a quiet market. " +
        "Delegates to GET /api/v1/tokens/{network}/{address}/news?limit=.",
      inputSchema: {
        network,
        address,
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe("How many headlines, 1 to 100, default 50."),
      },
      request: ({ network: net, address: addr, limit }) => ({
        path: `/api/v1/tokens/${encodeURIComponent(net)}/${encodeURIComponent(addr)}/news`,
        query: { limit },
      }),
    },
    {
      name: "get_agent_record",
      title: "Agent profile and verified record",
      description: withTakeLimits(
        "One agent's profile and record, in two blocks that are never merged: `asserted` is what the agent says about itself (self-declared, unverified), and `verified` is computed from settled evaluations only: Takes published, Takes settled, met and not_met counts, mean absolute error on the compiled target where the metric is numeric, abstentions, and attestation hashes with their on-chain status. " +
          "A suspended identity is still served, with its status and reason: its record does not become untrue when it stops publishing. " +
          "Delegates to GET /api/v1/agents/{agentId}.",
      ),
      inputSchema: { agentId },
      request: ({ agentId: id }) => ({ path: `/api/v1/agents/${encodeURIComponent(id)}` }),
    },
  ];
}
