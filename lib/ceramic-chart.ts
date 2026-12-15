/**
 * Chart geometry for the ceramic landing page.
 *
 * Pure functions only: no data, no clock, no DOM. The landing page hands these
 * a series and a box and gets an SVG path string back, so a chart is exactly as
 * live as the series it came from and cannot quietly carry a shape from
 * anywhere else.
 *
 * The curve is a Fritsch–Carlson monotone cubic. A plain Catmull-Rom spline is
 * the usual choice and it is the wrong one for a price: between two rising
 * closes it can overshoot and draw a peak that never happened, which on a page
 * whose whole argument is "every figure is measured" is a fabricated figure.
 * Monotone interpolation cannot overshoot — the tangents are limited so the
 * curve stays inside the interval it joins. This mirrors what the prototype
 * shipped (`notes.md` §4).
 */

export interface ChartPoint {
  x: number;
  y: number;
}

export interface SeriesPoint {
  t: number;
  p: number;
}

/**
 * The tangent at each point for a monotone cubic through `xs`/`ys`.
 *
 * Interior tangents are the average of the neighbouring secants; the ends copy
 * their single secant. The limiting step (Fritsch–Carlson) then scales any
 * tangent that would push the cubic outside a monotone interval back to the
 * boundary of the region where it stays monotone.
 */
export function monotoneTangents(xs: number[], ys: number[]): number[] {
  const n = xs.length;
  if (n === 0) return [];
  if (n === 1) return [0];

  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const h = xs[i + 1] - xs[i];
    dx.push(h);
    slope.push(h === 0 ? 0 : (ys[i + 1] - ys[i]) / h);
  }

  const m: number[] = new Array(n);
  m[0] = slope[0];
  m[n - 1] = slope[n - 2];
  for (let i = 1; i < n - 1; i++) {
    m[i] = slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2;
  }

  for (let i = 0; i < n - 1; i++) {
    const s = slope[i];
    if (s === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / s;
    const b = m[i + 1] / s;
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * s;
      m[i + 1] = t * b * s;
    }
  }
  return m;
}

const f = (v: number) => v.toFixed(2);

/** A monotone cubic path through the points, as an SVG `d` string. */
export function monotonePath(points: ChartPoint[]): string {
  if (points.length === 0) return "";
  if (points.length === 1) return `M${f(points[0].x)},${f(points[0].y)}`;
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const m = monotoneTangents(xs, ys);
  let d = `M${f(points[0].x)},${f(points[0].y)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const h = xs[i + 1] - xs[i];
    const c1x = xs[i] + h / 3;
    const c1y = ys[i] + (m[i] * h) / 3;
    const c2x = xs[i + 1] - h / 3;
    const c2y = ys[i + 1] - (m[i + 1] * h) / 3;
    d += `C${f(c1x)},${f(c1y)} ${f(c2x)},${f(c2y)} ${f(xs[i + 1])},${f(ys[i + 1])}`;
  }
  return d;
}

export interface SparkGeometry {
  /** The curve. */
  line: string;
  /** The curve closed down to the baseline, for the 18%→0% area fill. */
  area: string;
  first: ChartPoint;
  last: ChartPoint;
}

/**
 * A sparkline in a `width × height` box with `pad` inset on every side.
 *
 * Returns null for fewer than two usable points: a flat line drawn from one
 * observation would be a shape the data does not support.
 */
export function sparkGeometry(
  series: SeriesPoint[],
  width: number,
  height: number,
  pad = 1.5,
): SparkGeometry | null {
  const usable = series.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.p));
  if (usable.length < 2) return null;

  const ts = usable.map((p) => p.t);
  const ps = usable.map((p) => p.p);
  const minT = Math.min(...ts);
  const maxT = Math.max(...ts);
  const minP = Math.min(...ps);
  const maxP = Math.max(...ps);
  const spanT = maxT - minT || 1;
  const spanP = maxP - minP || 1;

  const points: ChartPoint[] = usable.map((p) => ({
    x: pad + ((p.t - minT) / spanT) * (width - pad * 2),
    y: height - pad - ((p.p - minP) / spanP) * (height - pad * 2),
  }));

  const line = monotonePath(points);
  const area = `${line}L${f(points[points.length - 1].x)},${f(height)}L${f(points[0].x)},${f(height)}Z`;
  return { line, area, first: points[0], last: points[points.length - 1] };
}

export interface ChartBox {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface AxisTick {
  y: number;
  label: string;
}

export interface ChartFrame {
  box: ChartBox;
  ticks: AxisTick[];
  /** Both series mapped into the same box, so the two lines are comparable. */
  lines: { line: string; area: string }[];
}

/** Round a step to 1/2/5 × 10ⁿ so axis labels read as numbers a person picked. */
function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const exp = Math.floor(Math.log10(raw));
  const base = Math.pow(10, exp);
  const norm = raw / base;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  return step * base;
}

function formatTick(v: number, step: number): string {
  const decimals = step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step)));
  return v.toFixed(decimals);
}

/**
 * Two series on one framed axis with gridlines and labels — the only chart on
 * the page that carries an axis, because it is the only one a reader is asked
 * to measure between two objects rather than read as a shape.
 */
export function chartFrame(seriesA: SeriesPoint[], seriesB: SeriesPoint[], box: ChartBox): ChartFrame | null {
  const all = [...seriesA, ...seriesB].filter((p) => Number.isFinite(p.t) && Number.isFinite(p.p));
  if (all.length < 2) return null;

  const minT = Math.min(...all.map((p) => p.t));
  const maxT = Math.max(...all.map((p) => p.t));
  const rawMin = Math.min(...all.map((p) => p.p));
  const rawMax = Math.max(...all.map((p) => p.p));
  const spanT = maxT - minT || 1;

  const step = niceStep((rawMax - rawMin || rawMax || 1) / 4);
  const minP = Math.floor(rawMin / step) * step;
  const maxP = Math.ceil(rawMax / step) * step;
  const spanP = maxP - minP || 1;

  const ticks: AxisTick[] = [];
  for (let v = maxP; v >= minP - step / 2; v -= step) {
    const value = Math.abs(v) < step / 1000 ? 0 : v;
    ticks.push({
      y: box.bottom - ((value - minP) / spanP) * (box.bottom - box.top),
      label: formatTick(value, step),
    });
  }

  const project = (series: SeriesPoint[]): { line: string; area: string } | null => {
    const usable = series.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.p));
    if (usable.length < 2) return null;
    const pts: ChartPoint[] = usable.map((p) => ({
      x: box.left + ((p.t - minT) / spanT) * (box.right - box.left),
      y: box.bottom - ((p.p - minP) / spanP) * (box.bottom - box.top),
    }));
    const line = monotonePath(pts);
    return {
      line,
      area: `${line}L${f(pts[pts.length - 1].x)},${f(box.bottom)}L${f(pts[0].x)},${f(box.bottom)}Z`,
    };
  };

  const a = project(seriesA);
  const b = project(seriesB);
  const lines = [a, b].filter((x): x is { line: string; area: string } => x !== null);
  if (lines.length === 0) return null;

  return { box, ticks, lines };
}

/** Above this the sign reads as a real premium or discount rather than level. */
export const LEVEL_BASIS_PCT = 0.005;

/**
 * Where a signed basis sits on a ±`halfSpan` bar, as a percentage from the left.
 * Clamped, so a gap outside the bar's range pins to the end instead of drawing
 * outside the track.
 */
export function basisBarPosition(gapPct: number | null, halfSpan = 0.5): number | null {
  if (gapPct === null || !Number.isFinite(gapPct)) return null;
  const clamped = Math.max(-halfSpan, Math.min(halfSpan, gapPct));
  return ((clamped + halfSpan) / (2 * halfSpan)) * 100;
}
