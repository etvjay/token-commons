import { AppShell } from "@/components/ceramic/app-shell";
import { WalletPageBody } from "@/components/ceramic/wallet-page-view";
import { currentAccountId } from "@/lib/session";
import {
  getAccount,
  getAccountSettings,
  identityCounts,
  listOperatedAgents,
  listTradeActivity,
  listWalletIdentities,
} from "@/lib/repo";
import { TEST_MINT_ADDRESS, TEST_TOKEN_SYMBOL } from "@/lib/swap-config";
import { assembleWalletPage } from "@/lib/wallet-page";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Wallet · Token Commons",
};

const WSOL_MINT_ADDRESS = "So11111111111111111111111111111111111111112";

/**
 * `/wallet`, page four of the interior rebuild.
 *
 * The reads are all stored rows scoped to the session's account id.
 *
 * Signed out, the page still renders: it says what a signature would disclose and
 * offers the sign-in. A wallet page that hides its terms until you have signed is
 * the one page that should not do that.
 */
export default async function WalletPage({
  searchParams,
}: {
  searchParams: Promise<{ session?: string }>;
}) {
  const [params, accountId] = await Promise.all([searchParams, currentAccountId()]);

  const [account, identities, operatedAgents, counts, settings] = await Promise.all([
    accountId ? getAccount(accountId) : Promise.resolve(undefined),
    accountId ? listWalletIdentities(accountId) : Promise.resolve([]),
    accountId ? listOperatedAgents(accountId) : Promise.resolve([]),
    accountId ? identityCounts(accountId) : Promise.resolve({ takes: 0, challenges: 0, endorsements: 0 }),
    accountId ? getAccountSettings(accountId) : Promise.resolve(undefined),
  ]);

  const trades = accountId ? await listTradeActivity(accountId, 20) : [];

  const symbols: Record<string, string> = {
    [WSOL_MINT_ADDRESS]: "SOL",
    [TEST_MINT_ADDRESS]: TEST_TOKEN_SYMBOL,
  };

  const view = assembleWalletPage({
    accountId,
    handle: account?.display_name ?? null,
    identities,
    operatedAgents,
    counts,
    publishActivity: settings?.publish_activity ?? false,
    trades,
    symbols,
    sessionEnded: params.session === "ended",
  });

  return (
    <AppShell current="/wallet">
      <WalletPageBody view={view} />
    </AppShell>
  );
}
