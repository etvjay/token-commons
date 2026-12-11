import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkNotSelfSupport,
  parseSupportAmount,
  resolveRecipientAccountId,
  verifySupportTransfer,
  type ParsedSupportTransaction,
} from "./support";

/* ------------------------------------------------------- recipient resolution */

test("a human-authored take pays the author account", () => {
  const r = resolveRecipientAccountId({
    targetType: "take",
    authorType: "human",
    authorId: "acc_author",
    operatorAccountId: null,
  });
  assert.deepEqual(r, { ok: true, accountId: "acc_author", viaOperator: false });
});

test("an agent-authored take pays the disclosed operator, not the agent", () => {
  const r = resolveRecipientAccountId({
    targetType: "take",
    authorType: "agent",
    authorId: "agt_1",
    operatorAccountId: "acc_operator",
  });
  assert.deepEqual(r, { ok: true, accountId: "acc_operator", viaOperator: true });
});

test("an agent with no recorded operator has no recipient to pay", () => {
  const r = resolveRecipientAccountId({
    targetType: "take",
    authorType: "agent",
    authorId: "agt_1",
    operatorAccountId: null,
  });
  assert.equal(r.ok, false);
  assert.equal(r.ok === false && r.reason, "agent_without_operator");
});

test("a human-authored challenge pays the challenge author", () => {
  const r = resolveRecipientAccountId({
    targetType: "challenge",
    authorType: "human",
    authorId: "acc_challenger",
    operatorAccountId: null,
  });
  assert.deepEqual(r, { ok: true, accountId: "acc_challenger", viaOperator: false });
});

test("an agent-authored challenge pays its operator", () => {
  const r = resolveRecipientAccountId({
    targetType: "challenge",
    authorType: "agent",
    authorId: "agt_2",
    operatorAccountId: "acc_op2",
  });
  assert.deepEqual(r, { ok: true, accountId: "acc_op2", viaOperator: true });
});

/* ------------------------------------------------------------ amount parsing */

test("a display amount becomes exact atomic units", () => {
  assert.deepEqual(parseSupportAmount({ amount: "1.5", decimals: 6 }), { ok: true, atomic: "1500000" });
  assert.deepEqual(parseSupportAmount({ amount: "0.000001", decimals: 6 }), { ok: true, atomic: "1" });
  assert.deepEqual(parseSupportAmount({ amount: "1,000.25", decimals: 6 }), {
    ok: true,
    atomic: "1000250000",
  });
  assert.deepEqual(parseSupportAmount({ amount: "10", decimals: 0 }), { ok: true, atomic: "10" });
});

test("a fractional amount beyond the mint's decimals is refused, never rounded", () => {
  const r = parseSupportAmount({ amount: "0.0000001", decimals: 6 });
  assert.equal(r.ok, false);
});

test("zero, negative, empty and non-numeric amounts are refused", () => {
  for (const amount of ["0", "0.0", "-1", "", "abc", "1e6", ".", "$"]) {
    assert.equal(parseSupportAmount({ amount, decimals: 6 }).ok, false, `amount ${amount}`);
  }
});

test("atomic amounts must be whole, safe integers", () => {
  assert.deepEqual(parseSupportAmount({ amountAtomic: "2500000", decimals: 6 }), {
    ok: true,
    atomic: "2500000",
  });
  assert.deepEqual(parseSupportAmount({ amountAtomic: 2500000, decimals: 6 }), {
    ok: true,
    atomic: "2500000",
  });
  // Floats are rejected rather than silently truncated.
  assert.equal(parseSupportAmount({ amountAtomic: 1.5, decimals: 6 }).ok, false);
  assert.equal(parseSupportAmount({ amountAtomic: "1.5", decimals: 6 }).ok, false);
  assert.equal(parseSupportAmount({ amountAtomic: Number.MAX_SAFE_INTEGER + 2, decimals: 6 }).ok, false);
});

test("a missing amount is refused", () => {
  assert.equal(parseSupportAmount({ decimals: 6 }).ok, false);
});

test("an amount wider than the numeric(40,0) column is refused", () => {
  assert.equal(parseSupportAmount({ amountAtomic: "1".repeat(41), decimals: 0 }).ok, false);
  assert.equal(parseSupportAmount({ amountAtomic: "1".repeat(40), decimals: 0 }).ok, true);
});

/* --------------------------------------------------------------- self support */

test("a payer cannot support themself", () => {
  assert.deepEqual(checkNotSelfSupport("acc_a", "acc_a"), { ok: false, reason: "self_support" });
  assert.deepEqual(checkNotSelfSupport("acc_a", "acc_b"), { ok: true });
});

/* --------------------------------------------------------- transfer checking */

const MINT = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const PA = "PayerWallet111111111111111111111111111111";
const RA = "RecipientWallet1111111111111111111111111111";

/** A parsed transaction shaped like `getParsedTransaction` returns. */
function tx(over: {
  recipientDelta?: bigint;
  payerDelta?: bigint;
  signers?: string[];
  err?: unknown;
  mint?: string;
  includeRecipient?: boolean;
  includePayer?: boolean;
  /** Omit the recipient's `pre` row, as when the transfer creates their account. */
  recipientAccountIsNew?: boolean;
} = {}): ParsedSupportTransaction {
  const recipientDelta = over.recipientDelta ?? 1_500_000n;
  const payerDelta = over.payerDelta ?? -1_500_000n;
  const mint = over.mint ?? MINT;
  const pre: ParsedSupportTransaction["meta"] extends null ? never : any = [];
  const post: any = [];

  if (over.includePayer !== false) {
    pre.push({ accountIndex: 0, mint, owner: PA, uiTokenAmount: { amount: "10000000", decimals: 6 } });
    post.push({
      accountIndex: 0,
      mint,
      owner: PA,
      uiTokenAmount: { amount: (10_000_000n + payerDelta).toString(), decimals: 6 },
    });
  }
  if (over.includeRecipient !== false) {
    if (!over.recipientAccountIsNew) {
      pre.push({ accountIndex: 1, mint, owner: RA, uiTokenAmount: { amount: "0", decimals: 6 } });
    }
    post.push({
      accountIndex: 1,
      mint,
      owner: RA,
      uiTokenAmount: { amount: recipientDelta.toString(), decimals: 6 },
    });
  }

  return {
    meta: { err: over.err ?? null, preTokenBalances: pre, postTokenBalances: post },
    transaction: {
      message: {
        accountKeys: [
          { pubkey: PA, signer: (over.signers ?? [PA]).includes(PA) },
          { pubkey: RA, signer: false },
        ],
      },
    },
  };
}

const EXPECTED = {
  mint: MINT,
  amountAtomic: "1500000",
  recipientWalletAddress: RA,
  payerWalletAddress: PA,
};

test("a transfer of the right mint, amount and signer verifies", () => {
  const check = verifySupportTransfer(tx(), EXPECTED);
  assert.deepEqual(check, { ok: true, problems: [] });
});

test("a transfer to a brand-new recipient account verifies from zero", () => {
  const check = verifySupportTransfer(tx({ recipientAccountIsNew: true }), EXPECTED);
  assert.deepEqual(check, { ok: true, problems: [] });
});

test("a wrong amount is rejected", () => {
  const check = verifySupportTransfer(tx({ recipientDelta: 1_000_000n, payerDelta: -1_000_000n }), EXPECTED);
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((p) => p.includes("recipient received")));
});

test("a transfer of a different mint is rejected", () => {
  const other = "So11111111111111111111111111111111111111112";
  const check = verifySupportTransfer(tx({ mint: other }), EXPECTED);
  assert.equal(check.ok, false);
});

test("a transaction the payer did not sign is rejected", () => {
  const check = verifySupportTransfer(tx({ signers: [] }), EXPECTED);
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((p) => p.includes("not signed by the payer")));
});

test("a failed transaction is rejected even if balances moved", () => {
  const check = verifySupportTransfer(tx({ err: { InstructionError: [0, "Custom"] } }), EXPECTED);
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((p) => p.includes("failed on chain")));
});

test("a payout to someone other than the resolved recipient is rejected", () => {
  const check = verifySupportTransfer(tx({ includeRecipient: false }), EXPECTED);
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((p) => p.includes("recipient")));
});

test("account keys shaped as PublicKey objects still match the payer", () => {
  // web3.js hands back PublicKey instances, not strings, in accountKeys.
  const fixture = tx();
  fixture.transaction.message.accountKeys = [
    { pubkey: PA as unknown as string, signer: true },
    { pubkey: RA as unknown as string, signer: false },
  ];
  const withToString = {
    ...fixture,
    transaction: {
      message: {
        accountKeys: fixture.transaction.message.accountKeys!.map((k) => ({
          signer: k.signer,
          pubkey: { toString: () => String(k.pubkey) },
        })),
      },
    },
  };
  assert.equal(verifySupportTransfer(withToString, EXPECTED).ok, true);
});

test("a transfer not funded by the payer is rejected", () => {
  const check = verifySupportTransfer(tx({ includePayer: false, payerDelta: 0n, recipientDelta: 1_500_000n }), EXPECTED);
  assert.equal(check.ok, false);
  assert.ok(check.problems.some((p) => p.includes("payer")));
});
