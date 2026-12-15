import type { QueryResultRow } from "pg";
import { query as dbQuery } from "./db";
import { marketPopulation } from "./market-population";

/**
 * The conviction chart: price against engagement on one indexed axis, with daily
 * event bars underneath (issues #37 and #39).
 *
 * "Engagement" here is a count of things people did — Takes, endorsements,
 * challenges, forks. It is not a score. An unweighted headcount cannot measure
 * whether an argument is any good, so nothing in this module or its labels calls
 * it one, and popularity never feeds an evaluation verdict (CREW §6).
 *
 * The default engagement line is a **rolling seven-day count**, not a running
 * total (#39). A running total can only rise, so plotted against price it
 * always reads as "engagement winning", whatever the market did. A rolling
 * count can fall, and a quiet week shows up as one. The cumulative total is
 * still available, labelled as such, behind `?series=cumulative`.
 *
 * What this module refuses to do, because the data cannot support it:
 *   - It never bridges a missing hour of price. Observations far enough apart to
 *     be a hole break the polyline instead of becoming a straight segment.
 *   - It never draws a rolling count from a partial week, or a cumulative line
 *     below its first event. Nothing is invented to fill either end.
 *   - It never divides by a zero or absent first value: a series with no usable
 *     base is left out, and the caption says which one and why.
 *   - It never treats a quiet day as missing: a day with no events is a zero.
 *   - It never draws a trend from fewer than two UTC days. That is an empty
 *     state, the same rule `components/sparkline.tsx` follows.
 *
 * Everything below the loader is pure and takes plain rows, so the honesty
 * rules are tested without a database (lib/conviction.test.ts).
 */

export const CONVICTION_WINDOW_DAYS = 30;
export const ENGAGEMENT_ROLLING_DAYS = 7;
export const DAY_MS = 86_400_000;

export type ConvictionWindow = 7 | 30 | "all";
export type ConvictionSeries = "rolling" | "cumulative";

export const ENGAGEMENT_KINDS = ["takes", "endorsements", "challenges", "forks"] as const;
export type EngagementKind = (typeof ENGAGEMENT_KINDS)[number];

export type EngagementCounts = Record<EngagementKind, number>;

/** One event, reduced to the two fields the chart needs. */
export interface ConvictionEvent {
  kind: EngagementKind;
  at: number;
}

/** A price observation: the retrieval instant and the price recorded there. */
export interface ConvictionPriceObservation {
  t: number;
  p: number;
  /**
   * True when the row is a generated fixture rather than a provider read.
   * Two populations are never joined into one line: the seam is a break.
   */
  fixture?: boolean;
}

/** `COUNT(*) GROUP BY kind, day` as SQL returns it, with the day in UTC. */
export interface DailyCountRow {
  kind: EngagementKind;
  day: string;
  n: number;
}

export interface DailyBucket extends EngagementCounts {
  day: string;
  total: number;
}

export interface IndexedPricePoint {
  t: number;
  index: number;
}

export interface IndexedEngagementPoint {
  t: number;
  index: number;
  /** The count being indexed: a rolling seven-day total, or a running total. */
  value: number;
}

export interface ConvictionChartModel {
  window: {
    kind: ConvictionWindow;
    label: string;
    startIso: string;
    endIso: string;
    days: number;
    /** True when the token's history is shorter than the requested window. */
    truncatedToHistory: boolean;
  };
  empty: boolean;
  emptyReason: string | null;
  /** One entry per UTC day in the window, zero-filled. */
  daily: DailyBucket[];
  counts: EngagementCounts;
  price: {
    segments: IndexedPricePoint[][];
    points: IndexedPricePoint[];
    breaks: number;
    /**
     * How many of `breaks` are the seam between a fixture and a provider read.
     * Absent on a model assembled outside `buildConvictionModel`, where it is 0.
     */
    provenanceBreaks?: number;
  } | null;
  engagement: {
    mode: ConvictionSeries;
    /** Seven for a rolling line; null for a running total. */
    spanDays: number | null;
    points: IndexedEngagementPoint[];
    base: number;
    /** Days of history the line could not cover, before its first point. */
    leadInDays: number;
  } | null;
  omitted: { series: "price" | "engagement"; reason: string }[];
}

/* ------------------------------------------------------------ UTC calendar */

/** The UTC calendar day a millisecond instant falls in, as `YYYY-MM-DD`. */
export function utcDayKey(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** Midnight UTC of that day. */
export function utcDayStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

/** Every UTC day from the start instant to the end instant, inclusive. */
export function utcDaysBetween(startMs: number, endMs: number): string[] {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return [];
  const days: string[] = [];
  for (let t = utcDayStartMs(utcDayKey(startMs)); t <= endMs; t += DAY_MS) {
    days.push(utcDayKey(t));
  }
  return days;
}

/* ------------------------------------------------------------- aggregation */

export function emptyCounts(): EngagementCounts {
  return { takes: 0, endorsements: 0, challenges: 0, forks: 0 };
}

export function countEventsByDay(events: ConvictionEvent[]): DailyCountRow[] {
  const seen = new Map<string, DailyCountRow>();
  for (const e of events) {
    const day = utcDayKey(e.at);
    const key = `${e.kind}|${day}`;
    const row = seen.get(key);
    if (row) row.n += 1;
    else seen.set(key, { kind: e.kind, day, n: 1 });
  }
  return [...seen.values()];
}

/**
 * One bucket per UTC day across the range, zero-filled. A day with no events is
 * a real zero — the bars may be invisible, but the day stays on the axis.
 */
export function bucketDaily(
  rows: DailyCountRow[],
  startMs: number,
  endMs: number,
): DailyBucket[] {
  const days = utcDaysBetween(startMs, endMs);
  const at = new Map(days.map((day, i) => [day, i]));
  const buckets: DailyBucket[] = days.map((day) => ({
    day,
    ...emptyCounts(),
    total: 0,
  }));
  for (const row of rows) {
    const i = at.get(row.day);
    if (i === undefined) continue;
    if (!ENGAGEMENT_KINDS.includes(row.kind)) continue;
    const n = Number(row.n);
    if (!Number.isFinite(n) || n <= 0) continue;
    buckets[i][row.kind] += n;
    buckets[i].total += n;
  }
  return buckets;
}

export function sumCounts(buckets: DailyBucket[]): EngagementCounts {
  const totals = emptyCounts();
  for (const b of buckets) {
    for (const kind of ENGAGEMENT_KINDS) totals[kind] += b[kind];
  }
  return totals;
}

/**
 * The running total of all four event kinds, point per day.
 *
 * `baseline` is the count of events that happened before the window opened, so a
 * token with history older than the window starts at its true running total
 * instead of at zero. Days before the first event are not emitted at all: the
 * line begins where the data begins, never at an assumed zero.
 */
export function cumulativePoints(
  buckets: DailyBucket[],
  baseline: EngagementCounts,
  nowMs: number,
): { t: number; value: number }[] {
  let running = ENGAGEMENT_KINDS.reduce((sum, kind) => sum + (baseline[kind] ?? 0), 0);
  const points: { t: number; value: number }[] = [];
  for (const bucket of buckets) {
    if (bucket.total === 0 && running === 0) continue;
    running += bucket.total;
    points.push({ t: dayEnd(bucket.day, nowMs), value: running });
  }
  return points;
}

/**
 * The count of events in the trailing `spanDays` days, point per window day.
 *
 * `extended` runs from the lead-in days before the window through the window
 * itself, so the first drawn point already has a full trailing week behind it.
 * A day whose trailing week reaches past the token's first event is skipped
 * rather than drawn as a partial count — an eight-day-old token has no
 * seven-day figure to show.
 */
export function rollingPoints(
  extended: DailyBucket[],
  windowStartIndex: number,
  engagementStartDay: string | null,
  spanDays: number,
  nowMs: number,
): { t: number; value: number }[] {
  const points: { t: number; value: number }[] = [];
  let running = 0;
  for (let i = 0; i < extended.length; i += 1) {
    running += extended[i].total;
    if (i >= spanDays) running -= extended[i - spanDays].total;
    if (i < windowStartIndex) continue;
    const trailingStart = extended[i - spanDays + 1];
    if (!trailingStart) continue;
    if (i - spanDays + 1 < 0) continue;
    if (engagementStartDay !== null && trailingStart.day < engagementStartDay) continue;
    points.push({ t: dayEnd(extended[i].day, nowMs), value: running });
  }
  return points;
}

function dayEnd(day: string, nowMs: number): number {
  return Math.min(utcDayStartMs(day) + DAY_MS - 1, nowMs);
}

/* ------------------------------------------------------- index and gaps */

/**
 * Normalise a series to 100 at its first point. Returns null rather than a
 * meaningless line when that base is zero, negative, or not a number — the
 * divide-by-zero guard the chart is required to carry.
 */
export function indexTo100(values: number[]): number[] | null {
  if (values.length === 0) return null;
  const base = values[0];
  if (!Number.isFinite(base) || base <= 0) return null;
  return values.map((v) => (100 * v) / base);
}

/**
 * How far apart two observations must be to count as a hole rather than a step.
 *
 * The cadence of `market_snapshots` is whatever the reader and the refresher
 * produced, so the threshold is derived from the series itself: 1.5x the median
 * interval. A regular hourly series breaks on an eight-hour hole; a daily series
 * does not break on 24 hours. Fewer than three points carries no cadence to
 * measure, so nothing is broken.
 */
export function priceGapMs(points: { t: number }[]): number {
  if (points.length < 3) return Number.POSITIVE_INFINITY;
  const gaps: number[] = [];
  for (let i = 1; i < points.length; i += 1) gaps.push(points[i].t - points[i - 1].t);
  gaps.sort((a, b) => a - b);
  const median = gaps[Math.floor(gaps.length / 2)];
  return median > 0 ? median * 1.5 : Number.POSITIVE_INFINITY;
}

/** Split at every interval wider than `gapMs`, so a hole is drawn as a hole. */
export function segmentSeries<T extends { t: number }>(points: T[], gapMs: number): T[][] {
  const segments: T[][] = [];
  let current: T[] = [];
  for (const point of points) {
    const previous = current[current.length - 1];
    if (previous && point.t - previous.t > gapMs) {
      segments.push(current);
      current = [];
    }
    current.push(point);
  }
  if (current.length > 0) segments.push(current);
  return segments;
}

/** Keep the last observation at each instant; drop anything unusable. */
export function cleanPriceObservations(
  rows: ConvictionPriceObservation[],
  startMs: number,
  endMs: number,
): ConvictionPriceObservation[] {
  const byInstant = new Map<number, ConvictionPriceObservation>();
  for (const row of rows) {
    if (!Number.isFinite(row.t) || !Number.isFinite(row.p)) continue;
    if (row.p <= 0) continue;
    if (row.t < startMs || row.t > endMs) continue;
    byInstant.set(row.t, row);
  }
  return [...byInstant.values()].sort((a, b) => a.t - b.t);
}

/* ------------------------------------------------------------ the window */

export function parseConvictionWindow(raw: string | string[] | null | undefined): ConvictionWindow {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (value === "7") return 7;
  if (value === "all") return "all";
  return CONVICTION_WINDOW_DAYS;
}

export function parseConvictionSeries(raw: string | string[] | null | undefined): ConvictionSeries {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === "cumulative" ? "cumulative" : "rolling";
}

export function resolveConvictionWindow(
  nowMs: number,
  kind: ConvictionWindow,
  historyStartMs: number | null,
): ConvictionChartModel["window"] {
  const requestedDays = kind === "all" ? null : kind;
  const earliest =
    historyStartMs !== null && Number.isFinite(historyStartMs)
      ? Math.min(historyStartMs, nowMs)
      : null;
  const floor = requestedDays === null ? null : nowMs - requestedDays * DAY_MS;
  const startMs = floor === null ? (earliest ?? nowMs) : Math.max(earliest ?? floor, floor);
  const truncatedToHistory =
    requestedDays !== null && earliest !== null && floor !== null && earliest > floor;
  const label =
    requestedDays === null
      ? "all recorded history"
      : truncatedToHistory
        ? `all recorded history (under ${requestedDays} days)`
        : `last ${requestedDays} days`;
  return {
    kind,
    label,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(nowMs).toISOString(),
    days: utcDaysBetween(startMs, nowMs).length,
    truncatedToHistory,
  };
}

/* --------------------------------------------------------- model assembly */

export interface ConvictionModelInput {
  now: number;
  window: ConvictionWindow;
  series?: ConvictionSeries;
  historyStartMs: number | null;
  /** The first engagement event, which bounds how far back a rolling count can go. */
  engagementStartMs?: number | null;
  dailyRows: DailyCountRow[];
  baseline: EngagementCounts;
  prices: ConvictionPriceObservation[];
}

export function buildConvictionModel(input: ConvictionModelInput): ConvictionChartModel {
  const mode = input.series ?? "rolling";
  const window = resolveConvictionWindow(input.now, input.window, input.historyStartMs);
  const startMs = Date.parse(window.startIso);
  const windowDay = utcDayKey(startMs);
  const leadInMs = startMs - (ENGAGEMENT_ROLLING_DAYS - 1) * DAY_MS;

  const extended = bucketDaily(input.dailyRows, leadInMs, input.now);
  const daily = extended.filter((bucket) => bucket.day >= windowDay);
  const leadInDays = extended.length - daily.length;
  const counts = sumCounts(daily);
  const omitted: ConvictionChartModel["omitted"] = [];

  const engagementStartDay =
    input.engagementStartMs !== null && input.engagementStartMs !== undefined
      ? utcDayKey(input.engagementStartMs)
      : null;

  let engagement: ConvictionChartModel["engagement"] = null;
  const rawPoints =
    mode === "rolling"
      ? engagementStartDay === null
        ? []
        : rollingPoints(
          extended,
          leadInDays,
          engagementStartDay,
          ENGAGEMENT_ROLLING_DAYS,
          input.now,
        )
      : cumulativePoints(daily, input.baseline, input.now);

  if (rawPoints.length === 0) {
    omitted.push({
      series: "engagement",
      reason:
        mode === "rolling"
          ? engagementStartDay === null
            ? "no takes, endorsements, challenges, or forks have been recorded for this token"
            : `a trailing ${ENGAGEMENT_ROLLING_DAYS}-day count needs ${ENGAGEMENT_ROLLING_DAYS} days of history after the first event, and this window does not contain that`
          : "no takes, endorsements, challenges, or forks in this window",
    });
  } else {
    const base = rawPoints[0].value;
    const indexed = indexTo100(rawPoints.map((p) => p.value));
    if (indexed === null) {
      omitted.push({
        series: "engagement",
        reason:
          mode === "rolling"
            ? `the first trailing ${ENGAGEMENT_ROLLING_DAYS}-day count was ${base}, so there is no base to index against`
            : `its first running total is ${base}, so there is no base to index against`,
      });
    } else {
      engagement = {
        mode,
        spanDays: mode === "rolling" ? ENGAGEMENT_ROLLING_DAYS : null,
        base,
        leadInDays: mode === "rolling" ? Math.max(0, cumulativeLeadIn(daily, rawPoints[0].t)) : 0,
        points: rawPoints.map((p, i) => ({ t: p.t, index: indexed[i], value: p.value })),
      };
    }
  }

  const observations = cleanPriceObservations(input.prices, startMs, input.now);
  let price: ConvictionChartModel["price"] = null;
  if (observations.length === 0) {
    omitted.push({ series: "price", reason: "no price snapshot falls inside this window" });
  } else {
    const indexed = indexTo100(observations.map((o) => o.p));
    if (indexed === null) {
      omitted.push({
        series: "price",
        reason: `its first observation is ${observations[0].p}, which cannot be indexed`,
      });
    } else {
      const points: IndexedPricePoint[] = observations.map((o, i) => ({
        t: o.t,
        index: indexed[i],
      }));
      const gapMs = priceGapMs(points);
      // A change of population is a break for the same reason a gap is: a line
      // drawn through it would show a move that neither record contains.
      const segments: IndexedPricePoint[][] = [];
      let provenanceBreaks = 0;
      let current: IndexedPricePoint[] = [];
      let previousFixture: boolean | undefined;
      for (let i = 0; i < points.length; i += 1) {
        const point = points[i];
        const fixture = observations[i].fixture === true;
        const prior = current[current.length - 1];
        const gap = prior !== undefined && point.t - prior.t > gapMs;
        const seam = previousFixture !== undefined && fixture !== previousFixture;
        if (prior !== undefined && (gap || seam)) {
          segments.push(current);
          if (seam) provenanceBreaks += 1;
          current = [];
        }
        current.push(point);
        previousFixture = fixture;
      }
      if (current.length > 0) segments.push(current);
      price = {
        points,
        segments,
        breaks: Math.max(0, segments.length - 1),
        provenanceBreaks,
      };
    }
  }

  let emptyReason: string | null = null;
  if (daily.length < 2) {
    emptyReason =
      daily.length === 0
        ? "nothing has been recorded for this token inside the window"
        : `its whole history falls inside one UTC day (${daily[0].day}), which is not a trend`;
  } else if (!engagement && !price) {
    emptyReason = "there is no engagement or price history in this window to plot";
  }

  return {
    window,
    empty: emptyReason !== null,
    emptyReason,
    daily,
    counts,
    price,
    engagement,
    omitted,
  };
}

/** Days between the window opening and the first rolling point, for the caption. */
function cumulativeLeadIn(daily: DailyBucket[], firstPointAt: number): number {
  const firstDay = utcDayKey(firstPointAt);
  return daily.filter((bucket) => bucket.day < firstDay).length;
}

/* ------------------------------------------------------------------ reads */

export interface ConvictionQueryable {
  query<T extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

const defaultConvictionQueryable: ConvictionQueryable = {
  async query<T extends QueryResultRow = QueryResultRow>(sql: string, params: unknown[] = []) {
    return { rows: await dbQuery<T>(sql, params) };
  },
};

/**
 * Every engagement event for one token, reduced to `(kind, UTC day)` counts.
 * The four arms are exactly the four kinds the chart claims, each scoped by
 * `token_id`; forks are the Takes with a parent and takes are the roots.
 */
export const CONVICTION_EVENT_SOURCE_SQL = `
  SELECT 'takes'::text AS kind, t.created_at AS at
    FROM takes t
   WHERE t.token_id = $1 AND t.parent_take_id IS NULL
  UNION ALL
  SELECT 'forks'::text AS kind, t.created_at AS at
    FROM takes t
   WHERE t.token_id = $1 AND t.parent_take_id IS NOT NULL
  UNION ALL
  SELECT 'endorsements'::text AS kind, e.created_at AS at
    FROM take_endorsements e
    JOIN takes t ON t.id = e.take_id
   WHERE t.token_id = $1
  UNION ALL
  SELECT 'challenges'::text AS kind, c.created_at AS at
    FROM take_challenges c
    JOIN takes t ON t.id = c.take_id
   WHERE t.token_id = $1
`;

export const CONVICTION_DAILY_SQL = `
  SELECT kind,
         to_char(timezone('UTC', at), 'YYYY-MM-DD') AS day,
         COUNT(*)::int AS n
    FROM (${CONVICTION_EVENT_SOURCE_SQL}) AS events
   WHERE at >= $2::timestamptz AND at < $3::timestamptz
   GROUP BY kind, day
   ORDER BY day ASC, kind ASC
`;

export const CONVICTION_BASELINE_SQL = `
  SELECT kind, COUNT(*)::int AS n
    FROM (${CONVICTION_EVENT_SOURCE_SQL}) AS events
   WHERE at < $2::timestamptz
   GROUP BY kind
`;

export const CONVICTION_ENGAGEMENT_START_SQL = `
  SELECT to_char(timezone('UTC', MIN(at)), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS first_at
    FROM (${CONVICTION_EVENT_SOURCE_SQL}) AS events
`;

export const CONVICTION_HISTORY_START_SQL = `
  SELECT to_char(timezone('UTC', MIN(at)), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS first_at
    FROM (
      SELECT at FROM (${CONVICTION_EVENT_SOURCE_SQL}) AS events
      UNION ALL
      SELECT m.retrieved_at AS at FROM market_snapshots m WHERE m.token_id = $1
    ) AS history
`;

export const CONVICTION_PRICE_SQL = `
  SELECT to_char(timezone('UTC', m.retrieved_at), 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS t,
         CAST(m.payload_json->>'current_price' AS double precision) AS p,
         m.provider AS provider,
         m.source_endpoint AS source_endpoint
    FROM market_snapshots m
   WHERE m.token_id = $1
     AND m.retrieved_at >= $2::timestamptz
     AND m.retrieved_at <= $3::timestamptz
     AND (m.payload_json->>'current_price') ~ '^[0-9]+(\\.[0-9]+)?$'
   ORDER BY m.retrieved_at ASC
`;

export interface LoadConvictionOptions {
  now?: number;
  series?: ConvictionSeries;
  db?: ConvictionQueryable;
}

/**
 * Read one token's chart. Four queries, each aggregated by the database: the
 * window plus lead-in per-day counts, the counts that predate the window, the
 * first engagement event, and the window's price observations. No full row set
 * crosses into JavaScript.
 */
export async function loadConvictionModel(
  tokenId: string,
  kind: ConvictionWindow = CONVICTION_WINDOW_DAYS,
  options: LoadConvictionOptions = {},
): Promise<ConvictionChartModel> {
  const db = options.db ?? defaultConvictionQueryable;
  const now = options.now ?? Date.now();

  const [historyRows, engagementStartRows] = await Promise.all([
    db.query<{ first_at: string | null }>(CONVICTION_HISTORY_START_SQL, [tokenId]),
    db.query<{ first_at: string | null }>(CONVICTION_ENGAGEMENT_START_SQL, [tokenId]),
  ]);
  const firstAt = historyRows.rows[0]?.first_at ?? null;
  const historyStartMs = firstAt ? Date.parse(firstAt) : null;
  const engagementFirstAt = engagementStartRows.rows[0]?.first_at ?? null;
  const engagementStartMs = engagementFirstAt ? Date.parse(engagementFirstAt) : null;

  const window = resolveConvictionWindow(now, kind, historyStartMs);
  const leadInStartIso = new Date(
    Date.parse(window.startIso) - (ENGAGEMENT_ROLLING_DAYS - 1) * DAY_MS,
  ).toISOString();

  const [dailyRows, baselineRows, priceRows] = await Promise.all([
    db.query<DailyCountRow>(CONVICTION_DAILY_SQL, [tokenId, leadInStartIso, window.endIso]),
    db.query<{ kind: EngagementKind; n: number }>(CONVICTION_BASELINE_SQL, [
      tokenId,
      window.startIso,
    ]),
    db.query<{ t: string; p: number | null; provider: string; source_endpoint: string }>(CONVICTION_PRICE_SQL, [
      tokenId,
      window.startIso,
      window.endIso,
    ]),
  ]);

  const baseline = emptyCounts();
  for (const row of baselineRows.rows) {
    if (row.kind in baseline) baseline[row.kind] = Number(row.n) || 0;
  }

  return buildConvictionModel({
    now,
    window: kind,
    series: options.series,
    historyStartMs,
    engagementStartMs,
    dailyRows: dailyRows.rows,
    baseline,
    prices: priceRows.rows
      .filter((row) => row.p !== null)
      .map((row) => ({
        t: Date.parse(row.t),
        p: Number(row.p),
        fixture:
          marketPopulation({ provider: row.provider, endpoint: row.source_endpoint }) === "fixture",
      })),
  });
}
