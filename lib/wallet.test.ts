import assert from "node:assert/strict";
import { test } from "node:test";
import {
  describeTradeStatus,
  explorerTxUrl,
  formatRecordedAmount,
  publicProfilePreview,
  readQuoteAmounts,
} from "./wallet";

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
  assert.equal(formatRecordedAmount(q.outAmount, q.outputDecimals), "–");
  assert.equal(formatRecordedAmount(10n, null), "–");
});

/* -------------------------------------------------------- profile preview */

test("the public preview pluralises honestly", () => {
  assert.deepEqual(publicProfilePreview({ tradeCount: 1 }), { trades: "1 recorded trade" });
  assert.deepEqual(publicProfilePreview({ tradeCount: 3 }), { trades: "3 recorded trades" });
});
