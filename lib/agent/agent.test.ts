import { test } from "node:test";
import assert from "node:assert/strict";
import { gradeEvidence, toBoundedSnapshot, FRESHNESS_POLICY } from "./snapshot";
import { verifyTake } from "./verify";
import { ModelOutputSchema } from "./types";
import { openAiCompatibleAdapter, resolveChatCompletionsUrl } from "./model";
import { normalizeModelOutput } from "./run";
import { compileAgentForecast, decideOnEvidence, trimEvidence, MAX_EVIDENCE } from "./decide";
import { buildAgentContext } from "./context";
import { consistency } from "../compile-forecast";
import rawJupCapture from "./fixtures/jup-evidence-at-top-level.json";
import type { MarketSnapshotPayload } from "../coingecko";
import type { TokenEvent } from "../types";
import type { PoolContextView } from "../pools";

/**
 * Tests for the two properties the product cannot survive without:
 *   1. a Take is only published when the snapshot can support it;
 *   2. every number in a Take can be read off the stored snapshot.
 *
 * The fixtures below are test inputs, not market data.
 */

const NOW = Date.parse("2026-12-10T12:00:00Z");

function payload(over: Partial<MarketSnapshotPayload> = {}): MarketSnapshotPayload {
  return {
    id: "solana",
    symbol: "SOL",
    name: "Solana",
    current_price: 150.25,
    market_cap: 70_000_000_000,
    market_cap_rank: 5,
    fully_diluted_valuation: 90_000_000_000,
    total_volume: 3_400_000_000,
    high_24h: 156.5,
    low_24h: 148.1,
    price_change_percentage_24h: -3.42,
    price_change_percentage_7d_in_currency: -8.11,
    circulating_supply: 470_000_000,
    total_supply: 590_000_000,
    max_supply: null,
    ath: 294.33,
    ath_change_percentage: -48.9,
    last_updated: "2026-12-10T11:59:00Z",
    ...over,
  } as MarketSnapshotPayload;
}

function snapshot(p: MarketSnapshotPayload | null, retrievedAt = "2026-12-10T11:59:30Z") {
  return toBoundedSnapshot({
    snapshotId: "snap_test",
    tokenId: "tok_test",
    symbol: "SOL",
    name: "Solana",
    network: "solana-mainnet-beta",
    address: "So11111111111111111111111111111111111111112",
    provider: "CoinGecko",
    endpoint: "/coins/markets",
    observedAt: p?.last_updated ?? null,
    retrievedAt,
    payload: p,
  });
}

function take(over: Record<string, unknown> = {}) {
  return ModelOutputSchema.parse({
    decision: "publish",
    take: {
      title: "Both windows down",
      stance: "bearish",
      horizon_days: 14,
      thesis:
        "The price is 150.25 with the 24h change at -3.42% and the 7d change at -8.11%, so the short and weekly windows agree on direction and the claim describes that agreement rather than a cause.",
      invalidation_conditions: ["the windows stop agreeing"],
      forecast: { metric: "price_usd", operator: "<=", expected_move_pct: 8.11, quote_unit: "USD" },
      evidence: [
        { field: "price_change_percentage_24h", note: "short window direction" },
        { field: "price_change_percentage_7d_in_currency", note: "weekly confirmation" },
      ],
      ...over,
    },
  });
}

/* ------------------------------------------------------------- evidence gate */

test("a fresh, complete snapshot is publishable evidence", () => {
  const g = gradeEvidence(snapshot(payload()), FRESHNESS_POLICY, NOW);
  assert.equal(g.verdict, "ok");
});

test("a snapshot older than policy is stale", () => {
  // Retrieved 40 minutes before "now", with a 15 minute policy.
  const s = snapshot(payload(), "2026-12-10T11:20:00Z");
  const g = gradeEvidence(s, FRESHNESS_POLICY, NOW);
  assert.equal(g.verdict, "stale");
  assert.match(g.reason ?? "", /minutes old/);
});

test("a replay judges freshness on the instant it replays, not on the wall clock", () => {
  // The seeded universe is a captured series: replayed today, it carries a
  // retrieval time from the capture. Judged against the wall clock it is stale
  // the moment the demo is reseeded later than the policy window, which would
  // turn every replay into an abstention about the passage of time rather than
  // about the evidence. Replayed on the data's own clock, the same snapshot is
  // eight minutes old — which is what it was.
  const capturedAt = "2026-12-15T03:35:56.000Z";
  // The capture also stamps each quote's own observation time, four minutes earlier.
  const s = snapshot(payload({ last_updated: "2026-12-15T03:34:40.000Z" }), capturedAt);
  const replay = gradeEvidence(s, FRESHNESS_POLICY, Date.parse("2026-12-15T03:44:00.000Z"));
  assert.equal(replay.verdict, "ok");
  assert.equal(
    replay.ageMs,
    9 * 60_000 + 20_000,
    "the age is measured from the replay instant, against the observation it carries",
  );

  const wallClock = gradeEvidence(s, FRESHNESS_POLICY, Date.parse("2026-12-16T03:35:56.000Z"));
  assert.equal(wallClock.verdict, "stale", "and the same row a day later is still stale");
});

test("the replay clock never rewrites what the row says was retrieved", () => {
  const capturedAt = "2026-12-15T03:35:56.000Z";
  const s = snapshot(payload({ last_updated: "2026-12-15T03:34:40.000Z" }), capturedAt);
  const grade = gradeEvidence(s, FRESHNESS_POLICY, Date.parse("2026-12-15T03:44:00.000Z"));
  assert.equal(s.retrievedAt, capturedAt, "the snapshot keeps its own retrieval time");
  assert.equal(grade.verdict, "ok");
});

test("a snapshot with no price is thin", () => {
  const g = gradeEvidence(snapshot(payload({ current_price: null })), FRESHNESS_POLICY, NOW);
  assert.equal(g.verdict, "thin");
  assert.deepEqual(g.requiredMissing, ["current_price"]);
});

test("a snapshot missing a trend window is thin", () => {
  const g = gradeEvidence(
    snapshot(payload({ price_change_percentage_7d_in_currency: null })),
    FRESHNESS_POLICY,
    NOW,
  );
  assert.equal(g.verdict, "thin");
  assert.ok(g.requiredMissing.includes("price_change_percentage_7d_in_currency"));
});

test("a snapshot with volume below the floor is thin", () => {
  const g = gradeEvidence(snapshot(payload({ total_volume: 500 })), FRESHNESS_POLICY, NOW);
  assert.equal(g.verdict, "thin");
  assert.match(g.reason ?? "", /volume/);
});

test("a snapshot carrying no payload at all is thin, never publishable", () => {
  const g = gradeEvidence(snapshot(null), FRESHNESS_POLICY, NOW);
  assert.notEqual(g.verdict, "ok");
});

/* ------------------------------------------------------- numeric verification */

test("a Take whose numbers all trace to the snapshot verifies", () => {
  const out = take();
  const r = verifyTake(out, { snapshot: snapshot(payload()), extraAllowed: [14] });
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  assert.equal(r.evidence.length, 2);
});

test("an invented price is rejected", () => {
  const out = take({ thesis: "The price is 999.99 and everything is fine, the windows agree on direction and this is a long enough thesis to pass the schema minimum length check." });
  const r = verifyTake(out, { snapshot: snapshot(payload()), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "unsupported_numeric"));
  assert.ok(r.problems.some((p) => p.detail.includes("999.99")));
});

test("an arithmetically derived number is rejected", () => {
  // 3.42 + 8.11 = 11.53 is arithmetic on snapshot fields, not a field value.
  const out = take({ thesis: "Adding the two windows gives 11.53 which is a number the snapshot does not contain, and this sentence exists to satisfy the minimum thesis length requirement." });
  const r = verifyTake(out, { snapshot: snapshot(payload()), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.detail.includes("11.53")));
});

test("a correct rounding of a snapshot field is accepted", () => {
  const out = take({ thesis: "The 24h change is -3.4% and the 7d change is -8.1%, so both windows agree on direction and this describes the snapshot rather than inventing a cause for it." });
  const r = verifyTake(out, { snapshot: snapshot(payload()), extraAllowed: [14] });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
});

test("a fabricated event is rejected", () => {
  const out = take({ thesis: "Following the announced partnership the price is 150.25 and the windows agree on direction, which is a description this sentence pads out to meet the schema length floor." });
  const r = verifyTake(out, { snapshot: snapshot(payload()), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "unsupported_event"));
});

test("an invented URL is rejected", () => {
  const out = take({ thesis: "As reported at https://example.com/news the price is 150.25 and both windows agree on direction, which this sentence pads out to a sufficient length for the schema." });
  const r = verifyTake(out, { snapshot: snapshot(payload()), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "unsupported_url"));
});

test("evidence for a field absent from the snapshot is rejected", () => {
  const out = take({
    evidence: [
      { field: "price_change_percentage_24h", note: "short window" },
      { field: "max_supply", note: "supply cap" },
    ],
  });
  const r = verifyTake(out, { snapshot: snapshot(payload()), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "missing_field"));
});

test("a bullish stance with a <= forecast is rejected", () => {
  const out = take({
    stance: "bullish",
    forecast: { metric: "price_usd", operator: "<=", expected_move_pct: 8, quote_unit: "USD" },
  });
  const r = verifyTake(out, { snapshot: snapshot(payload()), extraAllowed: [14] });
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "stance_forecast_mismatch"));
});

test("an abstention without a reason fails the schema", () => {
  const parsed = ModelOutputSchema.safeParse({ decision: "abstain" });
  assert.equal(parsed.success, false);
});

test("a publish decision without a take fails the schema", () => {
  const parsed = ModelOutputSchema.safeParse({ decision: "publish" });
  assert.equal(parsed.success, false);
});

/* ------------------------------------------------ model adapter (fail-closed) */

/**
 * The real model adapter has never been run against a live endpoint here, but
 * its contract with run.ts is testable with a stubbed fetch: a provider that
 * returns garbage, a 4xx, or nothing must make `generate` throw, so run.ts
 * writes a `failed` agent_runs row instead of crashing or publishing. A hung
 * endpoint must also reject rather than hang the run forever.
 */

function stubFetch(impl: (urL: string, init: any) => Promise<any>) {
  const original = globalThis.fetch;
  globalThis.fetch = impl as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

const sampleRequest = { system: "Answer with a single JSON object.", prompt: "give me JSON", allowedNumbers: [] };

test("the adapter throws on a non-2xx endpoint (never returns empty text)", async () => {
  const restore = stubFetch(async () => jsonResponse({ error: "bad" }, 401));
  try {
    const a = openAiCompatibleAdapter({ baseUrl: "https://x/v1", apiKey: "k", model: "m" });
    await assert.rejects(() => a.generate(sampleRequest), /401/);
  } finally {
    restore();
  }
});

test("the adapter throws when the body is not JSON", async () => {
  const restore = stubFetch(async () => ({
    ok: true,
    status: 200,
    json: async () => {
      throw new SyntaxError("Unexpected token <");
    },
    text: async () => "<html>oops</html>",
  }));
  try {
    const a = openAiCompatibleAdapter({ baseUrl: "https://x/v1", apiKey: "k", model: "m" });
    await assert.rejects(() => a.generate(sampleRequest), /Unexpected token/);
  } finally {
    restore();
  }
});

test("the adapter throws when choices/content is missing", async () => {
  const bodies = [
    { choices: [] },
    { choices: [{ message: {} }] },
    { choices: [{ message: { content: null } }] },
    { choices: [{ message: { content: "" } }] },
  ];
  for (const body of bodies) {
    const restore = stubFetch(async () => jsonResponse(body));
    try {
      const a = openAiCompatibleAdapter({ baseUrl: "https://x/v1", apiKey: "k", model: "m" });
      await assert.rejects(() => a.generate(sampleRequest), /no content/, JSON.stringify(body));
    } finally {
      restore();
    }
  }
});

test("the adapter returns content unchanged on success (parsing stays in run.ts)", async () => {
  const payload = '{"decision":"abstain","abstain_reason":"thin"}';
  const restore = stubFetch(async () =>
    jsonResponse({ choices: [{ message: { content: payload } }] }),
  );
  try {
    const a = openAiCompatibleAdapter({ baseUrl: "https://x/v1", apiKey: "k", model: "m" });
    const out = await a.generate(sampleRequest);
    assert.equal(out.text, payload);
    assert.equal(out.adapter, "openai-compatible:m");
    assert.equal(a.isLanguageModel, true);
  } finally {
    restore();
  }
});

test("the adapter aborts a stalled endpoint instead of hanging", async () => {
  const restore = stubFetch(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        const signal: AbortSignal = init.signal;
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  try {
    const a = openAiCompatibleAdapter({ baseUrl: "https://x/v1", apiKey: "k", model: "m", timeoutMs: 50 });
    await assert.rejects(() => a.generate(sampleRequest), /abort|timeout/i);
  } finally {
    restore();
  }
});

test("the request pins temperature 0 and json_object and mentions JSON to the provider", async () => {
  let seen: any = null;
  const restore = stubFetch(async (_url, init) => {
    seen = JSON.parse(init.body);
    return jsonResponse({ choices: [{ message: { content: '{"decision":"abstain","abstain_reason":"x"}' } }] });
  });
  try {
    const a = openAiCompatibleAdapter({ baseUrl: "https://x/v1", apiKey: "k", model: "m" });
    await a.generate(sampleRequest);
    assert.equal(seen.temperature, 0);
    assert.deepEqual(seen.response_format, { type: "json_object" });
    const allText = seen.messages.map((m: any) => m.content).join(" ");
    assert.match(allText, /json/i, "OpenAI rejects json_object when 'JSON' is absent from messages");
  } finally {
    restore();
  }
});

/* ------------------------------------ base URL normalisation (no double path) */

/**
 * The owner configured `AGENT_MODEL_BASE_URL` as the full
 * `.../v1/chat/completions`, and the old adapter interpolated `/chat/completions`
 * onto it, producing `.../chat/completions/chat/completions` -> 404. These pin
 * the exact URL for every shape someone might configure.
 */

test("a canonical /v1 base gets exactly one /chat/completions", () => {
  assert.equal(
    resolveChatCompletionsUrl("https://host.example/v1"),
    "https://host.example/v1/chat/completions",
  );
});

test("a trailing slash on /v1 does not double the slash or the path", () => {
  assert.equal(
    resolveChatCompletionsUrl("https://host.example/v1/"),
    "https://host.example/v1/chat/completions",
  );
});

test("a base that already ends in /chat/completions is not doubled", () => {
  assert.equal(
    resolveChatCompletionsUrl("https://host.example/v1/chat/completions"),
    "https://host.example/v1/chat/completions",
  );
  assert.equal(
    resolveChatCompletionsUrl("https://host.example/v1/chat/completions/"),
    "https://host.example/v1/chat/completions",
  );
});

test("a bare host gets /chat/completions appended", () => {
  assert.equal(
    resolveChatCompletionsUrl("https://host.example"),
    "https://host.example/chat/completions",
  );
});

test("surrounding whitespace is trimmed", () => {
  assert.equal(
    resolveChatCompletionsUrl("  https://host.example/v1/  "),
    "https://host.example/v1/chat/completions",
  );
});

test("the adapter actually requests the normalised URL for a full-path base", async () => {
  let seenUrl = "";
  const restore = stubFetch(async (url) => {
    seenUrl = String(url);
    return jsonResponse({ choices: [{ message: { content: '{"decision":"abstain","abstain_reason":"x"}' } }] });
  });
  try {
    const a = openAiCompatibleAdapter({
      baseUrl: "https://api.tokenfactory.example/v1/chat/completions",
      apiKey: "k",
      model: "m",
    });
    await a.generate(sampleRequest);
    assert.equal(seenUrl, "https://api.tokenfactory.example/v1/chat/completions");
  } finally {
    restore();
  }
});

/* ------------------------------- verifier: signed prose and window labels */

/**
 * The live model writes a negative change as "down 4.46%", not "-4.4629%".
 * These tests pin that honest prose verifies, contradictory prose does not, and
 * that window words ("24-hour", "7 days") are never mistaken for claims.
 */

function solSnapshot() {
  return snapshot(
    payload({
      current_price: 59.07,
      high_24h: 62.1,
      low_24h: 59.03,
      price_change_percentage_24h: -4.46293,
      price_change_percentage_7d_in_currency: -12.7657,
      ath_change_percentage: -79.86119,
    }),
  );
}

/** A publish-shaped Take with a supplied thesis; forecast/evidence are valid. */
function solTake(thesis: string) {
  return ModelOutputSchema.parse({
    decision: "publish",
    take: {
      title: "SOL under selling pressure",
      stance: "bearish",
      horizon_days: 14,
      thesis,
      invalidation_conditions: ["the 24h and 7d windows stop agreeing"],
      forecast: { metric: "price_usd", operator: "<=", expected_move_pct: 12.76, quote_unit: "USD" },
      evidence: [
        { field: "price_change_percentage_24h", note: "short window direction" },
        { field: "price_change_percentage_7d_in_currency", note: "weekly confirmation" },
      ],
    },
  });
}

test("honest negative-magnitude prose verifies (down X% for a negative field)", () => {
  const thesis =
    "SOL is under sustained selling pressure: at $59.07 it is down 4.4629% over 24h and 12.7657% over the week, and the price sits just above the 24h low of $59.03, with the token 79.8612% below its all-time high." +
    " The 24-hour window and the 7-day window both point lower, so the direction is supported by the retrieved snapshot.";
  const r = verifyTake(solTake(thesis), { snapshot: solSnapshot(), extraAllowed: [14] });
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
});

test("the exact signed value is still accepted", () => {
  const r = verifyTake(
    solTake("The 24h change is -4.4629% and the 7d change is -12.7657%, both negative, and the price is $59.07."),
    { snapshot: solSnapshot(), extraAllowed: [14] },
  );
  assert.equal(r.ok, true, JSON.stringify(r.problems));
});

test("contradictory direction is rejected: 'up X%' against a negative field", () => {
  // 4.4629 and 12.7657 are magnitudes of negative fields; saying "up" is a lie.
  const r = verifyTake(
    solTake("SOL rose 4.4629% over 24h and is up 12.7657% on the week, with the price at $59.07."),
    { snapshot: solSnapshot(), extraAllowed: [14] },
  );
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "unsupported_numeric"));
});

test("'up X%' is accepted when the field is actually positive", () => {
  const r = verifyTake(
    take({ thesis: "The 24h change is up 3.42% and the 7d change is up 8.11%, so both windows point higher for this asset." }),
    { snapshot: snapshot(payload()), extraAllowed: [14] },
  );
  // payload() has -3.42 / -8.11, so "up" is a lie -> must fail.
  assert.equal(r.ok, false);
});

test("each window phrase form is ignored, not treated as a claim", () => {
  for (const phrase of [
    "the 24-hour change",
    "over 24 hours",
    "the 7-day decline",
    "over 7 days",
    "the 30-day trend",
    "within 1 hour",
  ]) {
    const r = verifyTake(
      solTake(`The price is $59.07 and ${phrase} is described here without any invented quantity at all.`),
      { snapshot: solSnapshot(), extraAllowed: [14] },
    );
    assert.equal(r.ok, true, `${phrase} -> ${JSON.stringify(r.problems)}`);
  }
});

test("a genuine fabricated number is still rejected", () => {
  const r = verifyTake(
    solTake("The price is $59.07 but volume printed $99.99B today, and the 24h change is down 4.4629%."),
    { snapshot: solSnapshot(), extraAllowed: [14] },
  );
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.code === "unsupported_numeric"));
});

test("a wall-clock number far from a direction word is not granted magnitude leniency", () => {
  // 12.7657 with no direction word nearby: undirected, so a negative field does
  // not accept the bare magnitude.
  const r = verifyTake(
    solTake("A table of figures follows and the value 12.7657 appears with neither sign nor direction words anywhere near it in this long sentence."),
    { snapshot: solSnapshot(), extraAllowed: [14] },
  );
  assert.equal(r.ok, false);
});

test("the timeout is configurable and defaults above reasoning-model needs", async () => {
  // 180s: a live SOL run was aborted at the previous 120s ceiling, and the
  // prompt is now longer to read. Verified by reading the source contract.
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./model.ts", import.meta.url), "utf8");
  assert.match(src, /DEFAULT_MODEL_TIMEOUT_MS\s*=\s*180_000/);
  assert.match(src, /AGENT_MODEL_TIMEOUT_MS/);
});

/* ------------------------------ prompt/schema: reasoning-model realities */

test("a long, honest abstention reason (>400 chars) passes the schema", () => {
  const long = "The snapshot shows the 24h and 7d windows disagreeing on direction: the daily change is positive while the weekly change is negative, so no single directional claim is supported by these fields. ".repeat(3).slice(0, 900);
  assert.ok(long.length > 400);
  const parsed = ModelOutputSchema.safeParse({ decision: "abstain", abstain_reason: long });
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? [] : parsed.error.issues));
});

test("an abstention reason is a log field: capped at 4000, truncated not rejected", () => {
  const ok = "x".repeat(4000);
  assert.equal(ModelOutputSchema.safeParse({ decision: "abstain", abstain_reason: ok }).success, true);

  // A longer reason is truncated by the normaliser so the run still records an
  // honest abstention instead of failing on a character count.
  const long = "This evidence is thin. ".repeat(400);
  assert.ok(long.length > 4000);
  const normalised = normalizeModelOutput({ decision: "abstain", abstain_reason: long }) as {
    abstain_reason: string;
  };
  assert.ok(normalised.abstain_reason.length <= 4000);
  assert.ok(normalised.abstain_reason.endsWith("…"));
  assert.equal(ModelOutputSchema.safeParse(normalised).success, true);
});

test("a direction word at the head of the clause still governs the number", () => {
  // Real GLM phrasing: the direction is separated from the figure by a clause.
  const thesis =
    "SOL extended its decline, and momentum deteriorated over the past week with the weekly figure reaching 12.7657% while the daily move was 4.4629% and the price held at $59.07.";
  const r = verifyTake(solTake(thesis), { snapshot: solSnapshot(), extraAllowed: [14] });
  assert.equal(r.ok, true, JSON.stringify(r.problems));
});

test("the system prompt tells the model to preserve the sign or add a direction", () => {
  return import("./prompt").then(({ AGENT_SYSTEM_PROMPT }) => {
    assert.match(AGENT_SYSTEM_PROMPT, /including any minus sign/i);
    assert.match(AGENT_SYSTEM_PROMPT, /direction word/i);
  });
});

/* --------------------- abstain without a reason, and window words mid-phrase */

test("an abstain with an empty reason is normalised, not failed", () => {
  const normalised = normalizeModelOutput({ decision: "abstain", abstain_reason: "" });
  assert.deepEqual(normalised, {
    decision: "abstain",
    abstain_reason: "model abstained without stating a reason",
  });
  // And it now passes the schema, so the run ends "abstained", never "failed".
  const parsed = ModelOutputSchema.safeParse(normalised);
  assert.equal(parsed.success, true, JSON.stringify(parsed.success ? [] : parsed.error.issues));
});

test("a missing abstain_reason is normalised too", () => {
  const normalised = normalizeModelOutput({ decision: "abstain" }) as { abstain_reason: string };
  assert.equal(normalised.abstain_reason, "model abstained without stating a reason");
});

test("normalisation leaves a real abstain reason and a complete publish untouched", () => {
  assert.deepEqual(normalizeModelOutput({ decision: "abstain", abstain_reason: "thin" }), {
    decision: "abstain",
    abstain_reason: "thin",
  });
  const publish = {
    decision: "publish",
    take: {
      title: "x",
      horizon_days: 14,
      invalidation_conditions: ["the windows stop agreeing"],
      forecast: { expected_move_pct: 5 },
      evidence: [{ field: "price_change_percentage_24h", note: "daily" }],
    },
  };
  assert.deepEqual(normalizeModelOutput(publish), publish);
});

test("'7 trading days' and 'the past 7 sessions' are window labels, not claims", () => {
  for (const phrase of [
    "over 7 trading days",
    "across the past 7 sessions",
    "within 30 calendar days",
    "during 1 rolling week",
    "over the last 7 days",
  ]) {
    const r = verifyTake(
      solTake(`The instrument is quoted at $59.07 and ${phrase} the direction is described here without any invented quantity.`),
      { snapshot: solSnapshot(), extraAllowed: [14] },
    );
    assert.equal(r.ok, true, `${phrase} -> ${JSON.stringify(r.problems)}`);
  }
});

test("bare counts are ordinary prose; a precise invented figure in the same sentence is not", () => {
  // A count cannot be a falsified measurement: "top 100", "24 of 30", "100%".
  const counts = verifyTake(
    solTake("The top 100 holders control a large share and 24 of 30 tracked pairs traded, with the price at $59.07."),
    { snapshot: solSnapshot(), extraAllowed: [14] },
  );
  assert.deepEqual(counts.problems, []);

  // A decimal or currency figure still has to trace to the snapshot.
  const precise = verifyTake(
    solTake("The top 100 holders control the float, and volume printed $99.99B today at a price of $59.07."),
    { snapshot: solSnapshot(), extraAllowed: [14] },
  );
  assert.equal(precise.ok, false);
  assert.ok(precise.problems.some((p) => p.detail.includes("99.99")));
});

/* -------------------- the empty/zero class, on the real schema + normaliser */

const completeTake = {
  title: "SOL under pressure",
  stance: "bearish",
  horizon_days: 14,
  thesis:
    "SOL is down 4.46% today and 12.76% over the week, and both windows agree so the direction is supported by the values in the snapshot.",
  invalidation_conditions: ["the windows stop agreeing"],
  forecast: { metric: "price_usd", operator: "<=", expected_move_pct: 12.76, quote_unit: "USD" },
  evidence: [
    { field: "price_change_percentage_24h", note: "daily" },
    { field: "price_change_percentage_7d_in_currency", note: "weekly" },
  ],
};

function parsed(raw: unknown) {
  return ModelOutputSchema.safeParse(normalizeModelOutput(raw));
}

test("publish with an empty-string abstain_reason passes (optional empty == absent)", () => {
  const r = parsed({ decision: "publish", abstain_reason: "", take: completeTake });
  assert.equal(r.success, true, JSON.stringify(r.success ? [] : r.error.issues));
});

test("publish with expected_move_pct 0 becomes an abstention", () => {
  const n = normalizeModelOutput({
    decision: "publish",
    take: { ...completeTake, forecast: { ...completeTake.forecast, expected_move_pct: 0 } },
  }) as { decision: string; abstain_reason: string };
  assert.equal(n.decision, "abstain");
  assert.match(n.abstain_reason, /zero expected move/);
  assert.equal(parsed({ decision: "publish", take: { ...completeTake, forecast: { ...completeTake.forecast, expected_move_pct: 0 } } }).success, true);
});

test("an optional field set to null is treated as absent, not invalid", () => {
  assert.equal(parsed({ decision: "publish", confidence: null, take: completeTake }).success, true);
});

test("a zero/negative/non-integer horizon is cleaned, not failed", () => {
  for (const h of [0, -3, 14.6]) {
    const r = parsed({ decision: "publish", take: { ...completeTake, horizon_days: h } });
    assert.equal(r.success, true, `horizon ${h}: ${JSON.stringify(r.success ? [] : r.error.issues)}`);
  }
});

test("empty invalidation conditions become an abstention, not a run failure", () => {
  const n = normalizeModelOutput({
    decision: "publish",
    take: { ...completeTake, invalidation_conditions: ["", "  "] },
  }) as { decision: string; abstain_reason: string };
  assert.equal(n.decision, "abstain");
  assert.match(n.abstain_reason, /invalidation/);
});

test("an empty evidence note names the fact it cites, in words, not fabricated", () => {
  const n = normalizeModelOutput({
    decision: "publish",
    take: { ...completeTake, evidence: [{ field: "price_change_percentage_24h", note: "" }, { field: "price_change_percentage_7d_in_currency", note: "" }] },
  }) as { take: { evidence: { field: string; note: string }[] } };
  assert.equal(n.take.evidence[0].note, "cites the 24h change");
  assert.equal(n.take.evidence[1].note, "cites the 7d change");
  assert.equal(parsed({ decision: "publish", take: { ...completeTake, evidence: [{ field: "price_change_percentage_24h", note: "" }, { field: "price_change_percentage_7d_in_currency", note: "" }] } }).success, true);
});

test("a column name the model copied into its prose is rewritten to the words the prompt printed", () => {
  const n = normalizeModelOutput({
    decision: "publish",
    take: {
      ...completeTake,
      title: "price_change_percentage_24h turns up",
      thesis:
        "The price_change_percentage_24h reads -3.42% while price_change_percentage_7d_in_currency agrees, and range_position_pct puts price near the top of the day.",
      invalidation_conditions: ["price_change_percentage_24h turns positive"],
      evidence: [{ field: "price_change_percentage_24h", note: "the daily window" }],
    },
  }) as { take: { title: string; thesis: string; invalidation_conditions: string[] } };
  const prose = [n.take.title, n.take.thesis, ...n.take.invalidation_conditions].join(" ");
  assert.equal(/[a-z]+_[a-z0-9_]+/i.test(prose), false, prose);
  assert.match(n.take.thesis, /24h change reads -3\.42%/);
  assert.match(n.take.thesis, /7d change agrees/);
  assert.match(n.take.thesis, /position in the 24h range/);
});

test("a prose rewrite never touches the evidence field a program reads", () => {
  const n = normalizeModelOutput({
    decision: "publish",
    take: {
      ...completeTake,
      evidence: [{ field: "price_change_percentage_24h", note: "the printed 24h change" }],
    },
  }) as { take: { evidence: { field: string; note: string }[] } };
  assert.equal(n.take.evidence[0].field, "price_change_percentage_24h");
});

test("a genuinely invalid publish is still rejected: unknown evidence field", () => {
  const r = parsed({
    decision: "publish",
    take: { ...completeTake, evidence: [{ field: "made_up_field", note: "x" }, { field: "price_change_percentage_24h", note: "y" }] },
  });
  assert.equal(r.success, false);
});

test("a genuinely invalid publish is still rejected: no take", () => {
  assert.equal(parsed({ decision: "publish" }).success, false);
});

test("an out-of-range confidence is dropped, not failed", () => {
  const n = normalizeModelOutput({ decision: "publish", confidence: 75, take: completeTake }) as Record<string, unknown>;
  assert.equal(n.confidence, undefined);
  assert.equal(parsed({ decision: "publish", confidence: 75, take: completeTake }).success, true);
});

/* ------------------------------- evidence placed beside the take (#53) */

/**
 * A real model reply, not a mock.
 *
 * Captured 14 Dec 2026 with `AGENT_DEBUG_RAW=1` from a live run against a real
 * openai-compatible model over a live seeded database, on the JUP token. The
 * model published a correct bearish Take but put its six-item `evidence` array
 * as a sibling of `take` instead of inside it, so the run recorded "model
 * published without evidence"; the same model nested the array correctly on SOL
 * in the same session. The capture is byte-identical to the handoff at
 * captain drive `handoffs/tc/agent-fixtures/jup-evidence-at-top-level.json`.
 *
 * In this capture `invalidation_conditions` and `forecast` are already inside
 * `take`, so nothing else is mis-placed to reconcile here.
 */
function jupCapture(): Record<string, unknown> {
  return JSON.parse(JSON.stringify(rawJupCapture)) as Record<string, unknown>;
}

/** The snapshot the capture cites, rebuilt from its own quoted numbers. */
function jupSnapshot() {
  return toBoundedSnapshot({
    snapshotId: "snap_jup_capture",
    tokenId: "tok_jup",
    symbol: "JUP",
    name: "Jupiter",
    network: "solana-mainnet-beta",
    address: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    provider: "CoinGecko",
    endpoint: "/coins/markets",
    observedAt: "2026-12-14T19:00:00Z",
    retrievedAt: "2026-12-14T19:00:20Z",
    // Market cap 645,019,652 over 3,319,369,204.37 circulating implies
    // 0.1943199 (and FDV 1,333,323,491 over 6,861,485,413.195 agrees), which is
    // the price the capture's thesis and 24h range describe.
    payload: payload({
      id: "jupiter-exchange-solana",
      symbol: "JUP",
      name: "Jupiter",
      current_price: 0.19432,
      market_cap: 645_019_652,
      fully_diluted_valuation: 1_333_323_491,
      // 30,186,920 / 645,019,652 derives the 0.0468 volume_to_market_cap the
      // capture's invalidation conditions quote.
      total_volume: 30_186_920,
      high_24h: 0.203655,
      low_24h: 0.194418,
      price_change_percentage_24h: -3.3255,
      price_change_percentage_7d_in_currency: -3.4568,
      circulating_supply: 3_319_369_204.37,
      total_supply: 6_861_485_413.195,
      max_supply: null,
      ath: 4.65,
      ath_change_percentage: -95.8,
      last_updated: "2026-12-14T19:00:00Z",
    }),
  });
}

test("a take whose evidence sits beside it publishes with all six citations", () => {
  const parsedOut = ModelOutputSchema.safeParse(normalizeModelOutput(jupCapture()));
  assert.equal(parsedOut.success, true, JSON.stringify(parsedOut.success ? [] : parsedOut.error.issues));
  if (!parsedOut.success) return;
  assert.equal(parsedOut.data.decision, "publish");
  assert.equal(parsedOut.data.take?.evidence.length, 6);
});

test("evidence placed beside the take compiles to a bearish target below the base", () => {
  const out = ModelOutputSchema.parse(normalizeModelOutput(jupCapture()));
  const base = jupSnapshot().numbers.current_price!;
  const compilation = compileAgentForecast(out.take!.forecast!, out.take!.horizon_days, jupSnapshot());
  assert.equal(compilation.ok, true, compilation.ok ? "" : compilation.detail);
  if (!compilation.ok) return;
  assert.equal(compilation.compiled.metricId, "price_usd");
  assert.equal(compilation.compiled.operator, "<=");
  assert.ok(
    (compilation.compiled.target ?? 0) < base,
    `target ${compilation.compiled.target} must sit below the base price ${base}`,
  );
  assert.equal(consistency(compilation.compiled, "bearish"), "consistent");
});

test("evidence inside the take and beside it normalise identically", () => {
  const beside = jupCapture();
  const inside = jupCapture();
  const innerTake = inside.take as Record<string, unknown>;
  inside.take = { ...innerTake, evidence: inside.evidence };
  delete inside.evidence;

  assert.deepEqual(
    ModelOutputSchema.parse(normalizeModelOutput(beside)),
    ModelOutputSchema.parse(normalizeModelOutput(inside)),
  );
});

test("a take with evidence in neither location still abstains", () => {
  const nowhere = jupCapture();
  delete nowhere.evidence;
  const n = normalizeModelOutput(nowhere) as { decision: string; abstain_reason: string };
  assert.equal(n.decision, "abstain");
  assert.match(n.abstain_reason, /published without evidence/);
});

test("a top-level evidence array of non-objects is not hoisted", () => {
  const bogus = jupCapture();
  bogus.evidence = ["6 items", "not citations"];
  const n = normalizeModelOutput(bogus) as { decision: string; abstain_reason: string };
  assert.equal(n.decision, "abstain");
  assert.match(n.abstain_reason, /published without evidence/);
});

/**
 * The context the capture cites, rebuilt from its own evidence notes: the
 * Defiant headline of 2026-12-12 (`news_1`), the Meteora JUP/SOL pool at
 * $1,345,907 reserve / $497,407 24h volume (`pool_1`), and Sana Iqbal's
 * fee-revenue Take (`take_1`). `derived_2` is the pct-from-24h-low fact.
 */
function jupContext() {
  const headline: TokenEvent = {
    id: "evt_phoenix",
    token_id: "tok_jup",
    event_type: "protocol_update",
    title: "Phoenix Overtakes Jupiter in Solana Perps Open Interest",
    summary: null,
    source_provider: "The Defiant",
    source_ref: "thedefiant:phoenix-overtakes-jupiter",
    source_url: "https://thedefiant.io/news/phoenix-overtakes-jupiter",
    occurred_at: null,
    published_at: "2026-12-12T09:00:00Z",
    retrieved_at: "2026-12-14T09:00:00Z",
    payload_json: null,
    matched_by: "rules",
    is_demo: false,
  };
  const pool: PoolContextView = {
    provider: "GeckoTerminal",
    sourceEndpoint: "/onchain/networks/solana/tokens/x/pools",
    freshness: "cached",
    retrievedAt: "2026-12-14T18:55:00Z",
    deepestPool: null,
    pools: [
      {
        poolAddress: "pool_meteora_jup_sol",
        poolName: "JUP / SOL",
        dex: "Meteora",
        reserveInUsd: 1_345_907,
        volume24hUsd: 497_407,
        observedAt: "2026-12-14T18:50:00Z",
      },
    ],
    error: null,
  };
  const rivalTakes = [
    {
      id: "take_sana",
      author_name: "Sana Iqbal",
      agent_name: null,
      stance: "bearish",
      title: "Fee revenue never reaches the holder",
      body: "The fee switch routes revenue to the treasury rather than to holders of the token, so the token captures none of the protocol's growth.",
      created_at: "2026-12-11T10:00:00Z",
      horizon_at: "2026-12-25T10:00:00Z",
      compiledForecast: null,
    },
  ];
  return buildAgentContext({
    snapshot: jupSnapshot(),
    events: [headline],
    pool,
    rivalTakes: rivalTakes as never,
  });
}

/** The capture with two extra, distinct citations at the top level (eight). */
function jupCaptureWithEightCitations(): Record<string, unknown> {
  const eight = jupCapture();
  const evidence = eight.evidence as Record<string, unknown>[];
  eight.evidence = [
    ...evidence,
    { field: "high_24h", note: "the 24h high the invalidation conditions name" },
    { field: "low_24h", note: "the 24h low the snapshot prints against" },
  ];
  return eight;
}

function stubRaw(text: string) {
  return {
    label: "stub",
    isLanguageModel: false,
    async generate() {
      return { text, adapter: "stub", latencyMs: 0 };
    },
  };
}

test("a placed eight-citation array is trimmed to six, not failed by the schema", () => {
  const trimmed = trimEvidence(jupCaptureWithEightCitations());
  assert.equal(trimmed.dropped, 8 - MAX_EVIDENCE);
  const value = trimmed.value as Record<string, unknown>;
  assert.equal(value.evidence, undefined, "the array is reconciled, not left beside the take");
  assert.equal((value.take as { evidence: unknown[] }).evidence.length, MAX_EVIDENCE);

  const parsedOut = ModelOutputSchema.safeParse(normalizeModelOutput(value));
  assert.equal(parsedOut.success, true, JSON.stringify(parsedOut.success ? [] : parsedOut.error.issues));
});

test("the loop trims a placed eight-citation array, logs it, and publishes six", async () => {
  const outcome = await decideOnEvidence({
    snapshot: jupSnapshot(),
    context: jupContext(),
    adapter: stubRaw(JSON.stringify(jupCaptureWithEightCitations())) as never,
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
  assert.deepEqual(outcome.problems, []);
  assert.equal(outcome.attempts, 1, "a mechanical trim must not consume a second attempt");
  assert.equal(outcome.evidence.length, MAX_EVIDENCE);
  const trimLog = outcome.attemptsLog.find((a) => a.outcome === "evidence_trimmed");
  assert.ok(trimLog, JSON.stringify(outcome.attemptsLog));
  assert.match(trimLog?.detail ?? "", /6 most specific of 8/);
});

test("the untouched six-citation capture publishes end to end in one attempt", async () => {
  const outcome = await decideOnEvidence({
    snapshot: jupSnapshot(),
    context: jupContext(),
    adapter: stubRaw(JSON.stringify(jupCapture())) as never,
  });
  assert.equal(outcome.status, "published", JSON.stringify(outcome.problems));
  assert.equal(outcome.attempts, 1);
  assert.equal(outcome.evidence.length, 6);
  assert.ok(outcome.take?.compiled, "the published Take must carry a compiled predicate");
  assert.equal(outcome.take!.compiled!.operator, "<=");
});
