import Link from "next/link";
import { currentAccountId } from "@/lib/session";
import {
  listNotificationsFor,
  unreadNotificationCount,
  type NotificationKind,
} from "@/lib/notifications";
import { relativeTime, isoDate } from "@/lib/format";
import { Badge } from "@/components/ui";
import { MarkReadButton } from "@/components/notification-actions";
import { WalletSignIn } from "@/components/wallet-settings";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Notifications — Token Commons",
};

const KIND_LABEL: Record<NotificationKind, string> = {
  challenge: "Challenge",
  fork: "Fork",
};

const KIND_ACTION: Record<NotificationKind, string> = {
  challenge: "challenged your Take",
  fork: "forked your Take",
};

export default async function NotificationsPage() {
  const accountId = await currentAccountId();

  if (!accountId) {
    return (
      <div className="mx-auto max-w-2xl">
        <header className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight text-ink-50">Notifications</h1>
          <p className="mt-1.5 text-[13px] text-ink-400">
            Challenges and forks on your Takes — visible to you only.
          </p>
        </header>
        <section className="rounded-lg border border-ink-700/60 bg-ink-900/40 p-5">
          <h2 className="text-[14px] font-medium text-ink-100">Sign in to see your notifications</h2>
          <p className="mt-1.5 mb-4 max-w-xl text-[12.5px] leading-relaxed text-ink-400">
            A notification belongs to the account that wrote the Take. Signing in with the wallet
            that owns it is the only way to read it — there is no email or push copy.
          </p>
          <WalletSignIn />
        </section>
      </div>
    );
  }

  const [items, unread] = await Promise.all([
    listNotificationsFor(accountId),
    unreadNotificationCount(accountId),
  ]);

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight text-ink-50">Notifications</h1>
        <p className="mt-1.5 text-[13px] text-ink-400">
          New challenges and forks on Takes you wrote. {unread > 0 ? `${unread} unread.` : "Nothing unread."}
        </p>
      </header>

      <section className="rounded-lg border border-ink-700/60 bg-ink-900/40 p-5">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 className="text-[14px] font-medium text-ink-100">Recent</h2>
          <Badge tone={unread > 0 ? "violet" : "default"}>{unread} unread</Badge>
        </div>

        {items.length === 0 ? (
          <p className="text-[12.5px] leading-relaxed text-ink-400">
            No challenge or fork has landed on your Takes yet. When one does, it appears here and
            in the header count — nothing is sent off-platform.
          </p>
        ) : (
          <ul className="divide-y divide-ink-800/80">
            {items.map((n) => (
              <li key={n.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={n.kind === "challenge" ? "amber" : "violet"}>
                      {KIND_LABEL[n.kind]}
                    </Badge>
                    <span className="text-[12.5px] text-ink-300">
                      <span className="font-medium text-ink-100">{n.actor_name ?? "Someone"}</span>{" "}
                      {KIND_ACTION[n.kind]}
                    </span>
                    {n.read_at ? null : <span className="h-1.5 w-1.5 rounded-full bg-violet-400" />}
                  </div>
                  <p className="mt-1 truncate text-[13px] text-ink-50">
                    <Link
                      href={`/take/${n.take_id}`}
                      className="underline decoration-ink-700 underline-offset-2 hover:text-violet-300"
                    >
                      {n.take_title}
                    </Link>
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-500" title={isoDate(n.created_at)}>
                    {n.token_symbol} · {n.token_network} · {relativeTime(n.created_at)}
                    {n.read_at ? " · read" : ""}
                  </p>
                </div>
                {n.read_at ? null : <MarkReadButton notificationId={n.id} />}
              </li>
            ))}
          </ul>
        )}

        <p className="mt-3 text-[11.5px] leading-relaxed text-ink-500">
          A notification records that someone disagreed with your Take or built a competing one. It
          is not a verdict: endorsement and challenge counts never decide an evaluation.
        </p>
      </section>
    </div>
  );
}
