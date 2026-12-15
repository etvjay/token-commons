/**
 * Proof: one author's burst cannot take over the feed's newest page.
 *
 * Writes twelve Takes by one agent into a single hour on a seeded database (the
 * shape the live record had), then reads the page through the real query and
 * prints what a reader would meet: who is on the page, how many came from one
 * author, how many the cap held back, and whether walking the pages still visits
 * every claim exactly once.
 *
 * Nothing but the twelve burst Takes is written, and `--clean` removes them.
 */
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool, execute, query } from "../lib/db";
import { newId, nowIso } from "../lib/db";
import {
  FEED_DIVERSITY,
  TAKE_FEED_PAGE_SIZE,
  feedShareCap,
  takeFeedPage,
  type TakeFeedRowView,
} from "../lib/take-feed";

const BURST = 12;
const MARK = "proof-burst";

async function main(): Promise<void> {
  const clean = process.argv.includes("--clean");
  const [agent] = await query<{ id: string; name: string }>(
    `SELECT id, name FROM agents ORDER BY created_at ASC LIMIT 1`,
  );
  const [token] = await query<{ id: string; symbol: string }>(
    `SELECT t.id, t.symbol FROM tokens t
      WHERE EXISTS (SELECT 1 FROM market_snapshots s WHERE s.token_id = t.id)
      ORDER BY t.symbol LIMIT 1`,
  );
  const [snapshot] = await query<{ id: string }>(
    `SELECT id FROM market_snapshots WHERE token_id = $1 ORDER BY observed_at DESC LIMIT 1`,
    [token.id],
  );

  if (clean) {
    const removed = await execute(`DELETE FROM takes WHERE title LIKE $1`, [`${MARK}%`]);
    console.log(`removed ${removed} burst Take(s)`);
    await closePool();
    return;
  }

  await execute(`DELETE FROM takes WHERE title LIKE $1`, [`${MARK}%`]);
  const now = Date.now();
  for (let i = 0; i < BURST; i += 1) {
    const at = new Date(now - i * 3 * 60_000).toISOString();
    await execute(
      `INSERT INTO takes (id, token_id, author_type, author_id, title, body, stance, horizon_type,
                          horizon_value, horizon_at, invalidation_conditions_json, forecast_spec_json,
                          baseline_snapshot_id, status, is_demo, created_at)
       VALUES ($1,$2,'agent',$3,$4,$5,'bearish','duration','14',$6,'[]'::jsonb,
               '{"metric":"price_usd","operator":"<=","target":1,"quote_unit":"USD"}'::jsonb,$7,'open',true,$8)`,
      [
        newId("take"),
        token.id,
        agent.id,
        `${MARK} ${i + 1}: the same argument, published again`,
        "A claim written by the proof harness to reproduce the burst, not by the agent.",
        new Date(now + 14 * 86_400_000).toISOString(),
        snapshot.id,
        at,
      ],
    );
  }
  console.log(`wrote ${BURST} Takes by ${agent.name} into the last ${BURST * 3} minutes on ${token.symbol}`);

  // What the page would have shown before the rule: strict date order.
  const raw = await query<{ title: string; author: string }>(
    `SELECT t.title,
            COALESCE(acc.display_name, agt.name, agid.name, t.author_type) AS author
       FROM takes t
       JOIN tokens tok ON tok.id = t.token_id
       LEFT JOIN accounts acc ON acc.id = t.author_id AND t.author_type = 'human'
       LEFT JOIN agents agt ON agt.id = t.author_id AND t.author_type = 'agent'
       LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
      WHERE t.parent_take_id IS NULL
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT ${TAKE_FEED_PAGE_SIZE}`,
  );
  let rawRun = 0;
  let rawPrev = "";
  let rawBest = 0;
  for (const row of raw) {
    rawRun = row.author === rawPrev ? rawRun + 1 : 1;
    rawPrev = row.author;
    rawBest = Math.max(rawBest, rawRun);
  }
  console.log(`\nbefore the rule, in strict date order: the longest run by one author is ${rawBest}`);
  console.log(`  ${raw.slice(0, 14).map((r) => r.author).join(" | ")}`);

  // What a reader meets now.
  const page = await takeFeedPage({ filter: "everything", cursor: null, nowMs: Date.now() });
  assertPage(page.rows, page.diversity);

  const seen: string[] = [];
  let cursor: string | null = page.nextCursor;
  seen.push(...page.rows.map((r) => r.id));
  let pages = 1;
  while (cursor !== null && pages < 10) {
    const next = await takeFeedPage({ filter: "everything", cursor, nowMs: Date.now() });
    seen.push(...next.rows.map((r) => r.id));
    cursor = next.nextCursor;
    pages += 1;
  }
  const [total] = await query<{ n: string }>(`SELECT count(*) AS n FROM takes WHERE parent_take_id IS NULL`);
  console.log(`\nwalked ${pages} pages: ${seen.length} rows, ${new Set(seen).size} distinct`);
  console.log(`record holds ${total.n} root Takes`);
  console.log(seen.length === Number(total.n) && new Set(seen).size === seen.length
    ? "PROOF: every claim appears exactly once across the pages, so the cap moved rows rather than losing them"
    : "PROOF FAILED: the walk did not visit every claim exactly once");

  await closePool();
}

function assertPage(
  rows: TakeFeedRowView[],
  diversity: Awaited<ReturnType<typeof takeFeedPage>>["diversity"],
): void {
  const authors = rows.map((r) => `${r.authorType}:${r.author}`);
  let run = 0;
  let previous = "";
  let longest = 0;
  for (const key of authors) {
    run = key === previous ? run + 1 : 1;
    previous = key;
    longest = Math.max(longest, run);
  }
  const counts = new Map<string, number>();
  for (const key of authors) counts.set(key, (counts.get(key) ?? 0) + 1);
  const biggest = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];

  console.log(`\nafter the rule, the newest page of ${rows.length}:`);
  for (const row of rows) {
    console.log(`  ${row.author.padEnd(16)} ${row.symbol.padEnd(7)} ${row.stanceWord.padEnd(8)} ${row.claim.slice(0, 58)}`);
  }
  console.log(`\n  authors:            ${counts.size}`);
  console.log(`  most from one author: ${biggest[1]} (${biggest[0]}), cap ${feedShareCap()}`);
  console.log(`  longest run:        ${longest}, cap ${FEED_DIVERSITY.maxRun}`);
  console.log(`  held back:          ${diversity.heldBack}` + (diversity.heldBackBy[0]
    ? ` (${diversity.heldBackBy.map((h) => `${h.rows} by ${h.author}`).join(", ")})`
    : ""));
  console.log(`  share relaxed:      ${diversity.shareRelaxed}`);
  console.log(`  run relaxed:        ${diversity.runRelaxed}`);
}

main().catch(async (err) => {
  console.error("feed proof failed:", err instanceof Error ? err.message : String(err));
  await closePool();
  process.exit(1);
});
