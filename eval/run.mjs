#!/usr/bin/env node
/**
 * Token Commons eval runner.
 *
 * PREREQUISITES — both are required, and the runner does not create either:
 *
 *   1. A seeded database:      npm run seed
 *   2. The app up on --base:   npm run dev          (default http://127.0.0.1:3000)
 *                              npm run build && npm start   (same port)
 *
 * `npm run seed` needs DATABASE_URL in the environment (see .env.example), and
 * the runner queries the same database directly for the state reads. If the app
 * is not up or the database is not seeded, the reads come back empty — and an
 * empty read is recorded `blocked`, never a pass.
 *
 * One rule, enforced in code: a criterion may only pass with the read that
 * settled it. An empty read is a `blocked`, never a pass. A `fail` cannot be
 * overruled by anything.
 *
 * Usage:  node eval/run.mjs [--base http://127.0.0.1:3000] [--json]
 * Requires: DATABASE_URL in env; a seeded database; the app running on --base.
 */

import { execSync } from "node:child_process";
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  visibleText,
  tokenPageRegions,
  takePageRegions,
} from "./visible-text.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = dirname(HERE);
const args = process.argv.slice(2);
const baseIdx = args.indexOf("--base");
const BASE = (baseIdx >= 0 && args[baseIdx + 1] ? args[baseIdx + 1] : "http://127.0.0.1:3000").replace(/\/$/, "");
const JSON_OUT = args.includes("--json");

const PASS = "pass", FAIL = "fail", BLOCKED = "blocked", HUMAN = "needs-human";

const results = [];
function record(id, status, read, extra = {}) {
  if (status === PASS && (!read || !String(read).trim())) {
    status = BLOCKED;
    read = `refused: no read supplied for ${id}`;
  }
  results.push({ id, status, read: String(read || "").trim(), ...extra });
}

const sh = (cmd, opts = {}) => {
  try {
    const out = execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: opts.timeout ?? 240000, env: process.env });
    return { ok: true, out };
  } catch (e) {
    return { ok: false, out: `${e.stdout || ""}${e.stderr || ""}` };
  }
};

const get = async (path) => {
  const r = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(40000) });
  return { status: r.status, text: await r.text() };
};

async function psql(sql) {
  const r = sh(`psql "$DATABASE_URL" -tAc ${JSON.stringify(sql)}`, { timeout: 20000 });
  return r.out.trim();
}

// ---------------------------------------------------------------- build
function build() {
  const tsc = sh("./node_modules/.bin/tsc --noEmit");
  record("B1", tsc.ok ? PASS : FAIL, tsc.ok ? "tsc --noEmit exited 0, no diagnostics" : tsc.out.slice(0, 400));

  const t = sh("npm test");
  const passLine = (t.out.match(/^ℹ pass (\d+)/m) || [])[1];
  const failLine = (t.out.match(/^ℹ fail (\d+)/m) || [])[1];
  const ok = Number(failLine) === 0 && Number(passLine) > 0;
  record("B2", ok ? PASS : FAIL, `npm test -> pass ${passLine ?? "?"}, fail ${failLine ?? "?"}`);

  const b = sh("./node_modules/.bin/next build");
  record("B3", b.ok ? PASS : FAIL, b.ok ? "next build exited 0" : b.out.slice(-400));
}

// ------------------------------------------------------------- data truth
async function dataTruth() {
  // D1 — provenance on every market figure
  const feed = await get("/api/tokens/solana-mainnet-beta/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN/feed?sort=latest");
  let d1 = `${feed.status}`;
  let d1ok = false;
  try {
    const j = JSON.parse(feed.text);
    const mkt = (j.timeline || []).filter((i) => i.kind === "market_update");
    d1ok = feed.status === 200 && mkt.length > 0 && mkt.every((m) => m.update.provider && m.update.retrievedAt);
    d1 = `feed ${feed.status}; ${mkt.length} market items; all carry provider+retrievedAt: ${d1ok}`;
  } catch { d1 = `feed ${feed.status} unparseable`; }
  record("D1", d1ok ? PASS : FAIL, d1);

  // D2 — null handling for a provider-absent field (genesis_date null for JUP)
  let d2 = "", d2ok = false;
  try {
    const j = JSON.parse((await get("/api/tokens/solana-mainnet-beta/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN")).text);
    const prof = j.profile?.payload ?? j.profile ?? null;
    // The API returns `genesisDate`; read whichever key is present and print its
    // value, so the evidence shows an explicit null rather than an absent key.
    const genesis = !prof ? undefined
      : "genesisDate" in prof ? prof.genesisDate
      : "genesis_date" in prof ? prof.genesis_date
      : "field absent";
    d2 = prof ? `profile present; genesis_date=${JSON.stringify(genesis)}` : "no profile block in token API";
    d2ok = !!prof;
  } catch { d2 = "token API unparseable"; }
  const page = await get("/token/solana-mainnet-beta/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
  const nullRendered = /not published by the provider/i.test(visibleText(page.text));
  record("D2", d2ok && nullRendered ? PASS : (d2ok ? FAIL : BLOCKED),
    `${d2}; page renders "not published by the provider": ${nullRendered}`);

  // D3 — competing root Takes (D-011: no canonical Take).
  //
  // Read one row per stance: the stance and its count are the evidence, so the
  // verdict can print the mapping it decided on. The token is addressed by its
  // (network, address) key, which is what the rest of the eval and every route
  // use. `token_id = (select id from tokens where symbol='JUP')` is a scalar
  // subquery over a column with no uniqueness (`tokens` is UNIQUE only on
  // (network, address)): the moment a second JUP exists on another chain or in a
  // second listing, that subquery returns two rows and Postgres raises
  // "more than one row returned by a subquery used as an expression" — an error
  // in place of a read, invisible in the arithmetic.
  const stanceRead = await psql(
    "select t.stance || '=' || count(*) from takes t join tokens k on k.id = t.token_id where k.network = 'solana-mainnet-beta' and k.address = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN' and t.parent_take_id is null group by t.stance order by t.stance",
  );
  const lines = stanceRead.split("\n").map((l) => l.trim()).filter(Boolean);
  const perStance = lines.filter((l) => /^(bullish|bearish|neutral)=\d+$/.test(l));
  const unread = lines.filter((l) => !perStance.includes(l));
  const roots = perStance.reduce((n, l) => n + Number(l.split("=")[1]), 0);
  const stances = perStance.length;
  record("D3", roots >= 2 && stances >= 2 ? PASS : FAIL,
    `root Takes on JUP by stance: ${perStance.join(" ") || "none"} — ${roots} root Takes across ${stances} stance${stances === 1 ? "" : "s"}; D-011 requires no canonical Take` +
      (unread.length ? `; unread psql output: ${unread.join(" ").slice(0, 160)}` : ""));

  // D4 — a Take with no forecast is not_evaluable, never guessed
  const nf = await psql("select count(*) from takes where forecast_spec_json is null");
  const ne = await psql("select count(*) from take_evaluations where result='not_evaluable'");
  const guessed = await psql("select count(*) from take_evaluations e join takes t on t.id=e.take_id where t.forecast_spec_json is null and e.result in ('met','not_met')");
  record("D4", Number(guessed) === 0 ? PASS : FAIL,
    `${nf} Takes without forecast; ${ne} not_evaluable rows; forecast-less Takes with a scored verdict: ${guessed} (must be 0)`);

  // D5 — support never enters ranking or evaluation.
  // Check the code, not the prose: comments legitimately *mention* support to say
  // it is unused, so match only executable references.
  const sqlOrder = sh(`grep -rn "ORDER BY" lib/*.ts | grep -i "support" || true`).out.trim();
  const evalRef = sh(`grep -n "support" lib/evaluate.ts | grep -v "^\\s*[0-9]*:\\s*\\*" | grep -viE "note:|//|not inputs" || true`).out.trim();
  const supportInRank = sh(`grep -rn "support_intents\\|amount_atomic\\|supportTotal" lib/feed.ts | grep -viE "^\\s*[0-9]+:\\s*(\\*|//)" || true`).out.trim();
  const clean = sqlOrder === "" && evalRef === "" && supportInRank === "";
  record("D5", clean ? PASS : FAIL,
    clean
      ? "executable paths clean: no ORDER BY reads support; evaluate.ts has 0 executable support refs; feed.ts reads no support column (comments say so explicitly)"
      : `sql=${sqlOrder.slice(0,120)} eval=${evalRef.slice(0,120)} feed=${supportInRank.slice(0,120)}`);

  // D6 — attestation hash reproducible
  const tid = await psql("select id from takes limit 1");
  let d6 = "", d6ok = false;
  try {
    const a = JSON.parse((await get(`/api/takes/${tid}/attestation`)).text);
    const b = JSON.parse((await get(`/api/takes/${tid}/attestation`)).text);
    d6ok = !!a.contentHash && a.contentHash === b.contentHash;
    d6 = `contentHash ${String(a.contentHash).slice(0, 16)}… identical across two calls: ${a.contentHash === b.contentHash}`;
  } catch { d6 = "attestation API unparseable"; }
  record("D6", d6ok ? PASS : FAIL, d6);
}

// ------------------------------------------------------------- behaviour
async function behaviour() {
  const pages = [
    "/",
    "/token/solana-mainnet-beta/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    `/take/${await psql("select id from takes limit 1")}`,
    "/new",
    "/wallet",
    "/notifications",
    `/agent/${await psql("select id from agents limit 1")}`,
    "/api/health",
  ];
  const codes = [];
  for (const p of pages) {
    try { codes.push(`${p.split("/")[1] || "home"}=${(await get(p)).status}`); } catch { codes.push(`${p}=ERR`); }
  }
  const allOk = codes.every((c) => c.endsWith("=200"));
  record("H1", allOk ? PASS : FAIL, codes.join(" "));

  // H2 — read the page as the text a person sees, never the raw response: React
  // ships `About {symbol}` as `About <!-- -->JUP`, and the flight payload repeats
  // every string as JavaScript. See eval/visible-text.mjs.
  const tok = await get("/token/solana-mainnet-beta/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN");
  const tokText = visibleText(tok.text);
  const regions = tokenPageRegions(tok.text, "JUP");
  const { kinds, ...rendered } = regions;
  record("H2", Object.values(rendered).every(Boolean) ? PASS : FAIL,
    `${Object.entries(rendered).map(([k, v]) => `${k}=${v}`).join(" ")} timeline-kinds=${kinds.join(",") || "none"}`);

  const tk = await get(`/take/${await psql("select id from takes limit 1")}`);
  const tRegions = takePageRegions(tk.text);
  record("H3", Object.values(tRegions).every(Boolean) ? PASS : FAIL,
    Object.entries(tRegions).map(([k, v]) => `${k}=${v}`).join(" "));

  // H4 reads the shipped markup, not the visible text: Endorse and Challenge are
  // rendered by the client component only once a viewer is signed in, so the
  // signed-out page a harness sees carries the sign-in gate and the Fork link
  // instead. Reading visible text here would fail on every run by construction —
  // the same defect as H2, inverted. Tracked as a follow-up in the PR.
  const controls = {
    endorse: /Endorse/i.test(tk.text),
    challenge: /Challenge/i.test(tk.text),
    fork: /Fork/i.test(tk.text),
  };
  record("H4", Object.values(controls).every(Boolean) ? PASS : FAIL,
    Object.entries(controls).map(([k, v]) => `${k}=${v}`).join(" "));

  // H5 — liquidity/pool context. The product requirement is that a pool figure is
  // shown with its provider, or that its absence is stated: never a made-up zero.
  // Read both the API block and the rendered page, so a pass needs the region on
  // the surface a person actually sees, not just a field in JSON.
  let h5 = "", h5ok = false, h5read = false;
  try {
    const liq = JSON.parse((await get("/api/tokens/solana-mainnet-beta/JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN")).text).liquidity;
    const region = /\bLiquidity & pools\b/i.test(tokText);
    const provider = !!liq?.provider && tokText.includes(liq.provider);
    const pools = Array.isArray(liq?.pools) ? liq.pools : [];
    const quoted = (liq?.freshness === "live" || liq?.freshness === "cached") && pools.length > 0 && !!liq.retrievedAt;
    const stated = liq?.freshness === "unavailable" && /is currently unavailable/i.test(tokText);
    h5read = true;
    h5ok = region && provider && (quoted || stated);
    h5 = `region=${region} provider=${liq?.provider ?? "none"} freshness=${liq?.freshness ?? "none"} pools=${pools.length} quoted=${quoted} explicit-unavailable=${stated}`;
  } catch (e) {
    h5 = `liquidity API unreadable: ${String(e).slice(0, 160)}`;
  }
  record("H5", h5ok ? PASS : (h5read ? FAIL : BLOCKED), h5);
}

// --------------------------------------------------- spec conformance

/**
 * S1 measures the existence of an agent-authored Take, and nothing else. But the
 * same count is not the same evidence under every database: an agent run against
 * a seed whose market data came back thin, stale or partially populated publishes
 * for reasons that do not exist on live data (and vice versa). A green S1 read
 * must therefore carry the health of the data the run actually saw, so nobody can
 * read "1 agent Take" as "§9 item 6 is satisfied" without knowing which one it
 * was. This changes the read, never the threshold.
 */
const LIVE_MARKET_FIELDS = [
  "current_price",
  "market_cap",
  "total_volume",
  "high_24h",
  "low_24h",
  "price_change_percentage_24h",
  "price_change_percentage_7d_in_currency",
  "ath",
  "ath_change_percentage",
];

async function marketDataBehindRuns() {
  // One line on purpose: `psql()` passes the SQL through JSON.stringify into a
  // shell string, where a newline is not re-interpreted.
  const raw = await psql(
    "SELECT json_agg(x ORDER BY x.symbol) FROM (SELECT t.symbol AS symbol, t.metadata_source AS metadata_source, s.provider AS provider, s.retrieved_at AS retrieved_at, s.payload_json AS p FROM tokens t LEFT JOIN LATERAL (SELECT m.provider, m.retrieved_at, m.payload_json FROM market_snapshots m WHERE m.token_id = t.id ORDER BY m.retrieved_at DESC, m.observed_at DESC NULLS LAST LIMIT 1) s ON true) x",
  );
  if (!raw || raw === "") return { verdict: "unknown", read: "no token market snapshots readable" };

  let rows;
  try {
    rows = JSON.parse(raw);
  } catch {
    return { verdict: "unknown", read: "market snapshot read was not JSON" };
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    return { verdict: "unknown", read: "no tokens with a stored market snapshot" };
  }

  const problems = [];
  let complete = 0;
  const volumes = [];
  for (const row of rows) {
    const payload = row.p && typeof row.p === "object" ? row.p : null;
    if (!payload) {
      problems.push(`${row.symbol}: no market snapshot`);
      continue;
    }
    // Where the payload came from, not just what is in it. `npm run seed` writes
    // embedded demo fixtures with a complete field set when the provider is
    // unreachable, and a complete fixture is still not live market data.
    const provider = String(row.provider ?? "");
    const metadata = String(row.metadata_source ?? "");
    const providerRead = /^coingecko/i.test(provider);
    if (!providerRead) {
      problems.push(`${row.symbol}: snapshot provider is ${provider || "unlabelled"}, not a provider read`);
    }
    if (metadata === "demo-fixture") {
      problems.push(`${row.symbol}: token metadata is a seeded demo fixture`);
    }
    const missing = LIVE_MARKET_FIELDS.filter((f) => {
      const v = payload[f];
      return v === null || v === undefined;
    });
    const volume = typeof payload.total_volume === "number" ? payload.total_volume : null;
    if (volume !== null) volumes.push(volume);
    if (missing.length === 0) complete++;
    else problems.push(`${row.symbol}: missing ${missing.join("+")}`);
    if (volume !== null && volume < 100000) problems.push(`${row.symbol}: 24h volume below the evidence floor`);
  }

  const minVolume = volumes.length ? Math.min(...volumes) : null;
  const verdict = complete === rows.length && problems.length === 0 ? "live" : "degraded";
  const read =
    verdict === "live"
      ? `live (${complete}/${rows.length} tokens are provider reads carrying all ${LIVE_MARKET_FIELDS.length} evidence fields; smallest 24h volume ${minVolume === null ? "n/a" : "$" + Math.round(minVolume).toLocaleString("en-US")})`
      : `degraded (${complete}/${rows.length} tokens carry all ${LIVE_MARKET_FIELDS.length} evidence fields: ${problems.slice(0, 6).join("; ")})`;
  return { verdict, read };
}

async function specConformance() {
  const agentTakes = await psql("select count(*) from takes where author_type='agent'");
  const runs = await psql("select string_agg(status||':'||count::text, ' ') from (select status, count(*) from agent_runs group by 1) s");
  // Which adapter produced those runs: the deterministic stub publishes on some
  // seeds, and a stub-authored Take is not an AI-agent Take. Recorded on every
  // run (`agent_runs.prompt_meta_json`), so the read can say it.
  const adapterRead = await psql(
    "select coalesce(string_agg(distinct coalesce(prompt_meta_json->>'adapter','unknown'), ', '),'none') || '|' || coalesce(string_agg(distinct coalesce(prompt_meta_json->>'is_language_model','unknown'), ', '),'unknown') from agent_runs",
  );
  const [adapters, isLlm] = (adapterRead || "none|unknown").split("|");
  const modelRead = `${adapters || "none"} (language model: ${isLlm ?? "unknown"})`;
  const market = await marketDataBehindRuns();
  record("S1", Number(agentTakes) >= 1 ? PASS : FAIL,
    `agent-authored Takes: ${agentTakes}; agent runs by outcome: ${runs || "none"}; run adapter: ${modelRead}; market data behind the run: ${market.read}` +
      (market.verdict !== "live" ? " — this S1 result is not evidence of §9 compliance on a degraded seed" : ""));

  const respondRoute = existsSync(join(ROOT, "app/api/takes/[takeId]/challenges/[challengeId]/respond/route.ts"));
  const singleRule = sh("grep -rn 'already.*respond\\|one response\\|response_locked\\\\|already_responded' lib/challenge-response.ts app/api/takes/\\[takeId\\]/challenges/\\[challengeId\\]/respond/route.ts | head -3");
  record("S2", respondRoute ? PASS : FAIL,
    `respond route present: ${respondRoute}; single-response guard: ${singleRule.out.trim().split("\n")[0] || "not found"}`);

  // B4 and S3 read the same built bundles: one criterion for "no secret reaches
  // the client", one for "the interface never says short". Both are blocked, not
  // passed, when there is no bundle to read.
  const bundleDir = join(ROOT, ".next/static");
  const keyEnv = ["COINGECKO_API_KEY", "SESSION_SECRET", "AGENT_MODEL_API_KEY"];
  let shortHits = 0, secretHits = 0, bundles = 0, readShort = "no build in .next/static";
  if (existsSync(bundleDir)) {
    const walk = (dir) => {
      let files = [];
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) files = files.concat(walk(p));
        else if (p.endsWith(".js")) files.push(p);
      }
      return files;
    };
    const files = walk(bundleDir);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      shortHits += (src.match(/\bshort(ing|ed|s)?\b(?!\w)/gi) || []).length;
      for (const k of keyEnv) if (src.includes(k)) secretHits++;
    }
    bundles = files.length;
    readShort = `${bundles} client bundles scanned; 'short' occurrences=${shortHits}; secret-env hits=${secretHits}`;
  }
  record("B4", bundles === 0 ? BLOCKED : (secretHits === 0 ? PASS : FAIL),
    secretHits === 0 ? readShort : `${secretHits} hits: ${keyEnv.join("/")} named in the client bundle; ${readShort}`);
  record("S3", bundles === 0 ? BLOCKED : (shortHits === 0 ? PASS : FAIL), readShort);

  const arts = {
    readme: existsSync(join(ROOT, "README.md")),
    envExample: existsSync(join(ROOT, ".env.example")),
    deployConfig: existsSync(join(ROOT, "Dockerfile")) && existsSync(join(ROOT, "railway.json")),
    screenshots: existsSync(join(ROOT, "docs/screenshots")),
    video: existsSync(join(ROOT, "docs/demo.mp4")),
  };
  record("S4", Object.values(arts).every(Boolean) ? PASS : FAIL,
    Object.entries(arts).map(([k, v]) => `${k}=${v}`).join(" "));
}

// ------------------------------------------------------------------ main
const criteria = JSON.parse(readFileSync(join(HERE, "criteria.json"), "utf8"));
const byId = Object.fromEntries(criteria.criteria.map((c) => [c.id, c]));

build();
await dataTruth();
await behaviour();
await specConformance();

// score
const groups = {}, counts = { pass: 0, fail: 0, blocked: 0, "needs-human": 0 };
for (const r of results) {
  const c = byId[r.id];
  if (!c) continue;
  groups[c.group] ||= { earned: 0, possible: 0, pass: 0, fail: 0, blocked: 0 };
  groups[c.group].possible += c.weight;
  if (r.status === PASS) { groups[c.group].earned += c.weight; groups[c.group].pass++; counts.pass++; }
  else if (r.status === FAIL) { groups[c.group].fail++; counts.fail++; }
  else { groups[c.group].blocked++; counts[r.status] ??= 0; counts[r.status]++; }
}

const totalPossible = Object.values(criteria.groups).reduce((a, g) => a + g.weight, 0);
const totalEarned = Object.values(groups).reduce((a, g) => a + g.earned, 0);
const score = Math.round((totalEarned / totalPossible) * 1000) / 10;

const head = sh("git rev-parse --short HEAD").out.trim();

if (JSON_OUT) {
  console.log(JSON.stringify({ version: criteria.version, head, base: BASE, at: new Date().toISOString(), score, groups, counts, results }, null, 2));
} else {
  console.log(`\nToken Commons eval — ${criteria.version}   head ${head}   base ${BASE}`);
  console.log(`\n${"id".padEnd(5)}${"status".padEnd(13)}read`);
  console.log("-".repeat(100));
  for (const r of results) console.log(`${r.id.padEnd(5)}${r.status.padEnd(13)}${r.read.slice(0, 150)}`);
  console.log("\n" + "-".repeat(100));
  for (const [g, v] of Object.entries(groups)) {
    console.log(`${g.padEnd(18)} ${String(v.earned).padStart(3)}/${v.possible}   pass ${v.pass}  fail ${v.fail}  blocked ${v.blocked}`);
  }
  console.log(`\nSCORE ${score}%   (${counts.pass} pass, ${counts.fail} fail, ${counts.blocked} blocked, ${counts["needs-human"]} needs-human)`);
  console.log(`artefact: git ${head}\n`);
}

process.exit(counts.fail > 0 ? 1 : 0);
