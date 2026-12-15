import type { QueryResultRow } from "pg";
import { MARKET_INSTRUMENT_SQL, isDevnetTestToken } from "../counts";
import { query } from "../db";
import type { Token } from "../types";

/**
 * The tokens a cadence run may choose its work from.
 *
 * The defect this exists for: the hourly cadence runs `npm run agent:live`, and
 * that script picked its candidates with `listTokens()` (`SELECT * FROM tokens`).
 * The devnet `TEST` token is a stored row, so it was a candidate, and every hour
 * the worker spent one of its slots on a token it can never write about. `TEST`
 * has no CoinGecko id, so no snapshot can be sourced for it, and `runAgent`
 * threw before writing anything. The script's catch then printed `agent:live
 * failed:` and exited 1, so the log carried a failure every hour, and a real
 * failure in that log read like the noise this one made.
 *
 * A cadence candidate is a market instrument, and the rule that says what one is
 * lives in `lib/counts.ts` and is imported here rather than restated: the SQL
 * half as `MARKET_INSTRUMENT_SQL`, the pure half as `isDevnetTestToken`. The
 * reader-facing counts and this list therefore cannot disagree about which
 * stored token is a market.
 */

/**
 * Every market instrument, and nothing else.
 *
 * `k` is the alias `MARKET_INSTRUMENT_SQL` is written against, so the predicate
 * in this WHERE clause is the same string the landing page and the token index
 * use to list and count instruments.
 */
export const AGENT_CANDIDATE_SQL = `SELECT k.*
    FROM tokens k
   WHERE ${MARKET_INSTRUMENT_SQL}
   ORDER BY k.symbol ASC`;

/** The shape both the application pool and a test harness answer with. */
export type CandidateQuery = <T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params?: unknown[],
) => Promise<T[]>;

export async function listCadenceCandidates(run: CandidateQuery = query): Promise<Token[]> {
  return run<Token>(AGENT_CANDIDATE_SQL);
}

/**
 * The one sentence for a token no price can be read for.
 *
 * `runAgent` refuses such a token with this sentence, and the cadence reports
 * the same sentence as its skip reason, so the log says the same thing whether
 * the guard fired before the run or the run refused.
 */
export const NO_PROVIDER_ID_REASON = "token has no CoinGecko id, so no snapshot can be sourced";

/** Whether the cadence may attempt a token, and if not, the reason it prints. */
export type CadenceDisposition = { status: "run" } | { status: "skip"; reason: string };

/**
 * Whether a cadence run may attempt this token.
 *
 * Two stored tokens are not cadence work, and both are checked here so a caller
 * that names a token explicitly (`npm run agent:live -- TEST`) is told the same
 * thing the candidate list says. The devnet test token is not a market
 * instrument, and a token with no CoinGecko id cannot be sourced at all. A skip
 * is not a failure: nothing was attempted, so nothing failed, and the reason is
 * printed rather than swallowed.
 */
export function cadenceDisposition(token: {
  network: string;
  coingecko_id: string | null;
}): CadenceDisposition {
  if (isDevnetTestToken(token)) {
    return {
      status: "skip",
      reason: "devnet test token, which is not a market instrument (it exists so the swap widget has a pool)",
    };
  }
  if (!token.coingecko_id) {
    return { status: "skip", reason: NO_PROVIDER_ID_REASON };
  }
  return { status: "run" };
}
