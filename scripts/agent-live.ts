/**
 * Exercise the agent against the real model, on a live seeded database.
 *
 *   npm run agent:live                      # every market instrument, one run each
 *   npm run agent:live -- JUP               # one token by symbol or id
 *   npm run agent:live -- --no-news         # skip the news ingest
 *   npm run agent:live -- --require-publish # exit non-zero unless a Take lands
 *   AGENT_DEBUG_RAW=1 npm run agent:live    # also store each raw model reply
 *
 * Candidates are market instruments, read with `lib/counts.ts`'s rule, not every
 * row in `tokens`: the devnet `TEST` token exists so the swap widget has a pool,
 * has no CoinGecko id, and used to consume one of the cadence's slots every hour
 * before failing it. A token that cannot be sourced is now reported as a skip
 * with its reason, so `agent:live failed:` in the log means a failure.
 *
 * `--require-publish` is for an acceptance check. Without it a run that publishes
 * nothing exits 0 and prints the reasons, which is right for a probe and wrong
 * for a gate. A run that fails exits 1 either way.
 *
 * What it does, in order, and nothing else:
 *   1. ingests publisher news so the agent's news layer is populated (best
 *      effort: a feed outage is printed, never invented around);
 *   2. runs the agent once per candidate token through the real pipeline;
 *   3. evaluates any Take it published, so "the forecast settles" is observed
 *      rather than assumed;
 *   4. prints every abstention and skip reason in full, because the reasons are
 *      the finding when a run does not publish.
 *
 * It never nudges the model toward publishing and never writes a Take itself.
 * Requires DATABASE_URL and (for a real model) AGENT_MODEL_API_KEY,
 * AGENT_MODEL_BASE_URL, AGENT_MODEL_ID.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool } from "../lib/db";
import { listTokens } from "../lib/repo";
import { ingestNewsForTokens } from "../lib/news";
import { evaluateTake } from "../lib/evaluate";
import { listAgents, runAgent } from "../lib/agent/run";
import { cadenceDisposition, listCadenceCandidates } from "../lib/agent/candidates";
import { resolveAdapter } from "../lib/agent/model";

function arg(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const agentArg = arg("--agent");
  const only = process.argv.slice(2).find((a, i, all) => {
    if (a.startsWith("--")) return false;
    return all[i - 1] !== "--agent";
  }) ?? null;
  const skipNews = process.argv.includes("--no-news");
  const requirePublish = process.argv.includes("--require-publish");

  const agents = await listAgents();
  if (agents.length === 0) {
    console.error("no agents registered, run `npm run seed` first");
    await closePool();
    process.exit(1);
  }
  const agent = agentArg
    ? agents.find((a) => a.id === agentArg || a.name === agentArg)
    : agents[0];
  if (!agent) {
    console.error(`agent "${agentArg}" not found; known: ${agents.map((a) => a.name).join(", ")}`);
    await closePool();
    process.exit(1);
  }

  const captureRaw = process.env.AGENT_DEBUG_RAW === "1";
  const adapter = resolveAdapter();
  console.log(`agent:   ${agent.name} (${agent.id})`);
  console.log(`model:   ${adapter.label}${adapter.isLanguageModel ? "" : "  <-- NOT a language model; publish runs will be stubs"}`);
  if (captureRaw) console.log("debug:   AGENT_DEBUG_RAW=1, raw replies go to agent_runs.prompt_meta_json.raw_outputs");

  const tokens = (await listCadenceCandidates()).filter(
    (t) => !only || t.symbol.toLowerCase() === only.toLowerCase() || t.id === only,
  );
  if (tokens.length === 0) {
    const named = only
      ? (await listTokens()).find(
          (t) => t.symbol.toLowerCase() === only.toLowerCase() || t.id === only,
        )
      : undefined;
    const disposition = named ? cadenceDisposition(named) : null;
    console.error(
      named && disposition?.status === "skip"
        ? `${named.symbol} is stored but is not cadence work: ${disposition.reason}`
        : only
          ? `no market instrument matched "${only}"`
          : "no market instrument is stored",
    );
    await closePool();
    process.exit(1);
  }

  if (!skipNews) {
    try {
      const report = await ingestNewsForTokens(tokens);
      const feeds = report.feeds
        .map((f) => `${f.provider} ${f.status} fetched=${f.itemsFetched} matched=${f.itemsMatched}`)
        .join("; ");
      console.log(`news:    classifier=${report.matchedBy}, ${report.inserted} new event(s) | ${feeds}`);
    } catch (err) {
      console.warn(`news:    ingest failed (${err instanceof Error ? err.message : String(err)}); running without it`);
    }
  }

  console.log("");
  const published: { token: string; takeId: string }[] = [];
  const tally = new Map<string, number>();
  const count = (status: string) => tally.set(status, (tally.get(status) ?? 0) + 1);
  let attempted = 0;

  for (const token of tokens) {
    const disposition = cadenceDisposition(token);
    if (disposition.status === "skip") {
      count("skipped");
      console.log(`${token.symbol.padEnd(6)} ${"skipped".padEnd(9)} reason: ${disposition.reason}`);
      continue;
    }
    attempted += 1;
    const r = await runAgent({ agentId: agent.id, tokenId: token.id });
    count(r.status);
    const layers = r.contextLayers
      ? `news=${r.contextLayers.news} pools=${r.contextLayers.pools} takes=${r.contextLayers.rivalTakes} derived=${r.contextLayers.derived}`
      : "no context";
    const grade = r.evidenceGrade ?? "-";
    console.log(`${token.symbol.padEnd(6)} ${r.status.padEnd(9)} grade=${grade} attempts=${r.attempts} ${layers}`);
    if (r.status === "published" && r.takeId) {
      published.push({ token: token.symbol, takeId: r.takeId });
      console.log(`       take ${r.takeId}`);
      for (const f of r.verifiedFacts) console.log(`       evidence: ${f.field} -> ${f.claim}`);
    } else if (r.reason) {
      console.log(`       reason: ${r.reason}`);
    }
    for (const a of r.attemptLog) {
      console.log(`       attempt ${a.attempt}: ${a.outcome}${a.detail ? `: ${a.detail}` : ""}`);
    }
    if (r.problems.length > 0) {
      for (const p of r.problems) console.log(`       problem: ${p.code} ${p.detail}`);
    }
    if (captureRaw && r.rawOutputs) {
      for (const raw of r.rawOutputs) {
        console.log(`       --- raw attempt ${raw.attempt} (${raw.text.length} chars) ---`);
        console.log(raw.text);
      }
    }
  }

  // An agent Take that cannot settle is worse than no Take, so settle it now.
  if (published.length > 0) {
    console.log("");
    console.log("evaluation:");
    for (const p of published) {
      const e = await evaluateTake(p.takeId);
      console.log(`${p.token.padEnd(6)} ${e.result}: ${e.reason}`);
    }
  }

  console.log("");
  console.log(
    `summary: ${published.length}/${attempted} published | ${[...tally.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join(" ")}`,
  );
  if (published.length === 0 && attempted === 0) {
    console.log("No run was attempted, so nothing could be published. Each line above carries its reason.");
  } else if (published.length === 0) {
    console.log("No Take was published. The reasons above are what the model was given and what it said; they are the finding.");
  }

  // A skip is not a failure, and a failure is not a skip: only a run that
  // failed makes this exit non-zero.
  const failed = tally.get("failed") ?? 0;
  if (failed > 0) {
    console.error(`agent:live failed: ${failed} of ${attempted} run(s) failed; the reasons are above`);
    await closePool();
    process.exit(1);
  }
  if (published.length === 0 && requirePublish) {
    console.error("--require-publish: nothing was published, so this run is a failure for acceptance purposes.");
    await closePool();
    process.exit(1);
  }

  await closePool();
}

main().catch(async (err) => {
  console.error("agent:live failed:", err instanceof Error ? err.message : err);
  await closePool();
  process.exit(1);
});
