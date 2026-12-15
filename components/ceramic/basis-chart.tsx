import { chartFrame, basisBarPosition } from "@/lib/ceramic-chart";
import type { LandingBasis } from "@/lib/landing";

/**
 * The wrapper-basis chart and gap bar.
 *
 * The only chart on the page with an axis, because it is the only one a reader is
 * asked to measure *between two objects* rather than read as a shape. Both lines
 * share one box and one scale, so the distance between them is the basis and not
 * an artefact of two separate normalisations.
 *
 * When the stored record has no closes, neither is drawn: an empty frame with
 * axis labels would look like a chart of nothing rather than a missing record.
 */
export function BasisBar({ basis }: { basis: LandingBasis }) {
  const position = basisBarPosition(basis.gapPct);
  if (position === null) return null;
  const signed = `${basis.gapPct > 0 ? "+" : basis.gapPct < 0 ? "−" : ""}${Math.abs(basis.gapPct).toFixed(2)}%`;
  return (
    <div className="cj-barcard">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 16 }}>
        <span className="cj-eyebrow">The gap, at one capture</span>
        <span className="cj-mono" style={{ fontSize: 10, color: "var(--ink-3)" }}>
          {basis.a.symbol} {signed} against {basis.b.symbol}
        </span>
      </div>
      <div className="cj-barline">
        <div className="cj-ctr" />
        <div className="cj-mk" style={{ left: `${position}%` }} />
      </div>
      <div className="cj-barlab">
        <span>−0.50% vs {basis.b.symbol}</span>
        <span>parity 0.00%</span>
        <span>+0.50%</span>
      </div>
    </div>
  );
}

export function BasisChart({ basis }: { basis: LandingBasis }) {
  const box = { width: 620, height: 300, left: 52, right: 612, top: 14, bottom: 274 };
  const frame = chartFrame(basis.series.a, basis.series.b, box);
  if (!frame) {
    return (
      <div className="cj-chartwrap">
        <p style={{ fontSize: 13, lineHeight: 1.6, color: "var(--ink-2)" }}>
          The stored record holds no daily closes for these two wrappers, so there is no series to
          draw. The gap above is still measured from their latest stored prices.
        </p>
      </div>
    );
  }

  const [first, second] = frame.lines;
  return (
    <div className="cj-chartwrap">
      <svg
        viewBox={`0 0 ${box.width} ${box.height}`}
        width="100%"
        height={box.height}
        role="img"
        aria-label={`Stored daily closes for ${basis.a.symbol} and ${basis.b.symbol}`}
      >
        <defs>
          <linearGradient id="cj-basis-a" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#243543" stopOpacity="0.18" />
            <stop offset="1" stopColor="#243543" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="cj-basis-b" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#7B8B96" stopOpacity="0.1" />
            <stop offset="1" stopColor="#7B8B96" stopOpacity="0" />
          </linearGradient>
        </defs>
        {frame.ticks.map((tick) => (
          <g key={tick.label}>
            <line x1={box.left} y1={tick.y} x2={box.right} y2={tick.y} stroke="#E8EAED" strokeWidth="1" />
            <text x={box.left - 10} y={tick.y + 3.5} className="cj-ax" textAnchor="end">
              {tick.label}
            </text>
          </g>
        ))}
        {first ? <path d={first.area} fill="url(#cj-basis-a)" /> : null}
        {second ? <path d={second.area} fill="url(#cj-basis-b)" /> : null}
        {first ? (
          <path
            d={first.line}
            fill="none"
            stroke="#243543"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}
        {second ? (
          <path
            d={second.line}
            fill="none"
            stroke="#8A98A2"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeDasharray="3 3"
          />
        ) : null}
      </svg>
      <div className="cj-legend">
        <span>
          <i style={{ background: "linear-gradient(90deg,#3B5468,#243543)" }} />
          {basis.a.symbol}
        </span>
        <span>
          <i style={{ background: "#8A98A2" }} />
          {basis.b.symbol}
        </span>
        <span style={{ color: "var(--ink-3)" }}>
          {Math.max(basis.series.a.length, basis.series.b.length)} stored closes · USD
        </span>
      </div>
    </div>
  );
}
