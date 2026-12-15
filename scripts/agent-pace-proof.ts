/**
 * Proof: the agent publishes once, then holds until the claim itself changes.
 *
 * Runs the real `runAgent` pipeline (evidence gate, daily floor, model, verifier,
 * compile, the material-change gate, write) against the deterministic stub, which
 * is labelled as such on every run row. Every price in the sequence is a real
 * captured read from the seed. Four runs, in the order a cadence would make them:
 *
 *   1. no claim of its own on this token, so it publishes;
 *   2. the same token minutes later: held by the daily floor;
 *   3. a day later, the day cleared and the same snapshot replayed: the claim is
 *      the same one, so it is held, and the reason names what was compared;
 *   4. a stored read whose price is within 2% of the first one and whose measured
 *      week is deeper, so the target it derives is outside the tolerance and it
 *      publishes even though the tape barely moved. This is the case a price-move
 *      gate could not reach: a new claim on a flat tape.
 *
 * The script edits the scratch record in two places and prints each one: it
 * removes the seed's own agent Takes on the token, and it backdates the Take from
 * run 1 by a day. Both only put the record in the state a cadence would find it
 * in. No price is written and no Take is written by this script.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool, execute, query } from "../lib/db";
import { listAgents, runAgent } from "../lib/agent/run";
import { AGENT_PACE } from "../lib/agent/throttle";

const TOKEN_SYMBOL = process.env.PACE_PROOF_SYMBOL ?? "JUP";

interface StoredRead {
  id: string;
  observed: string;
  price: number;
  change24: number;
  change7d: number;
}

/**
 * Every stored read of this token that carries the fields an evidence-graded run
 * needs, newest first. The seed's daily closes carry a price and a change and no
 * volume, so they cannot support a claim and are excluded by the same policy the
 * run itself applies.
 */
async function completeReads(tokenId: string): Promise<StoredRead[]> {
  const rows = await query<{
    id: string;
    observed_at: string;
    price: number;
    change24: number;
    change7d: number;
  }>(
    `SELECT id, observed_at,
            (payload_json->>'current_price')::float8 AS price,
            (payload_json->>'price_change_percentage_24h')::float8 AS change24,
            (payload_json->>'price_change_percentage_7d_in_currency')::float8 AS change7d
       FROM market_snapshots
      WHERE token_id = $1
        AND jsonb_typeof(payload_json->'total_volume') = 'number'
        AND jsonb_typeof(payload_json->'low_24h') = 'number'
        AND jsonb_typeof(payload_json->'high_24h') = 'number'
        AND jsonb_typeof(payload_json->'price_change_percentage_24h') = 'number'
        AND jsonb_typeof(payload_json->'price_change_percentage_7d_in_currency') = 'number'
      ORDER BY observed_at DESC`,
    [tokenId],
  );
  return rows.map((r) => ({
    id: r.id,
    observed: new Date(r.observed_at).toISOString(),
    price: Number(r.price),
    change24: Number(r.change24),
    change7d: Number(r.change7d),
  }));
}

/** True when the two measured windows agree, which is what a directional claim needs. */
function directional(r: StoredRead): boolean {
  return Math.sign(r.change24) === Math.sign(r.change7d) && r.change24 !== 0 && r.change7d !== 0;
}

function show(label: string, r: Awaited<ReturnType<typeof runAgent>>): void {
  console.log(`\n${label}`);
  console.log(`  status:   ${r.status}`);
  console.log(`  adapter:  ${r.adapter}${r.isLanguageModel ? "" : " (not a language model)"}`);
  console.log(`  attempts: ${r.attempts}`);
  console.log(`  take:     ${r.takeId ?? "none"}`);
  if (r.reason) console.log(`  reason:   ${r.reason}`);
}

interface RunRow {
  id: string;
  status: string;
  abstain_reason: string | null;
  prompt_meta_json: unknown;
}

interface ClaimComparisonAudit {
  gate?: string;
  held?: boolean;
  reason?: string;
  tolerancePct?: number;
  direction?: { last?: string; next?: string; differs?: boolean };
  target?: { last?: number | null; next?: number | null; movedPct?: number | null; differs?: boolean };
  invalidation?: { lastKinds?: string[]; nextKinds?: string[]; newKinds?: string[] };
}

interface PaceAudit {
  gate?: string;
  held?: boolean;
  published_today?: number;
  news_since_last_take?: number;
  claim_change?: ClaimComparisonAudit | null;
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
    `policy:  1 Take per token per day, 2 when matched news arrives; a new Take must move the direction, the target by ${AGENT_PACE.targetTolerancePct}% or more, or the ways it says it is wrong`,
  );

  const removed = await execute(
    `DELETE FROM takes WHERE author_type = 'agent' AND token_id = $1`,
    [token.id],
  );
  console.log(`\nscratch: removed ${removed} seeded agent Take(s) on ${token.symbol}`);

  const reads = await completeReads(token.id);
  // The two most recent stored reads that can support a directional claim. Read B
  // is the later one, so the run that replays it is later on the same clock the
  // floor reads.
  const directionalReads = reads.filter(directional);
  const deeper = directionalReads[0];
  const first = directionalReads[1];
  if (!first || !deeper) {
    throw new Error(`fewer than two stored reads of ${token.symbol} support a directional claim`);
  }
  console.log(
    `read A:  ${first.id} at ${first.price} USD, 24h ${first.change24}%, 7d ${first.change7d}% (observed ${first.observed})`,
  );
  console.log(
    `read B:  ${deeper.id} at ${deeper.price} USD, 24h ${deeper.change24}%, 7d ${deeper.change7d}% (observed ${deeper.observed})`,
  );
  console.log(
    `         read B's price is ${(Math.abs(deeper.price / first.price - 1) * 100).toFixed(2)}% from read A's and its measured week is ${Math.abs(deeper.change7d - first.change7d).toFixed(2)} points deeper`,
  );

  const run = async (snapshot: StoredRead) =>
    runAgent({
      agentId: agent.id,
      tokenId: token.id,
      snapshotId: snapshot.id,
      asOf: snapshot.observed,
    });

  const one = await run(first);
  show("run 1: the agent has no claim of its own on this token", one);

  const two = await run(first);
  show("run 2: the same token again, minutes later", two);

  // Clear the day so the material-change gate is what answers the third run. The
  // published Take keeps its own price and its own claim; only the day moves, to
  // the hour before this run's own clock, so the floor cannot be what holds it.
  if (one.takeId) {
    const moved = await execute(
      `UPDATE takes SET created_at = date_trunc('day', $2::timestamptz) - interval '1 hour'
        WHERE id = $1`,
      [one.takeId, first.observed],
    );
    console.log(`\nscratch: moved run 1's Take to the day before the run's clock (${moved} row)`);
  }
  const three = await run(first);
  show("run 3: a day later, the same snapshot, so the same claim", three);

  const four = await run(deeper);
  show("run 4: a read 0.5% away on price and deeper on the week, so the target moves", four);

  const runs = await query<RunRow>(
    `SELECT id, status, abstain_reason, prompt_meta_json FROM agent_runs
      WHERE token_id = $1 ORDER BY created_at DESC LIMIT 4`,
    [token.id],
  );
  const changeReasons = new Map<string, string>();
  console.log("\nstored run rows, newest first (this is what the agent page prints):");
  for (const r of runs) {
    const meta = r.prompt_meta_json as { pace_gate?: PaceAudit | null } | null;
    const gate = meta?.pace_gate;
    console.log(`  ${r.status.padEnd(9)} ${r.abstain_reason ?? "not applicable"}`);
    if (gate) {
      console.log(
        `            floor: gate=${String(gate.gate)} held=${String(gate.held)} published_today=${String(
          gate.published_today,
        )} news_since=${String(gate.news_since_last_take)}`,
      );
      const change = gate.claim_change;
      if (change) {
        changeReasons.set(r.id, String(change.reason ?? ""));
        const target = change.target ?? {};
        const invalidation = change.invalidation ?? {};
        console.log(
          `            claim: gate=${String(change.gate)} direction=${String(change.direction?.last)}->${String(
            change.direction?.next,
          )} target=${String(target.last)}->${String(target.next)} (${String(target.movedPct)}%, tolerance ${String(
            change.tolerancePct,
          )}%) invalidation=[${(invalidation.lastKinds ?? []).join(",")}]->[${(invalidation.nextKinds ?? []).join(",")}]`,
        );
        console.log(`                   :: ${String(change.reason)}`);
      }
    }
  }

  const ok =
    one.status === "published" &&
    two.status === "abstained" &&
    three.status === "abstained" &&
    four.status === "published" &&
    /already published/.test(two.reason ?? "") &&
    /under the 2% floor/.test(three.reason ?? "") &&
    /above the 2% floor/.test(changeReasons.get(four.runId) ?? "");
  console.log(
    ok
      ? "\nPROOF: run 1 published, run 2 was held by the daily floor, run 3 was held because the claim had not changed, run 4 published because the target moved beyond the tolerance"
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
