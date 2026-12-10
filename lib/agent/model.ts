import type { ModelRequest, ModelResponse } from "./types";

/**
 * Model access is an injected adapter, not a hard dependency.
 *
 * Why: the agent's value is the binding between output and snapshot, and that
 * binding must be testable without a network call or a paid key. The verifier
 * does not care who produced the text — so the same checks apply to a stub, a
 * local model, or a hosted API.
 *
 * `deterministic-stub` is a *rule engine*, not a language model. It reads the
 * snapshot, applies a fixed set of thresholds to the fields, and emits the same
 * JSON shape a model would. It is labelled as such everywhere it is recorded, so
 * no reader can mistake its output for a model's.
 */
export interface ModelAdapter {
  label: string;
  /** True only when a real model produces the text. Recorded on every run. */
  isLanguageModel: boolean;
  generate(req: ModelRequest): Promise<ModelResponse>;
}

function pickNumber(prompt: string, field: string): number | null {
  const line = new RegExp(`^- ${field}: (.+)$`, "m").exec(prompt);
  if (!line) return null;
  const parsed = Number(line[1].replace(/[$,%\s]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Deterministic policy over the snapshot fields.
 *
 * The thresholds are a documented stance, not a secret: a directional claim
 * needs agreement between the 24h and 7d windows, and a move worth describing.
 * When the windows disagree, there is no directional read and the stub abstains
 * — the same conclusion a careful human would reach from these fields alone.
 */
/** Four significant places: enough to identify the number, short enough to read. */
function round4(v: number): number {
  return Number(v.toPrecision(4));
}

export const deterministicStub: ModelAdapter = {
  label: "deterministic-stub",
  isLanguageModel: false,
  async generate(req: ModelRequest): Promise<ModelResponse> {
    const started = Date.now();
    const price = pickNumber(req.prompt, "current_price");
    const change24 = pickNumber(req.prompt, "price_change_percentage_24h");
    const change7d = pickNumber(req.prompt, "price_change_percentage_7d_in_currency");
    const volume = pickNumber(req.prompt, "total_volume");
    const high = pickNumber(req.prompt, "high_24h");
    const low = pickNumber(req.prompt, "low_24h");

    const abstain = (reason: string) =>
      JSON.stringify({ decision: "abstain", abstain_reason: reason });

    if (price === null || change24 === null || change7d === null) {
      return {
        text: abstain("the snapshot lacks a price or one of the trend windows, so no directional view is supported"),
        adapter: deterministicStub.label,
        latencyMs: Date.now() - started,
      };
    }

    if (Math.sign(change24) !== Math.sign(change7d) || change24 === 0 || change7d === 0) {
      return {
        text: abstain(
          "the 24h and 7d windows disagree on direction, so the snapshot supports a description but not a directional claim",
        ),
        adapter: deterministicStub.label,
        latencyMs: Date.now() - started,
      };
    }

    const bullish = change24 > 0;
    const stance = bullish ? "bullish" : "bearish";
    const strength = Math.min(60, Math.max(3, Math.abs(change7d)));
    const horizonDays = 14;

    const evidence: { field: string; note: string }[] = [
      {
        field: "price_change_percentage_24h",
        note: "the short window sets the immediate direction",
      },
      {
        field: "price_change_percentage_7d_in_currency",
        note: "the weekly window either confirms or contradicts the daily move",
      },
    ];
    if (volume !== null) {
      evidence.push({ field: "total_volume", note: "turnover shows the move is being traded, not just marked" });
    }
    if (high !== null && low !== null) {
      evidence.push({ field: "high_24h", note: "the day's upper bound" });
      evidence.push({ field: "low_24h", note: "the day's lower bound" });
    }

    const windowPhrase = `The 24h change is ${change24.toFixed(2)}% and the 7d change is ${change7d.toFixed(
      2,
    )}%, so both windows point ${bullish ? "up" : "down"}.`;
    const thesis = [
      `This is a description of the retrieved snapshot for price ${round4(price)}, not a causal story.`,
      windowPhrase,
      "The claim is that the direction persists over the stated horizon because the two windows agree; the snapshot contains no information about why the move happened.",
      "If the two windows diverge on the next read, the basis for this Take is gone.",
    ].join(" ");

    const text = JSON.stringify({
      decision: "publish",
      confidence: 0.55,
      take: {
        title: `${stance === "bullish" ? "Both windows up" : "Both windows down"}: direction holds on the retrieved snapshot`,
        stance,
        horizon_days: horizonDays,
        thesis,
        invalidation_conditions: [
          "The 24h and 7d change no longer agree on direction",
          "A fresh snapshot moves price back through the opposite side of the recorded 24h range",
        ],
        forecast: {
          metric: "price_usd",
          operator: bullish ? ">=" : "<=",
          expected_move_pct: Math.round(strength * 100) / 100,
          quote_unit: "USD",
        },
        evidence,
      },
    });

    return { text, adapter: deterministicStub.label, latencyMs: Date.now() - started };
  },
};

/**
 * OpenAI-compatible chat endpoint. Unverified in this environment: no key is
 * configured, so this adapter is never selected here and its output has never
 * been observed. It exists so a deployment with a key can swap the text source
 * without touching verification, which is the part that must not change.
 */
export function openAiCompatibleAdapter(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Abort a stalled endpoint so the run fails closed instead of hanging. */
  timeoutMs?: number;
}): ModelAdapter {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  return {
    label: `openai-compatible:${opts.model}`,
    isLanguageModel: true,
    async generate(req: ModelRequest): Promise<ModelResponse> {
      const started = Date.now();
      const res = await fetch(`${opts.baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${opts.apiKey}` },
        // A hung endpoint must reject, not hang: run.ts writes an agent_runs row
        // on every thrown path, and a fetch that never settles never gets there.
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: opts.model,
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.prompt },
          ],
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`model endpoint ${res.status}: ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const text = json.choices?.[0]?.message?.content;
      if (!text) throw new Error("model endpoint returned no content");
      return { text, adapter: `openai-compatible:${opts.model}`, latencyMs: Date.now() - started };
    },
  };
}

/**
 * Pick the adapter. A configured endpoint wins; otherwise the stub runs and the
 * run record says so, so nobody has to guess which one produced a Take.
 */
export function resolveAdapter(): ModelAdapter {
  const key = process.env.AGENT_MODEL_API_KEY;
  const baseUrl = process.env.AGENT_MODEL_BASE_URL;
  const model = process.env.AGENT_MODEL_ID;
  if (key && baseUrl && model) {
    return openAiCompatibleAdapter({ baseUrl, apiKey: key, model });
  }
  return deterministicStub;
}
