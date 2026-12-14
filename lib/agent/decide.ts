import { compileForecast, type CompiledPredicate } from "../compile-forecast";
import { metricDefinition } from "../metrics";
import type { ForecastSpec } from "../types";
import { EMPTY_AGENT_CONTEXT, type AgentContext } from "./context";
import type { ModelAdapter } from "./model";
import { normalizeModelOutput } from "./normalize";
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
  outcome: string;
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
}

const MAX_ATTEMPTS = 2;
const DEFAULT_HORIZON_HINT = 14;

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

  const spec: ForecastSpec = {
    metric: def.id,
    operator: forecast.operator,
    target: roundPrice(
      forecast.operator === ">="
        ? base * (1 + forecast.expected_move_pct / 100)
        : base * (1 - forecast.expected_move_pct / 100),
    ),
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
    attempts: attemptsLog.length,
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
    } catch (err) {
      attemptsLog.push({ attempt, outcome: "model_error", problems: [] });
      return done(
        "failed",
        `model call failed: ${err instanceof Error ? err.message : String(err)}`,
      );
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

    const schema = ModelOutputSchema.safeParse(normalizeModelOutput(parsed));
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
      attemptsLog.push({ attempt, outcome: "abstained_by_model", problems: [] });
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
