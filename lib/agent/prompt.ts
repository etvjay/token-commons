import type { BoundedSnapshot } from "./snapshot";
import { AGENT_FORECAST_METRICS, CITABLE_FIELDS } from "./types";
import { formatUsd, type AgentContext } from "./context";
import { fieldLabel } from "./verify";

/**
 * The bounded prompt.
 *
 * Everything the model is allowed to know is in this string: one snapshot of one
 * token with the retrieval time stated so freshness is visible, plus the context
 * layers the run supplied (reported news, liquidity, competing Takes, derived
 * facts). There is no web access, no other token, no conversation history. If a
 * fact is not printed here, the model has no way to know it — and the verifier
 * will reject it if the model states it anyway.
 *
 * The framing matters as much as the data. A headline is a *reported* fact with
 * a publisher, not a verified one, and it is evidence that an event happened,
 * not evidence of a direction. The system prompt says so, because a model that
 * treats a headline as a signal will produce confident nonsense from it.
 */

export const AGENT_SYSTEM_PROMPT = [
  "You are a bounded market-research agent for Token Commons. You write one Take about one token, or you abstain.",
  "",
  "Your evidence has four layers, and they are not the same kind of thing:",
  "1. snapshot fields: measured market data from a stated provider at a stated time.",
  "2. reported news: publisher headlines. These are REPORTED facts, not verified truth. A headline is evidence that an event was reported; it is never by itself evidence of a price direction. If you use one, say who reported it and that it was reported.",
  "3. liquidity: pool reserve and 24h volume from a named DEX. Depth and volume change what a move means: the same percentage in a thin pool is not the same event as in a deep one.",
  "4. competing Takes: other authors' ARGUMENTS on this token, not facts. You may disagree with one, endorse it, or explain why it is incomplete. You may not restate its numbers as measured data.",
  "",
  "Hard rules:",
  "a. You may state a number only if it appears as a value in the snapshot table, the derived list, or the liquidity list below.",
  "a2. Name a fact in the words the lists give it (\"24h change\", \"distance from the 24h high\"), never by its key. Keys such as price_change_percentage_24h and context ids such as derived_2 belong in take.evidence and in nothing else: a Take that prints one in its title, thesis, invalidation conditions or evidence notes is reading out our schema instead of making an argument.",
  "b. You may not state or imply a market event that no supplied headline reports.",
  "c. You may not cite a URL that is not printed in the news list.",
  "d. If you quote a headline, copy it exactly; a paraphrase in quotation marks is a fabricated citation and is rejected.",
  "e. If the evidence does not support a directional view, set decision to \"abstain\" and explain why in abstain_reason. Abstaining is a correct, honest answer and is never penalised.",
  "f. A forecast is an expected move in percent of the chosen metric's current value, never an absolute target. The server derives the target.",
  `g. forecast.metric must be one of: ${AGENT_FORECAST_METRICS.join(", ")}. quote_unit is always "USD". A bullish stance must use ">=" and a bearish stance "<=".`,
  "h. A forecast needs a non-zero expected_move_pct: if you cannot state a direction and a size in percent, set decision to \"abstain\" and say what was missing. Do not publish a forecast of 0 and call it a view.",
  "h2. In forecast.expected_move_pct give a positive MAGNITUDE (3 means three percent) and let the operator carry the direction: a bearish forecast uses \"<=\" and sizes 3% below spot. The sign rule for prose percentages does not apply to this field.",
  "i. Cite at most 6 evidence entries, strongest first. A 7th citation is dropped by the server.",
  "",
  "Answer with a single JSON object and nothing else, matching this shape:",
  '{"decision":"publish|abstain","abstain_reason":"string, required when abstaining",',
  '"confidence":0.0,"take":{"title":"string","stance":"bullish|bearish|neutral",',
  '"horizon_days":1,"thesis":"string","invalidation_conditions":["string"],',
  '"forecast":{"metric":"price_usd","operator":">=|<=|null","expected_move_pct":3,"quote_unit":"USD"}|null,',
  '"evidence":[{"field":"<one key from the evidence field keys list>","note":"why it matters"},',
  '{"source":"<news_1|pool_1|take_1|derived_1>","note":"why it matters"}]}}',
  "",
  "Use between 2 and 6 distinct evidence entries, strongest first, each naming either a snapshot field or a supplied context id. Give each note ONE short sentence, at most 240 characters. Every number in your prose must be one of the printed values below.",
  "",
  "A change is printed with its sign. When you cite one, copy it exactly as printed, including any minus sign (e.g. `-12.7657%`). If you cannot preserve the sign, put a direction word immediately next to the number (e.g. \"down 12.7657%\", \"87.2% below the high\"). A change with no sign and no adjacent direction word is rejected.",
  "A position in a range is printed as a bare figure with no sign and no percent sign, because it is a place between two endpoints and not a move (e.g. `93.4132` on a scale where 0 is the 24h low and 100 the 24h high). Cite it as the bare figure and let your words say where in the range it sits. Never add a percent sign or a sign to it, and never describe it as a rise or a fall of that size.",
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
    `observed at: ${snapshot.observedAt ?? "not supplied"}`,
    `retrieved at: ${snapshot.retrievedAt}`,
    `snapshot reference: ${snapshot.snapshotId}`,
    "",
    "snapshot fields (measured; the only market facts you may state). Each is named the way you must name it when you write about it:",
  ];
  for (const field of CITABLE_FIELDS) {
    const value = snapshot.numbers[field];
    if (value === undefined) {
      lines.push(`- ${fieldLabel(field)}: absent in this read`);
    } else {
      lines.push(`- ${fieldLabel(field)}: ${fmtValue(field, value)}`);
    }
  }
  // The keys are printed once, for `take.evidence[].field`, which a program
  // reads and the verifier checks. Printed beside the values instead, they are
  // the words a model reaches for when it writes the thesis.
  lines.push(
    "",
    "evidence field keys (a program reads these: put one in take.evidence[].field and never in your prose):",
    CITABLE_FIELDS.join(", "),
  );
  return lines.join("\n");
}

/**
 * The context layers, printed with the ids the model must cite.
 *
 * Each block states what kind of claim it is, and an empty layer says so plainly
 * rather than disappearing — a model that cannot tell "no news" from "news I
 * was not shown" will guess.
 */
export function describeContext(context: AgentContext): string {
  const lines: string[] = [];

  lines.push("", "reported news for this token (publisher headlines, reported but not verified):");
  if (context.news.length === 0) {
    lines.push("- none routed for this token. Do not describe or imply any event.");
  } else {
    for (const n of context.news) {
      const when = n.publishedAt ? n.publishedAt.slice(0, 10) : "undated";
      const url = n.url ?? "no url";
      lines.push(`- ${n.id} | ${n.publisher} | ${when} | "${n.headline}" | ${url}`);
    }
  }

  lines.push("", `liquidity (${context.pool.provider ?? "no provider"}${context.pool.freshness ? `, ${context.pool.freshness}` : ""}${context.pool.retrievedAt ? `, retrieved ${context.pool.retrievedAt}` : ""}):`);
  if (context.pools.length === 0) {
    lines.push(`- none supplied${context.pool.error ? `: ${context.pool.error}` : ""}. Say nothing about pool depth.`);
  } else {
    for (const p of context.pools) {
      const parts = [`${p.id} | ${p.dex} | ${p.poolName}`];
      if (p.reserveInUsd !== null) parts.push(`reserves ${formatUsd(p.reserveInUsd)}`);
      if (p.volume24hUsd !== null) parts.push(`24h volume ${formatUsd(p.volume24hUsd)}`);
      lines.push(`- ${parts.join(" | ")}`);
    }
  }

  lines.push("", "derived from the snapshot by the server (computed, not measured):");
  if (context.derived.length === 0) {
    lines.push("- none computable from these fields.");
  } else {
    for (const d of context.derived) {
      // The id stays: evidence cites `derived_1`. The key does not, because
      // `range_position_pct` is a column name and the label below is the fact.
      lines.push(`- ${d.id} | ${d.label}: ${d.printed}`);
    }
  }

  lines.push("", "competing Takes on this token (other authors' claims, arguments and not facts):");
  if (context.rivalTakes.length === 0) {
    lines.push("- none yet on this token.");
  } else {
    for (const t of context.rivalTakes) {
      const who = t.authorName ? ` by ${t.authorName}` : "";
      const pred = t.predicate ? ` | predicate: ${t.predicate}` : " | no compiled predicate";
      lines.push(`- ${t.id} | ${t.stance}${who}${pred} | "${t.title}"`);
      if (t.excerpt) lines.push(`  argues: ${t.excerpt}`);
    }
  }

  return lines.join("\n");
}

export function buildPrompt(
  snapshot: BoundedSnapshot,
  horizonHintDays: number,
  context?: AgentContext,
): string {
  return [
    describeSnapshot(snapshot),
    ...(context ? [describeContext(context)] : []),
    "",
    `Choose a horizon of 1 to 90 days (${horizonHintDays} is typical for this agent). A metric whose value is a rolling 24h window (24h high, 24h low) can only be forecast within 30 days.`,
    "Weigh the layers against each other: the snapshot is measurement, the news is a report, the pool is depth, and a rival Take is an argument you may answer.",
    "If the evidence does not support a direction, abstain and say which evidence was missing.",
    "Now answer with the JSON object.",
  ].join("\n");
}
