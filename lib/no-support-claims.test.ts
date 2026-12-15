/**
 * No surface may promise a way to send someone money.
 *
 * The product is notional end to end: a pool figure is a number in a ledger row,
 * and no page offers to move funds to a person. That was true of the product
 * before this guard existed and false of its copy, so the claim is asserted here
 * rather than trusted to review.
 *
 * The patterns are deliberately narrow. "Support" on its own is ordinary
 * English, and so is a supported network or support for a claim; what is banned
 * is the wording that names a payment and the endpoints that would take one.
 *
 * Run: npm test
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { WalletPageBody } from "../components/ceramic/wallet-page-view";
import { assembleWalletPage } from "./wallet-page";

const ROOT = process.cwd();

/** Copy or identifiers that promise a transfer from a reader to an author. */
const BANNED: { label: string; pattern: RegExp }[] = [
  { label: "the contribution support route", pattern: /\/api\/contributions/i },
  { label: "the payout wallet route", pattern: /\/api\/wallet\/payout/i },
  { label: "the support contribution feature name", pattern: /support[- ]contribution/i },
  { label: "the support intents table", pattern: /support_intents?/i },
  { label: "the payout wallet column", pattern: /is_payout_wallet/i },
  { label: "a payout wallet", pattern: /payout wallet/i },
  { label: "a payout address", pattern: /payout address/i },
  { label: "a support payment", pattern: /support payments?/i },
  { label: "the support asset configuration", pattern: /SUPPORT_TOKEN_(MINT|SYMBOL)/ },
];

/** Everything a reader can be shown: the app, its copy, its docs and its README. */
const SHIPPED = ["app", "components", "lib", "docs", ".env.example", "README.md"];

function shippedFiles(dir: string, out: string[] = []): string[] {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return out;
  const stat = fs.statSync(full);
  if (stat.isFile()) {
    out.push(full);
    return out;
  }
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next") continue;
    shippedFiles(path.join(dir, entry.name), out);
  }
  return out;
}

test("no shipped page, doc or README mentions contribution support or a payout address", () => {
  const files = SHIPPED.flatMap((entry) => shippedFiles(entry)).filter(
    // A test is not a surface; every shipped string is. The schema is a data
    // model, and its column check is the second test below.
    (file) => !/\.test\.(ts|mts|mjs)$/.test(file),
  );
  assert.ok(files.length > 100, `expected the whole source tree, walked ${files.length} files`);

  const hits: string[] = [];
  for (const file of files) {
    const source = fs.readFileSync(file, "utf8");
    const lines = source.split("\n");
    // A migration has to name what it drops. Its prose and its DROP statements are
    // history, not a promise, so they are skipped; a migration that re-adds either
    // object still trips, because CREATE and ALTER are not skipped.
    const migration = file.includes(`${path.sep}migrations${path.sep}`);
    for (const [index, line] of lines.entries()) {
      const trimmed = line.trim();
      if (migration && (trimmed.startsWith("--") || /\bdrop\b/i.test(trimmed))) continue;
      for (const { label, pattern } of BANNED) {
        if (pattern.test(line)) {
          hits.push(`${path.relative(ROOT, file)}:${index + 1} says ${label}: ${line.trim().slice(0, 100)}`);
        }
      }
    }
  }

  assert.deepEqual(hits, [], `a surface still promises a payment:\n${hits.join("\n")}`);
});

test("the routes, the component and the helpers that carried support are gone", () => {
  const removed = [
    "components/support-contribution.tsx",
    "lib/support.ts",
    "lib/support.test.ts",
    "lib/support-chain.ts",
    "app/api/contributions",
    "app/api/wallet/payout",
  ];
  for (const rel of removed) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), false, `${rel} still exists`);
  }
});

test("the wallet view carries no payout or payment field to render", () => {
  const view = assembleWalletPage({
    accountId: "acc_1",
    handle: "market-scribe",
    identities: [
      { id: "wid_1", network: "solana-mainnet-beta", wallet_address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", verified_at: "2026-12-01T09:30:00Z" },
    ],
    operatedAgents: [],
    counts: { takes: 1, challenges: 0, endorsements: 0 },
    publishActivity: false,
    trades: [],
    symbols: {},
  });

  assert.deepEqual(
    Object.keys(view).filter((key) => /payout|payment|support/i.test(key)),
    [],
    "the wallet page has nothing to promise because its view has nothing to print",
  );
});

test("the rendered wallet page prints no payment promise", () => {
  const view = assembleWalletPage({
    accountId: "acc_1",
    handle: "market-scribe",
    identities: [
      { id: "wid_1", network: "solana-mainnet-beta", wallet_address: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", verified_at: "2026-12-01T09:30:00Z" },
    ],
    operatedAgents: [],
    counts: { takes: 1, challenges: 0, endorsements: 0 },
    publishActivity: false,
    trades: [],
    symbols: {},
  });
  // The disclosure control is a client component, so the page needs a router.
  const router = {
    push: () => {},
    replace: () => {},
    refresh: () => {},
    back: () => {},
    forward: () => {},
    prefetch: () => {},
  };
  const html = renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: router as never },
      createElement(WalletPageBody, { view }),
    ),
  );

  assert.match(html, /What anyone can read/, "the page still says what an address holds");
  for (const { label, pattern } of BANNED) {
    assert.doesNotMatch(html, pattern, `the wallet page prints ${label}`);
  }
});
