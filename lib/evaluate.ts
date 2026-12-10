import { fetchSnapshot } from "./coingecko";
import { execute, nowIso } from "./db";
import { getSnapshot, getTake, getTokenById, insertSnapshot, parseJsonColumn, upsertEvaluation } from "./repo";
import { parseForecast } from "./types";

/**
 * Outcome evaluation.
 *
 * A Take is evaluated only after its declared horizon. The result is derived
 * from the Take's own declared forecast spec against a *stored* snapshot —
 * never from a live read the Take never saw, and never from popularity.
 *
 * A Take with no measurable forecast is `not_evaluable`, not a guessed target.
 */

export const POLICY_VERSION = "tc-eval-1";

export interface EvalSummary {
  takeId: string;
  result: "met" | "not_met" | "inconclusive" | "not_evaluable";
  reason: string;
}

export async function evaluateTake(takeId: string): Promise<EvalSummary> {
  const take = await getTake(takeId);
  if (!take) return { takeId, result: "not_evaluable", reason: "take_not_found" };

  const now = Date.now();
  const horizon = new Date(take.horizon_at).getTime();
  if (Number.isNaN(horizon)) {
    return { takeId, result: "not_evaluable", reason: "invalid_horizon" };
  }
  if (now < horizon) {
    // Not yet due: record nothing. Evaluation is only meaningful after the horizon.
    return { takeId, result: "inconclusive", reason: "horizon_not_reached" };
  }

  const forecast = parseForecast(take.forecast_spec_json);
  if (!forecast) {
    await upsertEvaluation({
      take_id: takeId,
      evaluation_policy_version: POLICY_VERSION,
      baseline_snapshot_id: take.baseline_snapshot_id,
      evaluation_snapshot_id: null,
      metric: null,
      operator: null,
      target: null,
      baseline_value: null,
      observed_value: null,
      result: "not_evaluable",
      methodology_json: JSON.stringify({
        policy: POLICY_VERSION,
        note: "No structured forecast_spec was declared, so no numeric outcome can be asserted. Argument quality is a separate signal.",
      }),
    });
    await execute("UPDATE takes SET status = 'resolved' WHERE id = $1", [takeId]);
    return { takeId, result: "not_evaluable", reason: "no_forecast_spec" };
  }

  const baseline = await getSnapshot(take.baseline_snapshot_id);
  const baselinePayload = baseline
    ? parseJsonColumn<{ current_price?: number | null }>(baseline.payload_json)
    : null;
  const baselineValue = baselinePayload?.current_price ?? null;

  // Capture a *fresh* snapshot at evaluation time and store it, so the verdict
  // is reproducible from data rather than a transient API read.
  const token = await getTokenById(take.token_id);

  if (!token?.coingecko_id) {
    return { takeId, result: "not_evaluable", reason: "token_has_no_coingecko_id" };
  }

  let observed: number | null = null;
  let evalSnapshotId: string | null = null;
  let unavailableReason: string | null = null;

  try {
    const snap = await fetchSnapshot(token.coingecko_id);
    evalSnapshotId = await insertSnapshot({
      tokenId: token.id,
      provider: "CoinGecko",
      payload: snap,
      observedAt: snap.last_updated,
      endpoint: `/coins/markets?ids=${token.coingecko_id}`,
    });
    observed = snap.current_price;
  } catch (err) {
    unavailableReason = err instanceof Error ? err.message : String(err);
  }

  if (observed === null || Number.isNaN(observed)) {
    await upsertEvaluation({
      take_id: takeId,
      evaluation_policy_version: POLICY_VERSION,
      baseline_snapshot_id: take.baseline_snapshot_id,
      evaluation_snapshot_id: null,
      metric: forecast.metric,
      operator: forecast.operator,
      target: targetLabel(forecast),
      baseline_value: baselineValue,
      observed_value: null,
      result: "inconclusive",
      methodology_json: JSON.stringify({
        policy: POLICY_VERSION,
        reason: "market_data_unavailable",
        error: unavailableReason,
        note: "No verdict is recorded when the evaluation price cannot be sourced. The Take stays open for a retry.",
      }),
    });
    return { takeId, result: "inconclusive", reason: "market_data_unavailable" };
  }

  const cmp = compare(observed, forecast);
  const result: "met" | "not_met" = cmp ? "met" : "not_met";

  await upsertEvaluation({
    take_id: takeId,
    evaluation_policy_version: POLICY_VERSION,
    baseline_snapshot_id: take.baseline_snapshot_id,
    evaluation_snapshot_id: evalSnapshotId,
    metric: forecast.metric,
    operator: forecast.operator,
    target: targetLabel(forecast),
    baseline_value: baselineValue,
    observed_value: observed,
    result,
    methodology_json: JSON.stringify({
      policy: POLICY_VERSION,
      quote_unit: forecast.quote_unit,
      comparison: describeComparison(forecast),
      observed_at: nowIso(),
      note: "Evaluated against the Take's own declared forecast at its declared horizon. Endorsement count and support amount are not inputs to this result.",
    }),
  });

  await execute("UPDATE takes SET status = 'resolved' WHERE id = $1", [takeId]);
  return { takeId, result, reason: "evaluated" };
}

function compare(observed: number, f: NonNullable<ReturnType<typeof parseForecast>>): boolean {
  switch (f.operator) {
    case ">":
      return observed > (f.target ?? Infinity);
    case ">=":
      return observed >= (f.target ?? Infinity);
    case "<":
      return observed < (f.target ?? -Infinity);
    case "<=":
      return observed <= (f.target ?? -Infinity);
    case "between":
      return (
        f.target_low !== undefined &&
        f.target_high !== undefined &&
        observed >= f.target_low &&
        observed <= f.target_high
      );
    default:
      return false;
  }
}

function targetLabel(f: NonNullable<ReturnType<typeof parseForecast>>): string {
  if (f.operator === "between") return `${f.target_low}–${f.target_high} ${f.quote_unit}`;
  return `${f.operator} ${f.target} ${f.quote_unit}`;
}

function describeComparison(f: NonNullable<ReturnType<typeof parseForecast>>): string {
  return `${f.metric} ${f.operator} ${targetLabel(f)}`;
}
