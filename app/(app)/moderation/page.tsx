import { notFound } from "next/navigation";
import { AppShell } from "@/components/ceramic/app-shell";
import { ModerationBody, ModerationSignedOut } from "@/components/ceramic/moderation-view";
import { isModerator, loadModerationQueue } from "@/lib/moderation";
import { currentAccountId } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * `/moderation`, the moderator queue.
 *
 * A signed-in account without the role gets the app's ordinary not-found page: the
 * queue is not a place to browse, and a page that says "you are not allowed" would
 * still tell every signed-in account that a moderation surface exists and what it
 * holds.
 *
 * A reader with no session gets a signed-out screen instead. The not-found page
 * used to answer them too, and it explains the two ways an address is wrong here
 * (a token's network and mint, a Take's id), so a signed-out moderator was told
 * their URL was malformed when they were simply signed out.
 *
 * The role is read from the account row on every render. There is no way to
 * grant it here (see `scripts/grant-moderator.ts`), which is the point: a
 * moderation power that the interface can hand out is a moderation power an
 * attacker can ask for.
 */
export default async function ModerationPage({
  searchParams,
}: {
  searchParams: Promise<{ notice?: string; error?: string }>;
}) {
  const accountId = await currentAccountId();
  if (!accountId) {
    return (
      <AppShell current="/moderation">
        <ModerationSignedOut />
      </AppShell>
    );
  }
  if (!(await isModerator(accountId))) notFound();

  const { notice, error } = await searchParams;
  const items = await loadModerationQueue();

  return (
    <AppShell current="/moderation">
      <ModerationBody
        items={items}
        nowMs={Date.now()}
        notice={typeof notice === "string" ? notice : null}
        error={typeof error === "string" ? error : null}
      />
    </AppShell>
  );
}
