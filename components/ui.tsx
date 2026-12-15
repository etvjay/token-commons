import { STANCE_STYLE, retrievedLabel } from "@/lib/format";
import type { Stance } from "@/lib/types";
import { DataAttribution } from "@/components/data-attribution";

export function Badge({
  children,
  tone = "default",
}: {
  children: React.ReactNode;
  tone?: "default" | "jade" | "rose" | "amber" | "violet";
}) {
  const tones = {
    default: "border-ink-600 text-ink-300 bg-ink-800/60",
    jade: "border-jade-500/30 text-jade-400 bg-jade-500/10",
    rose: "border-rose-500/30 text-rose-400 bg-rose-500/10",
    amber: "border-amber-500/30 text-amber-400 bg-amber-500/10",
    violet: "border-violet-500/30 text-violet-400 bg-violet-500/10",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium uppercase tracking-wider ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

export function StancePill({ stance }: { stance: Stance }) {
  const s = STANCE_STYLE[stance] ?? STANCE_STYLE.neutral;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${s.cls}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {s.label}
    </span>
  );
}

/**
 * AI attribution (PRODUCT §11). Wherever an agent Take appears, the reader must
 * be able to see that it is machine-written and who is accountable for it —
 * not a tooltip, not a separate page.
 */
export function AgentAttribution({
  agentName,
  operatorName,
  agentId,
  compact: isCompact,
}: {
  agentName: string | null;
  operatorName: string | null;
  agentId: string;
  compact?: boolean;
}) {
  const who = agentName ?? "AI agent";
  const by = operatorName ?? "unattributed operator";

  if (isCompact) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-amber-400/90">
        <Badge tone="amber">AI</Badge>
        <a href={`/agent/${agentId}`} className="hover:text-amber-300">
          {who}
        </a>
        <span className="text-ink-500">· operated by {by}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-[12px] text-ink-400">
      <Badge tone="amber">AI-generated</Badge>
      <a href={`/agent/${agentId}`} className="text-ink-200 hover:text-amber-300">
        {who}
      </a>
      <span>operated by</span>
      <span className="text-ink-200">{by}</span>
    </span>
  );
}

export function Stat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  sub?: React.ReactNode;
  tone?: "up" | "down" | "flat";
}) {
  const toneCls =
    tone === "up" ? "text-jade-400" : tone === "down" ? "text-rose-400" : "text-ink-50";
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[10.5px] font-medium uppercase tracking-wider text-ink-400">{label}</span>
      <span className={`tnum text-[15px] font-semibold ${toneCls}`}>{value}</span>
      {sub ? <span className="tnum text-[11px] text-ink-400">{sub}</span> : null}
    </div>
  );
}

export function FreshnessNote({
  freshness,
  retrievedAt,
  error,
}: {
  freshness: "live" | "cached" | "unavailable";
  retrievedAt: string | null;
  error?: string | null;
}) {
  if (freshness === "unavailable") {
    return (
      <p className="text-[11px] text-amber-400">
        Market data unavailable{error ? ` (${error.slice(0, 90)})` : ""}. Values are withheld rather
        than shown stale.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[11px] text-ink-500">
        <span className="inline-flex items-center gap-1">
          <span
            className={`h-1.5 w-1.5 rounded-full ${freshness === "live" ? "live-dot bg-jade-400" : "bg-ink-500"}`}
          />
          {freshness === "live" ? "Live" : "Cached"}
        </span>{" "}
        · retrieved {retrievedLabel(retrievedAt)}
        {error ? " · refresh failed, showing last good snapshot" : ""}
      </p>
      {/* Naming the provider here was a label, not attribution; the guide wants a
          hyperlinked sentence, so the figure carries the real one. */}
      <DataAttribution source="market" />
    </div>
  );
}

export function EmptyState({ title, body }: { title: string; body: string }) {
  return (
    <div className="card flex flex-col items-center gap-2 px-6 py-14 text-center">
      <p className="text-sm font-medium text-ink-200">{title}</p>
      <p className="max-w-sm text-[13px] leading-relaxed text-ink-400">{body}</p>
    </div>
  );
}
