import { AppShell } from "@/components/ceramic/app-shell";
import { WalletPageBody } from "@/components/ceramic/wallet-page-view";
import { currentAccountId } from "@/lib/session";
import {
  getAccount,
  getAccountSettings,
  identityCounts,
  listOperatedAgents,
  listSupportPaymentsMade,
  listTradeActivity,
  listWalletIdentities,
} from "@/lib/repo";
import { readSupportAssetCached } from "@/lib/support-chain";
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
 * The reads are all stored rows scoped to the session's account id. The one that
 * is allowed to fail without taking the page down is the support asset: its
 * decimals come from a chain read, and a chain read that fails means amounts are
 * withheld rather than guessed, so it is passed through as null.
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

  const [account, identities, operatedAgents, counts, settings, asset] = await Promise.all([
    accountId ? getAccount(accountId) : Promise.resolve(undefined),
    accountId ? listWalletIdentities(accountId) : Promise.resolve([]),
    accountId ? listOperatedAgents(accountId) : Promise.resolve([]),
    accountId ? identityCounts(accountId) : Promise.resolve({ takes: 0, challenges: 0, endorsements: 0 }),
    accountId ? getAccountSettings(accountId) : Promise.resolve(undefined),
    readSupportAssetCached().catch(() => null),
  ]);

  const [trades, payments] = accountId
    ? await Promise.all([listTradeActivity(accountId, 20), listSupportPaymentsMade(accountId, 20)])
    : [[], []];

  const symbols: Record<string, string> = {
    [WSOL_MINT_ADDRESS]: "SOL",
    [TEST_MINT_ADDRESS]: TEST_TOKEN_SYMBOL,
    ...(asset ? { [asset.mint]: asset.symbol } : {}),
  };

  const view = assembleWalletPage({
    accountId,
    handle: account?.display_name ?? null,
    identities,
    operatedAgents,
    counts,
    publishActivity: settings?.publish_activity ?? false,
    trades,
    payments,
    symbols,
    supportAsset: asset ? { mint: asset.mint, decimals: asset.decimals } : null,
    sessionEnded: params.session === "ended",
  });

  return (
    <AppShell current="/wallet">
      <WalletPageBody view={view} />
    </AppShell>
  );
}
