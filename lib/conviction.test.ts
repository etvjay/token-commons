import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  buildConvictionModel,
  bucketDaily,
  cleanPriceObservations,
  CONVICTION_BASELINE_SQL,
  CONVICTION_DAILY_SQL,
  CONVICTION_ENGAGEMENT_START_SQL,
  CONVICTION_HISTORY_START_SQL,
  CONVICTION_PRICE_SQL,
  countEventsByDay,
  cumulativePoints,
  DAY_MS,
  emptyCounts,
  indexTo100,
  loadConvictionModel,
  parseConvictionSeries,
  parseConvictionWindow,
  priceGapMs,
  resolveConvictionWindow,
  rollingPoints,
  segmentSeries,
  utcDayKey,
  utcDaysBetween,
  type ConvictionModelInput,
  type DailyCountRow,
} from "./conviction";

/**
 * Conviction chart rules (issues #37 and #39).
 *
 * These are the honesty rules, so they are tested as rules: a symbol name the
 * data cannot back, a bridged price hole, a rolling count drawn from a partial
 * week, a line that starts before its first event, a division by a zero base, a
 * quiet day mistaken for a gap, and a two-point "trend" that is really one day.
 * None of it needs a database.
 */

const SCHEMA_SQL = fs.readFileSync(path.join(process.cwd(), "lib", "schema.sql"), "utf8");
const NOW = Date.parse("2026-12-14T12:00:00.000Z");

function at(iso: string): number {
  return Date.parse(iso);
}

function daysAgo(days: number): number {
  return NOW - days * DAY_MS;
}

function model(overrides: Partial<ConvictionModelInput> = {}) {
  return buildConvictionModel({
    now: NOW,
    window: 30,
    series: "cumulative",
    historyStartMs: at("2026-11-20T00:00:00.000Z"),
    dailyRows: [],
    baseline: emptyCounts(),
    prices: [],
    ...overrides,
  });
}

function rowsFromDays(entries: [number, number][]): DailyCountRow[] {
  return entries.map(([days, n]) => ({ kind: "takes", day: utcDayKey(daysAgo(days)), n }));
}

/* ------------------------------------------------------------- UTC days */

test("a UTC day is the calendar day in UTC, not the reader's local day", () => {
  assert.equal(utcDayKey(at("2026-12-10T23:30:00.000Z")), "2026-12-10");
  assert.equal(utcDayKey(at("2026-12-11T00:30:00.000Z")), "2026-12-11");
});

test("the day list covers both ends of the window inclusively", () => {
  const days = utcDaysBetween(at("2026-11-30T22:00:00.000Z"), at("2026-12-02T01:00:00.000Z"));
  assert.deepEqual(days, ["2026-11-30", "2026-12-01", "2026-12-02"]);
});

test("events either side of UTC midnight land in different buckets", () => {
  const rows = countEventsByDay([
    { kind: "takes", at: at("2026-12-01T23:59:00.000Z") },
    { kind: "takes", at: at("2026-12-02T00:01:00.000Z") },
  ]);
  const buckets = bucketDaily(rows, at("2026-12-01T00:00:00.000Z"), at("2026-12-03T00:00:00.000Z"));
  assert.deepEqual(
    buckets.map((b) => [b.day, b.takes]),
    [
      ["2026-12-01", 1],
      ["2026-12-02", 1],
      ["2026-12-03", 0],
    ],
  );
});

test("a day with no events is a zero bar, not a missing day", () => {
  const rows: DailyCountRow[] = [{ kind: "takes", day: "2026-12-01", n: 2 }];
  const buckets = bucketDaily(rows, at("2026-12-01T00:00:00.000Z"), at("2026-12-04T00:00:00.000Z"));
  assert.equal(buckets.length, 4);
  assert.deepEqual(
    buckets.map((b) => b.total),
    [2, 0, 0, 0],
  );
});

test("the four kinds are counted separately and never conflated", () => {
  const rows: DailyCountRow[] = [
    { kind: "takes", day: "2026-12-01", n: 1 },
    { kind: "endorsements", day: "2026-12-01", n: 3 },
    { kind: "challenges", day: "2026-12-01", n: 1 },
    { kind: "forks", day: "2026-12-01", n: 2 },
  ];
  const [bucket] = bucketDaily(rows, at("2026-12-01T00:00:00.000Z"), at("2026-12-01T12:00:00.000Z"));
  assert.equal(bucket.takes, 1);
  assert.equal(bucket.endorsements, 3);
  assert.equal(bucket.challenges, 1);
  assert.equal(bucket.forks, 2);
  assert.equal(bucket.total, 7);
});

/* ------------------------------------------------- cumulative engagement */

test("a cumulative line never begins before the first event", () => {
  const rows = countEventsByDay([
    { kind: "takes", at: at("2026-12-05T10:00:00.000Z") },
    { kind: "endorsements", at: at("2026-12-05T11:00:00.000Z") },
  ]);
  const buckets = bucketDaily(rows, at("2026-12-01T00:00:00.000Z"), NOW);
  const points = cumulativePoints(buckets, emptyCounts(), NOW);
  assert.equal(points[0].t, at("2026-12-05T23:59:59.999Z"));
  assert.equal(points[0].value, 2);
  assert.equal(points.length, 10, "one point per day from the first event onwards");
  assert.ok(
    points.every((p) => p.t >= at("2026-12-05T00:00:00.000Z") && p.value > 0),
    "nothing is drawn before the first event and nothing sits at zero",
  );
});

test("the running total carries events that predate the window as a baseline", () => {
  const rows = countEventsByDay([{ kind: "takes", at: at("2026-12-03T09:00:00.000Z") }]);
  const buckets = bucketDaily(rows, at("2026-12-01T00:00:00.000Z"), at("2026-12-04T00:00:00.000Z"));
  const points = cumulativePoints(buckets, { ...emptyCounts(), takes: 4 }, NOW);
  assert.deepEqual(
    points.map((p) => p.value),
    [4, 4, 5, 5],
    "the window opens on the pre-window total and grows only when a day has events",
  );
});

test("a running total can only rise — which is why it is not the default (#39)", () => {
  const rows = rowsFromDays([
    [20, 2],
    [19, 2],
    [18, 2],
  ]);
  const built = model({
    series: "cumulative",
    historyStartMs: at("2026-11-01T00:00:00.000Z"),
    dailyRows: rows,
  });
  const values = built.engagement!.points.map((p) => p.value);
  assert.ok(
    values.every((v, i) => i === 0 || v >= values[i - 1]),
    "cumulative never falls, whatever happens after it",
  );
});

/* ------------------------------------------- rolling engagement (#39) */

test("rolling seven-day engagement is the default series", () => {
  const built = buildConvictionModel({
    now: NOW,
    window: 30,
    historyStartMs: daysAgo(29),
    engagementStartMs: daysAgo(29),
    dailyRows: rowsFromDays([[28, 1]]),
    baseline: emptyCounts(),
    prices: [],
  });
  assert.equal(built.engagement?.mode, "rolling");
  assert.equal(built.engagement?.spanDays, 7);
  assert.equal(built.engagement?.points[0].value, 1);
});

test("a week with no events makes the rolling line fall", () => {
  const eventDays: [number, number][] = [
    [28, 1],
    [27, 1],
    [26, 1],
    [25, 1],
    [24, 1],
    [23, 1],
    [22, 1],
    [21, 1],
    [3, 1],
    [2, 1],
  ];
  const built = buildConvictionModel({
    now: NOW,
    window: 30,
    historyStartMs: daysAgo(29),
    engagementStartMs: daysAgo(28),
    dailyRows: rowsFromDays(eventDays),
    baseline: emptyCounts(),
    prices: [],
  });
  const values = built.engagement!.points.map((p) => p.value);
  const peak = Math.max(...values);
  const trough = Math.min(...values);
  assert.equal(built.engagement?.mode, "rolling");
  assert.ok(peak >= 6, `expected a full week of events at the peak, saw ${peak}`);
  assert.equal(trough, 0, "the quiet stretch reaches a real zero, which a running total never could");
  assert.ok(
    values.indexOf(0) > values.indexOf(peak),
    "the line falls after the quiet week rather than climbing through it",
  );
  assert.equal(
    values[values.length - 1],
    2,
    "and rises again when new events land",
  );
});

test("a rolling count is never drawn from a partial week", () => {
  const built = buildConvictionModel({
    now: NOW,
    window: 30,
    historyStartMs: daysAgo(5),
    engagementStartMs: daysAgo(5),
    dailyRows: rowsFromDays([
      [5, 2],
      [3, 1],
      [1, 1],
    ]),
    baseline: emptyCounts(),
    prices: [{ t: daysAgo(4), p: 1 }],
  });
  assert.equal(built.engagement, null);
  assert.deepEqual(built.omitted, [
    {
      series: "engagement",
      reason:
        "a trailing 7-day count needs 7 days of history after the first event, and this window does not contain that",
    },
  ]);
});

test("the rolling line starts where a full week of history exists, and the caption says how far in", () => {
  const built = buildConvictionModel({
    now: NOW,
    window: 30,
    historyStartMs: daysAgo(29),
    engagementStartMs: daysAgo(29),
    dailyRows: rowsFromDays([
      [29, 1],
      [2, 1],
    ]),
    baseline: emptyCounts(),
    prices: [],
  });
  const first = built.engagement!.points[0];
  assert.equal(built.engagement?.leadInDays, 6);
  assert.equal(utcDayKey(first.t), utcDayKey(daysAgo(23)), "seven days of history end on day 23 ago");
  assert.equal(first.value, 1);
});

test("a token with a price but no engagement at all says so plainly", () => {
  const built = buildConvictionModel({
    now: NOW,
    window: 30,
    historyStartMs: daysAgo(20),
    engagementStartMs: null,
    dailyRows: [],
    baseline: emptyCounts(),
    prices: [20, 15, 10, 5, 0].map((d) => ({ t: daysAgo(d) + 3_600_000, p: 1 + d * 0.01 })),
  });
  assert.equal(built.engagement, null);
  assert.match(built.omitted[0].reason, /no takes, endorsements, challenges, or forks/);
  assert.ok(built.price);
});

test("the series query parameter accepts cumulative and defaults to rolling", () => {
  assert.equal(parseConvictionSeries("cumulative"), "cumulative");
  assert.equal(parseConvictionSeries("rolling"), "rolling");
  assert.equal(parseConvictionSeries(undefined), "rolling");
  assert.equal(parseConvictionSeries("score"), "rolling");
  assert.equal(parseConvictionSeries(["cumulative"]), "cumulative");
});

test("rollingPoints only sums the trailing span, never the whole history", () => {
  const buckets = [2, 2, 2, 2, 2, 2, 2, 2].map((n, i) => ({
    day: utcDayKey(NOW - (7 - i) * DAY_MS),
    takes: n,
    endorsements: 0,
    challenges: 0,
    forks: 0,
    total: n,
  }));
  const points = rollingPoints(buckets, 7, null, 7, NOW);
  assert.equal(points.length, 1);
  assert.equal(points[0].value, 14, "seven days of two, not eight days of two");
});

/* --------------------------------------------------- index normalisation */

test("both series are 100 at their first realised value", () => {
  assert.deepEqual(indexTo100([2, 3, 4]), [100, 150, 200]);
  const cents = indexTo100([0.5, 0.55])!.map((v) => Math.round(v * 1e6) / 1e6);
  assert.deepEqual(cents, [100, 110]);
});

test("a zero base has no index, so nothing is divided by it", () => {
  assert.equal(indexTo100([0, 5]), null);
  assert.equal(indexTo100([-1, 5]), null);
  assert.equal(indexTo100([]), null);
  assert.equal(indexTo100([Number.NaN]), null);
});

/* -------------------------------------------------------------- price gaps */

test("a hole in an hourly price series splits the line instead of bridging it", () => {
  const base = at("2026-12-01T00:00:00.000Z");
  const points = [0, 1, 2, 3, 12, 13].map((h) => ({ t: base + h * 3_600_000 }));
  const segments = segmentSeries(points, priceGapMs(points));
  assert.equal(segments.length, 2);
  assert.deepEqual(
    segments.map((s) => s.length),
    [4, 2],
  );
});

test("the seeded two-day gap breaks a daily price line", () => {
  const base = at("2026-12-01T00:00:00.000Z");
  const points = [0, 1, 2, 5, 6, 7].map((d) => ({ t: base + d * DAY_MS }));
  const segments = segmentSeries(points, priceGapMs(points));
  assert.equal(segments.length, 2, "a missing pair of days is a hole, not a long straight segment");
});

test("a regular daily series is one line, because that is its real cadence", () => {
  const base = at("2026-12-01T00:00:00.000Z");
  const points = [0, 1, 2, 3, 4].map((d) => ({ t: base + d * DAY_MS }));
  const segments = segmentSeries(points, priceGapMs(points));
  assert.equal(segments.length, 1);
});

test("two observations are a two-point line, not an invented one", () => {
  const points = [
    { t: at("2026-12-01T00:00:00.000Z") },
    { t: at("2026-12-02T00:00:00.000Z") },
  ];
  assert.equal(segmentSeries(points, priceGapMs(points)).length, 1);
});

test("price observations outside the window, at zero, or duplicated are dropped", () => {
  const clean = cleanPriceObservations(
    [
      { t: at("2026-11-01T00:00:00.000Z"), p: 9 },
      { t: at("2026-12-02T00:00:00.000Z"), p: 1 },
      { t: at("2026-12-02T00:00:00.000Z"), p: 1.1 },
      { t: at("2026-12-03T00:00:00.000Z"), p: 0 },
      { t: at("2026-12-03T00:00:00.000Z"), p: Number.NaN },
    ],
    at("2026-12-01T00:00:00.000Z"),
    NOW,
  );
  assert.deepEqual(clean, [{ t: at("2026-12-02T00:00:00.000Z"), p: 1.1 }]);
});

/* ---------------------------------------------------------------- window */

test("a short history uses the full history instead of empty days", () => {
  const resolved = resolveConvictionWindow(NOW, 30, at("2026-12-10T00:00:00.000Z"));
  assert.equal(resolved.startIso, "2026-12-10T00:00:00.000Z");
  assert.equal(resolved.truncatedToHistory, true);
  assert.equal(resolved.label, "all recorded history (under 30 days)");
});

test("a long history is cut to the requested window", () => {
  const resolved = resolveConvictionWindow(NOW, 7, at("2026-01-01T00:00:00.000Z"));
  assert.equal(resolved.startIso, new Date(NOW - 7 * DAY_MS).toISOString());
  assert.equal(resolved.truncatedToHistory, false);
  assert.equal(resolved.label, "last 7 days");
});

test("all history asks for everything recorded", () => {
  const resolved = resolveConvictionWindow(NOW, "all", at("2026-06-01T00:00:00.000Z"));
  assert.equal(resolved.startIso, "2026-06-01T00:00:00.000Z");
  assert.equal(resolved.label, "all recorded history");
});

test("the window query parameter accepts 7, 30, all, and nothing else", () => {
  assert.equal(parseConvictionWindow("7"), 7);
  assert.equal(parseConvictionWindow("all"), "all");
  assert.equal(parseConvictionWindow("30"), 30);
  assert.equal(parseConvictionWindow(undefined), 30);
  assert.equal(parseConvictionWindow("90"), 30);
  assert.equal(parseConvictionWindow(["all", "7"]), "all");
});

/* ------------------------------------------------------------ empty states */

test("a token whose whole history is one UTC day shows the empty state", () => {
  const built = model({
    historyStartMs: NOW - 2 * 3_600_000,
    dailyRows: [{ kind: "takes", day: utcDayKey(NOW), n: 1 }],
    prices: [{ t: NOW - 3_600_000, p: 1 }],
  });
  assert.equal(built.empty, true);
  assert.match(built.emptyReason ?? "", /one UTC day/);
  assert.equal(built.daily.length, 1);
});

test("a token with no history at all says so rather than drawing a flat line", () => {
  const built = model({ historyStartMs: null });
  assert.equal(built.empty, true);
  assert.equal(built.engagement, null);
  assert.equal(built.price, null);
  assert.ok(built.omitted.every((o) => o.reason.length > 0), "each withheld series carries a reason");
  assert.match(built.emptyReason ?? "", /no engagement or price history/);
});

test("fewer than two days, not fewer than two points, is the test", () => {
  const built = model({
    now: at("2026-12-10T12:00:00.000Z"),
    historyStartMs: at("2026-12-10T09:00:00.000Z"),
    dailyRows: [
      { kind: "takes", day: "2026-12-10", n: 1 },
      { kind: "endorsements", day: "2026-12-10", n: 1 },
      { kind: "endorsements", day: "2026-12-10", n: 1 },
    ],
    prices: [
      { t: at("2026-12-10T09:00:00.000Z"), p: 1 },
      { t: at("2026-12-10T10:00:00.000Z"), p: 2 },
      { t: at("2026-12-10T11:00:00.000Z"), p: 3 },
    ],
  });
  assert.equal(built.empty, true, "three price points inside one day are still not a trend");
});

/* -------------------------------------------------- drawing / not drawing */

test("a missing series is named in the caption with its reason", () => {
  const built = model({
    dailyRows: [
      { kind: "takes", day: "2026-12-02", n: 1 },
      { kind: "endorsements", day: "2026-12-05", n: 2 },
    ],
    prices: [],
  });
  assert.equal(built.empty, false);
  assert.ok(built.engagement);
  assert.equal(built.price, null);
  assert.deepEqual(built.omitted, [
    { series: "price", reason: "no price snapshot falls inside this window" },
  ]);
});

test("an engagement series with no events in the window is withheld, not zeroed", () => {
  const base = at("2026-12-02T00:00:00.000Z");
  const built = model({
    dailyRows: [],
    prices: [0, 1, 2, 3].map((d) => ({ t: base + d * DAY_MS, p: 1 + d * 0.1 })),
  });
  assert.equal(built.engagement, null);
  assert.equal(built.price?.segments.length, 1);
  assert.match(built.omitted[0].reason, /no takes, endorsements, challenges, or forks/);
});

test("a price series with nothing usable is withheld rather than indexed", () => {
  const base = at("2026-12-02T00:00:00.000Z");
  const built = model({
    dailyRows: [
      { kind: "takes", day: "2026-12-02", n: 1 },
      { kind: "takes", day: "2026-12-03", n: 1 },
    ],
    prices: [{ t: base, p: 0 }],
  });
  assert.equal(built.price, null);
  assert.deepEqual(built.omitted, [
    { series: "price", reason: "no price snapshot falls inside this window" },
  ]);
});

test("a single real price observation is a dot, never a drawn trend", () => {
  const built = model({
    dailyRows: [
      { kind: "takes", day: "2026-12-02", n: 1 },
      { kind: "takes", day: "2026-12-03", n: 1 },
    ],
    prices: [{ t: at("2026-12-02T06:00:00.000Z"), p: 2 }],
  });
  assert.equal(built.price?.points.length, 1);
  assert.equal(built.price?.segments.length, 1);
  assert.equal(built.price?.breaks, 0);
});

test("both indexed series meet at 100 and the counts match the bars", () => {
  const base = at("2026-12-02T00:00:00.000Z");
  const built = model({
    dailyRows: [
      { kind: "takes", day: "2026-12-02", n: 2 },
      { kind: "endorsements", day: "2026-12-02", n: 1 },
      { kind: "challenges", day: "2026-12-04", n: 1 },
      { kind: "forks", day: "2026-12-06", n: 1 },
    ],
    prices: [0, 1, 2, 3, 4].map((d) => ({ t: base + d * DAY_MS, p: 2 + d })),
  });
  assert.equal(built.empty, false);
  assert.equal(built.engagement?.points[0].index, 100);
  assert.equal(built.price?.points[0].index, 100);
  assert.equal(built.engagement?.points.at(-1)?.value, 5);
  assert.equal(Math.round((built.engagement?.points.at(-1)?.index ?? 0) * 100) / 100, 166.67);
  assert.deepEqual(built.counts, {
    takes: 2,
    endorsements: 1,
    challenges: 1,
    forks: 1,
  });
  assert.equal(built.price?.breaks, 0);
});

test("the price hole survives into the model as an extra segment", () => {
  const base = at("2026-12-02T00:00:00.000Z");
  const built = model({
    dailyRows: [
      { kind: "takes", day: "2026-12-02", n: 1 },
      { kind: "takes", day: "2026-12-06", n: 1 },
    ],
    prices: [
      { t: base, p: 1 },
      { t: base + 3_600_000, p: 1.1 },
      { t: base + 2 * 3_600_000, p: 1.2 },
      { t: base + 8 * 3_600_000, p: 1.3 },
    ],
  });
  assert.equal(built.price?.segments.length, 2);
  assert.equal(built.price?.breaks, 1);
});

/* ------------------------------------------------------------- the read */

test("the read selects the four documented sources and nothing else", () => {
  assert.match(SCHEMA_SQL, /CREATE TABLE IF NOT EXISTS take_endorsements/);
  assert.match(SCHEMA_SQL, /parent_take_id/);
  for (const sql of [
    CONVICTION_DAILY_SQL,
    CONVICTION_BASELINE_SQL,
    CONVICTION_ENGAGEMENT_START_SQL,
    CONVICTION_HISTORY_START_SQL,
    CONVICTION_PRICE_SQL,
  ]) {
    assert.match(sql, /token_id = \$1/, "every read is scoped to one token");
  }
  assert.match(CONVICTION_DAILY_SQL, /parent_take_id IS NULL/);
  assert.match(CONVICTION_DAILY_SQL, /parent_take_id IS NOT NULL/);
  assert.match(CONVICTION_PRICE_SQL, /payload_json->>'current_price'/);
  assert.match(CONVICTION_PRICE_SQL, /retrieved_at/);
  assert.doesNotMatch(
    [CONVICTION_DAILY_SQL, CONVICTION_BASELINE_SQL, CONVICTION_HISTORY_START_SQL].join(" "),
    /conviction_score|weight/i,
    "there is no score and no weighting in this read",
  );
});

test("the loader reads back past the window so the first rolling week is complete", async () => {
  const seen: { sql: string; params: unknown[] }[] = [];
  const rows: Record<string, unknown[]> = {
    first_at: [{ first_at: "2026-11-20T00:00:00.000Z" }],
    engagement_at: [{ first_at: "2026-11-21T00:00:00.000Z" }],
    daily: [
      { kind: "takes", day: "2026-12-02", n: 1 },
      { kind: "takes", day: "2026-12-10", n: 1 },
    ],
    baseline: [],
    price: [{ t: "2026-12-10T00:00:00.000Z", p: 2 }],
  };
  const db = {
    async query<T>(sql: string, params: unknown[] = []) {
      seen.push({ sql, params });
      if (sql.includes("MIN(at)") && sql.includes("market_snapshots")) {
        return { rows: rows.first_at as T[] };
      }
      if (sql.includes("MIN(at)")) return { rows: rows.engagement_at as T[] };
      if (sql.includes("GROUP BY kind, day")) return { rows: rows.daily as T[] };
      if (sql.includes("GROUP BY kind")) return { rows: rows.baseline as T[] };
      return { rows: rows.price as T[] };
    },
  };
  const built = await loadConvictionModel("tok_jup", 7, { now: NOW, db });
  assert.equal(seen.length, 5);
  assert.equal(seen[0].params[0], "tok_jup");

  const windowStart = new Date(NOW - 7 * DAY_MS).toISOString();
  const daily = seen.find((s) => s.sql.includes("GROUP BY kind, day"))!;
  assert.equal(daily.params[1], new Date(Date.parse(windowStart) - 6 * DAY_MS).toISOString());
  assert.equal(daily.params[2], new Date(NOW).toISOString());

  const baseline = seen.find((s) => s.sql.includes("GROUP BY kind") && !s.sql.includes("day"))!;
  assert.equal(baseline.params[1], windowStart, "the running-total baseline still starts at the window");

  assert.equal(built.window.days, 8);
  assert.equal(built.counts.takes, 1);
  assert.equal(built.price?.points[0].index, 100);
  assert.equal(built.engagement?.mode, "rolling");
});

/**
 * The chart is mounted on the token page and must stay mounted (issue #37, #38).
 *
 * This is the guard the page-two rebuild needed: the chart was a shipped,
 * owner-approved feature, and a rebuild that stops rendering it orphans a
 * working component and a tested model. The route loads the model on the
 * reader's window and series, and the page's own body renders it between the
 * Takes and the timeline. `lib/token-page.test.ts` holds the rendered order.
 */
test("the token page mounts the chart on the reader's window", () => {
  const page = fs.readFileSync(
    path.join(process.cwd(), "app", "(app)", "token", "[network]", "[address]", "page.tsx"),
    "utf8",
  );
  assert.match(page, /loadConvictionModel\(token\.id, parseConvictionWindow\(query\.window\)/);
  assert.match(page, /parseConvictionSeries\(query\.series\)/);
  assert.match(page, /<TokenPageBody[\s\S]{0,120}conviction=\{conviction\}/);

  const body = fs.readFileSync(
    path.join(process.cwd(), "components", "ceramic", "token-page-view.tsx"),
    "utf8",
  );
  assert.match(body, /<ConvictionChart model=\{conviction\} hrefFor=\{href\} \/>/);

  assert.ok(
    fs.existsSync(path.join(process.cwd(), "components", "conviction-chart.tsx")),
    "the chart component is kept",
  );
  assert.match(
    fs.readFileSync(path.join(process.cwd(), "lib", "conviction.ts"), "utf8"),
    /export async function loadConvictionModel/,
    "and the model is untouched",
  );
});

test("engagements from before the window still move the running total", () => {
  const base = at("2026-12-03T00:00:00.000Z");
  const built = model({
    dailyRows: [{ kind: "takes", day: "2026-12-03", n: 1 }],
    baseline: { ...emptyCounts(), takes: 3 },
    prices: [0, 1, 2].map((d) => ({ t: base + d * DAY_MS, p: 2 })),
  });
  assert.equal(built.engagement?.base, 3, "the window opens on the pre-window running total");
  assert.equal(built.engagement?.points[0].index, 100);
  assert.equal(built.engagement?.points.at(-1)?.value, 4);
});
