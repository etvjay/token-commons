/**
 * The brief: what a model is allowed to say about a matched news item, and the
 * checks its output has to pass before anything is published.
 *
 * A brief is not reported journalism. It is a model summarising items we
 * already hold, each of which has a publisher and a URL, plus the token the
 * items were matched to. The rules below are the whole contract:
 *
 *   - Every sentence names the items it rests on, by the ids it was given.
 *   - A sentence that cites nothing is refused: the run records `unsupported`
 *     and nothing is published.
 *   - An id that was not in the prompt is refused: the run records `rejected`
 *     and nothing is published.
 *   - A number that is not in the sources the sentence cites is refused the
 *     same way, so a figure cannot be invented between two true sentences.
 *   - Three sentences is the ceiling. A day with nothing to say produces no
 *     sentence at all, which is a decision made by the caller, not here.
 */

import { isoDate } from "./format";

export const MAX_BRIEF_SENTENCES = 3;
export const MAX_BRIEF_CHARS = 700;

/** The id a sentence uses when it rests on the stored market read, not an item. */
export const MARKET_SOURCE_ID = "market";

/**
 * The label every surface prints under a brief. It says what the object is
 * before the reader has to work it out: a summary by a model, from the sources
 * named beneath it.
 */
export const BRIEF_LABEL =
  "Summarised by a model from the sources listed. This is not a report by a person.";

export const BRIEF_ABSENCE = (symbol: string): string =>
  `A brief appears here only after a news item is ingested, attached to ${symbol} by a named term, and cited by a model. Until then the strip stays empty rather than filled with a guess.`;

export interface BriefSource {
  id: string;
  publisher: string;
  title: string;
  body: string;
  url: string;
  publishedAt: string | null;
  /** The term that attached the item to this token. */
  term?: string;
}

export interface BriefMarketRead {
  symbol: string;
  priceUsd: number | null;
  change24hPct: number | null;
  retrievedAt: string | null;
}

/**
 * A stored read older than this is not offered to the model at all. A brief
 * covers the last day, and a price from twelve hours ago printed beside it
 * would read as current, which is the substitution the freshness rules exist to
 * prevent.
 */
export const MARKET_READ_MAX_AGE_MINUTES = 90;

/**
 * Whether a stored read is recent enough to print beside a brief.
 *
 * Pure so the rule is tested without a database: a read older than the ceiling
 * is simply not offered, and a brief then rests on its news items alone.
 */
export function marketReadAgeOk(
  retrievedAt: string | null,
  nowMs: number = Date.now(),
): boolean {
  if (!retrievedAt) return false;
  const ms = Date.parse(retrievedAt);
  if (!Number.isFinite(ms)) return false;
  const age = nowMs - ms;
  return age >= -60_000 && age <= MARKET_READ_MAX_AGE_MINUTES * 60_000;
}

function formatPrice(price: number): string {
  if (price >= 1) return price.toFixed(2);
  return Number(price.toPrecision(4)).toString();
}

/** The market block is offered as one citable sentence, never as free context. */
export function marketSourceText(read: BriefMarketRead): string {
  const parts = [`${read.symbol} on-chain market read`];
  if (read.priceUsd !== null) parts.push(`price ${formatPrice(read.priceUsd)} USD`);
  if (read.change24hPct !== null) parts.push(`24h change ${read.change24hPct.toFixed(2)}%`);
  if (read.retrievedAt) parts.push(`read at ${isoDate(read.retrievedAt)}`);
  return `${parts.join(", ")}.`;
}

const SYSTEM_PROMPT = [
  "You write short market briefs for Token Commons.",
  "You are given real news items, each with an id, a publisher, a title and a body, and optionally one stored market read with the id `market`.",
  "",
  "Hard rules:",
  "1. You may only state what the items say. Never add an event, a cause, a number or an expectation that is not written in an item you cite.",
  "2. Return at most three sentences. Zero sentences is correct when the items carry nothing a reader needs.",
  "3. Every sentence must carry `cites`: the ids of the items it rests on, copied exactly as given.",
  "4. A number may only appear in a sentence if that number is written in one of the sources that sentence cites.",
  "5. A token price is not a share price. If you mention the market read, say on-chain.",
  "6. No em dashes. Use a comma, a colon, or a full stop.",
  "7. Do not address the reader, do not give advice, and do not say what a reader should do.",
  "",
  'Return strictly one JSON object: {"sentences":[{"text":"one sentence","cites":["<item id>"]}]}',
].join("\n");

export interface BriefPromptInput {
  token: { symbol: string; name: string; underlying: string | null };
  windowStart: string;
  windowEnd: string;
  sources: BriefSource[];
  market: BriefMarketRead | null;
}

export function buildBriefPrompt(input: BriefPromptInput): { system: string; prompt: string } {
  const lines: string[] = [
    `Token: ${input.token.symbol} (${input.token.name})`,
    input.token.underlying
      ? `It wraps ${input.token.underlying} shares. The token trades on-chain 24 hours a day; the shares do not.`
      : "This is a crypto token.",
    `Window covered: ${input.windowStart} to ${input.windowEnd}`,
    "",
    "News items:",
  ];

  for (const source of input.sources) {
    lines.push(
      `### id: ${source.id}`,
      `Publisher: ${source.publisher}`,
      `Published: ${source.publishedAt ?? "not stated by the publisher"}`,
      `URL: ${source.url}`,
      `Title: ${source.title}`,
      `Body: ${source.body || "the provider supplied no body"}`,
      "",
    );
  }

  if (input.market) {
    lines.push(
      `### id: ${MARKET_SOURCE_ID}`,
      marketSourceText(input.market),
      "",
    );
  }

  lines.push(
    "Write the brief now. Every sentence cites at least one id from the list above.",
    "If the items do not support a brief for this token, return {\"sentences\":[]}.",
  );

  return { system: SYSTEM_PROMPT, prompt: lines.join("\n") };
}

export type BriefRefusalStatus = "rejected" | "unsupported";

export type BriefVerification =
  | { ok: true; body: string; citedIds: string[]; sentences: number }
  | { ok: false; status: BriefRefusalStatus; reason: string };

/** A number as the reader sees it: digits, optional thousands separators, optional percent. */
function numbersIn(text: string): string[] {
  return (text.match(/\d[\d,]*(?:\.\d+)?%?/g) ?? []).map((n) => n.replace(/,/g, ""));
}

function containsNumber(sourceText: string, number: string): boolean {
  const digits = number.replace(/%$/, "");
  const haystack = sourceText.replace(/,/g, "");
  if (haystack.includes(number) || haystack.includes(digits)) return true;
  // "1.4 billion" in prose against "1.4" in a sentence: the digits alone must
  // still be there, which the check above already required.
  return false;
}

/** Em dashes are a copy defect on this crew. Normalise them rather than publish one. */
export function normalizeBriefPunctuation(text: string): string {
  return text
    .replace(/\s*[\u2014]\s*/g, ", ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,:;])/g, "$1")
    .trim();
}

function parseJsonObject(raw: string): unknown {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

/**
 * Check a model's output against the sources it was given.
 *
 * `sourceTextById` returns the text a cited id stands for, or null when the id
 * was never supplied. That is the single place where "it was given this" is
 * decided, so a fixture can prove the refusal paths without a model.
 */
export function verifyBriefOutput(
  raw: string,
  sourceTextById: (id: string) => string | null,
): BriefVerification {
  const parsed = parseJsonObject(raw ?? "");
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, status: "rejected", reason: "the model returned no JSON object" };
  }
  const sentences = (parsed as { sentences?: unknown }).sentences;
  if (!Array.isArray(sentences)) {
    return { ok: false, status: "rejected", reason: "the model returned no sentences array" };
  }
  if (sentences.length === 0) {
    return { ok: false, status: "unsupported", reason: "the model found nothing in the items it could state" };
  }
  if (sentences.length > MAX_BRIEF_SENTENCES) {
    return {
      ok: false,
      status: "rejected",
      reason: `the model wrote ${sentences.length} sentences; the ceiling is ${MAX_BRIEF_SENTENCES}`,
    };
  }

  const texts: string[] = [];
  const cited: string[] = [];

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i] as { text?: unknown; cites?: unknown };
    const text = typeof sentence?.text === "string" ? normalizeBriefPunctuation(sentence.text) : "";
    if (!text) {
      return { ok: false, status: "rejected", reason: `sentence ${i + 1} has no text` };
    }
    if (!Array.isArray(sentence.cites)) {
      return { ok: false, status: "rejected", reason: `sentence ${i + 1} carries no cites list` };
    }
    const cites = sentence.cites.filter((id): id is string => typeof id === "string" && id.length > 0);
    if (cites.length === 0) {
      return {
        ok: false,
        status: "unsupported",
        reason: `sentence ${i + 1} cites no source, so nothing in it can be checked`,
      };
    }

    const citedTexts: string[] = [];
    for (const id of cites) {
      const sourceText = sourceTextById(id);
      if (sourceText === null) {
        return {
          ok: false,
          status: "rejected",
          reason: `sentence ${i + 1} cites ${id}, which was not among the sources it was given`,
        };
      }
      citedTexts.push(sourceText);
      if (!cited.includes(id)) cited.push(id);
    }

    for (const number of numbersIn(text)) {
      if (!citedTexts.some((sourceText) => containsNumber(sourceText, number))) {
        return {
          ok: false,
          status: "unsupported",
          reason: `sentence ${i + 1} states ${number}, which is not in the sources it cites`,
        };
      }
    }

    texts.push(text);
  }

  const body = normalizeBriefPunctuation(texts.join(" "));
  if (body.length > MAX_BRIEF_CHARS) {
    return {
      ok: false,
      status: "rejected",
      reason: `the brief is ${body.length} characters; the ceiling is ${MAX_BRIEF_CHARS}`,
    };
  }
  if (body.includes("\u2014")) {
    return { ok: false, status: "rejected", reason: "the brief contains an em dash" };
  }

  return { ok: true, body, citedIds: cited, sentences: texts.length };
}
