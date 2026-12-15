/**
 * Proof: the agent publishes once, then holds, on a seeded database.
 *
 * Runs the real `runAgent` pipeline (evidence gate, pace gate, model, verifier,
 * compile, write) against the deterministic stub, which is labelled as such on
 * every run row. Every price in the sequence is a real captured read. Three
 * things are done to the scratch record to put it in the state a fresh
 * deployment is in, and the script prints each one as it does it:
 *
 *   1. the seed's own agent Takes on this token are removed, so the agent has no
 *      prior claim of its own on it;
 *   2. the Take the first run publishes is backdated by a day, so the daily floor
 *      is clear and the material-change gate is the one under test;
 *   3. nothing else. No price is written, and no Take is written by this script.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool, execute, query } from "../lib/db";
import { listAgents, runAgent } from "../lib/agent/run";
import { AGENT_PACE } from "../lib/agent/throttle";

const TOKEN_SYMBOL = process.env.PACE_PROOF_SYMBOL ?? "GOOGLx";

interface StoredRead {
  id: string;
  observed: string;
  retrieved: string;
  price: number;
}

async function newestRead(tokenId: string): Promise<StoredRead> {
  const [row] = await query<{ id: string; observed_at: string; retrieved_at: string; price: string }>(
    `SELECT id, observed_at, retrieved_at, payload_json->>'current_price' AS price
       FROM market_snapshots WHERE token_id = $1
      ORDER BY observed_at DESC, retrieved_at DESC LIMIT 1`,
    [tokenId],
  );
  return {
    id: row.id,
    observed: new Date(row.observed_at).toISOString(),
    retrieved: new Date(row.retrieved_at).toISOString(),
    price: Number(row.price),
  };
}

function show(label: string, r: Awaited<ReturnType<typeof runAgent>>): void {
  console.log(`\n${label}`);
  console.log(`  status:   ${r.status}`);
  console.log(`  adapter:  ${r.adapter}${r.isLanguageModel ? "" : " (not a language model)"}`);
  console.log(`  attempts: ${r.attempts}`);
  console.log(`  take:     ${r.takeId ?? "none"}`);
  if (r.reason) console.log(`  reason:   ${r.reason}`);
}

async function main(): Promise<void> {
  if (process.env.PACE_PROOF !== "1") {
    console.error(
      "This harness edits the record it runs against. It is for a scratch database, so it refuses to run unless PACE_PROOF=1.",
    );
    process.exit(1);
  }
  const [agent] = await listAgents();
  const [token] = await query<{ id: string; symbol: string }>(
    `SELECT id, symbol FROM tokens WHERE symbol = $1`,
    [TOKEN_SYMBOL],
  );

  console.log(`agent:   ${agent.name} (${agent.id})`);
  console.log(`token:   ${token.symbol} (${token.id})`);
  console.log(
    `policy:  1 Take per token per day, 2 when matched news arrives, ${AGENT_PACE.materialMovePct}% move counts as material`,
  );

  const removed = await execute(
    `DELETE FROM takes WHERE author_type = 'agent' AND token_id = $1`,
    [token.id],
  );
  console.log(`\nscratch: removed ${removed} seeded agent Take(s) on ${token.symbol}`);

  const read = await newestRead(token.id);
  console.log(`read:    ${read.id} at ${read.price} USD (observed ${read.observed}, retrieved ${read.retrieved})`);

  const run = async (label: string) =>
    runAgent({ agentId: agent.id, tokenId: token.id, snapshotId: read.id, asOf: read.retrieved });

  const first = await run("run 1");
  show("run 1: the agent has no claim of its own on this token", first);

  const second = await run("run 2");
  show("run 2: the same token again, minutes later", second);

  // Clear the day so the material-change gate is what answers the third run.
  // The published Take keeps its own price; only the day moves.
  if (first.takeId) {
    const moved = await execute(
      `UPDATE takes SET created_at = created_at - interval '1 day' WHERE id = $1`,
      [first.takeId],
    );
    console.log(`\nscratch: backdated run 1's Take by one day (${moved} row)`);
  }
  const third = await run("run 3");
  show("run 3: a day later, and the price has not moved", third);

  const runs = await query<{ status: string; abstain_reason: string | null; prompt_meta_json: unknown }>(
    `SELECT status, abstain_reason, prompt_meta_json FROM agent_runs
      WHERE token_id = $1 ORDER BY created_at DESC LIMIT 3`,
    [token.id],
  );
  console.log("\nstored run rows, newest first (this is what the agent page prints):");
  for (const r of runs) {
    const meta = r.prompt_meta_json as { pace_gate?: Record<string, unknown> } | null;
    const gate = meta?.pace_gate;
    console.log(`  ${r.status.padEnd(9)} ${r.abstain_reason ?? "not applicable"}`);
    if (gate) {
      console.log(
        `            gate=${String(gate.gate)} held=${String(gate.held)} published_today=${String(
          gate.published_today,
        )} news_since=${String(gate.news_since_last_take)} last_price=${String(
          gate.last_take_price,
        )} now=${String(gate.price_now)}`,
      );
    }
  }

  const ok =
    first.status === "published" &&
    second.status === "abstained" &&
    third.status === "abstained" &&
    /already published/.test(second.reason ?? "") &&
    /moved 0\.00%/.test(third.reason ?? "");
  console.log(
    ok
      ? "\nPROOF: run 1 published, run 2 was held by the daily floor, run 3 was held because nothing had moved"
      : "\nPROOF FAILED: the sequence did not match the expected gates",
  );
  await closePool();
  if (!ok) process.exit(1);
}

main().catch(async (err) => {
  console.error("pace proof failed:", err instanceof Error ? err.message : String(err));
  await closePool();
  process.exit(1);
});
