import { Badge } from "./ui";
import { relativeTime, isoDate } from "@/lib/format";
import type { TokenEvent } from "@/lib/types";

/**
 * Sourced token events.
 *
 * Every row states who reported it, when they reported it, and when we read it.
 * Nothing here is a summary someone wrote for us: the title and body are the
 * source's or a verified on-chain fact. A demo fixture is labelled as such.
 */

const EVENT_LABEL: Record<string, string> = {
  market_observation: "On-chain observation",
  protocol_update: "Protocol update",
  governance: "Governance",
  security: "Security",
  listing: "Listing",
  other: "Record",
};

function EventRow({ event }: { event: TokenEvent }) {
  const occurred = event.occurred_at ?? event.published_at ?? event.retrieved_at;
  return (
    <article className="flex flex-col gap-1.5 px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={event.is_demo ? "amber" : "default"}>
          {EVENT_LABEL[event.event_type] ?? event.event_type}
        </Badge>
        {event.is_demo ? <Badge tone="amber">demo</Badge> : null}
        <span className="text-[11px] text-ink-500">{relativeTime(occurred)}</span>
      </div>
      <h3 className="text-[13px] font-medium leading-snug text-ink-100">{event.title}</h3>
      {event.summary ? (
        <p className="text-[12px] leading-relaxed text-ink-400">{event.summary}</p>
      ) : null}
      <div className="tnum flex flex-wrap items-center gap-x-2 gap-y-1 text-[10.5px] text-ink-500">
        <span className="text-ink-400">{event.source_provider}</span>
        <span>·</span>
        <span>retrieved {isoDate(event.retrieved_at)}</span>
        {event.occurred_at ? (
          <>
            <span>·</span>
            <span>occurred {isoDate(event.occurred_at)}</span>
          </>
        ) : null}
        {event.source_url ? (
          <>
            <span>·</span>
            <a
              href={event.source_url}
              target="_blank"
              rel="noreferrer noopener"
              className="text-violet-400 underline decoration-violet-500/40 underline-offset-2 hover:text-violet-300"
            >
              source
            </a>
          </>
        ) : null}
      </div>
    </article>
  );
}

export function EventFeed({
  events,
  symbol,
}: {
  events: TokenEvent[];
  symbol: string;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-[15px] font-semibold text-ink-100">
          Sourced events <span className="text-ink-500">({events.length})</span>
        </h2>
        <span className="text-[11px] text-ink-500">
          Verified on-chain records and provider-published updates — not commentary
        </span>
      </div>

      {events.length === 0 ? (
        <div className="card px-6 py-10 text-center">
          <p className="text-[13px] font-medium text-ink-300">No sourced events for {symbol}</p>
          <p className="mx-auto mt-1 max-w-md text-[12px] leading-relaxed text-ink-500">
            Events appear only for sources that are actually integrated. Nothing is generated to
            fill this space.
          </p>
        </div>
      ) : (
        <div className="flex flex-col divide-y divide-ink-800/70 overflow-hidden rounded-xl border border-ink-700/80 bg-ink-900">
          {events.map((e) => (
            <EventRow key={e.id} event={e} />
          ))}
        </div>
      )}
    </section>
  );
}
