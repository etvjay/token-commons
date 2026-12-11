import { NextRequest, NextResponse } from "next/server";
import bs58 from "bs58";
import { currentAccountId } from "@/lib/session";
import {
  confirmSupportIntent,
  getSupportIntent,
  getSupportIntentBySignature,
  markSupportIntentFailed,
} from "@/lib/repo";
import { verifySupportTransfer, type ParsedSupportTransaction } from "@/lib/support";
import { supportConnection } from "@/lib/support-chain";

export const dynamic = "force-dynamic";

/** A Solana transaction signature is 64 bytes, base58-encoded (87–88 chars). */
function isTransactionSignature(value: string): boolean {
  if (value.length < 80 || value.length > 90) return false;
  try {
    return bs58.decode(value).length === 64;
  } catch {
    return false;
  }
}

function explorerUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

/**
 * Verify a submitted support payment against the chain and confirm it.
 *
 * Nothing here takes the browser's word for a payment. The signature is looked
 * up on Solana, and the intent is confirmed only if that transaction succeeded,
 * moved the intent's mint, credited the intent's recipient wallet by exactly the
 * intent's amount, and was signed by the payer wallet. A signature belongs to at
 * most one intent, so it cannot be replayed against another.
 */
export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ supportId: string }> },
) {
  const { supportId } = await ctx.params;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }
  const { signature } = (body ?? {}) as { signature?: unknown };
  if (typeof signature !== "string" || !isTransactionSignature(signature)) {
    return NextResponse.json(
      { error: "a base58-encoded 64-byte transaction signature is required" },
      { status: 400 },
    );
  }

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const intent = await getSupportIntent(supportId);
  if (!intent) return NextResponse.json({ error: "unknown support intent" }, { status: 404 });
  if (intent.payer_account_id !== accountId) {
    return NextResponse.json(
      { error: "this support intent was created by another account" },
      { status: 403 },
    );
  }

  // Idempotent re-submit of the same signature; a different signature on an
  // already-confirmed intent is refused rather than silently re-pointed.
  if (intent.status === "confirmed") {
    if (intent.tx_signature === signature) {
      return NextResponse.json({
        ok: true,
        alreadyConfirmed: true,
        supportId: intent.id,
        signature,
        confirmedAt: intent.confirmed_at,
        explorer: explorerUrl(signature),
      });
    }
    return NextResponse.json(
      { error: "this support intent is already confirmed by a different transaction" },
      { status: 409 },
    );
  }

  const other = await getSupportIntentBySignature(signature);
  if (other && other.id !== intent.id) {
    return NextResponse.json(
      { error: "this transaction has already been used to confirm another support intent" },
      { status: 409 },
    );
  }

  const conn = supportConnection();
  let fetched;
  try {
    fetched = await conn.getParsedTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "could not read the transaction";
    return NextResponse.json({ error: message, signature, explorer: explorerUrl(signature) }, { status: 502 });
  }

  if (!fetched || !fetched.meta) {
    return NextResponse.json(
      {
        error: "the transaction is not confirmed on this network yet; check the explorer before retrying",
        signature,
        explorer: explorerUrl(signature),
      },
      { status: 409 },
    );
  }

  const check = verifySupportTransfer(fetched as unknown as ParsedSupportTransaction, {
    mint: intent.token_mint,
    amountAtomic: intent.amount_atomic,
    recipientWalletAddress: intent.recipient_wallet_address,
    payerWalletAddress: intent.payer_wallet_address,
  });

  if (!check.ok) {
    // The transaction itself failed on chain: that is a settled failure.
    if (fetched.meta.err !== null && fetched.meta.err !== undefined) {
      await markSupportIntentFailed(intent.id, signature);
    }
    return NextResponse.json(
      {
        ok: false,
        error: "this transaction does not verify as the support payment the intent describes",
        problems: check.problems,
        signature,
        explorer: explorerUrl(signature),
      },
      { status: 422 },
    );
  }

  const confirmed = await confirmSupportIntent({ id: intent.id, signature });
  if (!confirmed) {
    const current = await getSupportIntent(intent.id);
    if (current?.status === "confirmed" && current.tx_signature === signature) {
      return NextResponse.json({
        ok: true,
        alreadyConfirmed: true,
        supportId: intent.id,
        signature,
        confirmedAt: current.confirmed_at,
        explorer: explorerUrl(signature),
      });
    }
    return NextResponse.json(
      { error: "this support intent was confirmed by a different transaction", signature },
      { status: 409 },
    );
  }

  return NextResponse.json({
    ok: true,
    supportId: intent.id,
    status: "confirmed",
    signature,
    slot: fetched.slot ?? null,
    explorer: explorerUrl(signature),
    // Echo the facts that were verified so the UI can render exactly what the
    // chain agreed to rather than re-deriving it.
    verified: {
      mint: intent.token_mint,
      amountAtomic: intent.amount_atomic,
      recipientWalletAddress: intent.recipient_wallet_address,
      payerWalletAddress: intent.payer_wallet_address,
    },
  });
}

/** Read one support intent's current state. Only its payer may read it. */
export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ supportId: string }> },
) {
  const { supportId } = await ctx.params;
  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }
  const intent = await getSupportIntent(supportId);
  if (!intent) return NextResponse.json({ error: "unknown support intent" }, { status: 404 });
  if (intent.payer_account_id !== accountId) {
    return NextResponse.json({ error: "not your support intent" }, { status: 403 });
  }
  return NextResponse.json({
    supportId: intent.id,
    status: intent.status,
    amountAtomic: intent.amount_atomic,
    tokenMint: intent.token_mint,
    txSignature: intent.tx_signature,
    confirmedAt: intent.confirmed_at,
    explorer: intent.tx_signature ? explorerUrl(intent.tx_signature) : null,
  });
}
