// @ts-check

import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createTokenCommonsClient } from "./client.js";
import { readConfig } from "./config.js";
import { SERVER_INSTRUCTIONS, buildTools } from "./tools.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/**
 * Build the MCP server. Every tool is one GET against `/api/v1`; this layer
 * adds discovery and nothing else, so there is no rule here that the route does
 * not also enforce.
 *
 * @param {{ baseUrl: string, apiKey: string | null, timeoutMs: number, fetchImpl?: typeof fetch }} [config]
 */
export function createServer(config = readConfig()) {
  const server = new McpServer(
    { name: pkg.name, version: pkg.version },
    { instructions: SERVER_INSTRUCTIONS },
  );
  const getJson = createTokenCommonsClient(config);

  for (const tool of buildTools()) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      async (args) => {
        const { path, query } = tool.request((args ?? {}));
        const body = await getJson(path, query);
        return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
      },
    );
  }

  return server;
}
