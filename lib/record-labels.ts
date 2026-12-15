/**
 * One place where a machine identifier becomes English.
 *
 * The record is built from identifiers: provider field names
 * (`price_change_percentage_24h`), derived fact keys (`range_position_pct`),
 * evidence kinds (`onchain_metric`), verdict and status enums (`not_evaluable`)
 * and the fields of an agent's mandate (`must_cite_snapshot`). Each of them is
 * the right name inside the database and the wrong name on a page: a reader who
 * meets `derived_2` mid-sentence is reading our schema, not the argument.
 *
 * Three rules hold this module together:
 *
 *   1. **Nothing is lost.** Every function here returns the identifier it was
 *      given alongside the words, so the caller can keep the exact key in a
 *      `data-` attribute (or leave it in the API row). A page that prints only
 *      the label is a page whose claim cannot be checked by hand.
 *   2. **An unknown key is named, never guessed.** `labelFor` returns null for a
 *      key this module does not know, and callers fall back to a readable
 *      version of the key rather than to an invented label. The test beside this
 *      file fails on any identifier that reaches a page unmapped, which is the
 *      guard against a new metric or a new mandate field shipping as a raw key.
 *   3. **The domain lives in one table.** Metric labels are not restated in the
 *      page view, and the mandate is not rendered by replacing underscores with
 *      spaces: both read from here, so a second rendering cannot word the same
 *      key differently.
 *
 * The registry in `lib/metrics.ts` remains the authority on which metrics can be
 * scored. This module is the authority on how a metric is spelled to a reader,
 * and `record-labels.test.ts` asserts that every registered id, alias and
 * provider field has a label here, so the two cannot drift apart quietly.
 */

import { metricDefinitions } from "./metrics";

/* ------------------------------------------------------------------ metrics */

export interface WordForms {
  /** Sentence position: "Price", "24h price change". */
  label: string;
  /** Running prose: "spot price", "24h change". */
  inline: string;
  /** How this key's figure is printed. Absent for keys that carry no figure. */
  figure?: FactFigure;
}

/**
 * What kind of figure a key holds, which decides how it is printed.
 *
 * A change has a direction, so it carries a sign and a percent sign. A position
 * in a range has neither: it is a place between two endpoints on a scale the
 * label states, and printing it as `+93.4132%` told a reader that the price had
 * risen 93% that day when nothing had moved. The defect was in the presentation,
 * so the fix is here and the stored value is untouched.
 */
export type FactFigure = "signed_pct" | "position" | "ratio";

/**
 * Provider fields, registry ids and the aliases a Take may declare.
 *
 * `lib/metrics.ts` decides what can be scored; this table decides how each of
 * those names reads. A key missing here is a key the page would print raw.
 */
const METRIC_WORDS: Record<string, WordForms> = {
  current_price: { label: "Price", inline: "spot price" },
  price: { label: "Price", inline: "spot price" },
  usd_price: { label: "Price", inline: "spot price" },
  price_usd: { label: "Price", inline: "spot price" },
  market_cap: { label: "Market cap", inline: "market cap" },
  marketcap: { label: "Market cap", inline: "market cap" },
  marketcap_usd: { label: "Market cap", inline: "market cap" },
  market_cap_usd: { label: "Market cap", inline: "market cap" },
  total_volume: { label: "24h volume", inline: "24h volume" },
  volume: { label: "24h volume", inline: "24h volume" },
  volume_24h: { label: "24h volume", inline: "24h volume" },
  volume_usd: { label: "24h volume", inline: "24h volume" },
  total_volume_usd: { label: "24h volume", inline: "24h volume" },
  volume_24h_usd: { label: "24h volume", inline: "24h volume" },
  market_cap_rank: { label: "Market cap rank", inline: "market cap rank" },
  rank: { label: "Market cap rank", inline: "market cap rank" },
  marketcap_rank: { label: "Market cap rank", inline: "market cap rank" },
  cmc_rank: { label: "Market cap rank", inline: "market cap rank" },
  fully_diluted_valuation: { label: "Fully diluted valuation", inline: "fully diluted valuation" },
  fdv: { label: "Fully diluted valuation", inline: "fully diluted valuation" },
  fully_diluted_valuation_usd: { label: "Fully diluted valuation", inline: "fully diluted valuation" },
  fdv_usd: { label: "Fully diluted valuation", inline: "fully diluted valuation" },
  circulating_supply: { label: "Circulating supply", inline: "circulating supply" },
  circulating: { label: "Circulating supply", inline: "circulating supply" },
  circulating_supply_tokens: { label: "Circulating supply", inline: "circulating supply" },
  total_supply: { label: "Total supply", inline: "total supply" },
  supply: { label: "Total supply", inline: "total supply" },
  max_supply: { label: "Max supply", inline: "max supply" },
  high_24h: { label: "24h high", inline: "24h high" },
  high_24h_price_usd: { label: "24h high", inline: "24h high" },
  high_24h_usd: { label: "24h high", inline: "24h high" },
  low_24h: { label: "24h low", inline: "24h low" },
  low_24h_price_usd: { label: "24h low", inline: "24h low" },
  low_24h_usd: { label: "24h low", inline: "24h low" },
  price_change_percentage_24h: { label: "24h price change", inline: "24h change" },
  price_change_24h: { label: "24h price change", inline: "24h change" },
  change_24h_pct: { label: "24h price change", inline: "24h change" },
  price_change_24h_pct: { label: "24h price change", inline: "24h change" },
  price_change_percentage_7d_in_currency: { label: "7d price change", inline: "7d change" },
  price_change_7d: { label: "7d price change", inline: "7d change" },
  change_7d_pct: { label: "7d price change", inline: "7d change" },
  price_change_7d_pct: { label: "7d price change", inline: "7d change" },
  ath: { label: "All-time high", inline: "all-time high" },
  ath_change_percentage: { label: "Change since the all-time high", inline: "change since the all-time high" },
};

/* ------------------------------------------------------------- derived facts */

/**
 * The keys the server computes from a snapshot (see `lib/agent/context.ts`).
 * A derived fact is arithmetic on a stored read, so its label says what was
 * divided by what rather than naming the ratio.
 */
const DERIVED_WORDS: Record<string, WordForms> = {
  pct_from_24h_high: {
    label: "distance from the 24h high",
    inline: "distance from the 24h high",
    figure: "signed_pct",
  },
  pct_from_24h_low: {
    label: "distance from the 24h low",
    inline: "distance from the 24h low",
    figure: "signed_pct",
  },
  range_position_pct: {
    label: "position in the 24h range (0 = the 24h low, 100 = the 24h high)",
    inline: "position in the 24h range",
    figure: "position",
  },
  volume_to_market_cap: {
    label: "24h volume as a share of market cap",
    inline: "24h volume as a share of market cap",
    figure: "ratio",
  },
  pct_from_ath: {
    label: "distance from the all-time high",
    inline: "distance from the all-time high",
    figure: "signed_pct",
  },
};

/* ---------------------------------------------------------------- enums */

export type EnumDomain =
  | "verdict"
  | "take_status"
  | "evidence_kind"
  | "attestation_state"
  | "settlement";

const ENUM_WORDS: Record<EnumDomain, Record<string, string>> = {
  verdict: {
    met: "Met",
    not_met: "Not met",
    inconclusive: "Inconclusive",
    not_evaluable: "Not evaluable",
  },
  take_status: {
    open: "Open",
    resolved: "Resolved",
    withdrawn: "Withdrawn",
    superseded: "Superseded",
  },
  evidence_kind: {
    market_metric: "Provider metric",
    onchain_metric: "On-chain metric",
    external_source: "Quoted source",
    author_claim: "Author's own claim",
  },
  attestation_state: {
    none: "Not attested",
    submitted: "Submitted",
    confirmed: "Confirmed",
    failed: "Failed",
  },
  settlement: {
    met: "Met",
    not_met: "Not met",
    void: "Void",
    open: "Open",
    not_opened: "Not opened",
  },
};

/* ---------------------------------------------------------------- mandate */

/** An agent's declared mandate, as a page can print it. */
const MANDATE_FIELDS: Record<string, string> = {
  scope: "Scope",
  can_sign: "Can sign a message",
  can_trade: "Can trade",
  min_volume_usd: "Minimum 24h pool volume (USD)",
  abstain_when_stale: "Abstains when its snapshot is stale",
  must_cite_snapshot: "Cites the snapshot it read",
  max_snapshot_age_minutes: "Maximum snapshot age (minutes)",
  model: "Model or method",
};

/** Values a mandate field may carry, where the value is itself an identifier. */
/**
 * Column names that reach a reader inside stored system prose.
 *
 * An evaluation note written before this module existed says "No structured
 * forecast_spec was declared". A reader has no way to check a column name, so it
 * reads as "forecast"; the row itself keeps the exact value.
 */
const SCHEMA_FIELDS: Record<string, string> = {
  forecast_spec_json: "forecast",
  forecast_spec: "forecast",
  forecast_compiled_json: "compiled forecast",
  invalidation_conditions_json: "invalidation conditions",
  methodology_json: "methodology",
  evidence_refs_json: "evidence",
  source_ref: "source reference",
  source_url: "source link",
  payload_json: "stored payload",
  horizon_at: "horizon",
  baseline_snapshot_id: "baseline snapshot",
};

const MANDATE_VALUES: Record<string, string> = {
  single_token_single_snapshot: "One token, one snapshot",
  multi_token: "More than one token",
  single_snapshot: "One snapshot",
  unset: "Not declared",
};

/* ------------------------------------------------------------------ lookup */

/** The words for a provider metric, a registered id or an alias. Null when unknown. */
export function metricWords(key: string): WordForms | null {
  return METRIC_WORDS[key.trim().toLowerCase()] ?? null;
}

/** The words for a derived fact key. Null when unknown. */
export function derivedWords(key: string): WordForms | null {
  return DERIVED_WORDS[key.trim().toLowerCase()] ?? null;
}

/** What kind of figure a derived key holds. Unknown keys are treated as changes. */
export function derivedFigure(key: string): FactFigure {
  return DERIVED_WORDS[key.trim().toLowerCase()]?.figure ?? "signed_pct";
}

/**
 * A derived fact's figure, printed as what it is.
 *
 * A change carries its direction, so it is signed and closed with a percent
 * sign. A position in a range carries neither: it is a place between two
 * endpoints, and its label states the scale. Rounding is at the prompt's four
 * decimals in every case, because the verifier matches prose at that precision.
 */
export function derivedFactFigure(key: string, value: number): string {
  const body = value.toFixed(4);
  switch (derivedFigure(key)) {
    case "ratio":
      return body;
    case "position":
      return body;
    case "signed_pct":
    default:
      return `${value > 0 ? "+" : ""}${body}%`;
  }
}

export function enumWord(domain: EnumDomain, value: string): string | null {
  return ENUM_WORDS[domain][value] ?? null;
}

/** Falls back to the underscore-free key, then to the raw value, in that order. */
export function enumWordOrRaw(domain: EnumDomain, value: string): string {
  return enumWord(domain, value) ?? deSlug(value);
}

export function mandateFieldLabel(key: string): string | null {
  return MANDATE_FIELDS[key] ?? null;
}

/** "single_token_single_snapshot" reads as "One token, one snapshot". */
export function deSlug(value: string): string {
  const words = value.replace(/[_-]+/g, " ").trim();
  if (!words) return value;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function clause(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const sentence = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

/* ------------------------------------------------------------------ counts */

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/* ------------------------------------------------------------------ prose */

interface ProseRule {
  pattern: RegExp;
  replace: (match: string, ...groups: string[]) => string;
}

/**
 * The spellings that are identifiers rather than English words.
 *
 * `price`, `supply` and `volume` are aliases a Take may declare, and they are
 * also words a person writes. Rewriting those in prose would edit a sentence
 * that never named a field, and a guard that flagged one would fail on every
 * honest sentence about a price. So both the rewrite and the guard only touch
 * keys that carry an underscore, which is every provider field name, every
 * registry id, every mandate field and every enum value this module knows.
 */
function identifierShaped(keys: readonly string[]): string[] {
  return keys.filter((key) => key.includes("_")).sort((a, b) => b.length - a.length);
}

/**
 * The identifier spellings this module knows, longest first so that
 * `price_change_percentage_24h` wins over `change_24h_pct`.
 */
function knownIdentifierKeys(): string[] {
  return identifierShaped([
    ...Object.keys(METRIC_WORDS),
    ...Object.keys(DERIVED_WORDS),
    ...Object.keys(MANDATE_VALUES),
    ...Object.keys(MANDATE_FIELDS),
    ...Object.keys(SCHEMA_FIELDS),
    ...Object.values(ENUM_WORDS).flatMap((table) => Object.keys(table)),
  ]);
}

/** A provider metric named in prose, in its running form. */
function proseMetric(raw: string): string {
  return metricWords(raw)?.inline ?? raw;
}

function proseDerived(raw: string): string {
  return derivedWords(raw)?.inline ?? raw;
}

function proseMandateValue(raw: string): string {
  return MANDATE_VALUES[raw] ?? deSlug(raw);
}

/**
 * Where an English noun needs its determiner: after a colon, a comma or a
 * conjunction, and after the verbs that take an object. "shows 24h change" is
 * not a sentence, "shows the 24h change" is.
 *
 * Only these positions are touched, so an identifier after a figure
 * ("$41.77 low_24h") or after an adjective ("the printed low_24h") is left
 * alone rather than turned into "the printed the 24h low".
 */
const METRIC_NOUNS = [
  ...Object.values(METRIC_WORDS).map((w) => w.inline),
  ...Object.values(DERIVED_WORDS).map((w) => w.inline),
]
  .filter((value, index, all) => all.indexOf(value) === index)
  .sort((a, b) => b.length - a.length)
  .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
  .join("|");

const TAKES_AN_ARTICLE = new RegExp(
  `((?:^|[:;,(]|\\b(?:and|but|puts|shows|prints|records|reports|reads|measures|sees|marks))\\s+)(${METRIC_NOUNS})\\b`,
  "g",
);

const PROSE_RULES: ProseRule[] = [
  // A source reference, as it is stored on an evidence row.
  {
    pattern: /snapshot:(snap_[A-Za-z0-9]+)#derived:([A-Za-z0-9_]+)/g,
    replace: (_m, _id, key) => `a stored snapshot's ${proseDerived(key)}`,
  },
  {
    pattern: /snapshot:(snap_[A-Za-z0-9]+)#([A-Za-z0-9_]+)/g,
    replace: (_m, _id, key) => `a stored snapshot's ${proseMetric(key)}`,
  },
  { pattern: /pool:[A-Za-z0-9]+/g, replace: () => "a stored pool read" },
  { pattern: /take:(take_[A-Za-z0-9]+)/g, replace: () => "a cited Take" },
  { pattern: /event:[A-Za-z0-9]+/g, replace: () => "a cited report" },
  { pattern: /coingecko:[A-Za-z0-9-]+/g, replace: () => "the CoinGecko market read" },
  // A snapshot id on its own, when a sentence names the row instead of the figure.
  { pattern: /\bsnapshot\s+(snap_[A-Za-z0-9]+)/g, replace: () => "a stored snapshot" },
  { pattern: /\bsnap_[A-Za-z0-9]{8,}\b/g, replace: () => "a stored snapshot" },
  // A column name inside stored system prose.
  {
    pattern: new RegExp(`\\b(${identifierShaped(Object.keys(SCHEMA_FIELDS)).join("|")})\\b`, "g"),
    replace: (m) => SCHEMA_FIELDS[m] ?? m,
  },
  // The ids the agent prompt uses to point at one layer of its context.
  { pattern: /\bnews_\d+\b/g, replace: () => "a reported item" },
  { pattern: /\bpool_\d+\b/g, replace: () => "a pool read" },
  { pattern: /\btake_\d+\b/g, replace: () => "a rival Take" },
  { pattern: /\bderived_\d+\b/g, replace: () => "a derived figure" },
  // A provider metric named in a sentence.
  {
    pattern: new RegExp(`\\b(${identifierShaped(Object.keys(METRIC_WORDS)).join("|")})\\b`, "g"),
    replace: (m) => proseMetric(m),
  },
  {
    pattern: new RegExp(`\\b(${identifierShaped(Object.keys(DERIVED_WORDS)).join("|")})\\b`, "g"),
    replace: (m) => proseDerived(m),
  },
  { pattern: TAKES_AN_ARTICLE, replace: (_m, lead, noun) => `${lead}the ${noun}` },
];

export interface HumanisedText {
  /** What a reader should see. */
  text: string;
  /** The string as stored, kept so the caller can print it in a `data-` attribute. */
  raw: string;
  /** True when the displayed text differs from the stored text. */
  changed: boolean;
}

/**
 * Rewrite the identifiers this module knows, and only those.
 *
 * This is for prose the system wrote (an agent's thesis, a stored note, a run
 * reason), never for a person's words. A challenge body and a moderator's reason
 * are somebody's writing and are printed exactly as stored.
 */
export function humaniseText(text: string): HumanisedText {
  let out = text;
  for (const rule of PROSE_RULES) {
    out = out.replace(rule.pattern, rule.replace as (substring: string, ...args: unknown[]) => string);
  }
  return { text: out, raw: text, changed: out !== text };
}

/* -------------------------------------------------------------- source refs */

export interface SourceRefView {
  /** The stored identifier, for a `data-` attribute. */
  raw: string;
  /** What the row says about where its figure came from. */
  label: string;
  /** Where the reader can check it, when the record can page it. */
  href: string | null;
  /** Set when a cited object is named but is not in the record. */
  absent: string | null;
}

export interface SourceRefOptions {
  /** Take ids the caller has confirmed exist, so a citation can link only when it will resolve. */
  knownTakeIds?: ReadonlySet<string>;
}

/**
 * Read one stored source reference into a label, a link and, where the link
 * cannot exist, the reason in words.
 *
 * `take:` is the only kind this build can open: challenges, pools, events and
 * snapshots have no page of their own, so their label names the read and the row
 * claims no link rather than printing "no source link recorded" five times.
 */
export function sourceRefView(raw: string | null, options: SourceRefOptions = {}): SourceRefView | null {
  if (!raw) return null;
  const value = raw.trim();
  if (!value) return null;

  const derived = value.match(/^snapshot:([A-Za-z0-9_]+)#derived:([A-Za-z0-9_]+)$/);
  if (derived) {
    const words = derivedWords(derived[2]);
    return {
      raw: value,
      label: words ? `Stored snapshot: ${words.inline}` : "Stored snapshot read",
      href: null,
      absent: null,
    };
  }

  const field = value.match(/^snapshot:([A-Za-z0-9_]+)#([A-Za-z0-9_]+)$/);
  if (field) {
    const words = metricWords(field[2]);
    return {
      raw: value,
      label: words ? `Stored snapshot: ${words.inline}` : "Stored snapshot read",
      href: null,
      absent: null,
    };
  }

  if (value.startsWith("snapshot:")) {
    return { raw: value, label: "Stored snapshot", href: null, absent: null };
  }
  if (value.startsWith("pool:")) {
    return { raw: value, label: "Stored pool read", href: null, absent: null };
  }
  if (value.startsWith("event:")) {
    return { raw: value, label: "Reported item", href: null, absent: null };
  }
  if (value.startsWith("coingecko:")) {
    return { raw: value, label: "CoinGecko market read", href: null, absent: null };
  }
  if (value.startsWith("take:")) {
    const id = value.slice("take:".length);
    const known = options.knownTakeIds?.has(id) ?? false;
    return {
      raw: value,
      label: "A Take on this record",
      href: known ? `/take/${id}` : null,
      absent: known ? null : "The Take this row cites is not in the record, so there is no page to open.",
    };
  }

  return { raw: value, label: deSlug(value), href: null, absent: null };
}

/* -------------------------------------------------------------- the guard */

/**
 * Every identifier this module can be asked to render, as a pattern that finds
 * one in a string.
 *
 * The test beside this file runs it over each page's rendered markup and fails
 * on a hit, which is what stops a new metric, enum or mandate field from
 * shipping as a raw key. It is built from the tables above, so a label added
 * here is a label the guard accepts, and a key the page leaks is a key the guard
 * already knows by name.
 */
export function rawIdentifierPattern(): RegExp {
  const keys = knownIdentifierKeys().map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![\\w.])(${keys.join("|")})(?![\\w])`, "g");
}

/** The identifiers in `text` that a page should have labelled. */
export function rawIdentifiersIn(text: string): string[] {
  return [...text.matchAll(rawIdentifierPattern())].map((m) => m[1]);
}

/**
 * Any word shaped like a schema identifier, mapped or not.
 *
 * The table above catches the keys it knows by name; this catches a new one
 * nobody has written a label for yet, which is the failure the guard exists to
 * prevent. Three or more underscore-joined segments is the shape of a provider
 * field, a derived key and a mandate field, and of no English sentence.
 */
export function identifierShapedTokens(text: string): string[] {
  return [...text.matchAll(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+){2,}\b/g)].map((m) => m[0]);
}

/* ------------------------------------------------------------ unsupported */

/**
 * The registry check, exported so the test can assert the two tables agree
 * without reaching into module internals.
 */
export function metricCoverage(): { missing: string[]; covered: number } {
  const names = new Set<string>();
  for (const def of metricDefinitions()) {
    names.add(def.id);
    names.add(def.field);
    for (const alias of def.aliases) names.add(alias);
  }
  const missing = [...names].filter((name) => metricWords(name) === null).sort();
  return { missing, covered: names.size - missing.length };
}

/* --------------------------------------------------------------- mandate */

export interface MandateRowView {
  /** The stored field name, for a `data-` attribute. */
  key: string;
  label: string;
  value: string;
}

/**
 * One line of an agent's mandate, as a page reads it.
 *
 * A boolean is "Yes" or "No", a figure keeps its thousands, an identifier is
 * spelled out, and a field this table does not know still gets a label made
 * readable rather than the raw key. The key itself travels with the row.
 */
export function mandateRowView(key: string, value: unknown): MandateRowView {
  return {
    key,
    label: mandateFieldLabel(key) ?? deSlug(key),
    value: mandateValueWords(key, value),
  };
}

function mandateValueWords(key: string, value: unknown): string {
  if (value === null || value === undefined) return "Not declared";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") {
    const printed = value.toLocaleString("en-US");
    return key.endsWith("_usd") ? `${printed} USD` : printed;
  }
  if (Array.isArray(value)) {
    return value.map((item) => mandateValueWords(key, item)).join(", ");
  }
  const text = String(value).trim();
  if (!text) return "Not declared";
  if (MANDATE_VALUES[text]) return MANDATE_VALUES[text];
  // A single-word value is prose once it loses its underscores; a sentinel like
  // "unset" or "n/a" is named rather than dressed up as a sentence.
  return text.includes("_") ? deSlug(text) : clause(text);
}

/* ------------------------------------------------------------ run reasons */

/**
 * A stored run failure, read as a sentence.
 *
 * The agent's run log stores the schema error verbatim: a Zod failure prints
 * every field name it accepts, inside a string a reader meets in a table. The
 * exact error stays on the row and in the page source; what a reader needs is
 * which part of the output was refused and why.
 */
export function runReasonView(raw: string): HumanisedText {
  const schema = raw.match(/^output failed the Take schema:\s*(.+)$/s);
  if (schema) {
    const detail = schema[1];
    const evidenceRow = detail.match(/^take\.evidence\.(\d+)\.field:/);
    if (evidenceRow) {
      return {
        text: `the Take schema refused evidence row ${evidenceRow[1]}: it named a field this record does not collect`,
        raw,
        changed: true,
      };
    }
    const path = detail.split(":")[0];
    return {
      text: `the Take schema refused the output at ${deSlug(path.replace(/\./g, " "))}`,
      raw,
      changed: true,
    };
  }
  return humaniseText(raw);
}
