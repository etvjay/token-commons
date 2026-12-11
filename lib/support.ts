/**
 * Contribution support — the parts that are pure.
 *
 * ARCHITECTURE §3/§4, PRODUCT §7, DECISIONS D-015/D-016/D-017:
 *
 *   * the recipient is resolved server-side from the contribution's author,
 *     never from anything the payer sends;
 *   * for agent-authored work the recipient is the disclosed operator account;
 *   * an amount is an integer count of atomic units, never a float;
 *   * a payer cannot support themself;
 *   * a payment is only "confirmed" when the chain shows a transfer of the
 *     right mint, to the right wallet, for the right amount, signed by the payer.
 *
 * Everything here is free of I/O so the rules can be tested directly. The
 * network-facing half lives in `lib/support-chain.ts`.
 */

export type SupportTargetType = "take" | "challenge";
export type SupportStatus = "awaiting_signature" | "submitted" | "confirmed" | "failed";

export interface SupportTargetRow {
  /** Which kind of contribution the row describes. */
  targetType: SupportTargetType;
  /** `takes.author_type` or `take_challenges.author_type`. */
  authorType: "human" | "agent";
  /** `takes.author_id` or `take_challenges.author_id`. */
  authorId: string;
  /**
   * `agents.operator_account_id` when the author is an agent, otherwise null.
   * Resolved by the caller from the agents table; the resolver refuses to guess.
   */
  operatorAccountId: string | null;
}

export type RecipientResolution =
  | { ok: true; accountId: string; viaOperator: boolean }
  | { ok: false; reason: "agent_without_operator" };

/**
 * Resolve the account that should receive a support payment.
 *
 * A human author is paid directly. An agent cannot hold funds in the MVP, so an
 * agent-authored contribution pays the disclosed operator account. If that
 * account is not recorded, there is no honest recipient and the caller must
 * refuse rather than invent one.
 */
export function resolveRecipientAccountId(target: SupportTargetRow): RecipientResolution {
  if (target.authorType === "agent") {
    if (!target.operatorAccountId) return { ok: false, reason: "agent_without_operator" };
    return { ok: true, accountId: target.operatorAccountId, viaOperator: true };
  }
  return { ok: true, accountId: target.authorId, viaOperator: false };
}

export type SelfSupportCheck =
  | { ok: true }
  | { ok: false; reason: "self_support" };

/** A payer may not pay themself; the database CHECK constraint enforces it too. */
export function checkNotSelfSupport(
  payerAccountId: string,
  recipientAccountId: string,
): SelfSupportCheck {
  if (payerAccountId === recipientAccountId) return { ok: false, reason: "self_support" };
  return { ok: true };
}

/** numeric(40,0) in the schema: an atomic amount may not exceed 40 digits. */
const MAX_ATOMIC_DIGITS = 40;

export type AmountParse =
  | { ok: true; atomic: string }
  | { ok: false; reason: string };

/**
 * Convert a display amount ("2.5") to atomic units for `decimals` without ever
 * touching floating point on the path that is stored.
 */
function decimalToAtomic(text: string, decimals: number): string | null {
  const normalised = text.trim().replace(/,/g, "").replace(/^\$/, "");
  if (!/^\d*(\.\d*)?$/.test(normalised) || normalised === "" || normalised === ".") return null;
  const [whole, fraction = ""] = normalised.split(".");
  if (fraction.length > decimals) return null;
  const digits = `${whole || "0"}${fraction.padEnd(decimals, "0")}`.replace(/^0+(?=\d)/, "");
  return digits === "" ? "0" : digits;
}

/**
 * Accept either `amount` (a decimal string as typed) or `amountAtomic`
 * (an integer string / safe integer). A fractional or unsafe number is
 * rejected rather than rounded.
 */
export function parseSupportAmount(input: {
  amount?: unknown;
  amountAtomic?: unknown;
  decimals: number;
}): AmountParse {
  if (!Number.isInteger(input.decimals) || input.decimals < 0) {
    return { ok: false, reason: "unknown mint decimals" };
  }

  let atomic: string | null = null;

  if (input.amountAtomic !== undefined && input.amountAtomic !== null) {
    if (typeof input.amountAtomic === "number") {
      if (!Number.isSafeInteger(input.amountAtomic)) {
        return { ok: false, reason: "amountAtomic must be a whole number of atomic units" };
      }
      atomic = String(input.amountAtomic);
    } else if (typeof input.amountAtomic === "string") {
      if (!/^\d+$/.test(input.amountAtomic.trim())) {
        return { ok: false, reason: "amountAtomic must be a whole number of atomic units" };
      }
      atomic = input.amountAtomic.trim().replace(/^0+(?=\d)/, "");
    } else {
      return { ok: false, reason: "amountAtomic must be a string or integer" };
    }
  } else if (typeof input.amount === "string") {
    atomic = decimalToAtomic(input.amount, input.decimals);
    if (atomic === null) {
      return { ok: false, reason: `enter a positive amount with at most ${input.decimals} decimal places` };
    }
  } else {
    return { ok: false, reason: "an amount is required" };
  }

  if (!atomic || !/^\d+$/.test(atomic)) return { ok: false, reason: "amount is not a number" };
  if (BigInt(atomic) <= 0n) return { ok: false, reason: "amount must be greater than zero" };
  if (atomic.length > MAX_ATOMIC_DIGITS) return { ok: false, reason: "amount is too large" };

  return { ok: true, atomic };
}

/* ------------------------------------------------------- transfer checking */

export interface ParsedTokenBalance {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount?: { amount?: string; decimals?: number } | null;
}

export interface ParsedAccountKey {
  /** web3.js hands back a `PublicKey` here, JSON-RPC a string; both stringify. */
  pubkey: string | { toString(): string };
  signer: boolean;
}

/**
 * The subset of a `getParsedTransaction` result the verifier reads. Kept
 * structural so tests can build a fixture without a live RPC.
 */
export interface ParsedSupportTransaction {
  meta:
    | {
        err: unknown;
        preTokenBalances?: ParsedTokenBalance[] | null;
        postTokenBalances?: ParsedTokenBalance[] | null;
        innerInstructions?: { instructions: unknown[] }[] | null;
      }
    | null;
  transaction: {
    message: {
      accountKeys?: ParsedAccountKey[] | null;
      instructions?: unknown[] | null;
    };
  };
}

export interface SupportTransferExpectation {
  mint: string;
  amountAtomic: string;
  recipientWalletAddress: string;
  payerWalletAddress: string;
}

export interface SupportTransferCheck {
  ok: boolean;
  problems: string[];
}

function balanceDelta(
  pre: ParsedTokenBalance[],
  post: ParsedTokenBalance[],
  mint: string,
  walletAddress: string,
): { delta: bigint; seen: boolean } {
  const before = new Map<number, ParsedTokenBalance>();
  for (const b of pre) {
    if (b.mint === mint) before.set(b.accountIndex, b);
  }
  let delta = 0n;
  let seen = false;

  for (const after of post) {
    if (after.mint !== mint) continue;
    // A destination account created by this very transaction has no `pre` row,
    // so it is counted from zero.
    const prior = before.get(after.accountIndex);
    const owner = after.owner ?? prior?.owner;
    if (owner !== walletAddress) continue;
    const afterAmount = BigInt(after.uiTokenAmount?.amount ?? "0");
    const beforeAmount = BigInt(prior?.uiTokenAmount?.amount ?? "0");
    delta += afterAmount - beforeAmount;
    seen = true;
  }
  // A source account emptied by this transaction may only appear in `pre`.
  for (const prior of before.values()) {
    if (prior.owner !== walletAddress) continue;
    if (post.some((b) => b.accountIndex === prior.accountIndex && b.mint === mint)) continue;
    delta -= BigInt(prior.uiTokenAmount?.amount ?? "0");
    seen = true;
  }

  return { delta, seen };
}

/**
 * Verify a parsed transaction is exactly the support payment an intent claims.
 *
 * Requires all four facts the spec names: the transaction succeeded, it moved
 * the intent's mint, the recipient's balance grew by exactly the intent amount,
 * and the payer is one of its signers. A partial match is a rejection, not a
 * "probably fine".
 */
export function verifySupportTransfer(
  tx: ParsedSupportTransaction,
  expected: SupportTransferExpectation,
): SupportTransferCheck {
  const problems: string[] = [];

  if (!tx.meta) {
    return { ok: false, problems: ["transaction metadata is unavailable"] };
  }
  if (tx.meta.err !== null && tx.meta.err !== undefined) {
    problems.push("the transaction failed on chain");
  }

  const pre = tx.meta.preTokenBalances ?? [];
  const post = tx.meta.postTokenBalances ?? [];
  const want = BigInt(expected.amountAtomic);

  const recipient = balanceDelta(pre, post, expected.mint, expected.recipientWalletAddress);
  if (!recipient.seen) {
    problems.push("no token balance for the recipient is present in the transaction");
  } else if (recipient.delta !== want) {
    problems.push(
      `recipient received ${recipient.delta.toString()} atomic units, expected ${expected.amountAtomic}`,
    );
  }

  const payer = balanceDelta(pre, post, expected.mint, expected.payerWalletAddress);
  if (!payer.seen) {
    problems.push("the payer's token account for this mint is not part of the transaction");
  } else if (payer.delta !== -want) {
    problems.push(
      `payer sent ${(-payer.delta).toString()} atomic units, expected ${expected.amountAtomic}`,
    );
  }

  const signers = (tx.transaction.message.accountKeys ?? []).filter((k) => k.signer);
  if (!signers.some((k) => String(k.pubkey) === expected.payerWalletAddress)) {
    problems.push("the transaction was not signed by the payer wallet");
  }

  return { ok: problems.length === 0, problems };
}
