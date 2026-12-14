import { compileForecast, type CompiledPredicate } from "../compile-forecast";
import { metricDefinition } from "../metrics";
import type { ForecastSpec } from "../types";
import { EMPTY_AGENT_CONTEXT, type AgentContext } from "./context";
import { isModelTimeout, type ModelAdapter } from "./model";
import { hoistEvidenceIntoTake, normalizeModelOutput } from "./normalize";
import { AGENT_SYSTEM_PROMPT, buildPrompt } from "./prompt";
import type { BoundedSnapshot } from "./snapshot";
import {
  ModelOutputSchema,
  type CitableField,
  type ModelOutput,
  type VerificationProblem,
  type VerifiedEvidence,
} from "./types";
import { suppliedEvidence, verifyTake } from "./verify";

/**
 * The decision half of one agent run, without the database.
 *
 *   bounded prompt -> model -> schema -> numeric and citation verification
 *   -> forecast compilation -> publish | abstain | fail
 *
 * Splitting this out of `run.ts` is not tidiness: it is what lets the whole loop
 * be exercised against fixtures with the stub adapter, including the retry and
 * rejection paths, with no database and no model key. `run.ts` keeps the parts
 * that need the store: loading evidence, writing the audit row, creating the
 * Take.
 *
 * The abstention gate is deliberately untouched. Richer evidence is here to give
 * the model a reason to hold a view; it is not a nudge to publish without one.
 */

export interface DecideInput {
  snapshot: BoundedSnapshot;
  context?: AgentContext;
  adapter: ModelAdapter;
  horizonHintDays?: number;
}

export interface DecidedTake {
  title: string;
  thesis: string;
  stance: "bullish" | "bearish" | "neutral";
  horizonDays: number;
  invalidationConditions: string[];
  forecast: ForecastSpec | null;
  compiled: CompiledPredicate | null;
}

export interface AttemptLogEntry {
  attempt: number;
  /** What happened on this attempt: verified, abstained_by_model, model_timeout, ... */
  outcome: string;
  /** One line of context when the outcome needs explaining in the audit. */
  detail?: string;
  problems: VerificationProblem[];
}

export interface DecideOutcome {
  status: "published" | "abstained" | "failed";
  reason: string | null;
  attempts: number;
  problems: VerificationProblem[];
  attemptsLog: AttemptLogEntry[];
  evidence: VerifiedEvidence[];
  take: DecidedTake | null;
  promptChars: number;
  /**
   * Raw model text per attempt, captured only when `AGENT_DEBUG_RAW=1`.
   *
   * A live failure is invisible without it: the schema error names a field, not
   * the reply that produced it. Captured once, these become fixtures, and every
   * failure is then reproducible in `npm test` with no model key.
   */
  rawOutputs: { attempt: number; text: string }[];
}

const MAX_ATTEMPTS = 2;
const DEFAULT_HORIZON_HINT = 14;

/**
 * How many evidence entries a Take may carry. The schema enforces the same
 * number; the prompt states it, and an overflow is trimmed here rather than
 * thrown away, because a Take with the six strongest of seven sound citations is
 * a publish, not a lie.
 */
export const MAX_EVIDENCE = 6;

interface RawEvidence {
  field?: unknown;
  source?: unknown;
  [k: string]: unknown;
}

/**
 * Rank a citation by how specific it is: a supplied source id names a publisher,
 * a pool or a rival Take, while a snapshot field names a column. Stable on ties,
 * so the model's own ordering ("strongest first") is preserved within a rank.
 */
function evidenceRank(e: unknown): number {
  if (!e || typeof e !== "object") return -1;
  const ev = e as RawEvidence;
  if (typeof ev.source === "string" && ev.source.trim() !== "") return 2;
  if (typeof ev.field === "string" && ev.field.trim() !== "") return 1;
  return 0;
}

/**
 * Trim an over-long evidence array to the six strongest citations.
 *
 * Pure, and applied before schema validation, so a model that cites seven things
 * is not a failed run. The caller records that a trim happened.
 *
 * The array is first reconciled into the place the rest of the pipeline reads
 * (`take.evidence`), by the same function the normaliser uses: a model that put
 * its citations beside `take` gets them trimmed there, instead of failing the
 * schema's `max(6)` and burning an attempt on a mechanical, lossless repair.
 */
export function trimEvidence(parsed: unknown): { value: unknown; dropped: number } {
  const reconciled = hoistEvidenceIntoTake(parsed);
  if (!reconciled || typeof reconciled !== "object" || Array.isArray(reconciled)) {
    return { value: reconciled, dropped: 0 };
  }
  const out = reconciled as Record<string, unknown>;
  const take = out.take;
  if (!take || typeof take !== "object" || Array.isArray(take)) {
    return { value: reconciled, dropped: 0 };
  }
  const t = take as Record<string, unknown>;
  const evidence = t.evidence;
  if (!Array.isArray(evidence) || evidence.length <= MAX_EVIDENCE) {
    return { value: reconciled, dropped: 0 };
  }

  const ranked = evidence
    .map((entry, index) => ({ entry, index, rank: evidenceRank(entry) }))
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .slice(0, MAX_EVIDENCE)
    .sort((a, b) => a.index - b.index)
    .map((r) => r.entry);

  return {
    value: { ...out, take: { ...t, evidence: ranked } },
    dropped: evidence.length - MAX_EVIDENCE,
  };
}

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const candidate = fenced ? fenced[1] : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) throw new Error("no JSON object in model output");
  return JSON.parse(candidate.slice(start, end + 1));
}

/** Round a derived forecast target to a precision the quote unit implies. */
export function roundPrice(v: number): number {
  if (v >= 1000) return Math.round(v / 10) * 10;
  if (v >= 1) return Math.round(v * 100) / 100;
  return Number(v.toPrecision(5));
}

/**
 * Turn the model's percentage move into a settlable predicate.
 *
 * The target is always derived from a value the snapshot actually holds, and the
 * result is compiled by the same `compileForecast` the human write path uses. An
 * agent Take that cannot be settled is worse than no Take, so a forecast that
 * does not compile is a rejection here rather than a `not_evaluable` row later.
 */
export function compileAgentForecast(
  forecast: NonNullable<ModelOutput["take"]>["forecast"],
  horizonDays: number,
  snapshot: BoundedSnapshot,
): { ok: true; spec: ForecastSpec; compiled: CompiledPredicate } | { ok: false; detail: string } {
  if (!forecast) return { ok: false, detail: "the Take declares no forecast" };

  const def = metricDefinition(forecast.metric);
  if (!def) return { ok: false, detail: `metric "${forecast.metric}" is not in the registry` };

  const base = snapshot.numbers[def.field as CitableField];
  if (typeof base !== "number" || !Number.isFinite(base) || base <= 0) {
    return {
      ok: false,
      detail: `the snapshot has no positive ${def.field} value, so a target for ${def.id} cannot be derived`,
    };
  }

  // `expected_move_pct` is a magnitude and the operator carries the direction.
  // The normaliser has already reconciled a signed value with its operator; taking
  // the absolute value here is the second belt, so a stray negative can never
  // invert the target (a "bearish" Take with a target above spot is a lie).
  const magnitude = Math.abs(forecast.expected_move_pct);
  const pointsUp = forecast.operator === ">=";
  const target = roundPrice(pointsUp ? base * (1 + magnitude / 100) : base * (1 - magnitude / 100));

  if (pointsUp && !(target > base)) {
    return {
      ok: false,
      detail: `a "${forecast.operator}" forecast of ${magnitude}% derives a target of ${target}, which is not above the base ${base}`,
    };
  }
  if (!pointsUp && !(target < base)) {
    return {
      ok: false,
      detail: `a "${forecast.operator}" forecast of ${magnitude}% derives a target of ${target}, which is not below the base ${base}`,
    };
  }

  const spec: ForecastSpec = {
    metric: def.id,
    operator: forecast.operator,
    target,
    quote_unit: forecast.quote_unit,
  };

  const compiled = compileForecast(spec, horizonDays);
  if (!compiled.ok) return { ok: false, detail: `${compiled.reason} (${compiled.detail})` };

  return { ok: true, spec, compiled: compiled.predicate };
}

export async function decideOnEvidence(input: DecideInput): Promise<DecideOutcome> {
  const snapshot = input.snapshot;
  const context = input.context ?? EMPTY_AGENT_CONTEXT;
  const horizonHintDays = input.horizonHintDays ?? DEFAULT_HORIZON_HINT;
  const attemptsLog: AttemptLogEntry[] = [];
  const rawOutputs: { attempt: number; text: string }[] = [];
  const captureRaw = process.env.AGENT_DEBUG_RAW === "1";
  let problems: VerificationProblem[] = [];

  const basePrompt = buildPrompt(snapshot, horizonHintDays, context);
  let promptUsed = basePrompt;

  const done = (
    status: DecideOutcome["status"],
    reason: string | null,
    extra: Partial<DecideOutcome> = {},
  ): DecideOutcome => ({
    status,
    reason,
    // The number of attempts made, not the number of log lines: one attempt can
    // record two facts (a trim and then a verify, or a downgrade).
    attempts: attemptsLog.reduce((max, a) => Math.max(max, a.attempt), 0),
    rawOutputs,
    problems,
    attemptsLog,
    evidence: [],
    take: null,
    promptChars: promptUsed.length,
    ...extra,
  });

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const prompt = promptUsed;

    let raw: string;
    try {
      const res = await input.adapter.generate({
        system: AGENT_SYSTEM_PROMPT,
        prompt,
        allowedNumbers: suppliedEvidence(snapshot, context).numbers,
      });
      raw = res.text;
      if (captureRaw) rawOutputs.push({ attempt, text: raw.slice(0, 40_000) });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isModelTimeout(err) && attempt < MAX_ATTEMPTS) {
        attemptsLog.push({
          attempt,
          outcome: "model_timeout",
          detail: `no reply within the request timeout (${message}); retrying once`,
          problems: [],
        });
        continue;
      }
      attemptsLog.push({
        attempt,
        outcome: isModelTimeout(err) ? "model_timeout" : "model_error",
        detail: message,
        problems: [],
      });
      return done("failed", `model call failed: ${message}`);
    }

    let parsed: unknown;
    try {
      parsed = extractJson(raw);
    } catch (err) {
      attemptsLog.push({ attempt, outcome: "invalid_json", problems: [] });
      if (attempt === MAX_ATTEMPTS) {
        return done(
          "failed",
          `model output was not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      promptUsed += "\n\nYour previous reply was not valid JSON. Reply with the JSON object only.";
      continue;
    }

    const trimmed = trimEvidence(parsed);
    if (trimmed.dropped > 0) {
      attemptsLog.push({
        attempt,
        outcome: "evidence_trimmed",
        detail: `kept the ${MAX_EVIDENCE} most specific of ${MAX_EVIDENCE + trimmed.dropped} citations`,
        problems: [],
      });
    }

    const normalised = normalizeModelOutput(trimmed.value);
    const rawTake = (trimmed.value as {
      take?: {
        stance?: unknown;
        thesis?: unknown;
        forecast?: { metric?: unknown; expected_move_pct?: unknown } | null;
      };
    })?.take;
    const downgraded =
      (trimmed.value as { decision?: unknown })?.decision === "publish" &&
      (normalised as { decision?: unknown })?.decision === "abstain";
    const normalisedPct = (normalised as { take?: { forecast?: { expected_move_pct?: unknown } | null } })
      ?.take?.forecast?.expected_move_pct;
    const rawPct = rawTake?.forecast?.expected_move_pct;
    if (
      !downgraded &&
      typeof rawPct === "number" &&
      typeof normalisedPct === "number" &&
      Math.sign(rawPct) !== Math.sign(normalisedPct)
    ) {
      attemptsLog.push({
        attempt,
        outcome: "forecast_sign_normalised",
        detail: `model wrote expected_move_pct=${rawPct}; sized at ${normalisedPct}% with its "${String(
          (rawTake?.forecast as { operator?: unknown } | null | undefined)?.operator ?? "",
        )}" operator, which points ${rawPct < 0 ? "down" : "up"}`,
        problems: [],
      });
    }

    if (downgraded) {
      const pct = rawTake?.forecast?.expected_move_pct;
      const stance = typeof rawTake?.stance === "string" ? rawTake.stance : "unstated";
      const metric = typeof rawTake?.forecast?.metric === "string" ? rawTake.forecast.metric : "no metric";
      // The model's own words are the finding when a publish is downgraded, so
      // the audit keeps its stated thesis beside the reason it was withheld.
      const thesis =
        typeof rawTake?.thesis === "string" ? ` | model's thesis: "${rawTake.thesis.slice(0, 600)}"` : "";
      attemptsLog.push({
        attempt,
        outcome: "publish_downgraded_to_abstain",
        detail: `model published a ${stance} ${metric} forecast with expected_move_pct=${String(pct)}; recorded as an abstention: ${String(
          (normalised as { abstain_reason?: unknown }).abstain_reason ?? "",
        )}${thesis}`,
        problems: [],
      });
    }

    const schema = ModelOutputSchema.safeParse(normalised);
    if (!schema.success) {
      problems = schema.error.issues.map((i) => ({
        code: "missing_field" as const,
        detail: `${i.path.join(".")}: ${i.message}`,
      }));
      attemptsLog.push({ attempt, outcome: "schema_invalid", problems });
      if (attempt === MAX_ATTEMPTS) {
        return done("failed", `output failed the Take schema: ${problems[0]?.detail}`);
      }
      promptUsed += `\n\nYour previous reply failed schema validation:\n- ${problems
        .map((p) => p.detail)
        .join("\n- ")}\nAnswer again with valid JSON.`;
      continue;
    }

    const out = schema.data;
    if (out.decision === "abstain") {
      // A downgraded publish already explained itself above; do not log the same
      // attempt twice.
      if (!downgraded) attemptsLog.push({ attempt, outcome: "abstained_by_model", problems: [] });
      problems = [];
      return done("abstained", out.abstain_reason ?? "model abstained");
    }

    const extraAllowed = [out.take?.horizon_days ?? 0];
    const verified = verifyTake(out, { snapshot, extraAllowed, context });
    if (!verified.ok) {
      problems = verified.problems;
      attemptsLog.push({ attempt, outcome: "verification_failed", problems });
      if (attempt === MAX_ATTEMPTS) {
        return done(
          "failed",
          `output contained claims that do not trace to snapshot ${snapshot.snapshotId}: ${problems[0]?.detail}`,
        );
      }
      promptUsed += `\n\nYour previous reply was rejected by the evidence verifier:\n- ${verified.problems
        .map((p) => p.detail)
        .join("\n- ")}\nRewrite using only the supplied values and the supplied source ids. Do not compute new numbers.`;
      continue;
    }

    const published = out.take;
    if (!published) {
      attemptsLog.push({ attempt, outcome: "schema_invalid", problems });
      problems = [{ code: "missing_field", detail: "take: a publish decision needs a take" }];
      if (attempt === MAX_ATTEMPTS) return done("failed", "output failed the Take schema: take is missing");
      promptUsed += "\n\nYour previous reply marked publish but carried no take. Answer again with a complete take.";
      continue;
    }

    // The forecast must compile, exactly as a human Take's must (#33).
    let forecastSpec: ForecastSpec | null = null;
    let compiled: CompiledPredicate | null = null;
    if (published.forecast) {
      const compilation = compileAgentForecast(published.forecast, published.horizon_days, snapshot);
      if (!compilation.ok) {
        problems = [
          {
            code: "uncompilable_forecast",
            detail: `the forecast cannot be settled: ${compilation.detail}`,
          },
        ];
        attemptsLog.push({ attempt, outcome: "forecast_uncompilable", problems });
        if (attempt === MAX_ATTEMPTS) {
          return done(
            "failed",
            `the forecast cannot be settled, so the Take was not published: ${compilation.detail}`,
          );
        }
        promptUsed += `\n\nYour previous forecast could not be compiled:\n- ${compilation.detail}\nChoose a registry metric, a horizon the metric supports, and a unit of USD.`;
        continue;
      }
      forecastSpec = compilation.spec;
      compiled = compilation.compiled;
    }

    problems = [];
    attemptsLog.push({ attempt, outcome: "verified", problems: [] });
    return done("published", null, {
      evidence: verified.evidence,
      take: {
        title: published.title,
        thesis: published.thesis,
        stance: published.stance,
        horizonDays: published.horizon_days,
        invalidationConditions: published.invalidation_conditions,
        forecast: forecastSpec,
        compiled,
      },
    });
  }

  return done("failed", "no verifiable output after retries");
}
