import type { ConvictionChartModel, DailyBucket, EngagementKind } from "@/lib/conviction";
import { ENGAGEMENT_KINDS, ENGAGEMENT_ROLLING_DAYS } from "@/lib/conviction";
import { DataAttribution } from "@/components/data-attribution";

/**
 * The conviction chart (issue #37): two indexed lines above, daily event bars
 * below, both on one UTC time axis.
 *
 * The labels carry the honesty: the engagement axis is a count of endorsements
 * and the like, never a "conviction score", because a per-account headcount does
 * not measure how good an argument is. The default engagement line is a rolling
 * week (#39), because a running total can only rise and would always read as
 * "engagement winning"; the cumulative total is one click away and labelled as
 * such. A price hole is drawn as a hole. A series the data cannot support is
 * left out and the caption says which and why. All of that is decided in
 * `lib/conviction.ts`; this file only draws what it is given.
 *
 * Colour is never the only cue: the two lines differ by dash pattern and both
 * carry a direct text label, and the four bar series differ by hatch as well as
 * hue and are named in the legend.
 */

const WIDTH = 720;
const PAD_LEFT = 42;
const PAD_RIGHT = 150;
const PANEL_A = { top: 14, height: 168 };
const PANEL_B = { top: 226, height: 96 };
const AXIS_Y = PANEL_B.top + PANEL_B.height;
const PLOT_W = WIDTH - PAD_LEFT - PAD_RIGHT;

const LINE_STYLE: Record<"price" | "engagement", { colour: string; dash: string; label: string }> = {
  price: { colour: "var(--color-ink-50)", dash: "", label: "price" },
  engagement: { colour: "var(--color-violet-400)", dash: "6 4", label: "engagement" },
};

function engagementLabel(model: ConvictionChartModel): string {
  return model.engagement?.mode === "cumulative"
    ? "cumulative engagement"
    : `${ENGAGEMENT_ROLLING_DAYS}-day engagement`;
}

const BAR_STYLE: Record<EngagementKind, { colour: string; hatch: string; label: string }> = {
  takes: { colour: "var(--color-jade-400)", hatch: "none", label: "takes" },
  endorsements: { colour: "var(--color-violet-400)", hatch: "conv-hatch-endorsements", label: "endorsements" },
  challenges: { colour: "var(--color-amber-400)", hatch: "conv-hatch-challenges", label: "challenges" },
  forks: { colour: "var(--color-rose-400)", hatch: "conv-hatch-forks", label: "forks" },
};

export function ConvictionChart({ model }: { model: ConvictionChartModel }) {
  const summary = `${plural(model.counts.takes, "take")}, ${plural(model.counts.endorsements, "endorsement")}, ${plural(model.counts.challenges, "challenge")}, ${plural(model.counts.forks, "fork")} in this window.`;

  if (model.empty) {
    return (
      <section className="card flex flex-col gap-2 p-5" aria-labelledby="conviction-title">
        <Header />
        <div
          className="flex items-center justify-center rounded-lg border border-dashed border-ink-700 px-4 py-6 text-center text-[11.5px] text-ink-400"
          role="status"
        >
          <p>Not enough history to draw this yet — {model.emptyReason ?? "no usable series"}.</p>
        </div>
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
  const indices = [...pricePoints, ...engagementPoints].map((p) => p.index).filter((v) => Number.isFinite(v) && v > 0);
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

  const pricePaths = (model.price?.segments ?? []).map((segment) =>
    segment.map((p, i) => `${i === 0 ? "M" : "L"}${x(p.t).toFixed(2)},${yIndex(p.index).toFixed(2)}`).join(" "),
  );
  const engagementPath = engagementPoints
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(p.t).toFixed(2)},${yIndex(p.index).toFixed(2)}`)
    .join(" ");

  const latest = (points: { index: number }[]) => points[points.length - 1]?.index ?? null;
  // Direct labels carry the series name; nudge one when the two ends coincide so
  // neither label is ever hidden behind the other.
  const rawPriceEnd = pricePoints.length > 0 ? yIndex(latest(pricePoints)!) : null;
  const rawEngagementEnd = engagementPoints.length > 0 ? yIndex(latest(engagementPoints)!) : null;
  const collide =
    rawPriceEnd !== null && rawEngagementEnd !== null && Math.abs(rawPriceEnd - rawEngagementEnd) < 24;
  const priceEnd = rawPriceEnd !== null && collide ? rawPriceEnd + 9 : rawPriceEnd;
  const engagementEnd = rawEngagementEnd !== null && collide ? rawEngagementEnd - 9 : rawEngagementEnd;

  return (
    <section className="card flex flex-col gap-3 p-5" aria-labelledby="conviction-title">
      <Header model={model} />

      <div className="flex flex-col gap-0">
        <svg
          viewBox={`0 0 ${WIDTH} ${PANEL_B.top + PANEL_B.height + 26}`}
          className="w-full"
          role="img"
          aria-label={`${engagementLabel(model)} against price over ${model.window.label}. ${summary} Both lines are indexed to 100 at their first observation and plotted on a logarithmic scale; the price line is ${model.price ? "drawn" : "withheld"}.`}
        >
          <defs>
            <pattern id="conv-hatch-endorsements" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="6" stroke="var(--color-ink-950)" strokeWidth="2.2" strokeOpacity="0.55" />
            </pattern>
            <pattern id="conv-hatch-challenges" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
              <line x1="0" y1="0" x2="0" y2="4" stroke="var(--color-ink-950)" strokeWidth="1.4" strokeOpacity="0.6" />
            </pattern>
            <pattern id="conv-hatch-forks" width="8" height="8" patternUnits="userSpaceOnUse">
              <circle cx="2" cy="2" r="1.1" fill="var(--color-ink-950)" fillOpacity="0.55" />
            </pattern>
          </defs>

          {/* Panel A: indexed lines, log scale */}
          <text x={PAD_LEFT} y={PANEL_A.top - 3} className="fill-ink-400" fontSize="9.5" letterSpacing="0.06em">
            INDEXED · 100 AT FIRST OBSERVATION · LOG
          </text>

          {logTicks(logDomain).map((tick) => (
            <g key={`tick-${tick}`}>
              <line
                x1={PAD_LEFT}
                x2={PAD_LEFT + PLOT_W}
                y1={yIndex(tick)}
                y2={yIndex(tick)}
                stroke={tick === 100 ? "var(--color-ink-500)" : "var(--color-ink-700)"}
                strokeWidth={tick === 100 ? 1 : 0.6}
                strokeDasharray={tick === 100 ? "3 3" : undefined}
              />
              <text
                x={PAD_LEFT - 6}
                y={yIndex(tick) + 3}
                textAnchor="end"
                fontSize="9"
                className={tick === 100 ? "fill-ink-200" : "fill-ink-500"}
              >
                {formatIndex(tick)}
              </text>
            </g>
          ))}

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
                vectorEffect="non-scaling-stroke"
              />
            ),
          )}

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
              strokeWidth="1.8"
              strokeDasharray={LINE_STYLE.engagement.dash}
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

          {/* Panel B: daily stacked bars */}
          <text x={PAD_LEFT} y={PANEL_B.top - 8} className="fill-ink-400" fontSize="9.5" letterSpacing="0.06em">
            NEW EVENTS PER UTC DAY
          </text>
          <line
            x1={PAD_LEFT}
            x2={PAD_LEFT + PLOT_W}
            y1={AXIS_Y}
            y2={AXIS_Y}
            stroke="var(--color-ink-600)"
            strokeWidth="0.8"
          />
          <text x={PAD_LEFT - 6} y={AXIS_Y + 3} textAnchor="end" fontSize="9" className="fill-ink-500">
            0
          </text>
          <text
            x={PAD_LEFT - 6}
            y={yBar(maxBarTotal) + 3}
            textAnchor="end"
            fontSize="9"
            className="fill-ink-500"
          >
            {maxBarTotal}
          </text>
          <line
            x1={PAD_LEFT}
            x2={PAD_LEFT + PLOT_W}
            y1={yBar(maxBarTotal)}
            y2={yBar(maxBarTotal)}
            stroke="var(--color-ink-700)"
            strokeWidth="0.6"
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
                        <rect x={cx - barW / 2} y={yTop} width={barW} height={h} fill={`url(#${style.hatch})`} />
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
              y={AXIS_Y + 13}
              textAnchor="middle"
              fontSize="9"
              className="fill-ink-500"
            >
              {dayLabel(day)}
            </text>
          ))}
        </svg>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 pt-1">
          <LegendLine glyph={LINE_STYLE.price} label="price" extra={model.price ? undefined : "not drawn"} />
          <LegendLine
            glyph={LINE_STYLE.engagement}
            label={model.engagement ? engagementLabel(model) : "engagement"}
            extra={model.engagement ? undefined : "not drawn"}
          />
          <span className="text-[10px] text-ink-500">·</span>
          {ENGAGEMENT_KINDS.map((kind) => (
            <span key={kind} className="inline-flex items-center gap-1.5 text-[10.5px] text-ink-300">
              <svg width="10" height="10" aria-hidden="true">
                <rect x="0" y="0" width="10" height="10" fill={BAR_STYLE[kind].colour} />
                {BAR_STYLE[kind].hatch !== "none" ? (
                  <rect x="0" y="0" width="10" height="10" fill={`url(#${BAR_STYLE[kind].hatch})`} />
                ) : null}
              </svg>
              {BAR_STYLE[kind].label} <span className="tnum text-ink-500">{model.counts[kind]}</span>
            </span>
          ))}
        </div>
      </div>

      <Caption model={model} summary={summary} />
    </section>
  );
}

function Header({ model }: { model?: ConvictionChartModel }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <div className="flex flex-col gap-0.5">
        <h2 id="conviction-title" className="text-[13px] font-semibold tracking-tight text-ink-100">
          Engagement against price
        </h2>
        <p className="text-[11px] text-ink-400">
          Did people keep showing up as the market moved? Two series, one indexed axis; daily
          counts below.
        </p>
      </div>
      {model ? (
        <div className="flex flex-wrap items-center gap-3 text-[10.5px]">
          <div className="flex items-center gap-1.5">
            <span className="text-ink-500">window</span>
            {[
              { w: "30", label: "30d" },
              { w: "7", label: "7d" },
              { w: "all", label: "all" },
            ].map((option) => {
              const active =
                (option.w === "all" && model.window.kind === "all") ||
                (option.w !== "all" && model.window.kind === Number(option.w));
              return (
                <Pill
                  key={option.w}
                  href={queryHref(model, { window: option.w })}
                  active={active}
                  label={option.label}
                />
              );
            })}
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-ink-500">engagement</span>
            <Pill
              href={queryHref(model, { series: "rolling" })}
              active={model.engagement?.mode !== "cumulative"}
              label={`rolling ${ENGAGEMENT_ROLLING_DAYS}d`}
            />
            <Pill
              href={queryHref(model, { series: "cumulative" })}
              active={model.engagement?.mode === "cumulative"}
              label="cumulative"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function queryHref(
  model: ConvictionChartModel,
  change: { window?: string; series?: string },
): string {
  const params = new URLSearchParams();
  const windowValue = change.window ?? String(model.window.kind);
  const seriesValue = change.series ?? model.engagement?.mode ?? "rolling";
  params.set("window", windowValue);
  params.set("series", seriesValue);
  return `?${params.toString()}`;
}

function Pill({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <a
      href={href}
      className={`rounded border px-1.5 py-0.5 ${
        active
          ? "border-ink-500 bg-ink-800 text-ink-100"
          : "border-ink-700 text-ink-400 hover:border-ink-500 hover:text-ink-200"
      }`}
      aria-current={active ? "true" : undefined}
    >
      {label}
    </a>
  );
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
        strokeWidth="1.8"
        strokeDasharray={glyph.dash || undefined}
      />
      <text x={PAD_LEFT + PLOT_W + 22} y={y + 3} fontSize="9.5" className="fill-ink-200">
        {glyph.label}
      </text>
      <text x={PAD_LEFT + PLOT_W + 22} y={y + 13} fontSize="8.5" className="fill-ink-500">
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
    <span className="inline-flex items-center gap-1.5 text-[10.5px] text-ink-300">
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
      {extra ? <span className="text-ink-500">({extra})</span> : null}
    </span>
  );
}

function Caption({ model, summary }: { model: ConvictionChartModel; summary: string }) {
  return (
    <div className="flex flex-col gap-1 border-t border-ink-700/60 pt-2">
      <p className="text-[10.5px] text-ink-400">
        Window: {model.window.label} · from {model.window.startIso} (UTC) · {model.window.days}{" "}
        UTC {model.window.days === 1 ? "day" : "days"}
        {model.empty ? "." : " · log scale, 100 = each series' first observation here."}
      </p>
      {model.price && model.price.breaks > 0 ? (
        <p className="text-[10.5px] text-ink-400">
          The price line breaks at {model.price.breaks} gap{model.price.breaks === 1 ? "" : "s"} where
          no snapshot was recorded. A straight segment across a hole would be an invented price.
        </p>
      ) : null}
      {model.engagement ? (
        <p className="text-[10.5px] text-ink-400">
          {model.engagement.mode === "rolling"
            ? `Engagement is the number of events in the trailing ${ENGAGEMENT_ROLLING_DAYS} days, so it can fall — a quiet week is visible as a fall.`
            : "Engagement is a running total from the first event, so it can only rise; the rolling seven-day line is the default for that reason."}
          {model.engagement.leadInDays > 0
            ? ` The line starts ${model.engagement.leadInDays} day${
                model.engagement.leadInDays === 1 ? "" : "s"
              } into the window, where a full ${ENGAGEMENT_ROLLING_DAYS}-day history exists.`
            : ""}
        </p>
      ) : null}
      {model.omitted.map((entry) => (
        <p key={entry.series} className="text-[10.5px] text-amber-400">
          {entry.series} line not drawn — {entry.reason}.
        </p>
      ))}
      <p className="text-[10.5px] text-ink-500">
        {summary} Engagement is how many people wrote, endorsed, challenged, or forked — a count, not
        a score: popularity is not accuracy.
      </p>
      {model.price ? <DataAttribution source="market" /> : null}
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

function logTicks([lo, hi]: [number, number]): number[] {
  const ticks: number[] = [];
  const minExp = Math.floor(Math.log10(lo));
  const maxExp = Math.ceil(Math.log10(hi));
  for (let exp = minExp; exp <= maxExp; exp += 1) {
    for (const mult of [1, 2, 5]) {
      const value = mult * 10 ** exp;
      if (value >= lo && value <= hi) ticks.push(value);
    }
  }
  return ticks.slice(0, 7);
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

function formatIndex(value: number): string {
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return `${Math.round(value)}`;
}

function ratio(index: number): number {
  return index / 100;
}
