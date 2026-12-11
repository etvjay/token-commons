import {
  Connection,
  PublicKey,
  Transaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { DEVNET_RPC } from "./devnet-swap";

/**
 * The chain-facing half of contribution support.
 *
 * There is exactly one supported support asset (PRODUCT §7: "a single supported
 * Solana stablecoin configured from a verified mint address"). It is configured
 * by mint address and every property the payer is shown — symbol, decimals,
 * network — is read from the chain or declared in configuration; nothing is
 * inferred from a ticker.
 */

export interface SupportAsset {
  network: string;
  mint: string;
  symbol: string;
  decimals: number;
}

export class SupportConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SupportConfigError";
  }
}

/** The Solana network support payments settle on. Devnet for this build. */
export function supportNetwork(): string {
  return process.env.SOLANA_NETWORK ?? "solana-devnet";
}

export function supportMint(): string {
  const mint = process.env.SUPPORT_TOKEN_MINT;
  if (!mint) {
    throw new SupportConfigError(
      "SUPPORT_TOKEN_MINT is not set; contribution support is disabled until a verified mint is configured",
    );
  }
  return mint;
}

/** The RPC endpoint the payer's browser broadcasts through. Public, no key. */
export function supportRpcUrl(): string {
  return DEVNET_RPC;
}

export function supportConnection(): Connection {
  return new Connection(DEVNET_RPC, "confirmed");
}

/**
 * Read the configured support mint from chain.
 *
 * The decimals value is the mint account's, not a constant: a display amount is
 * converted with whatever this read says, so a wrong exponent cannot silently
 * change what is signed.
 */
export async function readSupportAsset(conn = supportConnection()): Promise<SupportAsset> {
  const mint = supportMint();
  const info = await conn.getParsedAccountInfo(new PublicKey(mint), "confirmed");
  const parsed = info.value?.data;
  if (!parsed || !("parsed" in parsed)) {
    throw new SupportConfigError(`support mint ${mint} is not a parsed SPL mint on ${supportNetwork()}`);
  }
  const payload = parsed.parsed as { type?: string; info?: { decimals?: number } };
  if (payload.type !== "mint") {
    throw new SupportConfigError(`support mint ${mint} is not an SPL mint`);
  }
  const decimals = payload.info?.decimals;
  if (typeof decimals !== "number") {
    throw new SupportConfigError(`could not read decimals for support mint ${mint}`);
  }

  return {
    network: supportNetwork(),
    mint,
    symbol: process.env.SUPPORT_TOKEN_SYMBOL ?? "USDC",
    decimals,
  };
}

let assetCache: { at: number; asset: SupportAsset } | null = null;
let assetFailure: { at: number; error: Error } | null = null;

/**
 * A page-render-friendly read of the support asset.
 *
 * Reading the mint on every Take render would add a network round trip to a
 * page that may show no support at all; a short cache keeps the shown decimals
 * honest (they change only if the mint is replaced) without hammering the RPC.
 */
export async function readSupportAssetCached(): Promise<SupportAsset> {
  if (assetCache && Date.now() - assetCache.at < 5 * 60_000) return assetCache.asset;
  if (assetFailure && Date.now() - assetFailure.at < 30_000) throw assetFailure.error;
  try {
    const asset = await readSupportAsset();
    assetCache = { at: Date.now(), asset };
    assetFailure = null;
    return asset;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    assetFailure = { at: Date.now(), error };
    throw error;
  }
}

/**
 * Build the exact transfer the payer will sign.
 *
 * Built server-side from the intent's snapshot so the recipient and amount are
 * the ones the server resolved and recorded — the browser is never asked to
 * assemble a transfer to an address it chose. The wallet still has to approve it.
 */
export async function buildSupportTransfer(input: {
  conn: Connection;
  payerWalletAddress: string;
  recipientWalletAddress: string;
  mint: string;
  decimals: number;
  amountAtomic: string;
}): Promise<{ transactionBase64: string; blockhash: string; lastValidBlockHeight: number }> {
  const payer = new PublicKey(input.payerWalletAddress);
  const recipient = new PublicKey(input.recipientWalletAddress);
  const mint = new PublicKey(input.mint);

  const sourceAta = getAssociatedTokenAddressSync(mint, payer);
  const destinationAta = getAssociatedTokenAddressSync(mint, recipient);

  const { blockhash, lastValidBlockHeight } = await input.conn.getLatestBlockhash("confirmed");

  const tx = new Transaction({
    feePayer: payer,
    blockhash,
    lastValidBlockHeight,
  }).add(
    // The recipient may never have held this mint. Creating their token account
    // in the same transaction keeps a first-time payment possible; the payer
    // covers the rent, and the idempotent variant is a no-op if it exists.
    createAssociatedTokenAccountIdempotentInstruction(payer, destinationAta, recipient, mint),
    createTransferCheckedInstruction(
      sourceAta,
      mint,
      destinationAta,
      payer,
      BigInt(input.amountAtomic),
      input.decimals,
    ),
  );

  return {
    transactionBase64: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"),
    blockhash,
    lastValidBlockHeight,
  };
}
