/**
 * The Take page mounts the controls it promises.
 *
 * Two finished features were reported as unreachable twice, by reading and never
 * by a test: the paper position control (the token page's CTA pointed at a
 * section that did not contain it) and the attestation write (the page printed
 * "not attested" with nothing to attest with). A page count cannot catch that
 * class, so these tests assert the two things that can:
 *
 *   1. the rendered Take page carries each control, so deleting the mount turns
 *      a test red;
 *   2. walking the import graph from `app/` reaches both component files, so a
 *      component that exists but no route imports is a failure rather than a
 *      claim in the README.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve as resolvePath } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { TakePageBody } from "../components/ceramic/take-page-view";
import { deriveTakeAttestationPda } from "./attestation";
import { PublicKey } from "@solana/web3.js";
import { assembleTakePage, type TakePageInput } from "./take-page";
import type { PaperPositionWithAuthor } from "./types";

const ROOT = process.cwd();
const NOW = Date.parse("2026-12-15T05:00:00Z");
/** The devnet program the owner confirmed is deployed. Shape only: nothing is signed here. */
const PROGRAM_ID = "GQrGbfY4NYq5xotkrzpm3N5HfkhqoTn2wht3feTTU8KJ";

const stubRouter = {
  push: () => {},
  replace: () => {},
  refresh: () => {},
  back: () => {},
  forward: () => {},
  prefetch: () => {},
};

function paperPosition(over: Partial<PaperPositionWithAuthor> = {}): PaperPositionWithAuthor {
  return {
    id: "pp_1",
    account_id: "acc_2",
    take_id: "take_1",
    direction: "supports",
    entry_price: 0.842,
    entry_at: "2026-12-15T04:10:00Z",
    size_quote_currency: 100,
    status: "open",
    resolved_price: null,
    resolved_at: null,
    author_name: "Sana Iqbal",
    take_title: "JUP is the one token here that trades its own hours",
    token_symbol: "JUP",
    ...over,
  };
}

function takePageInput(over: Partial<TakePageInput> = {}): TakePageInput {
  return {
    take: {
      id: "take_1",
      token_id: "tok_JUP",
      author_type: "human",
      author_id: "acc_1",
      title: "JUP is the one token here that trades its own hours",
      body: "Jupiter trades at $0.842.",
      stance: "bullish",
      horizon_type: "duration",
      horizon_value: "45",
      horizon_at: "2027-01-29T10:51:04Z",
      invalidation_conditions_json: JSON.stringify(["a week of matching session gaps"]),
      forecast_spec_json: JSON.stringify({ metric: "price_usd", operator: ">=", target: 0.97, quote_unit: "USD" }),
      forecast_compiled_json: null,
      baseline_snapshot_id: "snap_1",
      status: "open",
      parent_take_id: null,
      version_of_take_id: null,
      is_demo: false,
      created_at: "2026-12-15T03:35:56Z",
      author_name: "Dele Achebe",
      author_wallet: null,
      token_symbol: "JUP",
      token_name: "Jupiter",
      token_address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      token_network: "solana-mainnet-beta",
      coingecko_id: "jupiter-exchange-solana",
      endorsement_count: 2,
      challenge_count: 0,
      fork_count: 0,
      baseline_price: 0.842,
      baseline_retrieved_at: "2026-12-15T03:35:56Z",
      last_activity_at: "2026-12-15T03:35:56Z",
      agent_name: null,
      agent_operator_name: null,
    },
    evidence: [],
    challenges: [],
    forks: [],
    evaluation: undefined,
    baseline: { priceUsd: 0.842, retrievedAt: "2026-12-15T03:35:56Z" },
    parent: undefined,
    priorVersion: undefined,
    laterRevisions: [],
    ledger: null,
    attestation: null,
    viewer: { accountId: null, endorsed: false, canRespondToChallenges: false },
    market: { priceUsd: 0.1822, retrievedAt: "2026-12-15T04:58:00Z", freshness: "live", provider: "CoinGecko" },
    paper: {
      priceUsd: 0.1822,
      retrievedAt: "2026-12-15T04:58:00Z",
      freshness: "live",
      positions: [],
    },
    nowMs: NOW,
    ...over,
  };
}

const render = (input: TakePageInput) => {
  const view = assembleTakePage(input);
  return renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: stubRouter as never },
      createElement(TakePageBody, { view, series: [], nowMs: NOW }),
    ),
  );
};

/* ------------------------------------------------------- paper positions */

test("the Take page mounts the paper position control the token page links to", () => {
  const html = render(
    takePageInput({
      viewer: { accountId: "acc_1", endorsed: false, canRespondToChallenges: true },
      paper: {
        priceUsd: 0.1822,
        retrievedAt: "2026-12-15T04:58:00Z",
        freshness: "live",
        positions: [paperPosition()],
      },
    }),
  );
  assert.match(html, /id="paper"/, "the fold the token page's CTA points at is not on the page");
  assert.match(html, /Record a paper position on this Take/, "the fold is not named");
  assert.match(html, /data-control="paper-position"/, "the control is not mounted");
  assert.match(html, /Record paper position/, "the control has no action");
  assert.match(html, /Sana Iqbal/, "a recorded position is not listed");
  assert.match(html, /simulation/i, "nothing on the surface says it is a simulation");
});

test("the paper control says it cannot record an entry price when there is no price", () => {
  const html = render(
    takePageInput({
      market: { priceUsd: null, retrievedAt: null, freshness: "unavailable", provider: "CoinGecko" },
      viewer: { accountId: "acc_1", endorsed: false, canRespondToChallenges: true },
      paper: { priceUsd: null, retrievedAt: null, freshness: "unavailable", positions: [] },
    }),
  );
  assert.match(html, /data-control="paper-position"/);
  assert.match(html, /No current price could be read for this token/);
  assert.match(
    html,
    /<button[^>]*disabled=""[^>]*>Record paper position<\/button>/,
    "with no entry price the write has to be refused, not offered",
  );
});

test("the token page's paper CTA and the Take page's fold agree on one anchor", () => {
  const token = readFileSync(join(ROOT, "components/ceramic/token-page-view.tsx"), "utf8");
  assert.match(
    token,
    /href=\{`\/take\/\$\{view\.next\.readTake\.id\}#paper`\}/,
    "the token page links somewhere other than the paper fold",
  );
});

/* --------------------------------------------------------- attestation */

test("the Take page mounts the attestation control for an author who may sign", () => {
  const previous = process.env.TAKE_ATTESTATION_PROGRAM_ID;
  process.env.TAKE_ATTESTATION_PROGRAM_ID = PROGRAM_ID;
  try {
    const html = render(
      takePageInput({
        viewer: { accountId: "acc_1", endorsed: false, canRespondToChallenges: true, canAttest: true },
      }),
    );
    assert.match(html, /data-control="attestation-write"/, "the attest button is not mounted");
    assert.match(html, /Attest this Take on Solana/, "the control has no action");
    assert.match(html, /0\.002 SOL/, "the cost of the write is not stated before signing");

    const pda = deriveTakeAttestationPda("take_1", new PublicKey(PROGRAM_ID))[0].toBase58();
    const view = assembleTakePage(takePageInput());
    assert.equal(view.attestation.programId, PROGRAM_ID);
    assert.equal(view.attestation.pda, pda, "the page names a different account from the one it writes");
    assert.ok(
      html.includes(pda.slice(0, 6)),
      "the address the write lands on is not on the page before anything is signed",
    );
  } finally {
    if (previous === undefined) delete process.env.TAKE_ATTESTATION_PROGRAM_ID;
    else process.env.TAKE_ATTESTATION_PROGRAM_ID = previous;
  }
});

test("a reader who cannot sign is offered no attestation action, and the digest is still printed", () => {
  const previous = process.env.TAKE_ATTESTATION_PROGRAM_ID;
  process.env.TAKE_ATTESTATION_PROGRAM_ID = PROGRAM_ID;
  try {
    const html = render(takePageInput());
    assert.doesNotMatch(html, /data-control="attestation-write"/, "a non-signer is offered a signing control");
    assert.doesNotMatch(html, /Attest this Take on Solana/);
    assert.match(html, /Content hash/, "the digest has to stay readable without the control");
  } finally {
    if (previous === undefined) delete process.env.TAKE_ATTESTATION_PROGRAM_ID;
    else process.env.TAKE_ATTESTATION_PROGRAM_ID = previous;
  }
});

test("with no program configured the page offers no button and says why", () => {
  const previous = process.env.TAKE_ATTESTATION_PROGRAM_ID;
  delete process.env.TAKE_ATTESTATION_PROGRAM_ID;
  try {
    const view = assembleTakePage(
      takePageInput({
        viewer: { accountId: "acc_1", endorsed: false, canRespondToChallenges: true, canAttest: true },
      }),
    );
    assert.equal(view.attestation.programId, null);
    assert.equal(view.attestation.pda, null);
    const html = render(
      takePageInput({
        viewer: { accountId: "acc_1", endorsed: false, canRespondToChallenges: true, canAttest: true },
      }),
    );
    assert.doesNotMatch(html, /Attest this Take on Solana/);
    assert.match(html, /No attestation program is configured on this server/);
  } finally {
    if (previous !== undefined) process.env.TAKE_ATTESTATION_PROGRAM_ID = previous;
  }
});

/* ------------------------------------------------------- in-page anchors */

test("every in-page link on the Take page lands on an id the page renders", () => {
  const html = render(
    takePageInput({
      viewer: { accountId: "acc_1", endorsed: false, canRespondToChallenges: true },
      paper: {
        priceUsd: 0.1822,
        retrievedAt: "2026-12-15T04:58:00Z",
        freshness: "live",
        positions: [paperPosition()],
      },
    }),
  );
  const targets = new Set([...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]));
  assert.ok(targets.size >= 2, "the page carries no in-page links, so this proves nothing");
  for (const target of targets) {
    assert.ok(
      html.includes(`id="${target}"`),
      `href="#${target}" points at an id this page does not render, so the link goes nowhere`,
    );
  }
});

/* --------------------------------------------------------- reachability */

/** Every module an `app/` route can reach through the repository's own imports. */
function reachableFromApp(): Set<string> {
  const roots: string[] = [];
  const collect = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) collect(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) roots.push(full);
    }
  };
  collect(join(ROOT, "app"));

  const resolveModule = (fromFile: string, specifier: string): string | null => {
    let base: string;
    if (specifier.startsWith("@/")) base = join(ROOT, specifier.slice(2));
    else if (specifier.startsWith(".")) base = resolvePath(dirname(fromFile), specifier);
    else return null;
    for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")]) {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    }
    return null;
  };

  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*|require\(\s*)["']([^"']+)["']/g)) {
      const next = resolveModule(file, match[1]);
      if (next && !seen.has(next)) queue.push(next);
    }
  }
  return new Set([...seen].map((f) => relative(ROOT, f)));
}

test("every Take control the product promises is reachable from a route", () => {
  const reachable = reachableFromApp();
  assert.ok(reachable.size > 200, `the walk reached only ${reachable.size} modules, so it proved nothing`);
  for (const control of ["components/paper-positions.tsx", "components/take-attestation-card.tsx"]) {
    assert.ok(
      reachable.has(control),
      `${control} is not reachable from any route, so it is built and shipped to nobody`,
    );
  }
});
