import test from "node:test";
import assert from "node:assert/strict";
import { DEMO_ENGAGEMENT_PLAN, DEMO_GAP_DAYS_AGO, EMBEDDED_DEMO_MARKETS, buildBackdatedDemoSnapshots, isoDaysAgo, checkSeededProse, describeMove, proseBasketOf } from "./seed-timeline";

const FIXED_NOW_MS = Date.parse("2026-12-14T15:30:00.000Z");

test("the embedded fixture covers exactly the one crypto token in the universe", () => {
  // The six tokenized equities are not fixtures: they are seeded from the
  // captured CoinGecko dataset (lib/stock-capture.ts). Only the crypto contrast
  // has an offline fallback, and it must not grow back into a basket of invented
  // tokens beside it.
  assert.deepEqual(Object.keys(EMBEDDED_DEMO_MARKETS), ["jupiter-exchange-solana"]);
  const row = EMBEDDED_DEMO_MARKETS["jupiter-exchange-solana"];
  assert.equal(row.id, "jupiter-exchange-solana");
  assert.equal(row.symbol, "jup");
  assert.ok(
    row.current_price !== null && Number.isFinite(row.current_price) && row.current_price > 0,
    "invalid current_price for the fallback",
  );
});

test("buildBackdatedDemoSnapshots creates ~27 daily snapshots across 30 days with an honest 2-day gap", () => {
  const anchor = EMBEDDED_DEMO_MARKETS["jupiter-exchange-solana"];
  const snaps = buildBackdatedDemoSnapshots("JUP", anchor, FIXED_NOW_MS);

  // 29 historical days (days -29..-1) minus 2 deliberate gap days = 27 snapshots
  assert.equal(snaps.length, 29 - DEMO_GAP_DAYS_AGO.size);

  const daysAgoSet = new Set(snaps.map((s) => s.daysAgo));
  for (const gapDay of DEMO_GAP_DAYS_AGO) {
    assert.equal(daysAgoSet.has(gapDay), false, `gap day -${gapDay} should be omitted`);
  }

  // Strictly ascending timestamps, distinct UTC days, all prior to day 0, positive prices
  const utcDays = new Set<string>();
  let prevMs = -Infinity;
  for (const s of snaps) {
    const ms = Date.parse(s.retrievedAt);
    assert.ok(Number.isFinite(ms), "retrievedAt should be valid ISO");
    assert.ok(ms > prevMs, "snapshots should be strictly ascending in time");
    assert.ok(ms < FIXED_NOW_MS, "backdated snapshots must be strictly before now");
    prevMs = ms;

    const utcDay = s.retrievedAt.slice(0, 10);
    assert.equal(utcDays.has(utcDay), false, `duplicate UTC day ${utcDay}`);
    utcDays.add(utcDay);

    assert.ok(s.priceUsd > 0 && Number.isFinite(s.priceUsd));
    assert.equal(s.payload.current_price, s.priceUsd);
    assert.equal(s.observedAt, s.retrievedAt);
  }
});

test("buildBackdatedDemoSnapshots returns empty array if anchor price is missing or non-positive", () => {
  const anchor = EMBEDDED_DEMO_MARKETS["jupiter-exchange-solana"];
  const broken = { ...anchor, current_price: null };
  assert.deepEqual(buildBackdatedDemoSnapshots("JUP", broken, FIXED_NOW_MS), []);

  const zero = { ...anchor, current_price: 0 };
  assert.deepEqual(buildBackdatedDemoSnapshots("JUP", zero, FIXED_NOW_MS), []);
});

test("DEMO_ENGAGEMENT_PLAN spreads activity across >=3 tokens and multiple UTC days with strict causal ordering", () => {
  const planByKey = new Map(DEMO_ENGAGEMENT_PLAN.map((p) => [p.takeKey, p]));
  const distinctDaysBySym = new Map<string, Set<string>>();

  for (const plan of DEMO_ENGAGEMENT_PLAN) {
    const takeIso = isoDaysAgo(FIXED_NOW_MS, plan.takeDaysAgo);
    const takeMs = Date.parse(takeIso);
    assert.ok(takeMs <= FIXED_NOW_MS, `${plan.takeKey} take timestamp must not be in the future`);

    if (!distinctDaysBySym.has(plan.sym)) distinctDaysBySym.set(plan.sym, new Set());
    distinctDaysBySym.get(plan.sym)!.add(takeIso.slice(0, 10));

    // Fork strictly after parent Take
    if (plan.parentTakeKey) {
      const parent = planByKey.get(plan.parentTakeKey);
      assert.ok(parent, `missing parent ${plan.parentTakeKey} for ${plan.takeKey}`);
      const parentMs = Date.parse(isoDaysAgo(FIXED_NOW_MS, parent.takeDaysAgo));
      assert.ok(
        takeMs > parentMs,
        `fork ${plan.takeKey} (${takeIso}) must be strictly after parent ${plan.parentTakeKey}`,
      );
    }

    // Endorsements strictly after Take and unique per (take, person)
    const seenEndorsers = new Set<number>();
    for (const e of plan.endorsements) {
      assert.equal(
        seenEndorsers.has(e.personIndex),
        false,
        `duplicate endorser ${e.personIndex} on ${plan.takeKey}`,
      );
      seenEndorsers.add(e.personIndex);

      const eIso = isoDaysAgo(FIXED_NOW_MS, e.daysAgo, e.offsetHours ?? 0);
      const eMs = Date.parse(eIso);
      assert.ok(eMs > takeMs, `endorsement on ${plan.takeKey} must be strictly after Take`);
      assert.ok(eMs <= FIXED_NOW_MS, `endorsement on ${plan.takeKey} must not be in the future`);
      distinctDaysBySym.get(plan.sym)!.add(eIso.slice(0, 10));
    }

    // Challenges strictly after Take
    for (const c of plan.challenges) {
      const cIso = isoDaysAgo(FIXED_NOW_MS, c.daysAgo, c.offsetHours ?? 0);
      const cMs = Date.parse(cIso);
      assert.ok(cMs > takeMs, `challenge on ${plan.takeKey} must be strictly after Take`);
      assert.ok(cMs <= FIXED_NOW_MS, `challenge on ${plan.takeKey} must not be in the future`);
      assert.ok(c.body.trim().length > 0, `challenge body on ${plan.takeKey} must be non-empty`);
      distinctDaysBySym.get(plan.sym)!.add(cIso.slice(0, 10));
    }
  }

  // At least 3 of the seeded tokens have multi-day activity
  const multiDayTokens = [...distinctDaysBySym.entries()].filter(([, days]) => days.size >= 3);
  assert.ok(
    multiDayTokens.length >= 3,
    `expected >=3 tokens with multi-day activity, got ${multiDayTokens.length}`,
  );
});

/* --------------------------------- seeded prose must agree with its data */

test("describeMove states the direction the stored number has", () => {
  assert.equal(describeMove(-8.11, "7d"), "down 8.11%");
  assert.equal(describeMove(4.2, "24h"), "up 4.20%");
  assert.equal(describeMove(-0.1194, "7d"), "essentially flat (-0.12%)");
  assert.equal(describeMove(null, "7d"), "an unavailable 7d change");
});

test("a hardcoded price that drifted from the snapshot fails the seed check", () => {
  const problems = checkSeededProse({
    label: "SOL/sol_bull",
    text: "Solana is trading at $56.91 after a week of distribution.",
    own: { price: 57.06, change24h: -1.26, change7d: -5.52 },
    basket: proseBasketOf([
      { current_price: 57.06, price_change_percentage_24h: -1.26, price_change_percentage_7d_in_currency: -5.52 } as never,
    ]),
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /\$56\.91/);
});

test("a movement the stored snapshot contradicts fails the seed check", () => {
  const basket = proseBasketOf([
    { current_price: 0.0414, price_change_percentage_24h: -0.1902, price_change_percentage_7d_in_currency: 0.72 } as never,
  ]);
  const own = { price: 0.0414, change24h: -0.1902, change7d: 0.72 };
  const green = checkSeededProse({ label: "PYTH/pyth_neutral", text: "Pyth is green on the day inside a red basket.", own, basket });
  assert.ok(green.some((p) => /green .* on the day/.test(p)), JSON.stringify(green));

  const flatWeek = { price: 0.156074, change24h: 0.85, change7d: -0.1194 };
  const sharp = checkSeededProse({
    label: "JTO/jto_bear",
    text: "Jito is down sharply over the week with almost no offsetting strength on the day.",
    own: flatWeek,
    basket: proseBasketOf([
      { current_price: 0.156074, price_change_percentage_24h: 0.85, price_change_percentage_7d_in_currency: -0.1194 } as never,
    ]),
  });
  assert.ok(sharp.some((p) => /sharply/.test(p)), JSON.stringify(sharp));
});

test("a body that describes the stored data, or only looks forward, passes", () => {
  const basket = proseBasketOf([
    { current_price: 56.98, price_change_percentage_24h: -1.26, price_change_percentage_7d_in_currency: -5.52 } as never,
  ]);
  const own = { price: 56.98, change24h: -1.26, change7d: -5.52 };
  assert.deepEqual(
    checkSeededProse({
      label: "SOL/sol_bull",
      text: "Solana trades at $56.98, down 1.26% on the day and down 5.52% on the week.",
      own,
      basket,
    }),
    [],
  );
  assert.deepEqual(
    checkSeededProse({
      label: "SOL/sol_fork",
      text: "I am forking Mira's Take because I think the argument is right and the horizon is wrong. This range is accumulation over a longer window.",
      own,
      basket,
    }),
    [],
  );
});

test("a percentage that no stored snapshot contains is rejected", () => {
  const problems = checkSeededProse({
    label: "JUP/jup_bear",
    text: "Jupiter's weekly print was 12.34%, which is a number nobody measured.",
    own: { price: 0.84, change24h: 2.14, change7d: -4.81 },
    basket: proseBasketOf([
      { current_price: 0.84, price_change_percentage_24h: 2.14, price_change_percentage_7d_in_currency: -4.81 } as never,
    ]),
  });
  assert.ok(problems.some((p) => /12\.34%/.test(p)), JSON.stringify(problems));
});

test("a derived figure is accepted only when the seed passes the number it measured", () => {
  // The wrapper basis between two tokens is not one of either snapshot's change
  // fields, so it has to be declared with its measured value. Undeclared, it is
  // just a percentage nobody can check.
  const own = { price: 124.2, change24h: -2.86218, change7d: -6.65445 };
  const basket = proseBasketOf([
    { current_price: 124.2, price_change_percentage_24h: -2.86218, price_change_percentage_7d_in_currency: -6.65445 } as never,
    { current_price: 124.59, price_change_percentage_24h: -2.54417, price_change_percentage_7d_in_currency: -6.27068 } as never,
  ]);
  const text = "NVDAx trades 0.31% below NVDAon at the same capture.";
  const undeclared = checkSeededProse({ label: "NVDAx/basis", text, own, basket });
  assert.ok(
    undeclared.some((p) => /0\.31%/.test(p)),
    `a derived number the seed did not declare must still be rejected: ${JSON.stringify(undeclared)}`,
  );

  const declared = checkSeededProse({
    label: "NVDAx/basis",
    text,
    own,
    basket,
    derived: [{ label: "NVDAx to NVDAon basis", kind: "percent", value: 0.31 }],
  });
  assert.deepEqual(declared, []);

  const wrong = checkSeededProse({
    label: "NVDAx/basis",
    text: "NVDAx trades 0.77% below NVDAon at the same capture.",
    own,
    basket,
    derived: [{ label: "NVDAx to NVDAon basis", kind: "percent", value: 0.31 }],
  });
  assert.ok(wrong.some((p) => /0\.77%/.test(p)), JSON.stringify(wrong));
});

test("a direction word's window is the one its own figure points at", () => {
  // "up 0.54% on the day and down 0.79% on the week" is two claims, and the
  // second one belongs to the week. Measuring from the adverb alone made
  // "on the day" look nearer and produced a false contradiction.
  const own = { price: 0.1559, change24h: 0.54104, change7d: -0.7859 };
  const basket = proseBasketOf([
    { current_price: 0.1559, price_change_percentage_24h: 0.54104, price_change_percentage_7d_in_currency: -0.7859 } as never,
  ]);
  assert.deepEqual(
    checkSeededProse({
      label: "JTO/jto_bear",
      text: "Jito trades at $0.1559, up 0.54% on the day and down 0.79% on the week.",
      own,
      basket,
    }),
    [],
  );
});
