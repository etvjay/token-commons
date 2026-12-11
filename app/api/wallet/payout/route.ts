import { NextRequest, NextResponse } from "next/server";
import { currentAccountId } from "@/lib/session";
import { listWalletIdentities, setPayoutWallet } from "@/lib/repo";
import { selectPayoutWallet } from "@/lib/wallet";

export const dynamic = "force-dynamic";

/**
 * Mark one of the signed-in account's own verified wallets as its payout wallet.
 *
 * The identity list is read server-side for the session account, so a wallet id
 * belonging to another account resolves to nothing. A request can name a wallet
 * id and the network/address it expects; a mismatch is refused rather than
 * corrected, so a stale tab cannot silently change where money is paid.
 */
export async function POST(req: NextRequest) {
  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const request = (body ?? {}) as Record<string, unknown>;

  const identities = await listWalletIdentities(accountId);
  const selection = selectPayoutWallet(accountId, identities, request);
  if (!selection.ok) {
    const status = selection.reason === "not_your_wallet" ? 404 : 400;
    const error =
      selection.reason === "not_your_wallet"
        ? "that wallet is not one of your verified wallets"
        : selection.reason === "not_verified"
          ? "that wallet has not been verified"
          : "walletId is required and must match a wallet you verified";
    return NextResponse.json({ error, reason: selection.reason }, { status });
  }

  const updated = await setPayoutWallet(accountId, selection.walletId, selection.network);
  if (!updated) {
    return NextResponse.json({ error: "could not update the payout wallet" }, { status: 409 });
  }

  return NextResponse.json({
    ok: true,
    payoutWallet: {
      walletId: selection.walletId,
      network: selection.network,
      address: selection.address,
    },
  });
}
