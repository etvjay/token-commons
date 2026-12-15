import { sparkGeometry, type SeriesPoint } from "@/lib/ceramic-chart";

/**
 * The page's sparkline: a monotone cubic with an 18%→0% area fill, no axes, no
 * gridlines, no dots (`material-tokens.md` §6).
 *
 * Renders nothing when the series cannot support a line. An empty box is honest
 * would be one: a flat line drawn from one observation would claim a shape the record does
 * not have, and every sparkline on this page sits beside a figure a reader is
 * being asked to believe.
 *
 * `id` must be unique on the page: an SVG gradient is referenced by id, and two
 * sparklines sharing one would silently share the first one's fill.
 */
export function Spark({
  series,
  width,
  height,
  id,
}: {
  series: SeriesPoint[];
  width: number;
  height: number;
  id: string;
}) {
  const geo = sparkGeometry(series, width, height);
  if (!geo) return null;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      aria-hidden="true"
      focusable="false"
      preserveAspectRatio="none"
      style={{ display: "block", width: "100%", height: "auto" }}
    >
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.18" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={geo.area} fill={`url(#${id})`} />
      <path
        d={geo.line}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
