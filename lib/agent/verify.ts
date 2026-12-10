import type { BoundedSnapshot } from "./snapshot";
import type {
  CitableField,
  ModelOutput,
  VerificationProblem,
  VerificationResult,
  VerifiedEvidence,
} from "./types";

/**
 * Claim verification — the integrity core (D-010).
 *
 * A Take may state any number, but only if that number can be read off the
 * stored snapshot. Concretely, every numeral in the title, thesis, invalidation
 * conditions and evidence notes must be a correct rounding of a snapshot field
 * value. Anything else is rejected and the run does not publish.
 *
 * The evidence rows are rendered from the snapshot by this module, never taken
 * from model text, so an evidence line cannot disagree with the data it cites.
 */

const FIELD_LABEL: Record<CitableField, string> = {
  current_price: "price",
  market_cap: "market cap",
  market_cap_rank: "market cap rank",
  fully_diluted_valuation: "fully diluted valuation",
  total_volume: "24h volume",
  high_24h: "24h high",
  low_24h: "24h low",
  price_change_percentage_24h: "24h change",
  price_change_percentage_7d_in_currency: "7d change",
  circulating_supply: "circulating supply",
  total_supply: "total supply",
  max_supply: "max supply",
  ath: "all-time high",
  ath_change_percentage: "change from all-time high",
};

const UNIT: Partial<Record<CitableField, string>> = {
  current_price: "USD",
  market_cap: "USD",
  fully_diluted_valuation: "USD",
  total_volume: "USD",
  high_24h: "USD",
  low_24h: "USD",
  ath: "USD",
  price_change_percentage_24h: "%",
  price_change_percentage_7d_in_currency: "%",
  ath_change_percentage: "%",
};

/** Time-window labels ("24h", "7d") name a field; they are not claims. */
const WINDOW_TOKEN = /(?<![\w.])(1|7|24|30)\s?(h|d|w|mo|y)\b/gi;

/** A numeral, optionally signed, with thousands separators and a scale suffix. */
const NUMERAL = /-?\$?\d[\d,]*(?:\.\d+)?\s?[kmbt]?\b/gi;

const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

/**
 * The precision the prompt prints field values at. A claim is allowed to be one
 * rounding step coarser than that, and no more: rounding a printed 4dp value to
 * 2dp is faithful, while slicing digits out of a number is arithmetic the agent
 * did not do and cannot cite.
 */
const PROMPT_DECIMALS = 4;

/** External claims the snapshot cannot support: the agent has no web access. */
const EVENT_VOCAB =
  /\b(listing|listed|delist\w*|partnership|partnered|airdrop|hack(?:ed)?|exploit(?:ed)?|acquisition|acquired|merger|announce[ds]?|unlock(?:ed|s)?|burn(?:ed)?|lawsuit|sec filing|etf approval)\b/i;

interface ParsedNumeral {
  raw: string;
  value: number;
  /** Half a unit in the last written place, after any k/m/b suffix. */
  tolerance: number;
}

function parseNumeral(raw: string): ParsedNumeral | null {
  const cleaned = raw.replace(/[\s,$]/g, "");
  const scaleMatch = /([kmbt])$/i.exec(cleaned);
  const scale = scaleMatch ? SCALE[scaleMatch[1].toLowerCase()] : 1;
  const body = scaleMatch ? cleaned.slice(0, -1) : cleaned;
  if (!body || !/\d/.test(body)) return null;
  const asNumber = Number(body);
  if (!Number.isFinite(asNumber)) return null;
  const decimals = /\.(\d+)/.exec(body)?.[1]?.length ?? 0;
  return {
    raw,
    value: asNumber * scale,
    tolerance:
      0.5 * Math.pow(10, -decimals) * scale + 0.5 * Math.pow(10, -PROMPT_DECIMALS) * scale,
  };
}

/**
 * Is `claim` a faithful rendering of `actual`?
 *
 * A claimed number is accepted when the true value rounds to it at the claimed
 * precision: "59.18" is fine for 59.18000001 and for 59.183; "$3.46B" is fine for
 * 3,460,749,776. A number that is merely near — or arithmetically derived from
 * the snapshot — is not accepted, because it cannot be read off the snapshot.
 */
function matchesClaim(claim: ParsedNumeral, actual: number): boolean {
  // A little slack for float noise at the edge of a rounding step.
  return Math.abs(actual - claim.value) <= claim.tolerance * 1.000001 + 1e-9;
}

/** Collect numerals from free text with the surrounding sentence for a readable error. */
function numeralsIn(text: string): ParsedNumeral[] {
  const stripped = text.replace(WINDOW_TOKEN, " ");
  const out: ParsedNumeral[] = [];
  for (const m of stripped.matchAll(NUMERAL)) {
    const parsed = parseNumeral(m[0]);
    if (parsed) out.push(parsed);
  }
  return out;
}

function unsupportedIn(text: string, allowed: number[], extraAllowed: number[]): string[] {
  const pool = [...allowed, ...extraAllowed];
  return numeralsIn(text)
    .filter((n) => !pool.some((v) => matchesClaim(n, v)))
    .map((n) => n.raw.trim());
}

/** Render an evidence claim straight from the snapshot, so text cannot drift. */
export function renderEvidenceClaim(field: CitableField, value: number): string {
  const unit = UNIT[field];
  const label = FIELD_LABEL[field];
  let shown: string;
  if (unit === "%") {
    shown = `${value.toFixed(2)}%`;
  } else if (unit === "USD") {
    const abs = Math.abs(value);
    shown =
      abs >= 1e9
        ? `$${(value / 1e9).toFixed(2)}B`
        : abs >= 1e6
          ? `$${(value / 1e6).toFixed(2)}M`
          : abs >= 1
            ? `$${value.toFixed(2)}`
            : `$${value.toPrecision(4)}`;
  } else {
    shown = value.toLocaleString("en-US", { maximumFractionDigits: 2 });
  }
  return `${label} ${shown}`;
}

export interface VerifyContext {
  snapshot: BoundedSnapshot;
  /** Structural numbers that are not market facts, e.g. the declared horizon. */
  extraAllowed?: number[];
}

export function verifyTake(
  output: ModelOutput,
  ctx: VerifyContext,
): VerificationResult {
  const problems: VerificationProblem[] = [];
  const evidence: VerifiedEvidence[] = [];
  const allowed = Object.values(ctx.snapshot.numbers).filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
  const extra = ctx.extraAllowed ?? [];

  const take = output.take;
  if (!take) {
    return { ok: problems.length === 0, problems, evidence, allowedNumbers: allowed };
  }

  const proseSurfaces: { where: string; text: string }[] = [
    { where: "title", text: take.title },
    { where: "thesis", text: take.thesis },
    ...take.invalidation_conditions.map((c, i) => ({ where: `invalidation_conditions[${i}]`, text: c })),
    ...take.evidence.map((e, i) => ({ where: `evidence[${i}].note`, text: e.note })),
  ];

  for (const surface of proseSurfaces) {
    const bad = unsupportedIn(surface.text, allowed, extra);
    for (const raw of bad) {
      problems.push({
        code: "unsupported_numeric",
        detail: `${surface.where} states "${raw}", which is not a field value in snapshot ${ctx.snapshot.snapshotId}`,
      });
    }
    const url = /https?:\/\/\S+/i.exec(surface.text);
    if (url) {
      problems.push({
        code: "unsupported_url",
        detail: `${surface.where} cites ${url[0]}; the agent has no web access and may not invent a source`,
      });
    }
    const event = EVENT_VOCAB.exec(surface.text);
    if (event) {
      problems.push({
        code: "unsupported_event",
        detail: `${surface.where} claims a market event ("${event[0]}"), which is not present in the snapshot`,
      });
    }
  }

  const seen = new Set<string>();
  for (const e of take.evidence) {
    const value = ctx.snapshot.numbers[e.field];
    if (value === undefined) {
      problems.push({
        code: "missing_field",
        detail: `evidence cites ${e.field}, which is absent from snapshot ${ctx.snapshot.snapshotId}`,
      });
      continue;
    }
    if (typeof value !== "number" || !Number.isFinite(value)) {
      problems.push({ code: "non_numeric_field", detail: `evidence cites ${e.field}, which is not numeric` });
      continue;
    }
    if (seen.has(e.field)) {
      problems.push({ code: "duplicate_evidence", detail: `evidence cites ${e.field} more than once` });
      continue;
    }
    seen.add(e.field);
    evidence.push({
      field: e.field,
      value,
      note: e.note,
      claim: renderEvidenceClaim(e.field, value),
    });
  }

  if (take.forecast) {
    const directional =
      take.stance === "bullish" ? ">=" : take.stance === "bearish" ? "<=" : null;
    if (directional && take.forecast.operator !== directional) {
      problems.push({
        code: "stance_forecast_mismatch",
        detail: `a ${take.stance} stance must declare a "${directional}" forecast, not "${take.forecast.operator}"`,
      });
    }
    if (!directional) {
      problems.push({
        code: "stance_forecast_mismatch",
        detail: "a neutral stance may not carry a directional price forecast",
      });
    }
  }

  return { ok: problems.length === 0, problems, evidence, allowedNumbers: allowed };
}
