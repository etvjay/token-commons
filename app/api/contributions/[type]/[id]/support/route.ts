import { NextRequest, NextResponse } from "next/server";
import { currentAccountId } from "@/lib/session";
import {
  createSupportIntent,
  getPayerWallet,
  getPayoutWallet,
  getSupportTarget,
} from "@/lib/repo";
import {
  checkNotSelfSupport,
  parseSupportAmount,
  resolveRecipientAccountId,
  type SupportTargetType,
} from "@/lib/support";
import {
  SupportConfigError,
  buildSupportTransfer,
  readSupportAsset,
  supportConnection,
  supportRpcUrl,
} from "@/lib/support-chain";

export const dynamic = "force-dynamic";

const TARGET_TYPES: SupportTargetType[] = ["take", "challenge"];

/**
 * Create an `awaiting_signature` support intent and return the exact transfer
 * the payer will be asked to sign.
 *
 * The recipient is resolved here from the contribution's author (or, for an
 * agent, its disclosed operator) and their verified payout wallet. The request
 * can name an amount and a mint, and nothing else: a client-supplied recipient
 * is neither read nor trusted (ARCHITECTURE §3, §4).
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ type: string; id: string }> },
) {
  const { type, id } = await ctx.params;

  if (!TARGET_TYPES.includes(type as SupportTargetType)) {
    return NextResponse.json({ error: "a support target is a take or a challenge" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const input = (body ?? {}) as { amount?: unknown; amountAtomic?: unknown; mint?: unknown };

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const target = await getSupportTarget(type as SupportTargetType, id);
  if (!target) {
    return NextResponse.json({ error: `unknown ${type}` }, { status: 404 });
  }

  const recipient = resolveRecipientAccountId(target);
  if (!recipient.ok) {
    return NextResponse.json(
      { error: "this contribution's agent has no disclosed operator account to pay" },
      { status: 409 },
    );
  }

  const self = checkNotSelfSupport(accountId, recipient.accountId);
  if (!self.ok) {
    return NextResponse.json(
      { error: "you cannot support your own contribution" },
      { status: 409 },
    );
  }

  let asset;
  try {
    asset = await readSupportAsset(supportConnection());
  } catch (err) {
    const message = err instanceof Error ? err.message : "support asset is not configured";
    return NextResponse.json({ error: message }, { status: 503 });
  }

  // Only the configured support asset is payable. A mint in the request is
  // accepted for clarity, but it must be that asset rather than an arbitrary one.
  if (typeof input.mint === "string" && input.mint !== asset.mint) {
    return NextResponse.json(
      { error: `support is paid in ${asset.symbol} only; ${input.mint} is not the supported mint` },
      { status: 400 },
    );
  }

  const amount = parseSupportAmount({
    amount: input.amount,
    amountAtomic: input.amountAtomic,
    decimals: asset.decimals,
  });
  if (!amount.ok) {
    return NextResponse.json({ error: amount.reason }, { status: 400 });
  }

  const payerWallet = await getPayerWallet(accountId, asset.network);
  if (!payerWallet) {
    return NextResponse.json(
      { error: "this account has no verified wallet; sign in with a Solana wallet first" },
      { status: 403 },
    );
  }

  const payoutWallet = await getPayoutWallet(recipient.accountId, asset.network);
  if (!payoutWallet) {
    return NextResponse.json(
      {
        error: recipient.viaOperator
          ? "the operator of this agent has no verified payout wallet, so there is no address to pay"
          : "this author has no verified payout wallet, so there is no address to pay",
      },
      { status: 409 },
    );
  }

  try {
    const transfer = await buildSupportTransfer({
      conn: supportConnection(),
      payerWalletAddress: payerWallet.wallet_address,
      recipientWalletAddress: payoutWallet.wallet_address,
      mint: asset.mint,
      decimals: asset.decimals,
      amountAtomic: amount.atomic,
    });

    const intent = await createSupportIntent({
      payerAccountId: accountId,
      payerWalletAddress: payerWallet.wallet_address,
      targetType: target.targetType,
      targetId: target.targetId,
      recipientAccountId: recipient.accountId,
      recipientWalletAddress: payoutWallet.wallet_address,
      network: asset.network,
      tokenMint: asset.mint,
      amountAtomic: amount.atomic,
    });

    return NextResponse.json({
      ok: true,
      supportId: intent.id,
      status: intent.status,
      target: { type: target.targetType, id: target.targetId, takeId: target.takeId },
      asset: {
        mint: asset.mint,
        symbol: asset.symbol,
        decimals: asset.decimals,
        network: asset.network,
      },
      amountAtomic: amount.atomic,
      payerWalletAddress: payerWallet.wallet_address,
      recipient: {
        accountId: recipient.accountId,
        walletAddress: payoutWallet.wallet_address,
        viaOperator: recipient.viaOperator,
        agentName: target.agentName,
      },
      rpcUrl: supportRpcUrl(),
      transaction: transfer.transactionBase64,
      blockhash: transfer.blockhash,
      lastValidBlockHeight: transfer.lastValidBlockHeight,
    });
  } catch (err) {
    if (err instanceof SupportConfigError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    const message = err instanceof Error ? err.message : "could not build the transfer";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
