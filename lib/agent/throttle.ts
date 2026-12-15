/**
 * When the agent is allowed to write another Take about a token.
 *
 * The feed can only be as varied as the record it reads, and the record got the
 * way it did because one agent published twelve Takes about the same handful of
 * tokens inside a single hour. Thinning the page hides that. This is the fix at
 * the source: the agent may only claim something new when something it could
 * have claimed about actually moved.
 *
 * Two questions, asked at the two moments each one can be answered:
 *
 *   1. **the daily floor** - before the model is called, because it needs only
 *      the record: one Take per token per UTC day, lifted to two by a matched
 *      news item and never higher. A cadence is a decision about how often a
 *      voice speaks, so it is stated in days, not in runs.
 *   2. **material change** - after the model has drafted the claim, because that
 *      is the first moment the claim exists to compare. The new Take must differ
 *      from this agent's own last Take on the token in its stated direction, in
 *      its forecast target, or in the conditions it names as proof it is wrong.
 *      If none of the three moved, it is the same claim again.
 *
 * Both only narrow *when* the agent writes. Verification, the abstention gate,
 * and the compile check are untouched: a run that passes these gates is checked
 * exactly as hard as before, and a run that fails them never reaches a publish.
 *
 * An abstention is a record, not a silence: `runAgent` writes the same
 * `agent_runs` row it writes for any other abstention, so the reason is on the
 * agent's page beside every other run.
 */

/**
 * The thresholds, and why these numbers.
 *
 * - **2% on the target.** A forecast target is a level, so "different" has to be
 *   measured relative to the level itself and not in cents: 2% is 0.34 cents on
 *   a 17 cent token and $7.32 on a $366 one, and those are the same decision at
 *   two scales. It is also larger than the drift between two snapshots an hour
 *   apart and smaller than the instruments' own daily moves, which ran 5% to 8%
 *   on 15 December (JUP -6.71% over 24h, MSTRx -6.61%). A target inside 2% of
 *   the last one is therefore not a level this author chose, it is the same
 *   level re-derived, which is what the near-duplicate Takes on the record were.
 * - **One a day, two with news.** A day is the shortest window over which "the
 *   same argument again" is clearly the same argument. Matched news is the one
 *   input that can change what is worth saying between one day and the next, so
 *   it lifts the floor by exactly one and no further: two is the ceiling, news
 *   or not.
 *
 * What this replaced: the previous material-change gate compared the price of
 * the run's snapshot against the price stored in the last Take's baseline and
 * let a run publish on a 3% move. That measured the tape, never the claim. On 15
 * December three Takes about JUP published at 15:34, 16:12 and 17:14 with
 * targets $0.17703, $0.17586 and $0.17557, which are 0.66% and 0.16% apart,
 * because each run only had to show that the price had moved 3% since the one
 * before it. The same numbers restated at a slightly later spot are not a new
 * claim, so the gate now reads the claim.
 */
export const AGENT_PACE = {
  targetTolerancePct: 2,
  perTokenPerDay: 1,
  perTokenPerDayWithNews: 2,
} as const;

/**
 * The part of a Take this gate compares: what it claims, not its prose.
 *
 * `title`, `thesis` and the wording of an invalidation condition are excluded on
 * purpose. A model restates the same claim in fresh sentences every hour, so any
 * comparison that reads the sentences declares every run new.
 */
export interface ClaimRecord {
  stance: string;
  forecast: ClaimForecast | null;
  invalidations: string[];
}

export interface ClaimForecast {
  metric: string;
  operator: string;
  /** The level the claim is scored against: the target, or the middle of a range. */
  level: number | null;
}

export interface PaceBaseline extends ClaimRecord {
  takeId: string;
  createdAtMs: number;
  /** The price the claim was compiled against, when one was stored. Audit only. */
  priceUsd: number | null;
}

export interface PaceFacts {
  symbol: string;
  nowMs: number;
  /** The tape this run read, recorded for the audit row; not a gate input. */
  priceUsd: number | null;
  /** The agent's own most recent Take on this token, or null for its first. */
  lastTake: PaceBaseline | null;
  /** How many Takes this agent has already published on this token today (UTC). */
  publishedToday: number;
  /** Matched news items that arrived after that last Take. */
  newsSinceLastTake: number;
}

export interface FloorHold {
  hold: true;
  /** One sentence a reader of the run log can act on. */
  reason: string;
  gate: "daily_floor";
}

export interface FloorAllow {
  hold: false;
  because: string;
  gate: "floor_open";
}

export type FloorVerdict = FloorHold | FloorAllow;

/** What each axis of the comparison found, kept for the run's audit row. */
export interface ClaimComparison {
  tolerancePct: number;
  direction: { last: string; next: string; differs: boolean };
  target: {
    last: number | null;
    next: number | null;
    movedPct: number | null;
    differs: boolean;
    /** Why the axis decided what it did, in one phrase. */
    note: string;
  };
  invalidation: { lastKinds: string[]; nextKinds: string[]; newKinds: string[] };
}

export interface ClaimHold {
  hold: true;
  gate: "material_change";
  reason: string;
  compared: ClaimComparison;
}

export interface ClaimAllow {
  hold: false;
  gate: "first_claim" | "claim_changed";
  because: string;
  compared: ClaimComparison;
}

export type ClaimVerdict = ClaimHold | ClaimAllow;

/** A day in UTC, which is the clock every other date on the record is read on. */
export function utcDayStart(nowMs: number): number {
  return Date.parse(new Date(nowMs).toISOString().slice(0, 10) + "T00:00:00Z");
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Read a stored or drafted forecast down to the three things a claim can differ
 * in: what it measures, which side of the level it is on, and the level.
 */
export function readForecast(spec: unknown): ClaimForecast | null {
  if (!spec || typeof spec !== "object") return null;
  const raw = spec as Record<string, unknown>;
  const metric = typeof raw.metric === "string" ? raw.metric : null;
  const operator = typeof raw.operator === "string" ? raw.operator : null;
  const target = num(raw.target);
  const low = num(raw.target_low);
  const high = num(raw.target_high);
  const level = target ?? (low !== null && high !== null ? (low + high) / 2 : null);
  if (metric === null && operator === null && level === null) return null;
  return { metric: metric ?? "unstated", operator: operator ?? "unstated", level };
}

/**
 * The kinds of condition this record's Takes actually use to say they are wrong.
 *
 * Compared as *kinds*, not as text, because the same condition is restated in new
 * sentences every run: "Price trades back above the 24h high of $0.19795" and "A
 * follow-up snapshot shows the 24h change positive with price back above 24h high
 * $0.195816" are one condition, and a gate that compares the strings calls them
 * two. Order is priority, because a sentence can name two kinds at once and the
 * classification has to be stable across restatements.
 *
 * A condition that names none of these gets a key of its own words, so a kind of
 * evidence this list does not know is treated as new. That errs toward publishing
 * a claim that may be different over holding one that may not be, which is the
 * safe direction for a gate whose job is to stop repetition, not to suppress.
 */
const CONDITION_KINDS: { kind: string; label: string; test: RegExp }[] = [
  {
    kind: "depth",
    label: "a pool or liquidity read",
    test: /\b(pool|pools|depth|liquidity|reserve|turnover)\b/i,
  },
  {
    kind: "headline",
    label: "a reported headline",
    test: /\b(headline|headlines|news|reported|reports?|publisher|routed|brief|event)\b/i,
  },
  {
    kind: "level",
    label: "a price level",
    test: /\b(24h high|24h low|range|level|floor|ceiling)\b|\b(above|below|through)\s+\$/i,
  },
  {
    kind: "momentum",
    label: "a move in the measured windows",
    test: /\b(change|window|windows|trend|downtrend|uptrend|momentum|positive|negative|agrees?|agreement|disagrees?)\b/i,
  },
];

function kindOf(condition: string): { kind: string; label: string } {
  for (const rule of CONDITION_KINDS) {
    if (rule.test.test(condition)) return { kind: rule.kind, label: rule.label };
  }
  const words = condition
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3)
    .slice(0, 4)
    .join("-");
  return { kind: `unrecognised:${words}`, label: `"${condition.trim()}"` };
}

/** The set of kinds a Take's invalidation conditions name, in a stable order. */
export function invalidationKinds(conditions: string[]): string[] {
  return [...new Set(conditions.map((c) => kindOf(c).kind))].sort();
}

function labelOf(kind: string, conditions: string[]): string {
  const match = conditions.find((c) => kindOf(c).kind === kind);
  if (match) return kindOf(match).label;
  return CONDITION_KINDS.find((r) => r.kind === kind)?.label ?? kind;
}

/** A number at five significant places: enough to identify it, short enough to read. */
function money(v: number): string {
  return `$${Number(v.toPrecision(5))}`;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function compareTargets(
  symbol: string,
  last: ClaimForecast | null,
  next: ClaimForecast | null,
): ClaimComparison["target"] {
  const tolerance = AGENT_PACE.targetTolerancePct;
  const lastLevel = last?.level ?? null;
  const nextLevel = next?.level ?? null;

  if (!last && !next) {
    return {
      last: null,
      next: null,
      movedPct: null,
      differs: false,
      note: `neither Take about ${symbol} declares a forecast, so there is no target to compare`,
    };
  }
  if (last && !next) {
    return {
      last: lastLevel,
      next: null,
      movedPct: null,
      differs: true,
      note: `the last Take about ${symbol} declared a forecast target and this one declares none, so the claim is no longer falsifiable`,
    };
  }
  if (!last && next) {
    return {
      last: null,
      next: nextLevel,
      movedPct: null,
      differs: true,
      note: `the last Take about ${symbol} declared no forecast target and this one does`,
    };
  }

  if (last!.metric !== next!.metric) {
    return {
      last: lastLevel,
      next: nextLevel,
      movedPct: null,
      differs: true,
      note: `the forecast moved from ${last!.metric} to ${next!.metric}, which is a different measurement`,
    };
  }
  if (last!.operator !== next!.operator) {
    return {
      last: lastLevel,
      next: nextLevel,
      movedPct: null,
      differs: true,
      note: `the forecast flipped from ${last!.operator} to ${next!.operator}, so the claim is on the other side of the level`,
    };
  }
  if (lastLevel === null || nextLevel === null) {
    const moved = lastLevel === nextLevel;
    return {
      last: lastLevel,
      next: nextLevel,
      movedPct: null,
      differs: !moved,
      note: moved
        ? `neither forecast declares a numeric level`
        : `one of the two forecasts declares no numeric level`,
    };
  }

  const movedPct =
    lastLevel === 0 ? (nextLevel === 0 ? 0 : 100) : Math.abs(nextLevel / lastLevel - 1) * 100;
  const differs = movedPct >= tolerance;
  return {
    last: lastLevel,
    next: nextLevel,
    movedPct: Number(movedPct.toFixed(4)),
    differs,
    note: differs
      ? `the target moved ${movedPct.toFixed(2)}% from the last Take about ${symbol} (${money(lastLevel)} to ${money(nextLevel)}), above the ${tolerance}% floor`
      : `the target moved ${movedPct.toFixed(2)}% from the last Take about ${symbol} (${money(lastLevel)} to ${money(nextLevel)}), under the ${tolerance}% floor`,
  };
}

/**
 * Decide, from two claims, whether the second one says something the first did
 * not.
 *
 * Pure, and it reads only the record: no snapshot, no clock, no prompt. That is
 * the point. The question "is this the same claim again" is answered by the two
 * claims.
 */
export function claimChange(input: {
  symbol: string;
  last: ClaimRecord | null;
  next: ClaimRecord;
}): ClaimVerdict {
  const { symbol, last, next } = input;
  const target = compareTargets(symbol, last?.forecast ?? null, next.forecast ?? null);
  const lastKinds = last ? invalidationKinds(last.invalidations) : [];
  const nextKinds = invalidationKinds(next.invalidations);
  const newKinds = nextKinds.filter((k) => !lastKinds.includes(k));
  const direction = {
    last: last?.stance ?? "none",
    next: next.stance,
    differs: last ? last.stance !== next.stance : true,
  };
  const compared: ClaimComparison = {
    tolerancePct: AGENT_PACE.targetTolerancePct,
    direction,
    target,
    invalidation: { lastKinds, nextKinds, newKinds },
  };

  if (!last) {
    return {
      hold: false,
      gate: "first_claim",
      because: `this is its first Take about ${symbol}, so there is nothing of its own for it to repeat`,
      compared,
    };
  }

  const diffs: string[] = [];
  if (direction.differs) {
    diffs.push(`the direction changed from ${direction.last} to ${direction.next}`);
  }
  if (target.differs) diffs.push(target.note);
  if (newKinds.length > 0) {
    const labels = newKinds.map((k) => labelOf(k, next.invalidations));
    diffs.push(
      `it now says ${labels.join(" and ")} would prove it wrong, which its last Take about ${symbol} did not say`,
    );
  }

  if (diffs.length > 0) {
    return { hold: false, gate: "claim_changed", because: `the claim changed: ${diffs.join("; ")}`, compared };
  }

  const n = next.invalidations.length;
  const ways =
    n === 0
      ? "neither Take states a way to be proven wrong"
      : `the ${n} invalidation ${plural(n, "condition is", "conditions are")} the same ${plural(n, "kind", "kinds")} of evidence`;
  return {
    hold: true,
    gate: "material_change",
    reason: `held: ${target.note}, the direction is still ${next.stance}, and ${ways}, so this would be the same claim about ${symbol} again`,
    compared,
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

function json<T>(v: unknown): T | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") {
    try {
      return JSON.parse(v) as T;
    } catch {
      return null;
    }
  }
  return v as T;
}

/**
 * Read the facts the two gates need, for one agent and one token.
 *
 * The last Take's price comes from its own baseline snapshot, which is the read
 * the claim was compiled against: that is the only price this row is for, and it
 * is reported, never decided on. The claim itself comes from the Take's own
 * columns, so the comparison cannot drift from what the record says was published.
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
    `SELECT t.id, t.created_at, t.stance, t.baseline_snapshot_id,
            t.forecast_spec_json, t.invalidation_conditions_json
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
    const conditions = json<unknown[]>(last.invalidation_conditions_json);
    lastTake = {
      takeId: String(last.id),
      createdAtMs,
      stance: String(last.stance),
      priceUsd: baselinePrice,
      forecast: readForecast(json(last.forecast_spec_json)),
      invalidations: Array.isArray(conditions)
        ? conditions.filter((c): c is string => typeof c === "string")
        : [],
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

/**
 * The part of the gate a run can answer before it spends a model call: whether
 * it is allowed to speak about this token again today.
 */
export function floorDecision(facts: PaceFacts): FloorVerdict {
  const { symbol, publishedToday, newsSinceLastTake } = facts;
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

  return {
    hold: false,
    gate: "floor_open",
    because: `${publishedToday} Take${publishedToday === 1 ? "" : "s"} published about ${symbol} today, under the ceiling of ${ceiling}${news ? " that matched news allows" : ""}, so the daily floor does not hold this run`,
  };
}

/** Load the facts and ask the floor, in one call the run makes before the model. */
export async function paceGate(
  db: PaceQueryable,
  input: {
    agentId: string;
    tokenId: string;
    symbol: string;
    nowMs: number;
    priceUsd: number | null;
  },
): Promise<{ verdict: FloorVerdict; facts: PaceFacts }> {
  const facts = await loadPaceFacts(db, input);
  return { verdict: floorDecision(facts), facts };
}
