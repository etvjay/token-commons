/**
 * Every state of a wallet sign-in, without a wallet.
 *
 * The flow in `lib/wallet-connect.ts` exists as a state machine so the states that
 * get lied about elsewhere can be asserted directly: no provider, a dismissed
 * request, no signature, a signature the server refused, a session the server did
 * not confirm. The invariant under test throughout is that a connected outcome is
 * only ever built from the session the server returned.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  APP_WALLET_NETWORK,
  classifyCluster,
  clearSessionFlag,
  describeConnectFailure,
  errorText,
  isUserRejection,
  runWalletConnect,
  sessionEndedHref,
  stageLabel,
  type Attempt,
  type ConnectPorts,
  type ConnectStage,
  type SolanaProvider,
} from "./wallet-connect";

const ADDRESS = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const OTHER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";

type Call = "provider" | "connect" | "network" | "challenge" | "sign" | "verify" | "session";

interface Harness {
  ports: ConnectPorts;
  calls: Call[];
  stages: ConnectStage[];
}

function harness(overrides: Partial<ConnectPorts> = {}): Harness {
  const calls: Call[] = [];
  const stages: ConnectStage[] = [];
  const provider = { connect: async () => ({ publicKey: { toString: () => ADDRESS } }), signMessage: async () => ({ signature: new Uint8Array([1]) }) } as unknown as SolanaProvider;

  const ports: ConnectPorts = {
    provider: () => {
      calls.push("provider");
      return provider;
    },
    connect: async () => {
      calls.push("connect");
      return { ok: true, value: ADDRESS } as Attempt<string>;
    },
    network: async () => {
      calls.push("network");
      return "mainnet-beta";
    },
    challenge: async () => {
      calls.push("challenge");
      return { ok: true, value: { nonce: "nonce-1", message: "Token Commons: sign in" } };
    },
    sign: async () => {
      calls.push("sign");
      return { ok: true, value: "signature-1" };
    },
    verify: async () => {
      calls.push("verify");
      return { ok: true, value: { firstRun: false, accountId: "acc_1" } };
    },
    session: async () => {
      calls.push("session");
      return {
        ok: true,
        value: { signedIn: true, accountId: "acc_1", walletAddress: ADDRESS, network: APP_WALLET_NETWORK },
      };
    },
    onStage: (stage) => stages.push(stage),
    ...overrides,
  };

  return { ports, calls, stages };
}

test("a missing provider is its own state, not a dead button", async () => {
  const h = harness({ provider: () => null });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "no_provider");
  assert.equal(outcome.stage, "idle");
  const copy = describeConnectFailure(outcome);
  assert.equal(copy.action, "install", "a visitor with no wallet is told what to install");
  assert.match(copy.body, /Phantom/);
  assert.deepEqual(h.calls, [], "nothing is attempted without a provider");
});

test("a session the server has not confirmed is never a connected state", async () => {
  const h = harness({
    session: async () => ({ ok: true, value: { signedIn: false } }),
  });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "unconfirmed");
  assert.equal(outcome.stage, "confirming");
  assert.match(outcome.detail, /signed-out/);
});

test("a session for a different address does not confirm this one", async () => {
  const h = harness({
    session: async () => ({
      ok: true,
      value: { signedIn: true, accountId: "acc_1", walletAddress: OTHER },
    }),
  });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "unconfirmed");
  assert.match(outcome.detail, new RegExp(OTHER));
});

test("a session with no address cannot confirm an address", async () => {
  const h = harness({
    session: async () => ({ ok: true, value: { signedIn: true, accountId: "acc_1", walletAddress: null } }),
  });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "unconfirmed");
  assert.match(outcome.detail, /no wallet address/);
});

test("a session read that fails is a server error, not a sign-in", async () => {
  const h = harness({
    session: async () => ({ ok: false, kind: "server", detail: "the session check returned 503" }),
  });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "server_error");
  assert.equal(outcome.stage, "confirming");
  assert.equal(describeConnectFailure(outcome).action, "reload");
});

test("a dismissed connection request says so and signs nothing", async () => {
  const h = harness({
    connect: async () => ({ ok: false, kind: "refused", detail: "the connection request was dismissed" }),
  });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "connection_failed");
  assert.match(outcome.detail, /dismissed/);
  assert.equal(h.calls.includes("sign"), false);
  assert.equal(describeConnectFailure(outcome).action, "retry");
});

test("a wallet that returns no public key is a failed connection", async () => {
  const h = harness({ connect: async () => ({ ok: true, value: "  " }) });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "connection_failed");
  assert.match(outcome.detail, /no public key/);
});

test("a wallet on another cluster is asked for nothing", async () => {
  const h = harness({ network: async () => "devnet" });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "wrong_network");
  assert.equal(outcome.detail.includes("devnet"), true);
  assert.equal(h.calls.includes("challenge"), false, "no nonce is consumed");
  assert.equal(h.calls.includes("sign"), false, "nothing is signed");
  assert.equal(describeConnectFailure(outcome).action, "switch_network");
});

test("a provider that reports no cluster is allowed through, and the absence is carried", async () => {
  const h = harness({ network: async () => null });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.reportedNetwork, null);
  assert.equal(h.calls.includes("sign"), true);
});

test("a challenge that does not arrive never reaches the wallet", async () => {
  const h = harness({
    challenge: async () => ({ ok: false, kind: "server", detail: "no challenge was returned (502)" }),
  });
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "challenge_failed");
  assert.equal(h.calls.includes("sign"), false, "the wallet is not asked to sign nothing");
});

test("a refused signature is distinct from a signature the server refused", async () => {
  const refusedSign = await runWalletConnect(
    harness({ sign: async () => ({ ok: false, kind: "refused", detail: "the signature request was dismissed in the wallet" }) })
      .ports,
  );
  assert.equal(refusedSign.ok, false);
  if (!refusedSign.ok) {
    assert.equal(refusedSign.problem, "rejected_signature");
    assert.equal(refusedSign.stage, "signing");
  }

  const verifyCalls: Call[] = [];
  const serverRefusal = await runWalletConnect(
    harness({
      verify: async () => {
        verifyCalls.push("verify");
        return { ok: false, kind: "refused", detail: "verification failed: nonce_mismatch (401)" };
      },
    }).ports,
  );
  assert.equal(serverRefusal.ok, false);
  if (!serverRefusal.ok) {
    assert.equal(serverRefusal.problem, "signature_refused");
    assert.equal(serverRefusal.stage, "verifying");
    assert.match(serverRefusal.detail, /nonce_mismatch/);
    assert.equal(describeConnectFailure(serverRefusal).action, "retry");
  }
  assert.deepEqual(verifyCalls, ["verify"]);
});

test("a verify request that never completed is a server error with its own copy", async () => {
  const outcome = await runWalletConnect(
    harness({ verify: async () => ({ ok: false, kind: "server", detail: "fetch failed" }) }).ports,
  );
  assert.equal(outcome.ok, false);
  if (outcome.ok) return;
  assert.equal(outcome.problem, "server_error");
  assert.equal(outcome.stage, "verifying");
  assert.equal(describeConnectFailure(outcome).action, "retry");
});

test("the happy path returns the server's session and every stage in order", async () => {
  const h = harness();
  const outcome = await runWalletConnect(h.ports);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.firstRun, false);
  assert.equal(outcome.session.walletAddress, ADDRESS);
  assert.equal(outcome.reportedNetwork, "mainnet-beta");
  assert.deepEqual(h.stages, ["connecting", "signing", "verifying", "confirming"]);
  assert.deepEqual(h.calls, ["provider", "connect", "network", "challenge", "sign", "verify", "session"]);
});

test("a first-run account is reported as one, from the server's answer", async () => {
  const outcome = await runWalletConnect(
    harness({ verify: async () => ({ ok: true, value: { firstRun: true } }) }).ports,
  );
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.equal(outcome.firstRun, true);
});

test("the session is read after the signature is verified, never before", async () => {
  const order: string[] = [];
  const h = harness({
    verify: async () => {
      order.push("verify");
      return { ok: true, value: { firstRun: false } };
    },
    session: async () => {
      order.push("session");
      return { ok: true, value: { signedIn: true, walletAddress: ADDRESS } };
    },
  });
  await runWalletConnect(h.ports);
  assert.deepEqual(order, ["verify", "session"]);
});

test("every failure has a label, a headline, a body and an action", async () => {
  const problems = [
    "no_provider",
    "connection_failed",
    "wrong_network",
    "challenge_failed",
    "rejected_signature",
    "signature_refused",
    "server_error",
    "unconfirmed",
  ] as const;
  for (const problem of problems) {
    const copy = describeConnectFailure({ ok: false, problem, stage: "signing", detail: "x" });
    assert.ok(copy.label.length > 0, `${problem} needs a label`);
    assert.ok(copy.headline.length > 0, `${problem} needs a headline`);
    assert.ok(copy.body.length > 20, `${problem} needs a body that explains it`);
    assert.ok(
      ["install", "switch_network", "retry", "reload", "none"].includes(copy.action),
      `${problem} needs an action`,
    );
  }
});

test("a cluster is classified without assuming the provider's spelling", () => {
  assert.equal(classifyCluster("mainnet-beta"), "mainnet");
  assert.equal(classifyCluster("MAINNET"), "mainnet");
  assert.equal(classifyCluster("solana-mainnet-beta"), "mainnet");
  assert.equal(classifyCluster("devnet"), "devnet");
  assert.equal(classifyCluster("solana-devnet"), "devnet");
  assert.equal(classifyCluster("testnet"), "testnet");
  assert.equal(classifyCluster(null), "unknown");
  assert.equal(classifyCluster(""), "unknown");
  assert.equal(classifyCluster("something-else"), "unknown");
});

test("a dismissed request is told apart from a failed one", () => {
  assert.equal(isUserRejection({ code: 4001 }), true);
  assert.equal(isUserRejection(new Error("User rejected the request.")), true);
  assert.equal(isUserRejection(new Error("Request rejected")), true);
  assert.equal(isUserRejection(new Error("insufficient funds")), false);
  assert.equal(isUserRejection(null), false);
  assert.equal(errorText(new Error("boom")), "boom");
  assert.equal(errorText(undefined), "no reason was given");
});

test("a reloaded page is told why it reloaded, without losing its other parameters", () => {
  assert.equal(sessionEndedHref("/wallet"), "/wallet?session=ended");
  assert.equal(sessionEndedHref("/wallet?session=ended"), "/wallet?session=ended");
  assert.equal(sessionEndedHref("/new?token=tok_1"), "/new?token=tok_1&session=ended");
});

test("the reload flag is dropped once a session exists again", () => {
  assert.equal(clearSessionFlag("/wallet?session=ended"), "/wallet");
  assert.equal(clearSessionFlag("/new?token=tok_1&session=ended"), "/new?token=tok_1");
  assert.equal(clearSessionFlag("/wallet"), "/wallet");
});

test("stage labels describe waiting, not progress the page cannot know", () => {
  assert.equal(stageLabel("connecting"), "Waiting for the wallet");
  assert.equal(stageLabel("signing"), "Waiting for a signature");
  assert.equal(stageLabel("verifying"), "Checking the signature");
  assert.equal(stageLabel("confirming"), "Confirming the session");
});
