import { metricDefinition } from "../metrics";
import { humaniseText } from "../record-labels";
import { AGENT_FORECAST_METRICS, CITABLE_FIELDS, ModelOutputSchema } from "./types";
import { fieldLabel } from "./verify";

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
 *  - a publish whose `forecast.expected_move_pct` is zero is a model declining
 *    to state a direction, so it becomes an honest abstention;
 *  - a **length** overrun in prose is truncated at a word or sentence boundary,
 *    never rejected: a Take must not die over the character count of a note;
 *  - an `evidence` array placed beside `take` instead of inside it is moved
 *    into `take.evidence`: the same reply, mis-placed, not a view without
 *    support — relocation only, never fabrication;
 *  - a publish with no evidence array becomes an abstention ("no evidence"),
 *    because inventing citations is worse than abstaining;
 *  - a column name the model copied into its prose ("price_change_percentage_24h
 *    fell by 3.4%") is rewritten to the words the prompt printed for it, so the
 *    stored Take reads as an argument rather than as a schema dump.
 *
 * Everything else — a publish with a bad evidence field, a missing take, a
 * non-numeric claim — is left untouched and still fails the schema/verifier.
 */

/** Character limits, kept in one place so the prompt and the truncation agree. */
export const FIELD_LIMITS = {
  title: 160,
  evidenceNote: 240,
  invalidationCondition: 240,
  thesis: 4000,
  abstainReason: 4000,
} as const;

/**
 * The words for what a citation points at, so an empty note never falls back to
 * a column name. "the price_change_percentage_24h field" is our schema read
 * aloud; "cites the 24h change" is the fact the row is about.
 */
function citedFieldWords(field: string): string {
  const known = (CITABLE_FIELDS as readonly string[]).includes(field);
  return known ? `cites the ${fieldLabel(field as (typeof CITABLE_FIELDS)[number])}` : "cites a supplied figure";
}

function citedSourceWords(source: string): string {
  if (/^news_/.test(source)) return "cites a reported item";
  if (/^pool_/.test(source)) return "cites a pool read";
  if (/^take_/.test(source)) return "cites a rival Take";
  if (/^derived_/.test(source)) return "cites a derived figure";
  return "cites a supplied source";
}

/**
 * A model is given the facts in English, but a reply can still name a column.
 * The identifier is rewritten here, before the text is verified and stored, so
 * the record itself carries words: the page mapping is a second layer, not the
 * only one, and it cannot reach a Take that has not been written yet.
 */
function prose(value: string): string {
  return humaniseText(value).text;
}

/**
 * Cut a string to `max` characters at the nearest sentence, clause or word
 * boundary, with an ellipsis. Mechanical and lossless in meaning: the model wrote
 * more than the contract allows, which is a length problem, not a lie.
 */
export function truncateAtBoundary(text: string, max: number): string {
  if (text.length <= max) return text;
  const budget = Math.max(1, max - 1);
  const head = text.slice(0, budget);
  const boundary = Math.max(
    head.lastIndexOf(". "),
    head.lastIndexOf("; "),
    head.lastIndexOf(", "),
    head.lastIndexOf(" "),
  );
  const body = boundary > budget * 0.5 ? head.slice(0, boundary) : head;
  return `${body.trimEnd()}…`;
}

/**
 * Move an `evidence` array the model placed beside `take` into `take.evidence`.
 *
 * One implementation owns this rule, and two callers invoke it: the trim
 * (`decide.ts`) before it looks for the array, and `normalizeModelOutput` before
 * the schema. It is idempotent — once the array is nested, the second call has
 * nothing to move — so the two call sites cannot drift.
 *
 * Relocation only. An absent `take`, an existing `take.evidence`, an empty
 * array, or an array that is not a list of objects is left exactly as it came
 * in: a reply with no citations anywhere still has none, and abstains later.
 */
export function hoistEvidenceIntoTake(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parsed;
  const out = parsed as Record<string, unknown>;
  const take = out.take;
  const placed = out.evidence;
  if (!take || typeof take !== "object" || Array.isArray(take)) return parsed;
  if ((take as Record<string, unknown>).evidence !== undefined) return parsed;
  if (!Array.isArray(placed) || placed.length === 0) return parsed;
  if (!placed.every((e) => e !== null && typeof e === "object" && !Array.isArray(e))) return parsed;
  const next: Record<string, unknown> = {
    ...out,
    take: { ...(take as Record<string, unknown>), evidence: placed },
  };
  delete next.evidence;
  return next;
}

export function normalizeModelOutput(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return parsed;
  let out: Record<string, unknown> = { ...(parsed as Record<string, unknown>) };

  // 1a. Enum spellings. `"Publish"`, `"Bullish"`, `"usd"` and `"≤"` are the same
  //     values as their canonical forms, and a case difference must not consume an
  //     attempt or fail a run.
  if (typeof out.decision === "string") {
    out.decision = out.decision.trim().toLowerCase();
  }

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

  // 2. A reason-less abstention is still an abstention; an over-long one is a log
  //    field, so it is truncated rather than failing the run.
  if (out.decision === "abstain" && out.abstain_reason === undefined) {
    out = { ...out, abstain_reason: "model abstained without stating a reason" };
  }
  if (typeof out.abstain_reason === "string") {
    out = {
      ...out,
      abstain_reason: truncateAtBoundary(prose(out.abstain_reason.trim()), FIELD_LIMITS.abstainReason),
    };
  }

  // 1c. Placement slack. The schema wants `take.evidence`; a model sometimes
  //     sends the same array as a *sibling* of `take` — one level up, otherwise
  //     identical. That is the same reply, mis-placed, and it used to be dropped
  //     as "published without evidence" while another call nested it correctly.
  //     Relocate it, never invent it: a Take with no evidence in *either*
  //     location still abstains below. `trimEvidence` calls the same function
  //     first, so an over-long placed array is trimmed like a nested one.
  out = hoistEvidenceIntoTake(out) as Record<string, unknown>;

  // 3. Structural fields inside a publish: a horizon that is missing, zero,
  //    negative, or non-integer is a formatting slip, not a market claim, so
  //    clean it to the agent's default rather than failing the run.
  const take = out.take as Record<string, unknown> | undefined;
  if (take && typeof take === "object" && !Array.isArray(take)) {
    const t: Record<string, unknown> = { ...take };

    // 3a0. Enum spellings inside the Take, and a metric named by one of its
    //      registry aliases ("price", "volume") rather than its canonical id.
    if (typeof t.stance === "string") {
      const stance = t.stance.trim().toLowerCase();
      t.stance =
        stance === "bull" || stance === "long"
          ? "bullish"
          : stance === "bear" || stance === "short"
            ? "bearish"
            : stance;
    }
    const forecast = t.forecast as Record<string, unknown> | null | undefined;
    if (forecast && typeof forecast === "object" && !Array.isArray(forecast)) {
      const f: Record<string, unknown> = { ...forecast };
      if (typeof f.operator === "string") {
        const op = f.operator.trim().replace(/\s+/g, "");
        f.operator = op === "≤" || op === "=<" ? "<=" : op === "≥" || op === "=>" ? ">=" : op;
      }
      if (typeof f.quote_unit === "string") f.quote_unit = f.quote_unit.trim().toUpperCase();
      if (typeof f.metric === "string") {
        const def = metricDefinition(f.metric);
        f.metric = def && (AGENT_FORECAST_METRICS as readonly string[]).includes(def.id)
          ? def.id
          : f.metric.trim().toLowerCase();
      }
      t.forecast = f;
    }

    // 3a. Prose. A column name the model reached for is rewritten to its words
    //     first, then a longer title or thesis is truncated at a boundary: the
    //     rewrite can lengthen text, so the limit is applied after it.
    if (typeof t.title === "string") {
      t.title = truncateAtBoundary(prose(t.title.trim()), FIELD_LIMITS.title);
    }
    if (typeof t.thesis === "string") {
      t.thesis = truncateAtBoundary(prose(t.thesis.trim()), FIELD_LIMITS.thesis);
    }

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
      t.invalidation_conditions = (t.invalidation_conditions as unknown[])
        .filter((c) => typeof c === "string" && c.trim().length > 0)
        .map((c) =>
          truncateAtBoundary(prose(String(c).trim()), FIELD_LIMITS.invalidationCondition),
        );
    }

    // An empty evidence note is prose-less, not a fabrication; name the field
    // (or the supplied source id) it cites. An over-long note is truncated: the
    // citation is the content, and its character count must not cost a Take.
    if (Array.isArray(t.evidence)) {
      t.evidence = (t.evidence as unknown[]).map((e) => {
        if (e && typeof e === "object" && !Array.isArray(e)) {
          const ev = e as Record<string, unknown>;
          if (typeof ev.note === "string" && ev.note.trim() === "") {
            if (typeof ev.field === "string") return { ...ev, note: citedFieldWords(ev.field) };
            if (typeof ev.source === "string") return { ...ev, note: citedSourceWords(ev.source) };
          }
          if (typeof ev.note === "string") {
            return {
              ...ev,
              note: truncateAtBoundary(prose(ev.note.trim()), FIELD_LIMITS.evidenceNote),
            };
          }
        }
        return e;
      });
    }

    out = { ...out, take: t };
  }

  // 4. The forecast's sign and its operator must not disagree.
  //
  // `expected_move_pct` is a *magnitude*: `decide.ts` applies it with the
  // operator (`>=` sizes up, `<=` sizes down). A model that has been told to
  // preserve signs in prose writes `-3` for "down 3%", which used to be read as
  // "no view" and turned every bearish Take into an abstention. The sign is
  // redundant when it agrees with the operator and contradictory when it does
  // not, so:
  //
  //   pct === 0 / non-finite     -> abstain ("no view"); a real zero.
  //   pct < 0 with a `<`/`<=`    -> a decline; size with |pct|, operator intact,
  //                                 so the derived target lands *below* the base.
  //   pct < 0 with a `>`/`>=`    -> the model stated a decline and an upside
  //                                 predicate; abstain with its own reason rather
  //                                 than silently flipping a direction it did not
  //                                 state.
  //   pct > 0                    -> unchanged; the operator carries direction.
  if (out.decision === "publish") {
    const t = out.take as
      | {
          stance?: unknown;
          forecast?: { expected_move_pct?: unknown; operator?: unknown } | null;
          invalidation_conditions?: unknown[];
        }
      | undefined;
    const pct = t?.forecast?.expected_move_pct;
    if (typeof pct === "number") {
      if (!Number.isFinite(pct)) {
        return { decision: "abstain", abstain_reason: "model forecast a non-finite expected move" };
      }
      if (pct === 0) {
        return { decision: "abstain", abstain_reason: "model forecast a zero expected move" };
      }
      if (pct < 0) {
        const operator = typeof t?.forecast?.operator === "string" ? t.forecast.operator : "";
        const bearishOperator = operator === "<=" || operator === "<";
        if (!bearishOperator) {
          const stance = typeof t?.stance === "string" ? ` (${t.stance} stance)` : "";
          return {
            decision: "abstain",
            abstain_reason: `model stated a ${Math.abs(pct)}% decline but a "${operator || "missing"}" forecast${stance}, which contradicts the direction it stated`,
          };
        }
        // Canonical magnitude + unchanged operator: the target derives below the
        // base, which is what a decline means.
        out = {
          ...out,
          take: { ...t, forecast: { ...t!.forecast, expected_move_pct: Math.abs(pct) } },
        };
      }
    }
    const cleaned = out.take as { invalidation_conditions?: unknown[]; evidence?: unknown } | undefined;
    if (Array.isArray(cleaned?.invalidation_conditions) && cleaned.invalidation_conditions.length === 0) {
      return {
        decision: "abstain",
        abstain_reason: "model published without invalidation conditions",
      };
    }
    // A take that carries no citations is not a Take. Abstaining is honest;
    // inventing or accepting an empty evidence set is not. A publish with no
    // `take` at all is left for the schema, because that is a malformed reply
    // rather than a view without support.
    if (cleaned && (!Array.isArray(cleaned.evidence) || cleaned.evidence.length === 0)) {
      return { decision: "abstain", abstain_reason: "model published without evidence" };
    }
  }

  return out;
}

/** Backwards-compatible alias. */
export const normalizeAbstainReason = normalizeModelOutput;
