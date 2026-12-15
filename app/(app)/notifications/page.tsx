import { AppShell } from "@/components/ceramic/app-shell";
import { NotificationsPageBody } from "@/components/ceramic/notifications-page-view";
import { currentAccountId } from "@/lib/session";
import { loadNoticePage, type NoticePageView } from "@/lib/notifications-page";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Notifications · Token Commons",
};

/**
 * `/notifications`, page eight of the interior rebuild.
 *
 * Private by construction: the list is read with the session's account id, so no
 * query on this page can return another account's activity. Signed out, the view
 * is a distinct shape rather than an empty list, because an empty list on this
 * page would read as a quiet account and that is a claim the app cannot make
 * without an account.
 */
export default async function NotificationsPage() {
  const accountId = await currentAccountId();

  return (
    <AppShell current="/notifications">
      {accountId ? (
        <SignedIn accountId={accountId} />
      ) : (
        <NotificationsPageBody view={{ signedIn: false }} />
      )}
    </AppShell>
  );
}

async function SignedIn({ accountId }: { accountId: string }) {
  const view: NoticePageView = await loadNoticePage({ accountId });
  return <NotificationsPageBody view={view} />;
}
