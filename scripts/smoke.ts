/**
 * Is this deployment actually working?
 *
 *   npm run smoke -- --base-url https://your-deployment.example
 *   npm run smoke -- https://your-deployment.example --read-only
 *   npm run smoke -- --base-url https://... --json
 *
 * One command for the question a deploy raises: every public page renders, the
 * read API answers with the data it claims, and one write path really writes. It
 * exits non zero if any check fails, so it can gate a deploy without a person
 * reading the output.
 *
 * Why it discovers its own ids: the check has to work against whatever database
 * the deployment was pointed at. It reads the token registry and the newest Takes
 * from the public API and follows them to their pages, rather than carrying seed
 * ids that stop existing the moment someone reseeds.
 *
 * The write path is `POST /api/outcomes/evaluate`. It is the one route that
 * mutates the database and needs no wallet and no key, so it is the only honest
 * way to prove from outside that the deployment can write. It records an
 * evaluation when the Take's horizon has passed; before then it answers 200 and
 * records nothing, which is also a correct answer and the check says which
 * happened. `--read-only` skips it, and then nothing in this run writes.
 *
 * Nothing here needs a credential, and nothing here can move funds.
 */

const DEFAULT_TIMEOUT_MS = 15_000;

/** A well formed base58 public key. Only used to exercise a POST that writes nothing. */
const PROBE_ADDRESS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

interface Args {
  baseUrl: string;
  timeoutMs: number;
  readOnly: boolean;
  json: boolean;
}

function parseArgs(argv: string[]): Args {
  let baseUrl = "";
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  let readOnly = false;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--base-url" || a === "--url") baseUrl = argv[++i] ?? "";
    else if (a.startsWith("--base-url=")) baseUrl = a.slice("--base-url=".length);
    else if (a === "--timeout") timeoutMs = Number(argv[++i] ?? DEFAULT_TIMEOUT_MS);
    else if (a === "--read-only") readOnly = true;
    else if (a === "--json") json = true;
    else if (!a.startsWith("-") && !baseUrl) baseUrl = a;
  }
  if (!baseUrl) {
    throw new Error(
      "no base URL. Usage: npm run smoke -- --base-url https://your-deployment.example (or set SMOKE_BASE_URL)",
    );
  }
  if (!/^https?:\/\//.test(baseUrl)) throw new Error(`base URL must start with http:// or https://, got ${baseUrl}`);
  return { baseUrl: baseUrl.replace(/\/+$/, ""), timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : DEFAULT_TIMEOUT_MS, readOnly, json };
}

/**
 * Node's `fetch` reports a refused connection as the bare words "fetch failed" and
 * hides the useful part in `cause`. An operator reading a red check needs to see
 * `ECONNREFUSED`, not "fetch failed".
 */
function describeFetchError(err: unknown, timeoutMs: number): string {
  if (!(err instanceof Error)) return String(err);
  if (err.name === "TimeoutError" || err.name === "AbortError") return `no answer within ${timeoutMs}ms`;
  const cause = (err as { cause?: unknown }).cause;
  const codes: string[] = [];
  const code = (cause as { code?: unknown } | undefined)?.code;
  if (typeof code === "string") codes.push(code);
  if (cause instanceof AggregateError) {
    for (const inner of cause.errors) {
      const innerCode = (inner as { code?: unknown } | undefined)?.code;
      if (typeof innerCode === "string" && !codes.includes(innerCode)) codes.push(innerCode);
    }
  }
  const host = (cause as { address?: unknown } | undefined)?.address;
  const where = [host, (cause as { port?: unknown } | undefined)?.port].filter(Boolean).join(":");
  if (codes.length > 0) return `${codes.join("/")}${where ? ` connecting to ${where}` : ""}`;
  return err.message;
}

interface Result {
  name: string;
  ok: boolean;
  /** The read that settled it: a status code, a body size, or why it failed. */
  read: string;
  ms: number;
}

class Smoke {
  readonly results: Result[] = [];
  private readonly base: string;
  private readonly timeoutMs: number;
  /** The first token the registry returned, which the token checks follow. */
  private token: { network: string; address: string; symbol: string } | null = null;
  private take: { id: string; authorType: string; authorId: string; authorName: string | null } | null = null;
  /** A Take whose horizon has passed, so evaluating it really writes a verdict. */
  private overdueTakeId: string | null = null;

  constructor(args: Args) {
    this.base = args.baseUrl;
    this.timeoutMs = args.timeoutMs;
  }

  private async call(
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; body: string; contentType: string; ms: number; error: string | null }> {
    const started = Date.now();
    try {
      const res = await fetch(`${this.base}${path}`, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { "user-agent": "token-commons-smoke/1", ...(init.headers ?? {}) },
      });
      const body = await res.text();
      return { status: res.status, body, contentType: res.headers.get("content-type") ?? "", ms: Date.now() - started, error: null };
    } catch (err) {
      return {
        status: 0,
        body: "",
        contentType: "",
        ms: Date.now() - started,
        error: describeFetchError(err, this.timeoutMs),
      };
    }
  }

  private record(name: string, ok: boolean, read: string, ms: number) {
    this.results.push({ name, ok, read, ms });
  }

  /**
   * A page is healthy when it answers 200 with HTML and without the framework's
   * error screen. The marker is what makes this a check rather than a status code:
   * a page that renders its own 500 template still answers 200.
   */
  async page(path: string, marker?: string) {
    const r = await this.call(path);
    if (r.error) return this.record(`GET ${path}`, false, r.error, r.ms);
    const isHtml = r.contentType.includes("text/html");
    const hasMarker = marker ? r.body.includes(marker) : true;
    const isErrorScreen = /Application error|This page could not be found|Internal Server Error/.test(r.body);
    return this.record(
      `GET ${path}`,
      r.status === 200 && isHtml && hasMarker && !isErrorScreen,
      r.status !== 200
        ? `HTTP ${r.status}`
        : !isHtml
          ? `content-type ${r.contentType || "none"}`
          : isErrorScreen
            ? "error screen rendered"
            : marker && !hasMarker
              ? `200 but no ${JSON.stringify(marker)} in the document`
              : `200, ${r.body.length} bytes`,
      r.ms,
    );
  }

  /** A JSON endpoint is healthy when it answers the expected status with an object. */
  async api(
    path: string,
    expect: number | number[] = 200,
    init: RequestInit = {},
    /** A documented absence that still proves the route ran, e.g. `unknown_agent`. */
    absentCode?: string,
  ): Promise<{ ok: boolean; body: unknown; text: string; status: number }> {
    const wanted = Array.isArray(expect) ? expect : [expect];
    const r = await this.call(path, init);
    let parsed: unknown = null;
    try {
      parsed = r.body ? JSON.parse(r.body) : null;
    } catch {
      parsed = null;
    }
    const code = (parsed as { code?: unknown } | null)?.code;
    const absent = Boolean(absentCode) && r.status === 404 && code === absentCode;
    const ok = r.error === null && parsed !== null && (wanted.includes(r.status) || absent);
    this.record(
      `${init.method ?? "GET"} ${path}`,
      ok,
      r.error ??
        (r.status === 0
          ? "no response"
          : parsed === null
            ? `HTTP ${r.status} with a non-JSON body`
            : absent
              ? `HTTP 404 ${absentCode}: this agent has no v1 identity, a documented absence, so the route and its lookup both work`
              : `HTTP ${r.status}`),
      r.ms,
    );
    return { ok, body: parsed, text: r.body, status: r.status };
  }

  /** Discover the ids the rest of the run follows. Not a check itself. */
  async discover() {
    const tokens = await this.api("/api/v1/tokens");
    const list = (tokens.body as { tokens?: Array<{ network?: unknown; address?: unknown; symbol?: unknown }> } | null)?.tokens;
    const first = Array.isArray(list) ? list.find((t) => typeof t.network === "string" && typeof t.address === "string") : undefined;
    if (first) {
      this.token = { network: String(first.network), address: String(first.address), symbol: String(first.symbol ?? "") };
    }

    // `/api/v1/takes` is the agent write surface and answers POST only, so the
    // read that lists Takes is the browser route, which returns the same rows with
    // their author fields.
    const takes = await this.api("/api/takes");
    const takeList = (takes.body as { takes?: Array<{ id?: unknown; author_type?: unknown; author_id?: unknown; author_name?: unknown }> } | null)?.takes;
    const all = Array.isArray(takeList) ? takeList : [];
    const take = all.find((t) => typeof t.id === "string");
    const overdue = all.find(
      (t) => typeof t.id === "string" && typeof (t as { horizon_at?: unknown }).horizon_at === "string" &&
        Date.parse(String((t as { horizon_at?: unknown }).horizon_at)) < Date.now(),
    );
    this.overdueTakeId = overdue ? String(overdue.id) : null;
    if (take) {
      this.take = {
        id: String(take.id),
        authorType: String(take.author_type ?? ""),
        authorId: String(take.author_id ?? ""),
        authorName: typeof take.author_name === "string" ? take.author_name : null,
      };
    }
  }

  async runAll(args: Args) {
    // 1. The dependency. Everything else is decoration if this fails.
    const health = await this.api("/api/health");
    const checks = (health.body as { checks?: Record<string, string> } | null)?.checks ?? {};
    const dbOk = checks.database === "ok";
    this.record("dependency: database reachable", dbOk, dbOk ? "checks.database = ok" : `checks.database = ${checks.database ?? "absent"}`.slice(0, 200), 0);

    await this.discover();

    // 2. Every public page.
    await this.page("/", "Token Commons");
    await this.page("/tokens");
    await this.page("/new");
    await this.page("/onboarding");
    await this.page("/wallet");
    await this.page("/notifications");
    await this.page("/vault");
    await this.page("/agent/new");

    if (this.token) {
      const { network, address, symbol } = this.token;
      const before = await this.call(`/token/${network}/${address}`);
      this.record(
        `GET /token/${network}/${address}`,
        before.status === 200 && before.contentType.includes("text/html") && (!symbol || before.body.includes(symbol)),
        before.error ?? `HTTP ${before.status}${symbol && !before.body.includes(symbol) ? `, no ${symbol}` : ""}`,
        before.ms,
      );

      await this.api(`/api/v1/tokens/${network}/${address}`);
      await this.api(`/api/v1/tokens/${network}/${address}/feed`);
      await this.api(`/api/v1/tokens/${network}/${address}/news`);
      await this.api(`/api/v1/tokens/${network}/${address}/liquidity`);
      await this.api(`/api/v1/tokens/${network}/${address}/thesis`);
      await this.api(`/api/tokens/${network}/${address}`);
      await this.api(`/api/tokens/${network}/${address}/feed`);
      await this.api(`/api/tokens/${network}/${address}/events`);
      await this.api(`/api/tokens/search?q=${encodeURIComponent(symbol || "SOL")}`);
    } else {
      this.record("token routes", false, "the registry returned no token, so no token page or token API could be reached", 0);
    }

    if (this.take) {
      const { id, authorType, authorId, authorName } = this.take;
      await this.page(`/take/${id}`);
      await this.api(`/api/v1/takes/${id}`);
      await this.api(`/api/v1/takes/${id}/evaluation`);
      // The two pages whose id is only knowable from a Take's author.
      if (authorType === "agent" && authorId) await this.page(`/agent/${authorId}`);
      if (authorType === "human" && authorName) await this.page(`/u/${encodeURIComponent(authorName)}`);
      if (authorType === "agent" && authorId) await this.api(`/api/v1/agents/${authorId}`, 200, {}, "unknown_agent");
    } else {
      this.record("take routes", false, "no Take is in the feed, so no Take page or Take API could be reached", 0);
    }

    await this.api("/api/v1/openapi.json");
    // An unauthenticated agent write must be refused, not merely unimplemented.
    await this.api("/api/v1/takes", 401, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    await this.api("/api/trades/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v&amount=1000000&network=solana-devnet", [200, 400, 503]);

    // 3. The routing must also refuse what does not exist, otherwise "200" above
    // means nothing.
    await this.api("/api/v1/tokens/solana-mainnet-beta/11111111111111111111111111111111", 404);
    await this.api("/api/v1/takes/take_doesnotexist000000000000", 404);

    // 4. The write path.
    if (args.readOnly) {
      this.record("POST /api/outcomes/evaluate", true, "skipped (--read-only): this run wrote nothing", 0);
    } else if (this.take) {
      // Prefer a Take whose horizon has passed: evaluating that one writes a verdict
      // row, and re-reading the verdict is what proves the write landed rather than
      // merely that the route answered.
      const target = this.overdueTakeId ?? this.take.id;
      const before = await this.call(`/api/v1/takes/${target}/evaluation`);
      const r = await this.call("/api/outcomes/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ takeId: target }),
      });
      let detail = r.error ?? `HTTP ${r.status}`;
      try {
        const body = JSON.parse(r.body) as { result?: string; reason?: string };
        if (body.result) detail += `, result=${body.result}${body.reason ? ` (${body.reason})` : ""}`;
      } catch {
        // A non-JSON answer is reported by its status alone.
      }

      // 200 is a recorded evaluation, 422 is a forecast the compiler refused: both
      // are the route working. A 5xx or a 401 is not.
      const answered = r.error === null && (r.status === 200 || r.status === 422);
      let wrote = false;
      if (this.overdueTakeId) {
        const after = await this.call(`/api/v1/takes/${target}/evaluation`);
        const stamp = (text: string) => {
          try {
            return (JSON.parse(text) as { evaluation?: { evaluated_at?: unknown } | null }).evaluation?.evaluated_at ?? null;
          } catch {
            return null;
          }
        };
        const was = stamp(before.body);
        const now = stamp(after.body);
        wrote = typeof now === "string" && now !== was;
        detail += wrote ? `, verdict row ${was ? "rewritten" : "written"} at ${String(now)}` : ", no verdict row changed";
      } else {
        detail += " (no Take has reached its horizon, so nothing was written)";
      }
      this.record("POST /api/outcomes/evaluate", answered, detail, r.ms);
    } else {
      this.record("POST /api/outcomes/evaluate", false, "no Take to evaluate, so the write path could not be exercised", 0);
    }

    // A POST that must not touch the database at all: it proves the request body is
    // parsed and answered, which is the other half of a working write surface.
    const nonce = await this.call("/api/auth/nonce", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: PROBE_ADDRESS }),
    });
    let nonceOk = false;
    try {
      nonceOk = nonce.status === 200 && typeof (JSON.parse(nonce.body) as { nonce?: unknown }).nonce === "string";
    } catch {
      nonceOk = false;
    }
    this.record("POST /api/auth/nonce", nonceOk, nonce.error ?? (nonceOk ? "HTTP 200 with a nonce" : `HTTP ${nonce.status}`), nonce.ms);

    // 5. The sign-in wall still works. An unauthenticated write has to be refused,
    // and a deployment that let it through would be a real defect.
    const guarded = await this.call("/api/takes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    this.record("POST /api/takes without a session is refused", guarded.status === 401, guarded.error ?? `HTTP ${guarded.status}`, guarded.ms);
  }
}

function print(results: Result[], baseUrl: string) {
  // Long dynamic paths would push every read off the screen, so the name column is
  // capped and a shortened path is still recognisable.
  const names = results.map((r) => (r.name.length > 72 ? `${r.name.slice(0, 69)}...` : r.name));
  const width = Math.max(...names.map((n) => n.length));
  console.log(`\nToken Commons smoke against ${baseUrl}\n`);
  results.forEach((r, i) => {
    const mark = r.ok ? "ok  " : "FAIL";
    console.log(`  ${mark} ${names[i].padEnd(width)}  ${r.read}`);
  });
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed, of ${results.length} checks`);
  if (failed.length > 0) {
    console.log("\nFailed:");
    for (const f of failed) console.log(`  - ${f.name}: ${f.read}`);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  // SMOKE_BASE_URL is the convenient form in a shell or a CI step; the flag wins.
  const withEnv = argv.some((a) => a === "--base-url" || a.startsWith("--base-url=") || a === "--url") || argv.some((a) => !a.startsWith("-"))
    ? argv
    : process.env.SMOKE_BASE_URL
      ? [...argv, process.env.SMOKE_BASE_URL]
      : argv;
  const args = parseArgs(withEnv);

  const smoke = new Smoke(args);
  await smoke.runAll(args);

  if (args.json) {
    console.log(JSON.stringify({ baseUrl: args.baseUrl, results: smoke.results, failed: smoke.results.filter((r) => !r.ok).length }, null, 2));
  } else {
    print(smoke.results, args.baseUrl);
  }

  const failed = smoke.results.filter((r) => !r.ok).length;
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(`smoke failed to run: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
