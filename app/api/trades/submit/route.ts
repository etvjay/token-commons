import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Connection, Transaction } from "@solana/web3.js";
import { DEVNET_RPC, confirmSignature } from "@/lib/devnet-swap";
import { currentAccountId } from "@/lib/session";
import { db, newId, nowIso } from "@/lib/db";

export const dynamic = "force-dynamic";

const SubmitSchema = z.object({
  signedTransaction: z.string().min(1),
  takeId: z.string().nullable().optional(),
  tokenId: z.string().nullable().optional(),
  action: z.enum(["buy", "sell"]).default("buy"),
  inputMint: z.string(),
  outputMint: z.string(),
  inputAmount: z.string(),
  quoteJson: z.string(),
});

/**
 * Broadcast a wallet-signed devnet transaction and verify it landed.
 *
 * The receipt is only written as `confirmed` after `getSignatureStatuses` says
 * so. A failed or unconfirmed transaction is stored as failed and never shown
 * as a success.
 */
export async function POST(req: NextRequest) {
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const parsed = SubmitSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid submit request", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const p = parsed.data;
  const conn = new Connection(DEVNET_RPC, "confirmed");

  let signature: string;
  try {
    const raw = Buffer.from(p.signedTransaction, "base64");
    const tx = Transaction.from(raw);
    const sig = await conn.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 3 });
    signature = sig;
    void tx;
  } catch (err) {
    const message = err instanceof Error ? err.message : "broadcast failed";
    // Record the attempt as failed so the audit trail is complete.
    db()
      .prepare(
        `INSERT INTO trade_intents (id, account_id, take_id, token_id, action, input_mint, output_mint, input_amount, quote_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'failed', ?)`,
      )
      .run(
        newId("trade"),
        accountId,
        p.takeId ?? null,
        p.tokenId ?? null,
        p.action,
        p.inputMint,
        p.outputMint,
        p.inputAmount,
        p.quoteJson,
        nowIso(),
      );
    return NextResponse.json({ error: message }, { status: 502 });
  }

  const confirmation = await confirmSignature(conn, signature);

  const intentId = newId("trade");
  db()
    .prepare(
      `INSERT INTO trade_intents (id, account_id, take_id, token_id, action, input_mint, output_mint, input_amount, quote_json, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      intentId,
      accountId,
      p.takeId ?? null,
      p.tokenId ?? null,
      p.action,
      p.inputMint,
      p.outputMint,
      p.inputAmount,
      p.quoteJson,
      confirmation.confirmed ? "confirmed" : "failed",
      nowIso(),
    );

  if (confirmation.confirmed) {
    db()
      .prepare(
        `INSERT INTO trade_receipts (id, trade_intent_id, signature, slot, confirmation_status, confirmed_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        newId("rcpt"),
        intentId,
        signature,
        confirmation.slot ?? null,
        "confirmed",
        nowIso(),
      );
  }

  return NextResponse.json({
    ok: confirmation.confirmed,
    signature,
    slot: confirmation.slot,
    error: confirmation.error,
    explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
    tradeIntentId: intentId,
  });
}
