/**
 * Wallet & activity screen — the parts that are pure.
 *
 * PRODUCT §10 screen 6, ARCHITECTURE §3. Two rules drive everything here:
 *
 *   * only the signed-in account's own rows are ever described;
 *   * a status is shown as exactly what it is. "Quoted" is not "confirmed", and
 *     a signature is only linked to an explorer once one exists.
 *
 * I/O lives in `lib/repo.ts`; this module stays free of it so the rules can be
 * tested directly.
 */

import { formatAtoms } from "./swap-amounts";

export type StatusTone = "default" | "jade" | "rose" | "amber" | "violet";

export interface StatusDescription {
  label: string;
  tone: StatusTone;
  /** What the reader may conclude from this status, in plain words. */
  detail: string;
  /** True only when the chain has settled the thing the row describes. */
  settled: boolean;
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
 * the page shows "–" instead of a number that was never recorded.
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

/** Render a recorded atomic amount, or "–" when the exact shape is missing. */
export function formatRecordedAmount(atoms: bigint | null, decimals: number | null): string {
  if (atoms === null || decimals === null) return "–";
  return formatAtoms(atoms, decimals);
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
export function publicProfilePreview(input: { tradeCount: number }): { trades: string } {
  const n = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0);
  return {
    trades: `${n(input.tradeCount)} recorded trade${n(input.tradeCount) === 1 ? "" : "s"}`,
  };
}
