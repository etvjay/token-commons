import { AppShell } from "@/components/ceramic/app-shell";
import { NotificationsPageBody } from "@/components/ceramic/notifications-page-view";
import { currentAccountId } from "@/lib/session";
import { loadNoticePage, type NoticePageView, type SupportAssetView } from "@/lib/notifications-page";
import { readSupportAssetCached, supportMint } from "@/lib/support-chain";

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
 *
 * The support asset's decimals come from a chain read that may fail. A failed read
 * withholds an amount and names the absence; it never rounds an atomic value into
 * something that looks like money.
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
  let supportAsset: SupportAssetView | null = null;
  try {
    const asset = await readSupportAssetCached();
    supportAsset = { mint: asset.mint, symbol: asset.symbol, decimals: asset.decimals };
  } catch {
    // The mint is configured but its decimals could not be read: the amount is
    // withheld and the sentence says which of the two happened.
    supportAsset = { mint: supportMint(), symbol: process.env.SUPPORT_TOKEN_SYMBOL ?? "USDC", decimals: null };
  }

  const view: NoticePageView = await loadNoticePage({ accountId, supportAsset });
  return <NotificationsPageBody view={view} />;
}
