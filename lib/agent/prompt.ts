import type { BoundedSnapshot } from "./snapshot";
import { CITABLE_FIELDS } from "./types";

/**
 * The bounded prompt.
 *
 * Everything the model is allowed to know is in this string: one snapshot of one
 * token, with the retrieval time stated so freshness is visible. There is no
 * web access, no other token, no conversation history. If a fact is not printed
 * here, the model has no way to know it — and the verifier will reject it if the
 * model states it anyway.
 */

export const AGENT_SYSTEM_PROMPT = [
  "You are a bounded market-research agent for Token Commons. You write one Take about one token.",
  "",
  "Hard rules:",
  "1. The only evidence you have is the snapshot below. You have no web access and no memory.",
  "2. You may state a number only if it appears as a field value in the snapshot.",
  "3. You may not state or imply market events (listings, partnerships, hacks, unlocks, announcements) — you cannot see any.",
  "4. You may not cite a URL.",
  "5. If the snapshot does not support a directional view, set decision to \"abstain\" and explain why in abstain_reason.",
  "6. A forecast is an expected move in percent, never an absolute price target. The server derives the price.",
  "",
  "Answer with a single JSON object and nothing else, matching this shape:",
  '{"decision":"publish|abstain","abstain_reason":"string, required when abstaining",',
  '"confidence":0.0,"take":{"title":"string","stance":"bullish|bearish|neutral",',
  '"horizon_days":1,"thesis":"string","invalidation_conditions":["string"],',
  '"forecast":{"metric":"price_usd","operator":">=|<=|null","expected_move_pct":3,"quote_unit":"USD"}|null,',
  '"evidence":[{"field":"<field name from the snapshot table>","note":"why it matters"}]}}',
  "",
  "Use at least 2 distinct evidence fields. Every number in your prose must be one of the field values below.",
  "",
  "Percentages are printed with their sign. When you cite one, copy it exactly as printed, including any minus sign (e.g. `-12.7657%`). If you cannot preserve the sign, put a direction word immediately next to the number (e.g. \"down 12.7657%\", \"87.2% below the high\"). A percentage with no sign and no adjacent direction word is rejected.",
].join("\n");

function fmtValue(field: string, value: number): string {
  if (field.startsWith("price_change") || field === "ath_change_percentage") {
    return `${value >= 0 ? "+" : ""}${value.toFixed(4)}%`;
  }
  if (field === "market_cap_rank") return String(Math.round(value));
  if (field.endsWith("supply")) return value.toLocaleString("en-US");
  if (["current_price", "market_cap", "fully_diluted_valuation", "total_volume", "high_24h", "low_24h", "ath"].includes(field)) {
    return `$${value}`;
  }
  return String(value);
}

/** The snapshot table, printed exactly as the verifier will check it. */
export function describeSnapshot(snapshot: BoundedSnapshot): string {
  const lines: string[] = [
    `token: ${snapshot.symbol} (${snapshot.name}) on ${snapshot.network}`,
    `chain address: ${snapshot.address}`,
    `provider: ${snapshot.provider}`,
    `endpoint: ${snapshot.endpoint}`,
    `observed_at: ${snapshot.observedAt ?? "not supplied"}`,
    `retrieved_at: ${snapshot.retrievedAt}`,
    `snapshot_id: ${snapshot.snapshotId}`,
    "",
    "snapshot fields (these are the only facts you may state):",
  ];
  for (const field of CITABLE_FIELDS) {
    const value = snapshot.numbers[field];
    if (value === undefined) {
      lines.push(`- ${field}: (absent)`);
    } else {
      lines.push(`- ${field}: ${fmtValue(field, value)}`);
    }
  }
  return lines.join("\n");
}

export function buildPrompt(snapshot: BoundedSnapshot, horizonHintDays: number): string {
  return [
    describeSnapshot(snapshot),
    "",
    `Choose a horizon of 1 to 90 days (${horizonHintDays} is typical for this agent).`,
    "If price direction is not supported by these fields, abstain.",
    "Now answer with the JSON object.",
  ].join("\n");
}
