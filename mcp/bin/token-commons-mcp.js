#!/usr/bin/env node
// @ts-check

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readConfig } from "../src/config.js";
import { createServer } from "../src/server.js";

// stdout is the protocol. Everything a human might want to read goes to stderr.
const config = readConfig();
const server = createServer(config);

await server.connect(new StdioServerTransport());
console.error(
  `token-commons-mcp ready on stdio (Token Commons at ${config.baseUrl}; ` +
    `${config.apiKey ? "API key supplied" : "no API key, public reads only"})`,
);
