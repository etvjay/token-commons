import { DataAttribution } from "@/components/data-attribution";
import { monotonePath, type ChartPoint } from "@/lib/ceramic-chart";
import type { ConvictionChartModel, DailyBucket, EngagementKind } from "@/lib/conviction";
import { ENGAGEMENT_KINDS, ENGAGEMENT_ROLLING_DAYS } from "@/lib/conviction";

/**
 * The conviction chart (issue #37, #38), drawn on the ceramic surface.
 *
 * It answers one question the Takes cannot: did people keep showing up as the
 * market moved? Two indexed lines above, daily event bars below, both on one UTC
 * time axis.
 *
 * The labels carry the honesty. The engagement axis is a count of events and
 * never a "conviction score", because a headcount does not measure how good an
 * argument is. The default engagement line is a rolling week (#39), because a
 * running total can only rise and would always read as engagement winning; the
 * cumulative line is one click away and labelled as such. A price hole is drawn
 * as a hole. A series the data cannot support is left out and the caption says
 * which and why. All of that is decided in `lib/conviction.ts`; this file only
 * draws what it is given.
 *
 * The material is the page's own: one satin card, one hairline per division, the
 * same shadow stack as its neighbours, and no second palette. The lines are
 * monotone cubics because a spline that overshoots would draw a price that never
 * happened. Series colour is never a profit signal: the two lines differ by dash
 * pattern and carry direct labels, and the four bar series differ by hatch as
 * well as tint and are named in the legend.
 */

const WIDTH = 720;
const PAD_LEFT = 42;
const PAD_RIGHT = 150;
const PANEL_A = { top: 20, height: 168 };
const PANEL_B = { top: 232, height: 96 };
const AXIS_Y = PANEL_B.top + PANEL_B.height;
const PLOT_W = WIDTH - PAD_LEFT - PAD_RIGHT;
const HEIGHT = PANEL_B.top + PANEL_B.height + 26;

const INK_1 = "var(--ink)";
const INK_2 = "var(--ink-2)";
const INK_3 = "var(--ink-3)";
const INK_4 = "var(--ink-4)";
const HAIR = "var(--hair)";
const HAIR_2 = "var(--hair-2)";

const LINE_STYLE: Record<"price" | "engagement", { colour: string; dash: string; label: string }> = {
  price: { colour: "var(--acid)", dash: "", label: "price" },
  engagement: { colour: "var(--accent-2)", dash: "6 4", label: "engagement" },
};

/**
 * Four tints from the page's own ramp, ordered dark to light, with a distinct
 * hatch each so the series never rely on hue alone.
 */
const BAR_STYLE: Record<EngagementKind, { colour: string; hatch: string; label: string }> = {
  takes: { colour: "var(--acid)", hatch: "none", label: "takes" },
  endorsements: { colour: "var(--accent-2)", hatch: "cjt-hatch-endorsements", label: "endorsements" },
  challenges: { colour: "#8a97a2", hatch: "cjt-hatch-challenges", label: "challenges" },
  forks: { colour: "#b6bfc8", hatch: "cjt-hatch-forks", label: "forks" },
};

function engagementLabel(model: ConvictionChartModel): string {
  return model.engagement?.mode === "cumulative"
    ? "cumulative engagement"
    : `${ENGAGEMENT_ROLLING_DAYS}-day engagement`;
}

/**
 * The link a chart control points at. A page that also carries a sort can pass
 * `hrefFor` so switching the window never drops the sort, and the other way
 * round.
 */
export type ConvictionHref = (change: { window?: string; series?: string }) => string;

export function ConvictionChart({
  model,
  hrefFor,
}: {
  model: ConvictionChartModel;
  hrefFor?: ConvictionHref;
}) {
  const summary = `${plural(model.counts.takes, "take")}, ${plural(model.counts.endorsements, "endorsement")}, ${plural(model.counts.challenges, "challenge")}, ${plural(model.counts.forks, "fork")} in this window.`;

  if (model.empty) {
    return (
      <section className="cj-card cjt-conv" aria-labelledby="conviction-title">
        <Header model={model} hrefFor={hrefFor} />
        <p className="cjt-conv-empty" role="status">
          Not enough history to draw this yet: {model.emptyReason ?? "no usable series"}.
        </p>
        <Caption model={model} summary={summary} />
      </section>
    );
  }

  const startMs = Date.parse(model.window.startIso);
  const endMs = Date.parse(model.window.endIso);
  const spanMs = Math.max(1, endMs - startMs);
  const x = (t: number) => PAD_LEFT + ((t - startMs) / spanMs) * PLOT_W;

  const pricePoints = model.price?.points ?? [];
  const engagementPoints = model.engagement?.points ?? [];
  const indices = [...pricePoints, ...engagementPoints]
    .map((p) => p.index)
    .filter((v) => Number.isFinite(v) && v > 0);
  const logDomain = logDomainFor(indices);
  const yIndex = (value: number) => {
    const lo = Math.log10(logDomain[0]);
    const hi = Math.log10(logDomain[1]);
    const clamped = Math.min(logDomain[1], Math.max(logDomain[0], value));
    return PANEL_A.top + ((hi - Math.log10(clamped)) / (hi - lo)) * PANEL_A.height;
  };

  const maxBarTotal = Math.max(1, ...model.daily.map((d) => d.total));
  const yBar = (value: number) =>
    PANEL_B.top + PANEL_B.height - (value / maxBarTotal) * PANEL_B.height;
  const bandW = PLOT_W / Math.max(1, model.daily.length);
  const barW = Math.max(1.5, bandW * 0.66);

  const indexPath = (points: { t: number; index: number }[]): string =>
    monotonePath(points.map((p) => ({ x: x(p.t), y: yIndex(p.index) }) as ChartPoint));

  // Each unbroken run of observations is its own curve and its own fill: a
  // segment across a day with no snapshot would be an invented price.
  const pricePaths = (model.price?.segments ?? []).map(indexPath);
  const priceAreas = (model.price?.segments ?? []).map((segment) => {
    if (segment.length < 2) return "";
    const line = indexPath(segment);
    const first = x(segment[0].t).toFixed(2);
    const last = x(segment[segment.length - 1].t).toFixed(2);
    const floor = (PANEL_A.top + PANEL_A.height).toFixed(2);
    return `${line} L${last},${floor} L${first},${floor} Z`;
  });
  const engagementPath = indexPath(engagementPoints);

  const latest = (points: { index: number }[]) => points[points.length - 1]?.index ?? null;
  const rawPriceEnd = pricePoints.length > 0 ? yIndex(latest(pricePoints)!) : null;
  const rawEngagementEnd = engagementPoints.length > 0 ? yIndex(latest(engagementPoints)!) : null;
  const collide =
    rawPriceEnd !== null && rawEngagementEnd !== null && Math.abs(rawPriceEnd - rawEngagementEnd) < 24;
  const priceEnd = rawPriceEnd !== null && collide ? rawPriceEnd + 9 : rawPriceEnd;
  const engagementEnd = rawEngagementEnd !== null && collide ? rawEngagementEnd - 9 : rawEngagementEnd;

  return (
    <section className="cj-card cjt-conv" aria-labelledby="conviction-title">
      <Header model={model} hrefFor={hrefFor} />

      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="cjt-conv-svg"
        role="img"
        aria-label={`${engagementLabel(model)} against price over ${model.window.label}. ${summary} Both lines are indexed to 100 at their first observation and plotted on a logarithmic scale; the price line is ${model.price ? "drawn" : "withheld"}.`}
      >
        <defs>
          <linearGradient id="cjt-conv-price-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--acid)" stopOpacity="0.12" />
            <stop offset="1" stopColor="var(--acid)" stopOpacity="0" />
          </linearGradient>
          <pattern
            id="cjt-hatch-endorsements"
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(45)"
          >
            <line x1="0" y1="0" x2="0" y2="6" stroke={INK_1} strokeWidth="2.2" strokeOpacity="0.42" />
          </pattern>
          <pattern
            id="cjt-hatch-challenges"
            width="4"
            height="4"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(-45)"
          >
            <line x1="0" y1="0" x2="0" y2="4" stroke={INK_1} strokeWidth="1.3" strokeOpacity="0.4" />
          </pattern>
          <pattern id="cjt-hatch-forks" width="8" height="8" patternUnits="userSpaceOnUse">
            <circle cx="2" cy="2" r="1.1" fill={INK_1} fillOpacity="0.34" />
          </pattern>
        </defs>

        <text x={PAD_LEFT} y={PANEL_A.top - 7} fontSize="8.5" letterSpacing="0.12em" fill={INK_3}>
          Indexed, 100 at each series’ first observation, log scale
        </text>

        {/* One hairline at 100, the only grid line the scale needs: every other
            value is read off the direct labels at the ends of the lines. */}
        {logDomain[0] < 100 && logDomain[1] > 100 ? (
          <g>
            <line
              x1={PAD_LEFT}
              x2={PAD_LEFT + PLOT_W}
              y1={yIndex(100)}
              y2={yIndex(100)}
              stroke={HAIR}
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <text x={PAD_LEFT - 6} y={yIndex(100) + 3} textAnchor="end" fontSize="8.5" fill={INK_3}>
              100
            </text>
          </g>
        ) : null}

        {priceAreas.map((d, i) =>
          d ? <path key={`price-area-${i}`} d={d} fill="url(#cjt-conv-price-fill)" stroke="none" /> : null,
        )}

        {pricePaths.map((d, i) =>
          model.price && model.price.segments[i].length === 1 ? (
            <circle
              key={`price-dot-${i}`}
              cx={x(model.price.segments[i][0].t)}
              cy={yIndex(model.price.segments[i][0].index)}
              r={2.4}
              fill={LINE_STYLE.price.colour}
            />
          ) : (
            <path
              key={`price-${i}`}
              d={d}
              fill="none"
              stroke={LINE_STYLE.price.colour}
              strokeWidth="1.8"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          ),
        )}

        {/* A halo in the card's own fill keeps the dashed line legible where the
            price wash sits behind it, without a second colour. */}
        {engagementPoints.length > 1 ? (
          <path
            d={engagementPath}
            fill="none"
            stroke="#fbfcfe"
            strokeWidth="4"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        ) : null}

        {engagementPoints.length === 1 ? (
          <circle
            cx={x(engagementPoints[0].t)}
            cy={yIndex(engagementPoints[0].index)}
            r={2.4}
            fill={LINE_STYLE.engagement.colour}
          />
        ) : (
          <path
            d={engagementPath}
            fill="none"
            stroke={LINE_STYLE.engagement.colour}
            strokeWidth="1.6"
            strokeDasharray={LINE_STYLE.engagement.dash}
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        )}

        {model.price ? (
          <DirectLabel
            y={priceEnd}
            anchorY={rawPriceEnd}
            glyph={LINE_STYLE.price}
            caption={`×${ratio(latest(pricePoints)!).toFixed(2)} index`}
          />
        ) : null}
        {model.engagement ? (
          <DirectLabel
            y={engagementEnd}
            anchorY={rawEngagementEnd}
            glyph={LINE_STYLE.engagement}
            caption={`${model.engagement.points.at(-1)!.value} events${
              model.engagement.mode === "rolling" ? ` / ${ENGAGEMENT_ROLLING_DAYS}d` : ""
            }`}
          />
        ) : null}

        <text x={PAD_LEFT} y={PANEL_B.top - 12} fontSize="8.5" letterSpacing="0.12em" fill={INK_3}>
          NEW EVENTS PER UTC DAY
        </text>
        <line
          x1={PAD_LEFT}
          x2={PAD_LEFT + PLOT_W}
          y1={AXIS_Y}
          y2={AXIS_Y}
          stroke={HAIR}
          strokeWidth="1"
        />
        <text x={PAD_LEFT - 6} y={AXIS_Y + 3} textAnchor="end" fontSize="8.5" fill={INK_3}>
          0
        </text>
        <text
          x={PAD_LEFT - 6}
          y={yBar(maxBarTotal) + 3}
          textAnchor="end"
          fontSize="8.5"
          fill={INK_3}
        >
          {maxBarTotal}
        </text>
        <line
          x1={PAD_LEFT}
          x2={PAD_LEFT + PLOT_W}
          y1={yBar(maxBarTotal)}
          y2={yBar(maxBarTotal)}
          stroke={HAIR_2}
          strokeWidth="0.8"
        />

        {model.daily.map((bucket, i) => {
          const cx = PAD_LEFT + bandW * i + bandW / 2;
          let stacked = 0;
          return (
            <g key={bucket.day}>
              {ENGAGEMENT_KINDS.map((kind) => {
                const value = bucket[kind as keyof DailyBucket] as number;
                if (value <= 0) return null;
                const yTop = yBar(stacked + value);
                const h = yBar(stacked) - yTop;
                stacked += value;
                const style = BAR_STYLE[kind];
                return (
                  <g key={kind}>
                    <rect x={cx - barW / 2} y={yTop} width={barW} height={h} fill={style.colour} />
                    {style.hatch !== "none" ? (
                      <rect
                        x={cx - barW / 2}
                        y={yTop}
                        width={barW}
                        height={h}
                        fill={`url(#${style.hatch})`}
                      />
                    ) : null}
                  </g>
                );
              })}
            </g>
          );
        })}

        {dayTicks(model.daily).map(({ day, i }) => (
          <text
            key={`day-${day}`}
            x={PAD_LEFT + bandW * i + bandW / 2}
            y={AXIS_Y + 15}
            textAnchor="middle"
            fontSize="8.5"
            fill={INK_4}
          >
            {dayLabel(day)}
          </text>
        ))}
      </svg>

      <div className="cjt-conv-legend">
        <LegendLine glyph={LINE_STYLE.price} label="price" extra={model.price ? undefined : "not drawn"} />
        <LegendLine
          glyph={LINE_STYLE.engagement}
          label={model.engagement ? engagementLabel(model) : "engagement"}
          extra={model.engagement ? undefined : "not drawn"}
        />
        {ENGAGEMENT_KINDS.map((kind) => (
          <span key={kind} className="cjt-conv-key">
            <svg width="10" height="10" aria-hidden="true">
              <rect x="0" y="0" width="10" height="10" fill={BAR_STYLE[kind].colour} />
              {BAR_STYLE[kind].hatch !== "none" ? (
                <rect x="0" y="0" width="10" height="10" fill={`url(#${BAR_STYLE[kind].hatch})`} />
              ) : null}
            </svg>
            {BAR_STYLE[kind].label} <b className="cjt-tnum">{model.counts[kind]}</b>
          </span>
        ))}
      </div>

      <Caption model={model} summary={summary} />
    </section>
  );
}

function Header({ model, hrefFor }: { model?: ConvictionChartModel; hrefFor?: ConvictionHref }) {
  return (
    <div className="cjt-conv-head">
      <div className="cjt-conv-head-l">
        <h2 id="conviction-title" className="cjt-conv-h">
          Engagement against price
        </h2>
        <p className="cjt-conv-lede">
          Did people keep showing up as the market moved? Two series on one indexed axis, with the
          daily event counts beneath. Engagement is a count of what people did, never a score for
          whether they were right.
        </p>
      </div>
      {model ? (
        <div className="cjt-conv-controls">
          <div className="cja-sorts" role="group" aria-label="Window">
            <span className="cja-sorts-label">Window</span>
            {[
              { w: "30", label: "30d" },
              { w: "7", label: "7d" },
              { w: "all", label: "all" },
            ].map((option) => {
              const active =
                (option.w === "all" && model.window.kind === "all") ||
                (option.w !== "all" && model.window.kind === Number(option.w));
              return (
                <a
                  key={option.w}
                  href={chartHref(model, { window: option.w }, hrefFor)}
                  className="cja-sort"
                  aria-current={active ? "page" : undefined}
                >
                  {option.label}
                </a>
              );
            })}
          </div>
          <div className="cja-sorts" role="group" aria-label="Engagement line">
            <span className="cja-sorts-label">Engagement</span>
            <a
              href={chartHref(model, { series: "rolling" }, hrefFor)}
              className="cja-sort"
              aria-current={model.engagement?.mode !== "cumulative" ? "page" : undefined}
            >
              rolling {ENGAGEMENT_ROLLING_DAYS}d
            </a>
            <a
              href={chartHref(model, { series: "cumulative" }, hrefFor)}
              className="cja-sort"
              aria-current={model.engagement?.mode === "cumulative" ? "page" : undefined}
            >
              cumulative
            </a>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function chartHref(
  model: ConvictionChartModel,
  change: { window?: string; series?: string },
  hrefFor?: ConvictionHref,
): string {
  if (hrefFor) return hrefFor(change);
  const params = new URLSearchParams();
  params.set("window", change.window ?? String(model.window.kind));
  params.set("series", change.series ?? model.engagement?.mode ?? "rolling");
  return `?${params.toString()}`;
}

function DirectLabel({
  y,
  anchorY,
  glyph,
  caption,
}: {
  y: number | null;
  anchorY: number | null;
  glyph: { colour: string; dash: string; label: string };
  caption: string;
}) {
  const anchor = anchorY ?? y;
  if (y === null || anchor === null) return null;
  return (
    <g>
      <line
        x1={PAD_LEFT + PLOT_W + 4}
        x2={PAD_LEFT + PLOT_W + 18}
        y1={anchor}
        y2={anchor}
        stroke={glyph.colour}
        strokeWidth="1.6"
        strokeDasharray={glyph.dash || undefined}
      />
      <text x={PAD_LEFT + PLOT_W + 22} y={y + 3} fontSize="9.5" fill={INK_1}>
        {glyph.label}
      </text>
      <text x={PAD_LEFT + PLOT_W + 22} y={y + 14} fontSize="8.5" fill={INK_3}>
        {caption}
      </text>
    </g>
  );
}

function LegendLine({
  glyph,
  label,
  extra,
}: {
  glyph: { colour: string; dash: string; label: string };
  label: string;
  extra?: string;
}) {
  return (
    <span className="cjt-conv-key">
      <svg width="20" height="8" aria-hidden="true">
        <line
          x1="0"
          y1="4"
          x2="20"
          y2="4"
          stroke={glyph.colour}
          strokeWidth="2"
          strokeDasharray={glyph.dash || undefined}
        />
      </svg>
      {label}
      {extra ? (
        <>
          {" "}
          <span className="cjt-conv-key-absent">({extra})</span>
        </>
      ) : null}
    </span>
  );
}

function Caption({ model, summary }: { model: ConvictionChartModel; summary: string }) {
  const seams = model.price?.provenanceBreaks ?? 0;
  const gaps = Math.max(0, (model.price?.breaks ?? 0) - seams);
  return (
    <div className="cjt-conv-foot">
      <p className="cjt-src">
        Window: {model.window.label}, from {model.window.startIso} (UTC), {model.window.days} UTC{" "}
        {model.window.days === 1 ? "day" : "days"}
        {model.empty ? "." : ", log scale where 100 is each series' first observation."}
        {model.window.truncatedToHistory ? " The window is as long as this token's history." : ""}
      </p>
      {model.price && model.price.breaks > 0 ? (
        <p className="cjt-src">
          {gaps > 0
            ? `The price line breaks at ${gaps} gap${gaps === 1 ? "" : "s"} where no snapshot was recorded. A straight segment across a hole would be an invented price. `
            : ""}
          {seams > 0
            ? `It also breaks at ${seams} point${seams === 1 ? "" : "s"} where the stored observations change source, between a demo fixture and a provider read. Joining those would show a move that neither record contains.`
            : ""}
        </p>
      ) : null}
      {model.engagement ? (
        <p className="cjt-src">
          {model.engagement.mode === "rolling"
            ? `Engagement is the number of events in the trailing ${ENGAGEMENT_ROLLING_DAYS} days, so it can fall: a quiet week is visible as a fall.`
            : "Engagement is a running total from the first event, so it can only rise; the rolling seven-day line is the default for that reason."}
          {model.engagement.leadInDays > 0
            ? ` The line starts ${model.engagement.leadInDays} day${
                model.engagement.leadInDays === 1 ? "" : "s"
              } into the window, where a full ${ENGAGEMENT_ROLLING_DAYS}-day history exists.`
            : ""}
        </p>
      ) : null}
      {model.omitted.map((entry) => (
        <p key={entry.series} className="cjt-conv-omitted">
          {entry.series} line not drawn: {entry.reason}.
        </p>
      ))}
      <p className="cjt-src">
        {summary} Engagement is how many people wrote, endorsed, challenged, or forked, a count and not
        a score: popularity is not accuracy.
      </p>
      {model.price ? <DataAttribution source="market" tone="ceramic" /> : null}
    </div>
  );
}

/* --------------------------------------------------------------- helpers */

function logDomainFor(values: number[]): [number, number] {
  const lo = Math.max(1e-6, Math.min(...values, 100));
  const hi = Math.max(...values, 100);
  const padLo = lo / 1.12;
  const padHi = hi * 1.12;
  return [padLo, padHi === padLo ? padLo * 10 : padHi];
}

function dayTicks(daily: DailyBucket[]): { day: string; i: number }[] {
  if (daily.length === 0) return [];
  const target = Math.min(6, daily.length);
  const step = Math.max(1, Math.round((daily.length - 1) / Math.max(1, target - 1)));
  const ticks: { day: string; i: number }[] = [];
  for (let i = 0; i < daily.length; i += step) ticks.push({ day: daily[i].day, i });
  const lastIndex = daily.length - 1;
  if (ticks[ticks.length - 1]?.i !== lastIndex) ticks.push({ day: daily[lastIndex].day, i: lastIndex });
  return ticks;
}

const UTC_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function dayLabel(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  if (!year || !month || !date) return day;
  return `${String(date).padStart(2, "0")} ${UTC_MONTHS[month - 1]}`;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function ratio(index: number): number {
  return index / 100;
}
