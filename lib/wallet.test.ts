import assert from "node:assert/strict";
import { test } from "node:test";
import {
  currentPayoutWallet,
  describeSupportStatus,
  describeTradeStatus,
  explorerTxUrl,
  formatRecordedAmount,
  publicProfilePreview,
  readQuoteAmounts,
  selectPayoutWallet,
  totalConfirmedSupport,
  type WalletIdentityRow,
} from "./wallet";

function identity(overrides: Partial<WalletIdentityRow> = {}): WalletIdentityRow {
  return {
    id: "wid_1",
    account_id: "acc_me",
    network: "solana-devnet",
    wallet_address: "So11111111111111111111111111111111111111112",
    verified_at: "2026-12-01T00:00:00.000Z",
    is_payout_wallet: false,
    ...overrides,
  };
}

/* ------------------------------------------------------- payout selection */

test("a payout wallet is chosen from the account's own identities", () => {
  const identities = [identity()];
  const r = selectPayoutWallet("acc_me", identities, { walletId: "wid_1" });
  assert.deepEqual(r, {
    ok: true,
    walletId: "wid_1",
    network: "solana-devnet",
    address: "So11111111111111111111111111111111111111112",
  });
});

test("an id that is not one of the account's wallets is refused", () => {
  const identities = [identity()];
  assert.deepEqual(selectPayoutWallet("acc_me", identities, { walletId: "wid_someone_else" }), {
    ok: false,
    reason: "not_your_wallet",
  });
});

test("a row owned by another account is refused even if it is in the list", () => {
  const identities = [identity({ account_id: "acc_other" })];
  assert.deepEqual(selectPayoutWallet("acc_me", identities, { walletId: "wid_1" }), {
    ok: false,
    reason: "not_your_wallet",
  });
});

test("an unverified identity is never selectable", () => {
  const identities = [identity({ verified_at: null })];
  assert.deepEqual(selectPayoutWallet("acc_me", identities, { walletId: "wid_1" }), {
    ok: false,
    reason: "not_verified",
  });
});

test("a stale client naming a different network is refused, not corrected", () => {
  const identities = [identity()];
  assert.deepEqual(
    selectPayoutWallet("acc_me", identities, { walletId: "wid_1", network: "solana-mainnet" }),
    { ok: false, reason: "invalid_request" },
  );
});

test("a stale client naming a different address is refused", () => {
  const identities = [identity()];
  assert.deepEqual(
    selectPayoutWallet("acc_me", identities, { walletId: "wid_1", address: "Budget1111111111111111111111111111111111111" }),
    { ok: false, reason: "invalid_request" },
  );
});

test("matching network and address on the request are accepted", () => {
  const identities = [identity()];
  const r = selectPayoutWallet("acc_me", identities, {
    walletId: "wid_1",
    network: "solana-devnet",
    address: "So11111111111111111111111111111111111111112",
  });
  assert.equal(r.ok, true);
});

test("an empty or non-string wallet id is an invalid request", () => {
  const identities = [identity()];
  assert.deepEqual(selectPayoutWallet("acc_me", identities, { walletId: "  " }), {
    ok: false,
    reason: "invalid_request",
  });
  assert.deepEqual(selectPayoutWallet("acc_me", identities, { walletId: 42 }), {
    ok: false,
    reason: "invalid_request",
  });
  assert.deepEqual(selectPayoutWallet("acc_me", identities, {}), { ok: false, reason: "invalid_request" });
});

test("the current payout wallet is the row flagged for it", () => {
  const identities = [
    identity({ id: "wid_a" }),
    identity({ id: "wid_b", is_payout_wallet: true, wallet_address: "So21111111111111111111111111111111111111112" }),
  ];
  assert.equal(currentPayoutWallet(identities)?.id, "wid_b");
  assert.equal(currentPayoutWallet([identity()]), undefined);
});

/* -------------------------------------------------------------- statuses */

test("a quoted trade is not presented as settled", () => {
  const s = describeTradeStatus("quoted");
  assert.equal(s.settled, false);
  assert.notEqual(s.tone, "jade");
});

test("a confirmed trade is the only settled trade status", () => {
  assert.equal(describeTradeStatus("confirmed").settled, true);
  for (const status of ["quoted", "awaiting_signature", "submitted", "failed"]) {
    assert.equal(describeTradeStatus(status).settled, false, status);
  }
});

test("a confirmed support payment is settled and nothing else is", () => {
  assert.equal(describeSupportStatus("confirmed").settled, true);
  for (const status of ["awaiting_signature", "submitted", "failed"]) {
    assert.equal(describeSupportStatus(status).settled, false, status);
  }
});

test("an unrecognised status is reported as unverified, not guessed", () => {
  const s = describeTradeStatus("mystery");
  assert.equal(s.settled, false);
  assert.match(s.detail, /unverified/);
});

/* -------------------------------------------------------------- explorer */

test("no signature means no explorer link", () => {
  assert.equal(explorerTxUrl(null, "solana-devnet"), null);
  assert.equal(explorerTxUrl("", "solana-devnet"), null);
});

test("a devnet signature links to the devnet cluster", () => {
  assert.equal(
    explorerTxUrl("abc123", "solana-devnet"),
    "https://explorer.solana.com/tx/abc123?cluster=devnet",
  );
});

test("a mainnet signature links without a cluster override", () => {
  assert.equal(explorerTxUrl("abc123", "solana-mainnet"), "https://explorer.solana.com/tx/abc123");
});

/* --------------------------------------------------------------- amounts */

test("recorded quote amounts are read exactly", () => {
  const q = readQuoteAmounts({
    inAmount: "10000000",
    outAmount: "749949526",
    inputDecimals: 9,
    outputDecimals: 6,
  });
  assert.equal(q.inAmount, 10_000_000n);
  assert.equal(q.outAmount, 749_949_526n);
  assert.equal(formatRecordedAmount(q.inAmount, q.inputDecimals), "0.01");
  assert.equal(formatRecordedAmount(q.outAmount, q.outputDecimals), "749.949526");
});

test("a quote missing amounts renders dashes rather than a guess", () => {
  const q = readQuoteAmounts({ outAmount: 749949526 });
  assert.equal(q.outAmount, null);
  assert.equal(formatRecordedAmount(q.outAmount, q.outputDecimals), "—");
  assert.equal(formatRecordedAmount(10n, null), "—");
});

/* ---------------------------------------------------------- support totals */

test("only confirmed payments count toward a total", () => {
  const totals = totalConfirmedSupport([
    { token_mint: "usdc", amount_atomic: "5000000", status: "confirmed" },
    { token_mint: "usdc", amount_atomic: "2500000", status: "confirmed" },
    { token_mint: "usdc", amount_atomic: "9000000", status: "submitted" },
    { token_mint: "usdc", amount_atomic: "9000000", status: "failed" },
  ]);
  assert.equal(totals.length, 1);
  assert.equal(totals[0].amountAtomic, 7_500_000n);
  assert.equal(totals[0].paymentCount, 2);
});

test("totals stay separate per mint and never sum across assets", () => {
  const totals = totalConfirmedSupport([
    { token_mint: "usdc", amount_atomic: "1000000", status: "confirmed" },
    { token_mint: "usdt", amount_atomic: "2000000", status: "confirmed" },
  ]);
  assert.deepEqual(
    totals.map((t) => [t.tokenMint, t.amountAtomic]),
    [
      ["usdc", 1_000_000n],
      ["usdt", 2_000_000n],
    ],
  );
});

test("an empty payment list has no totals", () => {
  assert.deepEqual(totalConfirmedSupport([]), []);
});

/* -------------------------------------------------------- profile preview */

test("the public preview pluralises honestly", () => {
  assert.deepEqual(publicProfilePreview({ tradeCount: 1, confirmedSupportCount: 0 }), {
    trades: "1 recorded trade",
    support: "0 confirmed support payments",
  });
  assert.deepEqual(publicProfilePreview({ tradeCount: 3, confirmedSupportCount: 2 }), {
    trades: "3 recorded trades",
    support: "2 confirmed support payments",
  });
});
