/**
 * The cadence's candidate list, tested where it cost the cadence its hour.
 *
 * Three claims:
 *
 *   1. A candidate is a market instrument, by the rule `lib/counts.ts` owns: the
 *      devnet test token is not a candidate and the SQL that builds the list is
 *      the exported predicate itself, not a copy of it, so the cadence cannot
 *      exclude a different set from the one the reader-facing counts exclude.
 *   2. A stored token with no CoinGecko id produces a skip with its reason, and
 *      a skip is not a failure: nothing was attempted, so nothing failed.
 *   3. A token named explicitly on the command line is still held to the same
 *      rule, so `agent:live -- TEST` says why instead of attempting it.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { newDb } from "pg-mem";
import { MARKET_INSTRUMENT_SQL, isDevnetTestToken } from "../counts";
import {
  AGENT_CANDIDATE_SQL,
  NO_PROVIDER_ID_REASON,
  cadenceDisposition,
  listCadenceCandidates,
  type CadenceDisposition,
  type CandidateQuery,
} from "./candidates";

const SCHEMA = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const EM_DASH = /\u2014/;

/** The reason a skipped token carries, with the status asserted on the way. */
function skipReason(d: CadenceDisposition): string {
  assert.equal(d.status, "skip");
  return d.status === "skip" ? d.reason : "";
}

function token(over: { network?: string; coingecko_id?: string | null } = {}) {
  return {
    network: "solana-mainnet-beta",
    coingecko_id: "nvidia-xstock",
    ...over,
  };
}

/* ------------------------------------------------------------- the rule */

test("the candidate list is the shared rule, not a second copy of it", () => {
  assert.ok(
    AGENT_CANDIDATE_SQL.includes(MARKET_INSTRUMENT_SQL),
    "the WHERE clause carries the exported predicate from lib/counts.ts verbatim",
  );
  assert.ok(
    AGENT_CANDIDATE_SQL.includes("FROM tokens k"),
    "the query reads the token row through the alias the predicate is written against",
  );
});

test("a token with no CoinGecko id is a skip that carries its reason", () => {
  const d = cadenceDisposition(token({ coingecko_id: null }));
  assert.equal(skipReason(d), NO_PROVIDER_ID_REASON);
  assert.equal(NO_PROVIDER_ID_REASON, "token has no CoinGecko id, so no snapshot can be sourced");
  assert.doesNotMatch(NO_PROVIDER_ID_REASON, EM_DASH);
});

test("the devnet test token is held out even when it is named explicitly", () => {
  // It carries a provider id here on purpose: the network is the rule, so an id
  // on the row cannot make the swap widget's test pool into cadence work.
  const d = cadenceDisposition(token({ network: "solana-devnet", coingecko_id: "made-up-id" }));
  assert.match(skipReason(d), /not a market instrument/);
  assert.equal(isDevnetTestToken({ network: "solana-devnet" }), true);
  assert.doesNotMatch(skipReason(d), EM_DASH);
});

test("a market instrument that can be sourced is the only thing that runs", () => {
  assert.equal(cadenceDisposition(token()).status, "run");
  assert.equal(cadenceDisposition(token({ coingecko_id: "jupiter-exchange-solana" })).status, "run");
});

/* ------------------------------------------------------- the list itself */

async function db(): Promise<{ q: CandidateQuery; close: () => Promise<void> }> {
  const mem = newDb();
  mem.public.none(SCHEMA);
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();
  const client = await pool.connect();
  const q: CandidateQuery = async (sql, params = []) =>
    (await client.query(sql, params as unknown[])).rows;
  return {
    q,
    close: async () => {
      client.release();
      await pool.end();
    },
  };
}

test("the candidate list leaves the devnet test token out and keeps everything else", async () => {
  const { q, close } = await db();
  try {
    await q(
      `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, metadata_source, asset_class, is_demo) VALUES
         ('tok_nvda', 'solana-mainnet-beta', 'mint_nvda', 'NVDAx', 'NVIDIA xStock', 'nvidia-xstock', 'coingecko', 'tokenized_equity', false),
         ('tok_jup', 'solana-mainnet-beta', 'mint_jup', 'JUP', 'Jupiter', NULL, 'coingecko', 'crypto', false),
         ('tok_test', 'solana-devnet', 'mint_test', 'TEST', 'Devnet test token', NULL, 'seeded', 'crypto', true),
         ('tok_upper', 'SOLANA-DEVNET', 'mint_upper', 'TEST2', 'Second devnet row', 'someone-id', 'seeded', 'crypto', true)`,
    );

    const candidates = await listCadenceCandidates(q);
    assert.deepEqual(
      candidates.map((c) => c.symbol),
      ["JUP", "NVDAx"],
      "the two devnet rows are out, in any spelling, and the mainnet rows are in",
    );
    assert.equal(candidates.some((c) => c.network.toLowerCase().includes("devnet")), false);

    // The token with no provider id is still a candidate: whether it can be
    // sourced is a separate question from whether it is a market instrument,
    // and the answer to that one is a skip, not a silent disappearance.
    const jup = candidates.find((c) => c.symbol === "JUP")!;
    assert.equal(cadenceDisposition(jup).status, "skip");

    // Every candidate the list does return is a market instrument by the pure rule.
    for (const c of candidates) assert.equal(isDevnetTestToken(c), false);
  } finally {
    await close();
  }
});
