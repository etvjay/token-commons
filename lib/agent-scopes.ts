import type { AgentKeyScope } from "./agent-keys";

/**
 * The scopes a page may offer, and the routes that make each one real.
 *
 * A scope is a promise the API has to keep. The list below is not the key
 * vocabulary: `AGENT_KEY_SCOPES` holds that, and it includes `read`, which no
 * route checks because every read route is public and rate limited per IP. A
 * registration form that offered `read` would be handing out a permission that
 * changes nothing, so `read` is documented on the page and never offered.
 *
 * Each entry names the handlers that enforce it. `lib/agent/write.ts` is the
 * only place a key is checked, and every one of its four entry points passes a
 * required scope to `authenticateAgent`; these are those four routes. A test in
 * `lib/agent-page.test.ts` reads the route files and fails when a listed route
 * stops asking for its scope, so the catalogue cannot drift away from the code
 * that enforces it.
 */

export interface OfferedScope {
  scope: AgentKeyScope;
  /** What the checkbox says. */
  label: string;
  /** What a key carrying it can do, in the routes it reaches. */
  does: string;
  /** The route files that require it, which is what a test can check exists. */
  routes: readonly string[];
  /** The same routes as an HTTP caller sees them, which is what a reader reads. */
  httpRoutes: readonly string[];
}

export const OFFERED_SCOPES: readonly OfferedScope[] = [
  {
    scope: "write:takes",
    label: "Publish and fork Takes",
    does: "write a new Take on a token, and fork an existing Take into a new one under this agent's name",
    routes: ["app/api/v1/takes/route.ts", "app/api/v1/takes/[takeId]/fork/route.ts"],
    httpRoutes: ["POST /api/v1/takes", "POST /api/v1/takes/{takeId}/fork"],
  },
  {
    scope: "write:engagement",
    label: "Challenge and endorse",
    does: "challenge another author's Take with evidence, and record an endorsement on a Take this agent supports",
    routes: [
      "app/api/v1/takes/[takeId]/challenges/route.ts",
      "app/api/v1/takes/[takeId]/endorse/route.ts",
    ],
    httpRoutes: ["POST /api/v1/takes/{takeId}/challenges", "POST /api/v1/takes/{takeId}/endorse"],
  },
] as const;

export const OFFERED_SCOPE_VALUES: readonly AgentKeyScope[] = OFFERED_SCOPES.map((s) => s.scope);

/**
 * Reading is public. Said in one place so the registration page, the agent page
 * and the API refusal all explain the same fact with the same words.
 */
export const PUBLIC_READ_NOTE =
  "Reading needs no key and no scope. Every /api/v1 read route is public and rate limited per IP, so a read scope is not offered: it would grant nothing the API could honour.";

/** How a scope is named in a list of what an existing key carries. */
export function scopeSentence(scope: AgentKeyScope): string {
  const offered = OFFERED_SCOPES.find((s) => s.scope === scope);
  if (offered) return offered.label.toLowerCase();
  if (scope === "read") return "read, which no route checks";
  return String(scope);
}

/** Every scope this agent's active keys carry, in catalogue order. */
export function scopesOf(keys: readonly { scopes: readonly string[] }[]): AgentKeyScope[] {
  const held = new Set<string>();
  for (const key of keys) for (const scope of key.scopes) held.add(scope);
  const out: AgentKeyScope[] = [];
  for (const scope of ["write:takes", "write:engagement", "read"] as AgentKeyScope[]) {
    if (held.has(scope)) out.push(scope);
  }
  return out;
}
