import type { Stance } from "./types";
import type { CreateTakePayload } from "./take-input";

/**
 * The thirty second Take.
 *
 * The composer used to ask for the whole specification at once: title, thesis,
 * stance, horizon in days, forecast metric, operator, target, quote unit,
 * invalidation list, evidence. Every one of those is a real field on a real
 * record, and none of them is something a person who just wants to say what they
 * think should have to learn first.
 *
 * So the short path asks three questions in the order a person already thinks in:
 *
 *   1. what do you think happens,
 *   2. by when,
 *   3. what would prove you wrong.
 *
 * Everything else is either **inferred** from those three or **derived** from
 * them plus the stored price, and the preview says which is which before the
 * writer commits. The payload this module returns is the payload the advanced
 * panel submits: one builder, so a Take written through the short path is the
 * same row, with the same compiled predicate and the same evaluation
 * eligibility, as one written field by field.
 *
 * Nothing here invents a figure. When the price is unknown and the sentence names
 * no number, the composer refuses with a sentence explaining what to type rather
 * than compiling a guess: a Take scored against a made-up target is worse than no
 * Take at all.
 */

/** The registry id for a spot price, which is the only metric this path compiles. */
export const QUICK_METRIC = "price_usd";
export const QUICK_QUOTE_UNIT = "USD";

/** Sentence bounds, matching `CreateTakeSchema.title` exactly. */
export const SENTENCE_MIN = 6;
export const SENTENCE_MAX = 160;
export const FALSIFIER_MIN = 3;
export const FALSIFIER_MAX = 240;

export type QuickPreset = "week" | "month" | "quarter" | "exact";

export const QUICK_PRESETS: { key: QuickPreset; label: string; days: number | null }[] = [
  { key: "week", label: "A week", days: 7 },
  { key: "month", label: "A month", days: 30 },
  { key: "quarter", label: "A quarter", days: 90 },
  { key: "exact", label: "A date", days: null },
];

/** The default move when a sentence names no figure: 5% in the direction claimed. */
export const DEFAULT_MOVE_PCT = 5;

export type ForecastOp = ">" | ">=" | "<" | "<=";

/* --------------------------------------------------------------- analysis */

const UP_WORDS = [
  "above",
  "over",
  "higher",
  "up ",
  "upward",
  "rally",
  "rallies",
  "rise",
  "rises",
  "rising",
  "climb",
  "climbs",
  "surge",
  "surges",
  "gain",
  "gains",
  "recover",
  "recovers",
  "recovers",
  "breaks out",
  "breakout",
  "doubles",
  "triples",
  "outperform",
  "outperforms",
  "beats",
  "recaptures",
  "reprices",
  "climbs",
];

const DOWN_WORDS = [
  "below",
  "under",
  "lower",
  "down ",
  "downward",
  "fall",
  "falls",
  "falling",
  "drop",
  "drops",
  "decline",
  "declines",
  "crash",
  "crashes",
  "slide",
  "slides",
  "dip",
  "dips",
  "halves",
  "loses",
  "lags",
  "sells off",
  "selloff",
  "underperform",
  "underperforms",
  "misses",
  "retreats",
];

function count(haystack: string, needles: string[]): number {
  let n = 0;
  for (const needle of needles) {
    if (haystack.includes(needle)) n += 1;
  }
  return n;
}

export interface StanceReading {
  stance: Stance;
  /** False when the sentence carries no direction word, or carries both. */
  inferred: boolean;
  /** "up", "down" or null; the direction the words point, when they agree. */
  direction: "up" | "down" | null;
}

/**
 * Read a direction out of a sentence, and say whether it was actually there.
 *
 * A sentence naming both directions ("above today but below last month's high")
 * is ambiguous on purpose, so nothing is inferred and the writer is asked to pick
 * with the chip rather than being quietly assigned one.
 */
export function readStance(sentence: string): StanceReading {
  const s = ` ${sentence.toLowerCase()} `;
  const up = count(s, UP_WORDS);
  const down = count(s, DOWN_WORDS);
  if (up > 0 && down === 0) return { stance: "bullish", inferred: true, direction: "up" };
  if (down > 0 && up === 0) return { stance: "bearish", inferred: true, direction: "down" };
  return { stance: "bullish", inferred: false, direction: null };
}

/**
 * The comparison the claim is scored on.
 *
 * Anything read as up is "at or above", anything read as down is "at or below":
 * a claim is not a wick, and a one-cent overshoot settling a monthly claim as met
 * would be the compiler deciding something the author did not say.
 */
export function operatorFor(stance: Stance, direction: "up" | "down" | null): ForecastOp {
  if (direction === "down") return "<=";
  if (direction === "up") return ">=";
  return stance === "bearish" ? "<=" : ">=";
}

function parseDollar(sentence: string): number | null {
  const m = sentence.replace(/,/g, "").match(/\$\s*([0-9]+(?:\.[0-9]+)?)/);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

function parsePercent(sentence: string): number | null {
  const m = sentence.match(/([0-9]+(?:\.[0-9]+)?)\s*(?:%|percent\b)/i);
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export type TargetSource = "sentence_price" | "sentence_percent" | "multiple" | "default" | "none";

export interface TargetReading {
  target: number | null;
  source: TargetSource;
  /** How the figure was arrived at, in one clause, for the preview. */
  clause: string;
}

/** Round money to a precision a person would write, not to sixteen decimals. */
export function roundPrice(v: number): number {
  const abs = Math.abs(v);
  if (abs >= 1000) return Math.round(v * 100) / 100;
  if (abs >= 1) return Math.round(v * 100) / 100;
  if (abs >= 0.01) return Math.round(v * 10_000) / 10_000;
  return Number(v.toPrecision(4));
}

/**
 * Compile a target from what the sentence says and what the price is.
 *
 * The order is deliberate: a figure the writer typed beats a figure we derive,
 * and a derived figure is always disclosed in the preview with the number it came
 * from.
 */
export function readTarget(
  sentence: string,
  stance: Stance,
  direction: "up" | "down" | null,
  priceUsd: number | null,
): TargetReading {
  const dollars = parseDollar(sentence);
  if (dollars !== null) {
    return {
      target: dollars,
      source: "sentence_price",
      clause: "the price you named in your sentence",
    };
  }

  const pct = parsePercent(sentence);
  if (pct !== null) {
    if (priceUsd === null) {
      return {
        target: null,
        source: "none",
        clause: "your sentence names a percentage and no stored price exists to apply it to",
      };
    }
    const sign = direction === "down" || (direction === null && stance === "bearish") ? -1 : 1;
    const target = roundPrice(priceUsd * (1 + (sign * pct) / 100));
    return {
      target,
      source: "sentence_percent",
      clause: `${pct}% ${sign > 0 ? "above" : "below"} the stored price, because that is the move your sentence names`,
    };
  }

  const multiple = sentence.toLowerCase().match(/\b(double|doubles|2x|halve|halves|half)\b/);
  if (multiple) {
    if (priceUsd === null) {
      return {
        target: null,
        source: "none",
        clause: "your sentence names a multiple and no stored price exists to apply it to",
      };
    }
    const up = multiple[1] !== "halve" && multiple[1] !== "halves" && multiple[1] !== "half";
    return {
      target: roundPrice(up ? priceUsd * 2 : priceUsd / 2),
      source: "multiple",
      clause: `twice ${up ? "" : "half of "}the stored price, because that is the multiple your sentence names`.trim(),
    };
  }

  if (priceUsd === null) {
    return { target: null, source: "none", clause: "no stored price exists to compile a target from" };
  }

  const sign = direction === "down" || (direction === null && stance === "bearish") ? -1 : 1;
  const target = roundPrice(priceUsd * (1 + (sign * DEFAULT_MOVE_PCT) / 100));
  return {
    target,
    source: "default",
    clause: `${DEFAULT_MOVE_PCT}% ${sign > 0 ? "above" : "below"} the stored price, because your sentence names no figure`,
  };
}

/**
 * The level that would prove the claim wrong, built from the price.
 *
 * The claim is a move away from the price; the falsifier is the same distance the
 * other way, so the two bracket where the token actually trades. A $0.19 target
 * on a $0.18 token is disproved at $0.17, which is the shape the interface shows
 * the writer.
 */
export function mirrorLevel(priceUsd: number, target: number): number {
  const mirror = 2 * priceUsd - target;
  if (mirror > 0) return roundPrice(mirror);
  return roundPrice(priceUsd / 2);
}

/**
 * A price at the precision a person writes, never at the precision the float has.
 *
 * Four decimals exist so a claim that lives between $0.18 and $0.20 stays
 * readable, and they are trimmed so a level of $0.19 prints as $0.19 rather than
 * as $0.1900: the claim sentence is what the writer confirms, and a padded number
 * in it reads like a machine wrote it.
 */
export function moneyLabel(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1000) return `$${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  if (abs >= 1) return `$${v.toFixed(2)}`;
  const raw = (abs >= 0.01 ? v.toFixed(4) : v.toPrecision(4)).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
  const [whole, frac = ""] = raw.split(".");
  if (frac.length >= 2) return `$${raw}`;
  return `$${whole}.${frac.padEnd(2, "0")}`;
}

/** "1 January 2027", in UTC: the clock every date on this site is read on. */
export function longDate(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "no date";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(t));
}

/* ---------------------------------------------------------------- horizon */

export const MAX_HORIZON_DAYS = 365;

export interface HorizonReading {
  ok: boolean;
  horizonDays: number;
  /** The instant the Take resolves at: now plus the days chosen. */
  resolutionAt: string;
  label: string;
  error: string | null;
}

/**
 * Turn a preset or a calendar date into the day count the API stores.
 *
 * The API takes a whole number of days, so an exact date becomes the number of
 * days from today that lands on it. The preview always prints the resulting date
 * rather than the word "week", because that is the date the claim will be scored
 * on and the writer should be able to check it.
 */
export function readHorizon(preset: QuickPreset, exactDate: string, nowMs: number): HorizonReading {
  const now = new Date(nowMs);
  let days: number;

  if (preset === "exact") {
    const target = Date.parse(`${exactDate}T00:00:00Z`);
    if (!Number.isFinite(target)) {
      return {
        ok: false,
        horizonDays: 0,
        resolutionAt: now.toISOString(),
        label: "no date",
        error: "Pick a date, or choose one of the three presets.",
      };
    }
    days = Math.round((target - nowMs) / 86_400_000);
  } else {
    const found = QUICK_PRESETS.find((p) => p.key === preset);
    days = found?.days ?? 30;
  }

  if (days < 1) {
    return {
      ok: false,
      horizonDays: 0,
      resolutionAt: now.toISOString(),
      label: "no date",
      error: "A claim has to resolve in the future: pick a date after today.",
    };
  }
  if (days > MAX_HORIZON_DAYS) {
    return {
      ok: false,
      horizonDays: 0,
      resolutionAt: now.toISOString(),
      label: "no date",
      error: `A claim cannot resolve more than ${MAX_HORIZON_DAYS} days out. Pick a nearer date.`,
    };
  }

  const resolutionAt = new Date(nowMs + days * 86_400_000).toISOString();
  return { ok: true, horizonDays: days, resolutionAt, label: longDate(resolutionAt), error: null };
}

/* -------------------------------------------------------------- compiling */

export interface QuickForecastFields {
  metric: string;
  operator: ForecastOp | "between";
  target: number | null;
  quote_unit: string;
}

export interface QuickTakeInput {
  sentence: string;
  tokenId: string;
  symbol: string;
  /** The stored price the claim compiles against, or null because none is stored. */
  priceUsd: number | null;
  priceProvider: string | null;
  priceAt: string | null;
  horizonDays: number;
  resolutionAt: string;
  /** The writer's own falsifier line. Empty means "use the derived one". */
  falsifier: string;
  /** A stance the writer flipped to. Null means "use the one the sentence gave". */
  stanceOverride: Stance | null;
  /** Advanced overrides. Null means the compiled values stand. */
  forecastOverride: QuickForecastFields | null;
  /** Advanced: the whole invalidation list, when it has been edited there. */
  invalidationsOverride: string[] | null;
  parentTakeId: string | null;
  versionOfTakeId?: string | null;
  /** A revision keeps the prior version's words, so the body is not rebuilt. */
  versionBody?: string | null;
  nowMs: number;
}

export interface QuickTakePreview {
  /** The compiled claim: "JUP trades at or above $0.19 by 1 January 2027". */
  claim: string;
  /** The one sentence the writer confirms. */
  confirm: string;
  /** The invalidation line that will be stored. */
  falsifier: string;
  /** The line the interface would supply, whether or not the writer typed one. */
  falsifierDefault: string | null;
  /** What is stored as the Take's body, when the short path is what built it. */
  recorded: string | null;
  /** Everything the interface decided, in the order it decided it. */
  supplied: string[];
  resolutionLabel: string;
  stance: Stance;
  stanceInferred: boolean;
  priceLabel: string | null;
  priceAbsent: string | null;
  target: number | null;
  operator: ForecastOp | "between";
  metric: string;
  hasForecast: boolean;
}

export interface QuickTakeCompiled {
  ok: boolean;
  /** Why it cannot be published yet, in plain words. Empty when ok. */
  blockers: string[];
  /** Why the compiled claim is weaker than asked for. Never blocking. */
  cautions: string[];
  payload: CreateTakePayload | null;
  preview: QuickTakePreview;
}

function operatorWord(op: ForecastOp | "between"): string {
  switch (op) {
    case ">":
      return "trades above";
    case ">=":
      return "trades at or above";
    case "<":
      return "trades below";
    case "<=":
      return "trades at or below";
    default:
      return "trades around";
  }
}

function providerClause(provider: string | null, at: string | null, nowMs: number): string {
  const name = (provider ?? "").trim() || "the stored market read";
  if (!at) return name;
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return name;
  const mins = Math.round((nowMs - t) / 60_000);
  const when =
    mins < 1
      ? "just now"
      : mins < 60
        ? `${mins} minutes ago`
        : mins < 60 * 24
          ? `${Math.round(mins / 60)} hours ago`
          : `${Math.round(mins / (60 * 24))} days ago`;
  return `${name}, read ${when}`;
}

/**
 * Build the whole record from the three answers, and say what it decided.
 *
 * The advanced panel calls this with overrides and the short path calls it with
 * none. Both receive the same payload type, built by the same code, which is the
 * property the record depends on.
 */
export function compileQuickTake(input: QuickTakeInput): QuickTakeCompiled {
  const sentence = input.sentence.trim().slice(0, SENTENCE_MAX);
  const reading = readStance(sentence);
  const stance: Stance = input.stanceOverride ?? reading.stance;
  const stanceInferred = input.stanceOverride === null && reading.inferred;
  const direction =
    input.stanceOverride === null
      ? reading.direction
      : input.stanceOverride === "bearish"
        ? "down"
        : input.stanceOverride === "bullish"
          ? "up"
          : null;

  const blockers: string[] = [];
  const cautions: string[] = [];
  const supplied: string[] = [];

  if (sentence.length < SENTENCE_MIN) {
    blockers.push(
      `Write the claim in one sentence, at least ${SENTENCE_MIN} characters, in the words you would use out loud.`,
    );
  }

  const price = input.priceUsd;
  const targetReading = readTarget(sentence, stance, direction, price);
  const op = operatorFor(stance, direction);

  const override = input.forecastOverride;
  const operator = override?.operator ?? op;
  const target = override ? override.target : targetReading.target;
  const metric = (override?.metric ?? QUICK_METRIC).trim() || QUICK_METRIC;
  const quoteUnit = (override?.quote_unit ?? QUICK_QUOTE_UNIT).trim() || QUICK_QUOTE_UNIT;

  if (target === null || !Number.isFinite(target) || target <= 0) {
    blockers.push(
      price === null
        ? `No price is stored for ${input.symbol}, so there is no figure to compile this claim against. Name the level in your sentence, for example "${input.symbol} trades at or above $1.00 by the date you pick".`
        : `Name the level in your sentence, for example "${input.symbol} trades at or above $${moneyLabel(
            price,
          ).slice(1)} by ${longDate(input.resolutionAt)}", or set a target in Advanced.`,
    );
  }

  const mirror = price === null || target === null ? null : mirrorLevel(price, target);
  const falsifierDefault =
    mirror === null
      ? null
      : direction === "down" || (direction === null && stance === "bearish")
        ? `${input.symbol} trades above ${moneyLabel(mirror)} on ${longDate(input.resolutionAt)}`
        : `${input.symbol} trades below ${moneyLabel(mirror)} on ${longDate(input.resolutionAt)}`;

  const typedFalsifier = input.falsifier.trim().slice(0, FALSIFIER_MAX);
  const falsifier = typedFalsifier.length > 0 ? typedFalsifier : (falsifierDefault ?? "");

  if (falsifier.length < FALSIFIER_MIN) {
    blockers.push(
      "Answer the third question: one line naming what would prove this wrong, or pick a token with a stored price so the interface can derive it.",
    );
  }

  const invalidations =
    input.invalidationsOverride && input.invalidationsOverride.length > 0
      ? input.invalidationsOverride
          .map((s) => s.trim().slice(0, FALSIFIER_MAX))
          .filter((s) => s.length >= FALSIFIER_MIN)
          .slice(0, 6)
      : falsifier.length >= FALSIFIER_MIN
        ? [falsifier]
        : [];

  const resolutionLabel = longDate(input.resolutionAt);
  const claim =
    target === null || !Number.isFinite(target)
      ? "a claim with no compiled level"
      : `${input.symbol} ${operatorWord(operator)} ${moneyLabel(target)} by ${resolutionLabel}`;

  // What the interface decided, in the order a reader would ask.
  supplied.push(
    stanceInferred
      ? `the stance, ${stance === "bearish" ? "bearish" : stance === "neutral" ? "neutral" : "bullish"}, read from the direction words in your sentence`
      : input.stanceOverride
        ? `the stance, set by you to ${stance}`
        : `the stance, ${stance}, because your sentence names no single direction`,
  );
  if (override) {
    supplied.push(`the forecast, set in Advanced: ${metric} ${operator} ${target ?? "no target"}`);
  } else if (targetReading.target !== null) {
    supplied.push(`the target, ${targetReading.clause}`);
  }
  supplied.push(`the date, ${resolutionLabel}, which is ${input.horizonDays} days from today`);
  if (typedFalsifier.length === 0 && falsifierDefault !== null) {
    supplied.push("the third answer, drawn from the price because you left it blank");
  }

  if (price !== null && target !== null) {
    const moved = ((target - price) / price) * 100;
    if ((stance === "bullish" && moved <= 0) || (stance === "bearish" && moved >= 0)) {
      cautions.push(
        `A ${stance} stance with a target ${moved <= 0 ? "below" : "above"} the stored price is a claim the record will score against the wrong direction. Check the chip or the target.`,
      );
    }
  }
  if (price === null) {
    cautions.push(
      `No price is stored for ${input.symbol}, so the claim is compiled from the level you typed and the ledger will score it against a live read at the date.`,
    );
  }

  const recordedBody =
    input.versionBody && input.versionBody.trim().length >= 40
      ? input.versionBody.trim()
      : target === null || !Number.isFinite(target)
        ? null
        : [
            `Claim: ${claim}.`,
            ``,
            `Falsified if ${falsifier.replace(/\.$/, "")}.`,
            ``,
            `Compiled from a one-sentence claim against ${
              price === null
                ? "the level the author typed"
                : `a stored price of ${moneyLabel(price)} (${providerClause(input.priceProvider, input.priceAt, input.nowMs)})`
            }.`,
          ].join("\n");

  const confirm =
    typedFalsifier.length > 0
      ? `You claim ${claim}. You named a falsifier: ${typedFalsifier.replace(/\.$/, "")}.`
      : falsifierDefault === null
        ? `You claim ${claim}.`
        : `You claim ${claim}. ${
            direction === "down" || (direction === null && stance === "bearish")
              ? `Trading above ${moneyLabel(mirror as number)} on that date`
              : `Trading below ${moneyLabel(mirror as number)} on that date`
          } would prove you wrong.`;

  const hasForecast = target !== null && Number.isFinite(target) && target > 0;
  const body = recordedBody ?? "";

  if (body.length < 40 && blockers.length === 0) {
    blockers.push(
      "There is not enough in three answers to record an argument: add a line in Advanced, or name a level in your sentence.",
    );
  }

  const ok = blockers.length === 0 && hasForecast && invalidations.length > 0 && body.length >= 40;

  const payload: CreateTakePayload | null = ok
    ? {
        tokenId: input.tokenId,
        title: sentence,
        body: body.slice(0, 8000),
        stance,
        horizonDays: input.horizonDays,
        invalidationConditions: invalidations,
        forecast: {
          metric,
          operator,
          target,
          quote_unit: quoteUnit,
        },
        parentTakeId: input.parentTakeId,
        versionOfTakeId: input.versionOfTakeId ?? null,
        eventLinks: [],
        // The stored read the claim was compiled against is attached without
        // being asked for. It is the one thing every claim here rests on, and a
        // Take with no evidence row is a Take whose argument cannot be checked.
        // The provider and retrieval time on the stored row come from the read
        // the server makes at publication, not from this sentence.
        evidence:
          price === null
            ? []
            : [
                {
                  claim: `${input.symbol} was ${moneyLabel(price)} at the market read this claim was compiled against.`,
                  kind: "market_metric" as const,
                },
              ],
      }
    : null;

  return {
    ok,
    blockers,
    cautions,
    payload,
    preview: {
      claim,
      confirm,
      falsifier,
      falsifierDefault,
      recorded: recordedBody,
      supplied,
      resolutionLabel,
      stance,
      stanceInferred,
      priceLabel: price === null ? null : moneyLabel(price),
      priceAbsent:
        price === null
          ? `No price is stored for ${input.symbol}, so nothing here was compiled from a market read.`
          : null,
      target,
      operator,
      metric,
      hasForecast,
    },
  };
}
