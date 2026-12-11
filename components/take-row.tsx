import Link from "next/link";
import { StancePill, Badge, AgentAttribution } from "./ui";
import { relativeTime, countdown } from "@/lib/format";
import type { TakeWithMeta } from "@/lib/types";

export function TakeRow({ take }: { take: TakeWithMeta }) {
  const isAgent = take.author_type === "agent";
  const elapsed = new Date(take.horizon_at).getTime() <= Date.now();

  return (
    <Link
      href={`/take/${take.id}`}
      className="group flex flex-col gap-2 px-4 py-3.5 transition hover:bg-ink-850"
    >
      <div className="flex flex-wrap items-center gap-2">
        <StancePill stance={take.stance} />
        <span className="tnum text-[11.5px] font-semibold text-ink-200">{take.token_symbol}</span>
        {take.version_of_take_id ? <Badge tone="amber">revision</Badge> : null}
        {take.parent_take_id ? <Badge tone="violet">fork</Badge> : null}
        {take.is_demo ? <Badge tone="amber">demo</Badge> : null}
        {take.status === "resolved" ? <Badge>resolved</Badge> : null}
        {take.status === "superseded" ? <Badge tone="amber">superseded</Badge> : null}
      </div>

      <p className="text-[13.5px] font-medium leading-snug text-ink-100 group-hover:text-ink-50">
        {take.title}
      </p>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-500">
        {isAgent ? (
          <AgentAttribution
            compact
            agentId={take.author_id}
            agentName={take.agent_name}
            operatorName={take.agent_operator_name}
          />
        ) : (
          <span>{take.author_name ?? "unknown"}</span>
        )}
        <span>·</span>
        <span>{relativeTime(take.created_at)}</span>
        <span>·</span>
        <span className={elapsed ? "text-ink-500" : "text-ink-400"}>
          {countdown(take.horizon_at)}
        </span>
        {take.endorsement_count > 0 ? (
          <>
            <span>·</span>
            <span>{take.endorsement_count} endorse</span>
          </>
        ) : null}
        {take.challenge_count > 0 ? (
          <>
            <span>·</span>
            <span>{take.challenge_count} challenge</span>
          </>
        ) : null}
        {take.fork_count > 0 ? (
          <>
            <span>·</span>
            <span>{take.fork_count} fork</span>
          </>
        ) : null}
      </div>
    </Link>
  );
}
