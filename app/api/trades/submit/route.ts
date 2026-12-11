import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Connection, Transaction } from "@solana/web3.js";
import { CPMM_PROGRAM_ID, DEVNET_RPC, confirmSignature, WSOL_MINT, TEST_MINT } from "@/lib/devnet-swap";
import { currentAccountId } from "@/lib/session";
import { TEST_TOKEN_NAME, TEST_TOKEN_SYMBOL } from "@/lib/swap-config";
import { execute, newId, nowIso, queryOne } from "@/lib/db";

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
 * Ordering matters for honesty: the intent row is written as `submitted`
 * *before* the broadcast, then updated to confirmed or failed. Writing it after
 * the broadcast (the first version of this handler) loses the record entirely
 * when the insert throws on a constraint, even though the money moved.
 *
 * The receipt is only marked confirmed after `getSignatureStatuses` agrees.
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

  // A receipt may only be written for a transaction this account actually
  // signed, and only for a transaction that contains the swap it claims. Both
  // checks run before anything is inserted, so a rejected body leaves no trace
  // of a trade that never happened.
  const wallet = await queryOne<{ wallet_address: string }>(
    "SELECT wallet_address FROM wallet_identities WHERE account_id = $1 ORDER BY verified_at DESC LIMIT 1",
    [accountId],
  );
  if (!wallet) {
    return NextResponse.json(
      { error: "this account has no verified wallet; sign in with a Solana wallet first" },
      { status: 403 },
    );
  }

  let tx: Transaction;
  try {
    tx = Transaction.from(Buffer.from(p.signedTransaction, "base64"));
  } catch {
    return NextResponse.json({ error: "signed transaction is not a valid Solana transaction" }, { status: 400 });
  }

  if (!tx.feePayer || tx.feePayer.toBase58() !== wallet.wallet_address) {
    return NextResponse.json(
      { error: "the transaction's fee payer is not the wallet signed into this session" },
      { status: 403 },
    );
  }

  // Every required signature must be present and valid before a broadcast is
  // attempted: an unsigned transaction would otherwise be sent, fail at the
  // network, and leave a failed intent that reads like a rejected trade.
  let signed = false;
  try {
    signed = tx.verifySignatures();
  } catch {
    signed = false;
  }
  if (!signed) {
    return NextResponse.json(
      { error: "the transaction is not signed by every required signer, so nothing was broadcast" },
      { status: 400 },
    );
  }

  const swaps = tx.instructions.filter((ix) => ix.programId.equals(CPMM_PROGRAM_ID));
  if (swaps.length === 0) {
    return NextResponse.json(
      { error: "transaction contains no CPMM swap instruction, so it is not recorded as a trade" },
      { status: 400 },
    );
  }

  // A bad take id would fail the insert *after* the wallet had already signed,
  // which is the one ordering this route exists to prevent. Check it first.
  if (p.takeId) {
    const take = await queryOne<{ id: string }>("SELECT id FROM takes WHERE id = $1", [p.takeId]);
    if (!take) {
      return NextResponse.json({ error: "unknown take; nothing was broadcast" }, { status: 400 });
    }
  }

  // Resolve the traded token. A devnet swap may touch a mint that is not in the
  // curated registry, so register it on first sight rather than losing the
  // trade to a foreign-key failure.
  const tokenId = await ensureTokenForMint(p.outputMint, p.inputMint);

  const intentId = newId("trade");

  // Write the intent BEFORE broadcasting, so nothing can move without a record.
  await execute(
    `INSERT INTO trade_intents (id, account_id, take_id, token_id, action, input_mint, output_mint, input_amount, quote_json, status, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'submitted',$10)`,
    [
      intentId,
      accountId,
      p.takeId ?? null,
      tokenId,
      p.action,
      p.inputMint,
      p.outputMint,
      p.inputAmount,
      p.quoteJson,
      nowIso(),
    ],
  );

  const markFailed = async (reason: string) => {
    await execute("UPDATE trade_intents SET status = 'failed' WHERE id = $1", [intentId]);
    return reason;
  };

  let signature: string;
  try {
    const raw = Buffer.from(p.signedTransaction, "base64");
    signature = await conn.sendRawTransaction(raw, { skipPreflight: false, maxRetries: 3 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "broadcast failed";
    await markFailed(message);
    return NextResponse.json({ error: message, tradeIntentId: intentId, recorded: true }, { status: 502 });
  }

  const confirmation = await confirmSignature(conn, signature);

  if (confirmation.confirmed) {
    await execute("UPDATE trade_intents SET status = 'confirmed' WHERE id = $1", [intentId]);
    await execute(
      `INSERT INTO trade_receipts (id, trade_intent_id, signature, slot, confirmation_status, confirmed_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (signature) DO NOTHING`,
      [newId("rcpt"), intentId, signature, confirmation.slot ?? null, "confirmed", nowIso()],
    );
  } else {
    await execute("UPDATE trade_intents SET status = 'failed' WHERE id = $1", [intentId]);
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

/**
 * Find or create the registry row for the token a trade acquired.
 *
 * Devnet test mints are not part of the curated mainnet set, so they are added
 * on demand with `metadata_source` recording that fact rather than being
 * presented as a verified mainnet token.
 */
async function ensureTokenForMint(primaryMint: string, fallbackMint: string): Promise<string> {
  const mint = primaryMint === WSOL_MINT.toBase58() ? fallbackMint : primaryMint;

  const existing = await queryOne<{ id: string }>(
    "SELECT id FROM tokens WHERE network = $1 AND address = $2",
    ["solana-devnet", mint],
  );
  if (existing) return existing.id;

  const id = newId("tok");
  const isTest = mint === TEST_MINT.toBase58();
  await execute(
    `INSERT INTO tokens (id, network, address, symbol, name, coingecko_id, decimals, metadata_source, is_demo)
     VALUES ($1, 'solana-devnet', $2, $3, $4, NULL, NULL, $5, true)`,
    [
      id,
      mint,
      isTest ? TEST_TOKEN_SYMBOL : mint.slice(0, 4),
      isTest ? TEST_TOKEN_NAME : `Devnet token ${mint.slice(0, 8)}`,
      "devnet-cpmm-pool",
    ],
  );
  return id;
}
