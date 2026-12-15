/**
 * `/wallet`, assembled from stored rows.
 *
 * The page's claim is that everything it prints about an account came from a read
 * of that account's own rows, so what is tested here is the assembly: which row
 * becomes "the address", when a signature has no explorer to link to, and what a
 * signed-out visitor is told.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { assembleWalletPage, type WalletPageInput } from "./wallet-page";

const ADDRESS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SECOND = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const USDC = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
const NOW = Date.parse("2026-12-15T12:00:00Z");

function input(overrides: Partial<WalletPageInput> = {}): WalletPageInput {
  return {
    accountId: "acc_1",
    handle: "market-scribe",
    identities: [
      {
        id: "wid_1",
        network: "solana-mainnet-beta",
        wallet_address: ADDRESS,
        verified_at: "2026-12-01T09:30:00Z",
      },
    ],
    operatedAgents: [],
    counts: { takes: 2, challenges: 0, endorsements: 1 },
    publishActivity: false,
    trades: [],
    symbols: {},
    nowMs: NOW,
    ...overrides,
  };
}

test("a signed-out view has no identity and says so by leaving it null", () => {
  const view = assembleWalletPage({ ...input(), accountId: null, handle: null, identities: [], counts: { takes: 0, challenges: 0, endorsements: 0 } });
  assert.equal(view.signedIn, false);
  assert.equal(view.identity, null);
  assert.equal(view.identities.length, 0);
  assert.equal(view.recordLine, "0 Takes · 0 challenges · 0 endorsements");
});

test("the address described is the first verified identity, with its own clock", () => {
  const view = assembleWalletPage(input());
  assert.equal(view.signedIn, true);
  assert.equal(view.identity?.address, ADDRESS);
  assert.equal(view.identity?.short.startsWith("7xKX"), true);
  assert.match(view.identity?.verifiedLabel ?? "", /2026-12-01/);
  assert.equal(view.recordLine, "2 Takes · 0 challenges · 1 endorsement");
});

test("a verified_at that was not stored is named as absent, not rendered as a date", () => {
  const view = assembleWalletPage(
    input({
      identities: [
        { id: "wid_1", network: "solana-mainnet-beta", wallet_address: ADDRESS, verified_at: null },
      ],
    }),
  );
  assert.equal(view.identity?.verifiedLabel, "no verification time stored");
});

test("a handled account and an unhandled one are distinguishable", () => {
  assert.equal(assembleWalletPage(input()).handle, "market-scribe");
  assert.equal(assembleWalletPage({ ...input(), handle: null }).handle, null);
});

test("a trade without a receipt is a record, never a fill", () => {
  const view = assembleWalletPage(
    input({
      symbols: { [USDC]: "USDC" },
      trades: [
        {
          id: "trd_1",
          action: "buy",
          status: "quoted",
          input_mint: USDC,
          output_mint: "JUPmint",
          quote_json: { inAmount: "1000000", outAmount: "2500000", inputDecimals: 6, outputDecimals: 6 },
          take_id: "take_1",
          token_symbol: "JUP",
          created_at: "2026-12-14T10:00:00Z",
          receipt_signature: null,
        },
      ],
    }),
  );
  const trade = view.trades[0];
  assert.equal(trade.statusLabel, "Quoted");
  assert.equal(trade.settled, false);
  assert.equal(trade.explorer, null);
  assert.match(trade.amountsLabel, /1 USDC/);
  assert.match(trade.amountsLabel, /2.5/);
  assert.equal(trade.takeId, "take_1");
});

test("a trade whose quote lacks amounts prints that absence instead of a number", () => {
  const view = assembleWalletPage(
    input({
      trades: [
        {
          id: "trd_2",
          action: "sell",
          status: "failed",
          input_mint: "JUPmint",
          output_mint: USDC,
          quote_json: {},
          take_id: null,
          token_symbol: "JUP",
          created_at: "2026-12-14T10:00:00Z",
          receipt_signature: "sig-2",
        },
      ],
    }),
  );
  assert.match(view.trades[0].amountsLabel, /amount not recorded/);
  assert.equal(view.trades[0].explorer?.startsWith("https://explorer.solana.com/tx/sig-2"), true);
});

test("the operated agents are carried through in the order the query returned them", () => {
  const view = assembleWalletPage(
    input({
      operatedAgents: [
        { id: "agt_1", name: "Commons Agent", kind: "internal", modelLabel: "GLM-5.3-Flash" },
        { id: "agi_2", name: "someone-else", kind: "external", modelLabel: "self-declared" },
      ],
    }),
  );
  assert.deepEqual(
    view.operatedAgents.map((a) => a.id),
    ["agt_1", "agi_2"],
  );
});
