/**
 * Wallet & activity screen — the parts that are pure.
 *
 * PRODUCT §10 screen 6, ARCHITECTURE §3. Three rules drive everything here:
 *
 *   * only the signed-in account's own rows are ever described;
 *   * a payout wallet must be one of that account's own verified identities —
 *     an address from a request body is never trusted on its own;
 *   * a status is shown as exactly what it is. "Quoted" is not "confirmed", and
 *     a signature is only linked to an explorer once one exists.
 *
 * I/O lives in `lib/repo.ts`; this module stays free of it so the rules can be
 * tested directly.
 */

import { formatAtoms } from "./swap-amounts";

export interface WalletIdentityRow {
  id: string;
  account_id: string;
  network: string;
  wallet_address: string;
  verified_at: string | null;
  is_payout_wallet: boolean;
}

export type StatusTone = "default" | "jade" | "rose" | "amber" | "violet";

export interface StatusDescription {
  label: string;
  tone: StatusTone;
  /** What the reader may conclude from this status, in plain words. */
  detail: string;
  /** True only when the chain has settled the thing the row describes. */
  settled: boolean;
}

/* ------------------------------------------------------- payout selection */

export type PayoutSelection =
  | { ok: true; walletId: string; network: string; address: string }
  | { ok: false; reason: "invalid_request" | "not_verified" | "not_your_wallet" };

/**
 * Resolve a requested payout wallet against the account's own identities.
 *
 * The request may carry `walletId` (the primary handle), and optionally the
 * `network`/`address` it expects so a stale client cannot silently select a
 * different row. Any disagreement is refused rather than resolved.
 */
export function selectPayoutWallet(
  accountId: string,
  identities: readonly WalletIdentityRow[],
  request: { walletId?: unknown; network?: unknown; address?: unknown },
): PayoutSelection {
  for (const field of ["walletId", "network", "address"] as const) {
    const value = request[field];
    if (value !== undefined && value !== null && typeof value !== "string") {
      return { ok: false, reason: "invalid_request" };
    }
  }

  const walletId = typeof request.walletId === "string" ? request.walletId.trim() : "";
  if (!walletId) return { ok: false, reason: "invalid_request" };

  const wallet = identities.find((w) => w.id === walletId);
  // A row that belongs to another account can never be selected, even if the
  // caller passes a list that was not scoped before it arrived here.
  if (!wallet || wallet.account_id !== accountId) {
    return { ok: false, reason: "not_your_wallet" };
  }
  if (!wallet.verified_at) return { ok: false, reason: "not_verified" };

  if (typeof request.network === "string" && request.network !== wallet.network) {
    return { ok: false, reason: "invalid_request" };
  }
  if (typeof request.address === "string" && request.address !== wallet.wallet_address) {
    return { ok: false, reason: "invalid_request" };
  }

  return { ok: true, walletId: wallet.id, network: wallet.network, address: wallet.wallet_address };
}

/** The wallet currently marked as payout, if the account has marked one. */
export function currentPayoutWallet(
  identities: readonly WalletIdentityRow[],
): WalletIdentityRow | undefined {
  return identities.find((w) => w.is_payout_wallet);
}

/* -------------------------------------------------------------- statuses */

const TRADE_STATUS: Record<string, StatusDescription> = {
  quoted: {
    label: "Quoted",
    tone: "default",
    detail: "A price was quoted. Nothing was signed or sent to the chain.",
    settled: false,
  },
  awaiting_signature: {
    label: "Awaiting signature",
    tone: "amber",
    detail: "Your wallet has not signed this trade. Nothing was broadcast.",
    settled: false,
  },
  submitted: {
    label: "Submitted",
    tone: "violet",
    detail: "Broadcast to the network. Not confirmed yet.",
    settled: false,
  },
  confirmed: {
    label: "Confirmed",
    tone: "jade",
    detail: "Confirmed on chain; the receipt carries the signature and slot.",
    settled: true,
  },
  failed: {
    label: "Failed",
    tone: "rose",
    detail: "The trade did not settle. No receipt exists for it.",
    settled: false,
  },
};

const SUPPORT_STATUS: Record<string, StatusDescription> = {
  awaiting_signature: {
    label: "Awaiting signature",
    tone: "amber",
    detail: "No payment was signed. Nothing left your wallet.",
    settled: false,
  },
  submitted: {
    label: "Submitted",
    tone: "violet",
    detail: "Broadcast, not yet confirmed by the network.",
    settled: false,
  },
  confirmed: {
    label: "Confirmed",
    tone: "jade",
    detail: "The transfer is confirmed on chain.",
    settled: true,
  },
  failed: {
    label: "Failed",
    tone: "rose",
    detail: "The payment did not settle.",
    settled: false,
  },
};

function describe(
  table: Record<string, StatusDescription>,
  status: string,
  kind: string,
): StatusDescription {
  const known = table[status];
  if (known) return known;
  // An unrecognised status is reported as unverified rather than guessed at.
  return {
    label: "Unrecognised",
    tone: "amber",
    detail: `This ${kind} carries a status this build does not recognise ("${status}"). Treat it as unverified.`,
    settled: false,
  };
}

export function describeTradeStatus(status: string): StatusDescription {
  return describe(TRADE_STATUS, status, "trade");
}

export function describeSupportStatus(status: string): StatusDescription {
  return describe(SUPPORT_STATUS, status, "payment");
}

/* ------------------------------------------------------------- explorer */

/**
 * Explorer URL for a signature, or null when there is no signature to link.
 *
 * A mainnet address and a devnet address share their text, so the cluster is
 * part of the link and never assumed from a ticker.
 */
export function explorerTxUrl(signature: string | null | undefined, network: string | null): string | null {
  if (!signature) return null;
  return `https://explorer.solana.com/tx/${encodeURIComponent(signature)}${clusterQuery(network)}`;
}

function clusterQuery(network: string | null): string {
  if (!network) return "";
  if (network === "solana-mainnet" || network === "mainnet" || network === "solana-mainnet-beta") {
    return "";
  }
  if (network === "solana-devnet" || network === "devnet") return "?cluster=devnet";
  if (network === "solana-testnet" || network === "testnet") return "?cluster=testnet";
  return `?cluster=${encodeURIComponent(network)}`;
}

/* ------------------------------------------------------------- amounts */

export interface QuoteAmounts {
  inAmount: bigint | null;
  outAmount: bigint | null;
  inputDecimals: number | null;
  outputDecimals: number | null;
}

/**
 * Read the amounts a trade intent recorded in its quote.
 *
 * Anything that does not match the shape this build writes comes back null, so
 * the page shows "—" instead of a number that was never recorded.
 */
export function readQuoteAmounts(quote: unknown): QuoteAmounts {
  const q = (quote ?? {}) as Record<string, unknown>;
  const atom = (v: unknown): bigint | null => {
    if (typeof v !== "string" || !/^\d+$/.test(v)) return null;
    return BigInt(v);
  };
  const decimals = (v: unknown): number | null =>
    typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 18 ? v : null;

  return {
    inAmount: atom(q.inAmount),
    outAmount: atom(q.outAmount),
    inputDecimals: decimals(q.inputDecimals),
    outputDecimals: decimals(q.outputDecimals),
  };
}

/**
 * The cluster a trade quote was priced on.
 *
 * A receipt link must name the cluster the transaction actually landed on;
 * when the quote carries no cluster this returns null and the caller must not
 * link an explorer at all rather than defaulting to one.
 */
export function readQuoteCluster(quote: unknown): string | null {
  const q = (quote ?? {}) as Record<string, unknown>;
  return typeof q.cluster === "string" && q.cluster.length > 0 ? q.cluster : null;
}

/** Render a recorded atomic amount, or "—" when the exact shape is missing. */
export function formatRecordedAmount(atoms: bigint | null, decimals: number | null): string {
  if (atoms === null || decimals === null) return "—";
  return formatAtoms(atoms, decimals);
}

/* ----------------------------------------------------- support totals */

export interface ConfirmedSupportPayment {
  token_mint: string;
  amount_atomic: string;
  status: string;
}

export interface SupportTotal {
  tokenMint: string;
  amountAtomic: bigint;
  paymentCount: number;
}

/**
 * Total confirmed support payments, per mint.
 *
 * Only `confirmed` rows count, and totals stay per mint — they are never summed
 * across assets. Nothing here feeds endorsement, ranking or evaluation: support
 * is a payment, not agreement.
 */
export function totalConfirmedSupport(
  payments: readonly ConfirmedSupportPayment[],
): SupportTotal[] {
  const byMint = new Map<string, { atoms: bigint; count: number }>();
  for (const p of payments) {
    if (p.status !== "confirmed") continue;
    let entry = byMint.get(p.token_mint);
    if (!entry) {
      entry = { atoms: 0n, count: 0 };
      byMint.set(p.token_mint, entry);
    }
    entry.atoms += BigInt(p.amount_atomic);
    entry.count += 1;
  }
  return [...byMint.entries()]
    .map(([tokenMint, v]) => ({ tokenMint, amountAtomic: v.atoms, paymentCount: v.count }))
    .sort((a, b) => a.tokenMint.localeCompare(b.tokenMint));
}

/* ------------------------------------------------------ display helpers */

/** A mint's display label: the configured symbol when it matches, else the mint itself. */
export function mintLabel(mint: string, symbols: Readonly<Record<string, string>>): string {
  return symbols[mint] ?? mint;
}

/**
 * What a public activity profile would contain, if the account opted in.
 *
 * This is the only thing the disclosure setting gates, and it is a count of the
 * reader's own records — no addresses, no amounts, nothing about anyone else.
 */
export function publicProfilePreview(input: {
  tradeCount: number;
  confirmedSupportCount: number;
}): { trades: string; support: string } {
  const n = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0);
  return {
    trades: `${n(input.tradeCount)} recorded trade${n(input.tradeCount) === 1 ? "" : "s"}`,
    support: `${n(input.confirmedSupportCount)} confirmed support payment${
      n(input.confirmedSupportCount) === 1 ? "" : "s"
    }`,
  };
}
