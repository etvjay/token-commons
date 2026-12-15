/**
 * When the agent is allowed to write another Take about a token.
 *
 * The feed can only be as varied as the record it reads, and the record got the
 * way it did because one agent published twelve Takes about the same handful of
 * tokens inside a single hour. Thinning the page hides that. This is the fix at
 * the source: the agent may only claim something new when something it could
 * have claimed about actually moved.
 *
 * Two gates, in this order:
 *
 *   1. **the daily floor** - one Take per token per UTC day, lifted to two by a
 *      matched news item and never higher. A cadence is a decision about how
 *      often a voice speaks, so it is stated in days, not in runs.
 *   2. **material change** - since the agent's own last Take on that token, one
 *      of: a matched news item arrived, the price moved 3% or more, or that
 *      claim has since been scored. Nothing else counts as new.
 *
 * Both only narrow *when* the agent writes. Verification, the abstention gate,
 * and the compile check are untouched: a run that passes this gate is checked
 * exactly as hard as before, and a run that fails it never reaches them.
 *
 * An abstention is a record, not a silence: `runAgent` writes the same
 * `agent_runs` row it writes for any other abstention, so the reason is on the
 * agent's page beside every other run.
 */

/**
 * The thresholds, and why these numbers.
 *
 * - **3% on price.** The tokens here are tokenized equities and one crypto
 *   contrast; a 3% move is a real day for all of them (the seeded NVDAx capture
 *   moved 4.2% in 24 hours) and well inside what a claim with a 14 day horizon
 *   is arguing about. Below it the snapshot says what the last Take already
 *   said, which is the definition of nothing material having changed.
 * - **One a day, two with news.** A day is the shortest window over which "the
 *   same argument again" is clearly the same argument. Matched news is the one
 *   input that can change what is worth saying between one day and the next, so
 *   it lifts the floor by exactly one and no further: two is the ceiling, news
 *   or not.
 */
export const AGENT_PACE = {
  materialMovePct: 3,
  perTokenPerDay: 1,
  perTokenPerDayWithNews: 2,
} as const;

export interface PaceBaseline {
  takeId: string;
  createdAtMs: number;
  stance: string;
  /** The price the claim was compiled against, when one was stored. */
  priceUsd: number | null;
  /** True when a verdict for that claim was recorded after it was published. */
  decidedSince: boolean;
}

export interface PaceFacts {
  symbol: string;
  nowMs: number;
  /** The snapshot this run would write against. */
  priceUsd: number | null;
  /** The agent's own most recent Take on this token, or null for its first. */
  lastTake: PaceBaseline | null;
  /** How many Takes this agent has already published on this token today (UTC). */
  publishedToday: number;
  /** Matched news items that arrived after that last Take. */
  newsSinceLastTake: number;
}

export interface PaceHold {
  hold: true;
  /** One sentence a reader of the run log can act on. */
  reason: string;
  /** The gate that stopped it, for the audit row. */
  gate: "daily_floor" | "material_change";
}

export interface PaceAllow {
  hold: false;
  because: string;
  gate: "first_take" | "matched_news" | "price_move" | "claim_decided";
}

export type PaceVerdict = PaceHold | PaceAllow;

/** A day in UTC, which is the clock every other date on the record is read on. */
export function utcDayStart(nowMs: number): number {
  return Date.parse(new Date(nowMs).toISOString().slice(0, 10) + "T00:00:00Z");
}

function pct(a: number, b: number): number {
  return Math.abs(a / b - 1) * 100;
}

function hoursBetween(fromMs: number, toMs: number): string {
  const minutes = Math.max(0, Math.round((toMs - fromMs) / 60_000));
  if (minutes < 90) return `${minutes} minutes`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} hours`;
  return `${Math.round(hours / 24)} days`;
}

/**
 * Decide, from facts alone, whether this run may write.
 *
 * Pure: every input is a row the caller already read, so the whole gate is
 * exercised against fixtures with no database and no clock.
 */
export function paceDecision(facts: PaceFacts): PaceVerdict {
  const { symbol, lastTake, publishedToday, newsSinceLastTake } = facts;
  const news = newsSinceLastTake > 0;
  const ceiling = news ? AGENT_PACE.perTokenPerDayWithNews : AGENT_PACE.perTokenPerDay;

  if (publishedToday >= ceiling) {
    return {
      hold: true,
      gate: "daily_floor",
      reason: news
        ? `held: it has already published ${publishedToday} Takes about ${symbol} today, which is the ceiling of ${AGENT_PACE.perTokenPerDayWithNews} that matched news allows`
        : `held: it has already published ${publishedToday} Take${publishedToday === 1 ? "" : "s"} about ${symbol} today, and the floor is ${AGENT_PACE.perTokenPerDay} a day without new matched news`,
    };
  }

  if (!lastTake) {
    return {
      hold: false,
      gate: "first_take",
      because: `this is its first Take about ${symbol}, so there is nothing of its own for it to repeat`,
    };
  }

  if (news) {
    return {
      hold: false,
      gate: "matched_news",
      because: `${newsSinceLastTake} matched news item${newsSinceLastTake === 1 ? "" : "s"} arrived since its last Take about ${symbol}`,
    };
  }

  const since = `its last Take about ${symbol}, ${hoursBetween(lastTake.createdAtMs, facts.nowMs)} ago`;

  if (lastTake.decidedSince) {
    return {
      hold: false,
      gate: "claim_decided",
      because: `its last Take about ${symbol} has been scored since it was published, so the claim it made is now settled`,
    };
  }

  if (facts.priceUsd === null) {
    return {
      hold: true,
      gate: "material_change",
      reason: `held: this run has no price for ${symbol}, so it cannot show that anything moved since ${since}, and a claim without that is the same claim again`,
    };
  }

  if (lastTake.priceUsd === null) {
    return {
      hold: true,
      gate: "material_change",
      reason: `held: ${since}, carries no stored price, so this run cannot measure what changed since it was written`,
    };
  }

  const move = pct(facts.priceUsd, lastTake.priceUsd);
  if (move >= AGENT_PACE.materialMovePct) {
    return {
      hold: false,
      gate: "price_move",
      because: `the price has moved ${move.toFixed(2)}% since ${since} (${lastTake.priceUsd.toFixed(4)} to ${facts.priceUsd.toFixed(4)})`,
    };
  }

  return {
    hold: true,
    gate: "material_change",
    reason: `held: the price has moved ${move.toFixed(2)}% since ${since}, under the ${AGENT_PACE.materialMovePct}% that counts as material, and no matched news has arrived`,
  };
}

/* ------------------------------------------------------------------ reads */

export interface PaceQueryable {
  (sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
}

function isoMs(v: unknown): number | null {
  if (v instanceof Date) return v.getTime();
  const parsed = Date.parse(String(v ?? ""));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Read the five facts the gate needs, for one agent and one token.
 *
 * The last Take's price comes from its own baseline snapshot, which is the read
 * the claim was compiled against: comparing against today's snapshot price and
 * calling the difference a move would be true by construction and would let the
 * agent rewrite the same claim every hour.
 */
export async function loadPaceFacts(
  db: PaceQueryable,
  input: {
    agentId: string;
    tokenId: string;
    symbol: string;
    nowMs: number;
    priceUsd: number | null;
  },
): Promise<PaceFacts> {
  const [last] = await db(
    `SELECT t.id, t.created_at, t.stance, t.baseline_snapshot_id
       FROM takes t
      WHERE t.author_type = 'agent' AND t.author_id = $1 AND t.token_id = $2
        AND t.parent_take_id IS NULL
      ORDER BY t.created_at DESC, t.id DESC
      LIMIT 1`,
    [input.agentId, input.tokenId],
  );

  let lastTake: PaceBaseline | null = null;
  if (last) {
    const createdAtMs = isoMs(last.created_at) ?? 0;
    const baselinePrice = last.baseline_snapshot_id
      ? await priceOfSnapshot(db, String(last.baseline_snapshot_id))
      : null;
    const [decided] = await db(
      `SELECT COUNT(*)::int AS n FROM take_evaluations
        WHERE take_id = $1 AND evaluated_at > $2`,
      [String(last.id), new Date(createdAtMs).toISOString()],
    );
    lastTake = {
      takeId: String(last.id),
      createdAtMs,
      stance: String(last.stance),
      priceUsd: baselinePrice,
      decidedSince: Number(decided?.n ?? 0) > 0,
    };
  }

  const [today] = await db(
    `SELECT COUNT(*)::int AS n FROM takes
      WHERE author_type = 'agent' AND author_id = $1 AND token_id = $2
        AND parent_take_id IS NULL AND created_at >= $3`,
    [input.agentId, input.tokenId, new Date(utcDayStart(input.nowMs)).toISOString()],
  );

  const newsParams: unknown[] = [input.tokenId];
  let newsSql = `SELECT COUNT(*)::int AS n FROM token_events
      WHERE token_id = $1 AND matched_by IS NOT NULL`;
  if (lastTake) {
    newsSql += ` AND COALESCE(published_at, occurred_at, retrieved_at) > $2`;
    newsParams.push(new Date(lastTake.createdAtMs).toISOString());
  }
  const [newsRows] = await db(newsSql, newsParams);

  return {
    symbol: input.symbol,
    nowMs: input.nowMs,
    priceUsd: input.priceUsd,
    lastTake,
    publishedToday: Number(today?.n ?? 0),
    newsSinceLastTake: Number(newsRows?.n ?? 0),
  };
}

async function priceOfSnapshot(db: PaceQueryable, snapshotId: string): Promise<number | null> {
  const [row] = await db(`SELECT payload_json FROM market_snapshots WHERE id = $1`, [snapshotId]);
  if (!row) return null;
  let payload: unknown = row.payload_json;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      return null;
    }
  }
  const price = (payload as { current_price?: unknown } | null)?.current_price;
  return typeof price === "number" && Number.isFinite(price) ? price : null;
}

/** Load the facts and decide, in one call the run makes. */
export async function paceGate(
  db: PaceQueryable,
  input: {
    agentId: string;
    tokenId: string;
    symbol: string;
    nowMs: number;
    priceUsd: number | null;
  },
): Promise<{ verdict: PaceVerdict; facts: PaceFacts }> {
  const facts = await loadPaceFacts(db, input);
  return { verdict: paceDecision(facts), facts };
}
