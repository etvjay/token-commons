/**
 * The chart geometry, tested for the failure that matters on a price line: a
 * curve that draws a peak the data never reached.
 *
 * A Catmull-Rom spline overshoots between two rising points; a monotone cubic
 * cannot. The first test below is the one that would catch a swap to a
 * non-monotone interpolant, and it reads the actual control points rather than
 * trusting the name of the function.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  basisBarPosition,
  chartFrame,
  monotonePath,
  monotoneTangents,
  sparkGeometry,
} from "./ceramic-chart";

/** Pull the y of every point and control point out of an SVG path string. */
function ysOf(d: string): number[] {
  const ys: number[] = [];
  const re = /(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d)) !== null) ys.push(Number(m[2]));
  return ys;
}

test("a monotone cubic never leaves the interval it joins", () => {
  // Rising to a sharp peak and falling again: the shape that makes an
  // interpolating spline invent a summit above the highest observation.
  const points = [
    { x: 0, y: 100 },
    { x: 10, y: 80 },
    { x: 20, y: 10 },
    { x: 30, y: 12 },
    { x: 40, y: 60 },
  ];
  const d = monotonePath(points);
  const segmentPoints = ysOf(d);
  const control = segmentPoints.filter((_, i) => i % 3 !== 0);
  for (const y of control) {
    assert.ok(y >= 10 - 1e-6 && y <= 100 + 1e-6, `control point ${y} left the data's range`);
  }
  const all = segmentPoints;
  assert.ok(Math.min(...all) >= 10 - 1e-6);
  assert.ok(Math.max(...all) <= 100 + 1e-6);
});

test("tangents flatten at a turning point instead of carrying momentum through it", () => {
  const xs = [0, 10, 20];
  const ys = [0, 10, 0];
  const m = monotoneTangents(xs, ys);
  assert.equal(m[1], 0, "the tangent at the peak must be zero");
});

test("a two-point series is a straight line, not a curve", () => {
  const d = monotonePath([
    { x: 0, y: 0 },
    { x: 10, y: 10 },
  ]);
  assert.match(d, /^M0\.00,0\.00C/);
  assert.equal(ysOf(d).length, 4, "start, two control points, end");
});

test("a sparkline needs two usable points and refuses to draw one", () => {
  assert.equal(sparkGeometry([], 100, 20), null);
  assert.equal(sparkGeometry([{ t: 1, p: 2 }], 100, 20), null);
  assert.equal(sparkGeometry([{ t: 1, p: 2 }, { t: 2, p: Number.NaN }], 100, 20), null);
  const geo = sparkGeometry(
    [
      { t: 1, p: 2 },
      { t: 2, p: 4 },
    ],
    100,
    20,
  );
  assert.ok(geo);
  assert.ok(geo!.line.startsWith("M"));
  assert.ok(geo!.area.endsWith("Z"));
});

test("the framed chart's axis runs top to bottom and both series share one scale", () => {
  const box = { width: 620, height: 300, left: 52, right: 612, top: 14, bottom: 274 };
  const a = [
    { t: 1, p: 100 },
    { t: 2, p: 140 },
  ];
  const b = [
    { t: 1, p: 104 },
    { t: 2, p: 144 },
  ];
  const frame = chartFrame(a, b, box);
  assert.ok(frame);
  const ys = frame!.ticks.map((t) => t.y);
  for (let i = 1; i < ys.length; i++) {
    assert.ok(ys[i] > ys[i - 1], "gridlines descend as the value descends");
  }
  assert.ok(frame!.ticks.length >= 2);
  assert.equal(frame!.lines.length, 2);
  // The two curves differ by the same 4 points of price the input does: a double
  // normalisation would collapse them onto each other.
  const [lineA, lineB] = frame!.lines;
  const lastA = ysOf(lineA.line).filter((_, i) => i % 3 === 0).pop()!;
  const lastB = ysOf(lineB.line).filter((_, i) => i % 3 === 0).pop()!;
  assert.ok(Math.abs(lastA - lastB) > 1, "the two lines must not be drawn on top of each other");
});

test("a chart with fewer than two points is not drawn at all", () => {
  const box = { width: 620, height: 300, left: 52, right: 612, top: 14, bottom: 274 };
  assert.equal(chartFrame([{ t: 1, p: 1 }], [], box), null);
});

test("the basis marker is clamped to the track it sits on", () => {
  assert.equal(basisBarPosition(0), 50);
  assert.ok(basisBarPosition(-0.5)! < 1);
  assert.equal(basisBarPosition(-5), 0);
  assert.equal(basisBarPosition(5), 100);
  assert.equal(basisBarPosition(null), null);
});
