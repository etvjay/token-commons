import type { BoundedSnapshot } from "./snapshot";
import {
  contextDates,
  contextNumbers,
  contextSources,
  findDerived,
  findNews,
  findPool,
  findRivalTake,
  formatUsd,
  quotableText,
  type AgentContext,
} from "./context";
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
 * evidence the run supplied: the stored snapshot, the context layers it was
 * given (reported news, liquidity, rival Takes, derived facts), or a structural
 * value such as the declared horizon. Anything else is rejected and the run does
 * not publish.
 *
 * The evidence rows are rendered from the source by this module, never taken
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

/**
 * The words a reader sees for a field, exported so the prompt names a fact the
 * same way the evidence line under it will. Two spellings of one column is how a
 * model learns to write "price_change_percentage_24h" in a thesis.
 */
export function fieldLabel(field: CitableField): string {
  return FIELD_LABEL[field];
}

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

/**
 * Time-window labels name a field, not a claim.
 *
 * Models write the window as "24h", "7d", but just as often as "24-hour",
 * "24 hours", "7-day", "the 7 days", "30-day". All of those are the same
 * structural label and none is a market quantity, so the bare numeral must not
 * be rejected as an unsupported claim. The unit alternation requires a real unit
 * word, so "24 of 30 tokens" is left alone.
 */
const WINDOW_TOKEN =
  /(?<![\w.])(?:1|7|14|24|30|90)[-–]?\s*(?:(?:trading|calendar|rolling|consecutive|straight)\s+)?(?:h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|month|months|y|yr|yrs|year|years|session|sessions)\b/gi;

/** A numeral, optionally signed, with thousands separators and a scale suffix. */
const NUMERAL = /-?\$?\d[\d,]*(?:\.\d+)?\s?[kmbt]?\b/gi;

const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 };

/**
 * Words that assert a direction. A percentage change is negative in the
 * snapshot but a reader writes it as a magnitude plus a direction: "down 4.46%",
 * "12.76% below the all-time high". The verifier has to accept that, without
 * letting a bullish Take cite a decline as a gain — so the direction word is
 * checked against the sign of the field, never ignored.
 */
const NEG_DIRECTION =
  /\b(down|fell|fall|falling|dropped|drop|drops|declin\w*|decreas\w*|lower\w*|loss|losses|below|beneath|slid|slide|slipp\w*|sank|sink\w*|plung\w*|retreat\w*|tumbl\w*|negative|deteriorat\w*|weaken\w*|soften\w*|slacken\w*|erod\w*|fade\w*|shrink\w*|contract\w*|slump\w*)\b/gi;
const POS_DIRECTION =
  /\b(up|rose|rise|rises|rising|gained?|gains|higher|above|climb\w*|increas\w*|surge\w*|rall\w*|advanc\w*|positive|strengthen\w*|improv\w*|firm\w*|accelerat\w*)\b/gi;

/**
 * How far from a percentage a direction word still governs it. Financial prose
 * often puts the direction at the head of a clause ("Momentum deteriorated over
 * the week, with the figure reaching 12.7657%"), so allow a comfortable span.
 * The predicate is still direction-vs-sign, so a wider window cannot turn a
 * contradiction ("up X%" against a negative field) into an acceptance.
 */
const DIRECTION_WINDOW = 90;

/**
 * The precision the prompt prints field values at. A claim is allowed to be one
 * rounding step coarser than that, and no more: rounding a printed 4dp value to
 * 2dp is faithful, while slicing digits out of a number is arithmetic the agent
 * did not do and cannot cite.
 */
const PROMPT_DECIMALS = 4;

/** External claims the snapshot cannot support on its own. */
const EVENT_VOCAB =
  /\b(listing|listed|delist\w*|partnership|partnered|airdrop|hack(?:ed)?|exploit(?:ed)?|acquisition|acquired|merger|announce[ds]?|unlock(?:ed|s)?|burn(?:ed)?|lawsuit|sec filing|etf approval)\b/gi;

/**
 * Quoted spans. A quotation is a citation: if the run did not supply that exact
 * text, the model wrote it, and a written citation is a fabricated source.
 */
const QUOTED = /["“„]([^"“”„]{4,300})["“”]/g;

/** A calendar date, as printed in a supplied timestamp. */
const DATE_TOKEN = /\b\d{4}-\d{2}-\d{2}\b/g;

/**
 * Attribution phrases. "According to Bloomberg" is a citation of a source the
 * agent does not have, so it must be checked against what the run supplied.
 */
const ATTRIBUTION_FORWARD =
  /\b(?:[Aa]s reported by|[Aa]ccording to|[Rr]eported by)\s+(?:the\s+)?([A-Z][\w&.'’\-]{1,30}(?:\s+[A-Z][\w&.'’\-]{0,30}){0,2})/g;
const ATTRIBUTION_BACKWARD =
  /\b([A-Z][\w&.'’\-]{1,30}(?:\s+[A-Z][\w&.'’\-]{0,30}){0,2})\s+(?:reports|reported|writes|wrote|says|said|notes|noted|states|stated)\b/g;

/**
 * Subjects that are not a publisher citation: the data the run supplied, said
 * plainly. Kept small and generic on purpose — everything else must be a name
 * the context actually gave the model.
 */
const GENERIC_SUBJECTS = new Set([
  "the snapshot",
  "the data",
  "the retrieved snapshot",
  "the pool data",
  "the news",
  "the news item",
  "the report",
  "the headline",
  "the source",
  "the evidence",
  "the store",
  "the take",
  "this take",
  "the agent",
  "the model",
  "the feed",
  "the provider",
  "the list",
  "the table",
  "the fields",
]);

interface ParsedNumeral {
  raw: string;
  value: number;
  /** Half a unit in the last written place, after any k/m/b suffix. */
  tolerance: number;
  /** Direction asserted by nearby words: 1 up, -1 down, 0 none/ambiguous. */
  direction: 1 | -1 | 0;
  /**
   * Can this token plausibly be a falsified datum?
   *
   * A figure with a decimal point, a currency prefix or a k/m/b scale suffix is
   * a measurement and must trace to the evidence. A bare integer is a count, an
   * ordinal or a round phrase ("top 100", "100%", "three sessions"), and holding
   * those to the snapshot produced rejections of correct prose.
   */
  precise: boolean;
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
    direction: 0,
    precise: /\$/.test(raw) || decimals > 0 || scaleMatch !== null,
  };
}

/**
 * Direction asserted by the words near a numeral.
 *
 * The nearest direction word within DIRECTION_WINDOW characters wins. "down
 * 4.46%", "4.46% decline", "79.8% below ATH" all read as negative; "up 2.1%"
 * reads positive. When nothing decides, the result is 0 (undirected).
 */
function directionNear(text: string, index: number): 1 | -1 | 0 {
  let best = { dist: Infinity, dir: 0 as 1 | -1 | 0 };
  for (const [src, dir] of [
    [NEG_DIRECTION, -1] as [RegExp, -1],
    [POS_DIRECTION, 1] as [RegExp, 1],
  ]) {
    const re = new RegExp(src.source, src.flags);
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      // Distance from the numeral to this word's span (0 if it overlaps).
      const dist = index < start ? start - index : index > end ? index - end : 0;
      if (dist < best.dist) best = { dist, dir };
    }
  }
  return best.dist <= DIRECTION_WINDOW ? best.dir : 0;
}

/**
 * Is `claim` a faithful rendering of `actual`?
 *
 * A claimed number is accepted when the true value rounds to it at the claimed
 * precision: "59.18" is fine for 59.18000001 and for 59.183; "$3.46B" is fine for
 * 3,460,749,776. A number that is merely near — or arithmetically derived from
 * the snapshot — is not accepted, because it cannot be read off the snapshot.
 *
 * Signed fields are special. A model writes a negative change as a magnitude
 * with a direction word ("down 4.46%" for -4.46293), so a bare magnitude is
 * accepted **only when the nearby direction agrees with the sign of the field**:
 * "down 4.46%" against -4.46293 passes, but "up 4.46%" against -4.46293 is a
 * lie and is rejected. Comparing magnitudes alone would let a bullish Take cite
 * a decline as a gain, which is the exact failure this verifier exists to stop.
 */
function matchesClaim(claim: ParsedNumeral, actual: number): boolean {
  // A little slack for float noise at the edge of a rounding step.
  const tol = claim.tolerance * 1.000001 + 1e-9;

  // Direct match: the same signed value (covers positive fields and any prose
  // that writes the sign explicitly, e.g. "-4.4629%").
  if (Math.abs(actual - claim.value) <= tol) return true;

  // Magnitude match for a signed field: only if the prose direction agrees.
  if (actual < 0 && claim.value >= 0 && Math.abs(actual + claim.value) <= tol) {
    return claim.direction === -1;
  }

  return false;
}

/** Collect numerals from free text, attaching percent-ness and nearby direction. */
function numeralsIn(text: string): ParsedNumeral[] {
  const out: ParsedNumeral[] = [];
  for (const m of text.matchAll(NUMERAL)) {
    const parsed = parseNumeral(m[0]);
    if (!parsed) continue;
    const index = m.index ?? 0;
    parsed.direction = directionNear(text, index);
    out.push(parsed);
  }
  return out;
}

function unsupportedIn(text: string, allowed: number[], extraAllowed: number[]): string[] {
  // Strip window labels before scanning, but keep the original for direction.
  const stripped = text.replace(WINDOW_TOKEN, " ");
  const pool = [...allowed, ...extraAllowed];
  return numeralsIn(stripped)
    // Only a figure that could be a measurement can be a falsified measurement.
    .filter((n) => n.precise)
    .filter((n) => !pool.some((v) => matchesClaim(n, v)))
    .map((n) => n.raw.trim());
}

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[“”„]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function wordCount(s: string): number {
  return s.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * What the run supplied, in the shape the prose checks need. Built once per
 * verification so the checks stay cheap and identical across prose surfaces.
 */
export interface SuppliedEvidence {
  numbers: number[];
  /** Verbatim-quotable text: headlines and rival Take titles. */
  quotable: string[];
  /** Names an attribution may reference, lowercased. */
  attributable: string[];
  /** Calendar dates (YYYY-MM-DD) that appear in supplied timestamps. */
  dates: Set<string>;
  /** URLs the run supplied. */
  urls: Set<string>;
  /** Lowercased headlines, for tracing an event claim to a report. */
  reportedText: string;
  /** Lowercased rival Take titles and openings, for tracing a *described premise*. */
  rivalText: string;
}

export function suppliedEvidence(
  snapshot: BoundedSnapshot,
  context: AgentContext | undefined,
  extraAllowed: number[] = [],
): SuppliedEvidence {
  const numbers = [
    ...Object.values(snapshot.numbers).filter(
      (v): v is number => typeof v === "number" && Number.isFinite(v),
    ),
    ...extraAllowed,
  ];
  if (!context) {
    return {
      numbers,
      quotable: [],
      attributable: [snapshot.provider.toLowerCase()],
      dates: new Set(),
      urls: new Set(),
      reportedText: "",
      rivalText: "",
    };
  }
  return {
    // A figure printed inside a supplied headline is supplied evidence, so it may
    // be cited. It still has to appear in that headline; this is not a licence to
    // invent a number, and the headline text itself is checked verbatim.
    numbers: [
      ...numbers,
      ...contextNumbers(context),
      ...context.news.flatMap((n) => numeralsIn(n.headline).map((v) => v.value)),
    ],
    quotable: quotableText(context),
    attributable: contextSources(context, snapshot),
    dates: new Set(contextDates(context, snapshot)),
    urls: new Set(context.news.map((n) => n.url).filter((u): u is string => !!u)),
    reportedText: context.news.map((n) => n.headline.toLowerCase()).join(" \n "),
    rivalText: context.rivalTakes
      .map((t) => `${t.title} ${t.excerpt}`.toLowerCase())
      .join(" \n "),
  };
}

/** Does this quoted span exist verbatim in text the run supplied? */
function quoteIsSupplied(span: string, supplied: SuppliedEvidence): boolean {
  const needle = normalizeText(span);
  if (needle === "") return true;
  return supplied.quotable.some((q) => normalizeText(q).includes(needle));
}

function attributionIsSupplied(name: string, supplied: SuppliedEvidence): boolean {
  const norm = normalizeText(name)
    .replace(/[.,;:]+$/, "")
    .replace(/^the\s+/, "the ");
  if (GENERIC_SUBJECTS.has(norm)) return true;
  if (GENERIC_SUBJECTS.has(norm.replace(/^the\s+/, ""))) return true;
  return supplied.attributable.some((s) => norm === s || norm.startsWith(`${s} `) || s.startsWith(`${norm} `));
}

/**
 * An event claim is admissible only when the run supplied the event: a headline
 * that reports it, or a rival Take whose premise names it.
 *
 * The second case matters because answering a rival is the product's premise
 * ("the rival says an unlock adds supply"). Naming that premise is not the agent
 * asserting the event happened, and rejecting it made correct output fail.
 * With no news and no rival Takes this is exactly the old rule: the agent cannot
 * see any event, so claiming one fails.
 */
function eventIsReported(word: string, supplied: SuppliedEvidence): boolean {
  if (reportedInText(word, supplied.reportedText)) return true;
  return reportedInText(word, supplied.rivalText);
}

function reportedInText(word: string, haystack: string): boolean {
  // Inflection differs between the claim and the headline ("partnership" /
  // "partners", "announced" / "announces"), so try the word, its suffix-stripped
  // stem, and that stem's first six letters. All of them still have to appear in
  // a headline the run supplied, so an event nobody reported cannot pass.
  const lower = word.toLowerCase();
  const stems = new Set<string>([lower, lower.replace(/(ing|ed|d|s)$/, "")]);
  for (const stem of [...stems]) if (stem.length > 6) stems.add(stem.slice(0, 6));
  if (haystack === "") return false;
  return [...stems].some((s) => s.length >= 4 && haystack.includes(s));
}

export interface VerifyContext {
  snapshot: BoundedSnapshot;
  /** Structural numbers that are not market facts, e.g. the declared horizon. */
  extraAllowed?: number[];
  /** The supplied context layers (#28). Absent means the strict snapshot-only run. */
  context?: AgentContext;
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

function metricEvidence(
  field: CitableField,
  value: number,
  note: string,
  snapshot: BoundedSnapshot,
): VerifiedEvidence {
  return {
    field,
    value,
    sourceId: null,
    kind: "market_metric",
    claim: renderEvidenceClaim(field, value),
    note,
    provider: snapshot.provider,
    sourceRef: `snapshot:${snapshot.snapshotId}#${field}`,
    sourceUrl: null,
    observedAt: snapshot.observedAt,
  };
}

/** Resolve one context citation to a server-rendered evidence row. */
function contextEvidence(
  sourceId: string,
  note: string,
  snapshot: BoundedSnapshot,
  context: AgentContext,
): VerifiedEvidence | null {
  const news = findNews(context, sourceId);
  if (news) {
    const when = news.publishedAt ? ` on ${news.publishedAt.slice(0, 10)}` : "";
    return {
      field: null,
      value: null,
      sourceId,
      kind: "external_source",
      claim: `${news.publisher} reported${when}: "${news.headline}"`,
      note,
      provider: news.publisher,
      sourceRef: `event:${news.eventId}`,
      sourceUrl: news.url,
      observedAt: news.publishedAt,
    };
  }

  const pool = findPool(context, sourceId);
  if (pool) {
    const parts: string[] = [];
    if (pool.reserveInUsd !== null) parts.push(`reserve ${formatUsd(pool.reserveInUsd)}`);
    if (pool.volume24hUsd !== null) parts.push(`24h volume ${formatUsd(pool.volume24hUsd)}`);
    return {
      field: null,
      value: pool.reserveInUsd,
      sourceId,
      kind: "onchain_metric",
      claim: `${pool.dex} pool ${pool.poolName}${parts.length ? `: ${parts.join(", ")}` : ""}`,
      note,
      provider: pool.provider,
      sourceRef: `pool:${pool.poolAddress}`,
      sourceUrl: null,
      observedAt: pool.observedAt,
    };
  }

  const derived = findDerived(context, sourceId);
  if (derived) {
    return {
      field: null,
      value: derived.value,
      sourceId,
      kind: "market_metric",
      claim: `derived from snapshot ${snapshot.snapshotId}: ${derived.label} ${derived.printed}`,
      note,
      provider: snapshot.provider,
      sourceRef: `snapshot:${snapshot.snapshotId}#derived:${derived.key}`,
      sourceUrl: null,
      observedAt: snapshot.observedAt,
    };
  }

  const rival = findRivalTake(context, sourceId);
  if (rival) {
    const who = rival.authorName ?? "another author";
    return {
      field: null,
      value: null,
      sourceId,
      kind: "author_claim",
      claim: `${who} argued ${rival.stance}${rival.predicate ? ` (${rival.predicate})` : ""}: "${rival.title}"`,
      note,
      provider: "Token Commons",
      sourceRef: `take:${rival.takeId}`,
      sourceUrl: null,
      observedAt: rival.createdAt,
    };
  }

  return null;
}

export function verifyTake(output: ModelOutput, ctx: VerifyContext): VerificationResult {
  const problems: VerificationProblem[] = [];
  const evidence: VerifiedEvidence[] = [];
  const extra = ctx.extraAllowed ?? [];
  const supplied = suppliedEvidence(ctx.snapshot, ctx.context, extra);
  const allowed = supplied.numbers;
  const hasContext = !!ctx.context;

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
    let text = surface.text;

    // 1. Quotations. A quote must be text the run supplied, verbatim. A
    //    paraphrase inside quotation marks is a fabricated citation.
    for (const m of [...text.matchAll(QUOTED)]) {
      const span = m[1];
      if (quoteIsSupplied(span, supplied)) {
        text = text.replace(m[0], " ");
      } else if (wordCount(span) >= 3) {
        problems.push({
          code: "unsupported_citation",
          detail: `${surface.where} quotes "${span.slice(0, 80)}", which is not verbatim in any headline or Take the run supplied`,
        });
      }
    }

    // 2. Dates. A supplied timestamp may be cited; an invented one may not.
    for (const m of [...text.matchAll(DATE_TOKEN)]) {
      const value = m[0];
      if (hasContext && supplied.dates.has(value)) {
        text = text.replace(value, " ");
      } else {
        problems.push({
          code: "unsupported_citation",
          detail: `${surface.where} states the date ${value}, which is not a timestamp the run supplied`,
        });
      }
    }

    // 3. Numbers, from the snapshot and the supplied context layers.
    const bad = unsupportedIn(text, allowed, []);
    for (const raw of bad) {
      problems.push({
        code: "unsupported_numeric",
        detail: `${surface.where} states "${raw}", which is not a supplied value (snapshot ${ctx.snapshot.snapshotId})`,
      });
    }

    // 4. URLs. Only a URL the run supplied may be repeated.
    for (const url of surface.text.match(/\bhttps?:\/\/\S+/gi) ?? []) {
      if (supplied.urls.has(url.replace(/[),.;]+$/, ""))) continue;
      problems.push({
        code: "unsupported_url",
        detail: `${surface.where} cites ${url}; the run supplied no such source`,
      });
    }

    // 5. Attribution. "According to <name>" must name a source the run gave.
    for (const re of [ATTRIBUTION_FORWARD, ATTRIBUTION_BACKWARD]) {
      const rx = new RegExp(re.source, re.flags);
      for (const m of surface.text.matchAll(rx)) {
        const name = m[1];
        if (attributionIsSupplied(name, supplied)) continue;
        problems.push({
          code: "unsupported_citation",
          detail: `${surface.where} attributes a claim to "${name}", which is not a source the run supplied`,
        });
      }
    }

    // 6. Event claims must be traceable to a reported headline.
    const ev = new RegExp(EVENT_VOCAB.source, EVENT_VOCAB.flags);
    for (const m of surface.text.matchAll(ev)) {
      if (eventIsReported(m[0], supplied)) continue;
      problems.push({
        code: "unsupported_event",
        detail: `${surface.where} claims a market event ("${m[0]}"), which no supplied report states`,
      });
    }
  }

  const seen = new Set<string>();
  for (const e of take.evidence) {
    if (e.source) {
      if (seen.has(e.source)) {
        problems.push({ code: "duplicate_evidence", detail: `evidence cites ${e.source} more than once` });
        continue;
      }
      const resolved = ctx.context ? contextEvidence(e.source, e.note, ctx.snapshot, ctx.context) : null;
      if (!resolved) {
        problems.push({
          code: "unknown_source",
          detail: `evidence cites ${e.source}, which the run did not supply (valid: ${
            ctx.context
              ? [
                  ...ctx.context.news.map((n) => n.id),
                  ...ctx.context.pools.map((p) => p.id),
                  ...ctx.context.derived.map((d) => d.id),
                  ...ctx.context.rivalTakes.map((t) => t.id),
                ].join(", ") || "none"
              : "none"
          })`,
        });
        continue;
      }
      seen.add(e.source);
      evidence.push(resolved);
      continue;
    }

    if (!e.field) continue;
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
    evidence.push(metricEvidence(e.field, value, e.note, ctx.snapshot));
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
