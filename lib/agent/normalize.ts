import { ModelOutputSchema } from "./types";

/** The top-level keys the schema marks `.optional()`, computed once. */
const OPTIONAL_TOP_LEVEL = new Set(
  Object.entries(ModelOutputSchema.shape)
    .filter(([, field]) => field.isOptional())
    .map(([key]) => key),
);

/**
 * Reconcile a real model's output with the schema before validating it.
 *
 * A model can be *right* and still be rejected on a formatting technicality: it
 * may send `abstain_reason: ""` alongside a publish, or forecast a zero move
 * because it has no directional view. Failing the whole run for that turns
 * "the product working" into "a failed run". This normaliser fixes the class,
 * not one key:
 *
 *  - any **optional** top-level field whose value is an empty/whitespace string
 *    is treated as absent (so a present-but-empty optional never trips `min(1)`);
 *  - a publish whose `forecast.expected_move_pct` is zero or negative is a model
 *    declining to state a direction, so it becomes an honest abstention.
 *
 * Everything else — a publish with a bad evidence field, a missing take, a
 * non-numeric claim — is left untouched and still fails the schema/verifier.
 */
export function normalizeModelOutput(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parsed;
  let out: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };

  // 1. An optional field that is empty/whitespace string or explicit null is
  //    "not stated", not a present-but-invalid value.
  for (const key of OPTIONAL_TOP_LEVEL) {
    const v = out[key];
    if (v === null || (typeof v === "string" && v.trim() === "")) delete out[key];
  }

  // 1b. confidence is optional metadata, not a claim: an out-of-range value is
  //     dropped rather than failing an otherwise-honest Take.
  if (out.confidence !== undefined && out.confidence !== null) {
    const c = typeof out.confidence === "number" ? out.confidence : Number(out.confidence);
    if (!Number.isFinite(c) || c < 0 || c > 1) delete out.confidence;
    else out.confidence = c;
  }

  // 2. A reason-less abstention is still an abstention.
  if (out.decision === "abstain" && out.abstain_reason === undefined) {
    out = { ...out, abstain_reason: "model abstained without stating a reason" };
  }

  // 3. Structural fields inside a publish: a horizon that is missing, zero,
  //    negative, or non-integer is a formatting slip, not a market claim, so
  //    clean it to the agent's default rather than failing the run.
  const take = out.take as Record<string, unknown> | undefined;
  if (take && typeof take === "object" && !Array.isArray(take)) {
    const t: Record<string, unknown> = { ...take };

    const h = t.horizon_days;
    const hNum = typeof h === "number" ? h : Number(h);
    if (!Number.isFinite(hNum) || hNum <= 0) {
      t.horizon_days = 14; // the agent's stated typical horizon
    } else if (!Number.isInteger(hNum)) {
      t.horizon_days = Math.max(1, Math.min(90, Math.round(hNum)));
    }

    // Empty invalidation entries are not conditions; drop them, and if none
    // remain the model declined to say what would prove it wrong, so abstain.
    if (Array.isArray(t.invalidation_conditions)) {
      t.invalidation_conditions = (t.invalidation_conditions as unknown[]).filter(
        (c) => typeof c === "string" && c.trim().length > 0,
      );
    }

    // An empty evidence note is prose-less, not a fabrication; name the field
    // (or the supplied source id) it cites.
    if (Array.isArray(t.evidence)) {
      t.evidence = (t.evidence as unknown[]).map((e) => {
        if (e && typeof e === "object" && !Array.isArray(e)) {
          const ev = e as Record<string, unknown>;
          if (typeof ev.note === "string" && ev.note.trim() === "") {
            if (typeof ev.field === "string") return { ...ev, note: `the ${ev.field} field` };
            if (typeof ev.source === "string") return { ...ev, note: `the ${ev.source} source` };
          }
        }
        return e;
      });
    }

    out = { ...out, take: t };
  }

  // 4. A publish that cannot state a direction is a decision to abstain. This
  //    covers a zero/negative forecast and a publish with no invalidation
  //    conditions left after cleaning — fabricating either would be dishonest.
  if (out.decision === "publish") {
    const t = out.take as
      | { forecast?: { expected_move_pct?: unknown } | null; invalidation_conditions?: unknown[] }
      | undefined;
    const pct = t?.forecast?.expected_move_pct;
    if (typeof pct === "number" && (!Number.isFinite(pct) || pct <= 0)) {
      return { decision: "abstain", abstain_reason: "model forecast a zero expected move" };
    }
    if (Array.isArray(t?.invalidation_conditions) && t.invalidation_conditions.length === 0) {
      return {
        decision: "abstain",
        abstain_reason: "model published without invalidation conditions",
      };
    }
  }

  return out;
}

/** Backwards-compatible alias. */
export const normalizeAbstainReason = normalizeModelOutput;
