/**
 * Minimal SVG price line. Renders nothing when there is no usable series —
 * a flat or invented line would misrepresent the data.
 */
export function Sparkline({
  points,
  width = 640,
  height = 120,
  tone = "auto",
}: {
  points: { t: number; p: number }[];
  width?: number;
  height?: number;
  tone?: "auto" | "up" | "down";
}) {
  if (!points || points.length < 2) {
    return (
      <div
        className="flex items-center justify-center rounded-lg border border-dashed border-ink-700 text-[11px] text-ink-500"
        style={{ height }}
      >
        No price series available
      </div>
    );
  }

  const xs = points.map((p) => p.t);
  const ys = points.map((p) => p.p);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = maxX - minX || 1;
  const spanY = maxY - minY || 1;

  const pad = 2;
  const sx = (x: number) => pad + ((x - minX) / spanX) * (width - pad * 2);
  const sy = (y: number) => height - pad - ((y - minY) / spanY) * (height - pad * 2);

  const d = points.map((p, i) => `${i === 0 ? "M" : "L"}${sx(p.t).toFixed(2)},${sy(p.p).toFixed(2)}`).join(" ");

  const rising = ys[ys.length - 1] >= ys[0];
  const stroke =
    tone === "up" ? "var(--color-jade-400)" : tone === "down" ? "var(--color-rose-400)" : rising ? "var(--color-jade-400)" : "var(--color-rose-400)";
  const fill = stroke;

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full" style={{ height }} preserveAspectRatio="none">
      <defs>
        <linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={fill} stopOpacity="0.18" />
          <stop offset="100%" stopColor={fill} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${d} L${sx(maxX)},${height} L${sx(minX)},${height} Z`} fill="url(#spark-fill)" />
      <path d={d} fill="none" stroke={stroke} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
