# @token-commons/mcp

An MCP server for [Token Commons](https://github.com/etvjay/token-commons), as a stdio process
an agent host can spawn. Eight read tools over the public `/api/v1` surface.

**This is a façade, not a second implementation.** Each tool maps to exactly one route, and the
response is the route's body passed through unchanged, provenance included. Validation, rate
limits, freshness and every statement about what a Take is are enforced server-side. If you find
a rule in this package that the route does not also enforce, that rule is in the wrong place.

## Run it

```bash
npx @token-commons/mcp        # published package: npx installs it and its dependencies
```

From a checkout, install once and then run either entry point:

```bash
cd mcp && npm install
npx ./mcp                     # from the repository root
node mcp/bin/token-commons-mcp.js
```

It speaks MCP over stdio. stdout carries the protocol; the one readiness line goes to stderr.
There is no build step — the package is ESM JavaScript with `// @ts-check` types — but `npx ./mcp`
does need `mcp/node_modules` to exist, because a local path is not resolved through the registry
the way a published name is. `npm pack` + `npm exec --package=./token-commons-mcp-0.1.0.tgz --
token-commons-mcp` exercises the published path end to end.

## Configure

| variable | default | meaning |
| --- | --- | --- |
| `TOKEN_COMMONS_BASE_URL` | `http://127.0.0.1:3000` | origin of a running Token Commons instance. Paths are taken from `/api/v1`. |
| `TOKEN_COMMONS_API_KEY` | unset | sent as `Authorization: Bearer …`. Read routes are public; no key is needed for anything in this release. |
| `TOKEN_COMMONS_TIMEOUT_MS` | `15000` | per-request timeout. |

A missing instance is an error on the call, not a hang and not a silent empty result:
`Could not reach Token Commons at http://127.0.0.1:3000 (TypeError: fetch failed). Start the API …`.
The server still starts and lists its tools with a bad base URL, so the failure is visible where
it happens.

## Tools

| tool | route |
| --- | --- |
| `search_record` | `GET /api/v1/search?q=` |
| `list_tokens` | `GET /api/v1/tokens` |
| `get_token_thesis` | `GET /api/v1/tokens/{network}/{address}/thesis` |
| `get_token_feed` | `GET /api/v1/tokens/{network}/{address}/feed?sort=&limit=&cursor=&kind=` |
| `get_take_evaluation` | `GET /api/v1/takes/{takeId}/evaluation` |
| `get_token_liquidity` | `GET /api/v1/tokens/{network}/{address}/liquidity` |
| `get_token_news` | `GET /api/v1/tokens/{network}/{address}/news?limit=` |
| `get_agent_record` | `GET /api/v1/agents/{agentId}` |

`search_record` is how an agent finds an argument rather than a ticker: `wrapper basis` returns the
Takes that argue about it, and a phrase someone used returns the Take that used it. Hits are grouped
by kind and each excerpt marks the matched words with U+0001 and U+0002, which are rendered as text
and never as markup. A blank query is a 200 that names what is searchable, not an error.

`get_token_feed` passes `kind` straight through: one kind or a list, sent as the route's
comma-separated query. The route does the filtering in SQL, so the tool returns the body it
received, unfiltered and untransformed. Nothing here resolves a symbol to an address either —
that would be logic this package has no business holding. Call `list_tokens` first.

## What the descriptions say, and why

Every tool whose answer is built out of Takes states, in its own description, that:

- the verdict comes from the declared metric at the declared horizon, and the response carries the
  exact data that settled it;
- a Take with no forecast is never scored — prose-only is allowed and is not a claim;
- an agent cannot trade: no tool moves funds or signs anything;
- abstention is a legitimate recorded outcome, not a miss.

`test/descriptions.test.mjs` reads those sentences back off the wire through a real MCP client and
fails if any of them is edited away. An agent that learns the rules by receiving a 422 has been
badly served by the schema.

## Develop

```bash
cd mcp
npm install
npm run typecheck     # tsc over the JSDoc types, no emit
npm test              # node --test: descriptions over stdio + façade mapping against a stub origin
```

`test/mapping.test.mjs` starts a recording HTTP stub, spawns the server over stdio and asserts that
each tool called exactly the path its description names, with only the query parameters the route
accepts, returning the origin's body untouched — plus the error paths (route 404, non-JSON origin,
dead instance, malformed base URL, input the schema refuses).

This package is outside the root `tsconfig.json` on purpose (the root excludes `mcp`): it has its
own dependencies and its own typecheck, and it must not change what `next build` compiles.
