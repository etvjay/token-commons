/**
 * The mobile wallet path, tested where it can be tested.
 *
 * A phone in a normal browser has no injected provider, and no extension will
 * ever appear there. The fix is a universal link into the wallet's own browser.
 * Three things are decidable without a phone, and each has a case here:
 *
 *   - whether a user agent is a phone (including the iPad that reports a Mac);
 *   - the exact universal link, URL-encoded, for both wallets;
 *   - which of the three plans a browser gets, where an injected provider always
 *     wins.
 *
 * What these tests cannot tell you is that Phantom opens the URL on a real
 * device. That needs a real phone and a real wallet, and the handoff says so.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  MOBILE_SESSION_NOTE,
  connectPlan,
  deviceKind,
  walletBrowserLinks,
  walletBrowserTarget,
  walletBrowserUrl,
} from "./wallet-connect";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const ANDROID =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const IPAD_DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const DESKTOP =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const DAPP = "https://tc.example/new?token=tok_1";

test("phones are recognised from the user agent", () => {
  assert.equal(deviceKind(IPHONE), "mobile");
  assert.equal(deviceKind(ANDROID), "mobile");
  assert.equal(deviceKind(DESKTOP), "desktop");
  assert.equal(deviceKind(null), "desktop");
  assert.equal(deviceKind(""), "desktop");
});

test("an iPad that reports a Mac is a phone only when it also reports touch", () => {
  assert.equal(deviceKind(IPAD_DESKTOP_UA, 5), "mobile");
  assert.equal(deviceKind(IPAD_DESKTOP_UA, 0), "desktop");
  // A touchscreen Windows laptop is still a desktop browser, and the install
  // link there leads somewhere real.
  assert.equal(
    deviceKind(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      10,
    ),
    "desktop",
  );
});

test("the target keeps its query and drops its fragment", () => {
  assert.equal(walletBrowserTarget("https://tc.example/new?token=tok_1"), "https://tc.example/new?token=tok_1");
  assert.equal(walletBrowserTarget("https://tc.example/take/take_1#verdict"), "https://tc.example/take/take_1");
});

test("the Phantom universal link encodes the dapp URL and its own ref", () => {
  assert.equal(
    walletBrowserUrl("phantom", DAPP),
    "https://phantom.app/ul/browse/https%3A%2F%2Ftc.example%2Fnew%3Ftoken%3Dtok_1?ref=https%3A%2F%2Ftc.example",
  );
});

test("the Solflare universal link uses its own browse path", () => {
  assert.equal(
    walletBrowserUrl("solflare", DAPP),
    "https://solflare.com/ul/v1/browse/https%3A%2F%2Ftc.example%2Fnew%3Ftoken%3Dtok_1?ref=https%3A%2F%2Ftc.example",
  );
});

test("a wallet browser link is only ever built for an http page", () => {
  assert.throws(() => walletBrowserUrl("phantom", "javascript:alert(1)"), /http/);
});

test("both wallets are offered, and nothing else", () => {
  const links = walletBrowserLinks(DAPP);
  assert.deepEqual(
    links.map((link) => link.id),
    ["phantom", "solflare"],
  );
  for (const link of links) {
    assert.match(link.href, /^https:\/\//);
    assert.ok(link.label.length > 0);
  }
});

test("an injected provider wins on any device", () => {
  for (const userAgent of [IPHONE, ANDROID, DESKTOP]) {
    assert.deepEqual(
      connectPlan({ hasProvider: true, userAgent, dappUrl: DAPP }),
      { kind: "injected" },
      "a provider that can sign now is always the first answer",
    );
  }
});

test("a phone with no provider is offered a wallet browser, never an install link", () => {
  for (const userAgent of [IPHONE, ANDROID]) {
    const plan = connectPlan({ hasProvider: false, userAgent, dappUrl: DAPP });
    assert.equal(plan.kind, "wallet_browser");
    if (plan.kind !== "wallet_browser") return;
    assert.equal(plan.links.length, 2);
    assert.match(plan.links[0].href, /^https:\/\/phantom\.app\/ul\/browse\//);
  }
});

test("a desktop with no provider keeps the install link it had", () => {
  const plan = connectPlan({ hasProvider: false, userAgent: DESKTOP, dappUrl: DAPP });
  assert.equal(plan.kind, "install");
  if (plan.kind !== "install") return;
  assert.equal(plan.url, "https://phantom.app/download");
});

test("the session note says where the session lives and what it cannot do", () => {
  assert.match(MOBILE_SESSION_NOTE, /30 days/);
  assert.match(MOBILE_SESSION_NOTE, /cookie jar/);
  assert.match(MOBILE_SESSION_NOTE, /still ask you to sign in/);
});
