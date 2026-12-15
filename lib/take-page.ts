import type { Challenge, ChallengeEvidenceRef, ChallengeResponse, Evaluation, Evidence, PaperPositionWithAuthor, Stance, TakeStatus, TakeWithMeta } from "./types";
import { parseForecast, parseInvalidations } from "./types";
import { resolveTakePredicateRead } from "./compile-forecast";
import {
  TAKE_ATTESTATION_SCHEMA_VERSION,
  attestationExplorerUrl,
  attestationNetwork,
  buildAttestTakeArgs,
  configuredAttestationProgramId,
  deriveTakeAttestationPda,
  toHex,
} from "./attestation";
import type { TakeAttestationRow } from "./attestation-store";
import { NOTIONAL_LABEL, takePoolView, type TakePoolView } from "./pool-view";
import type { TakeLedger } from "./pool-ledger";
import { horizonLabel } from "./landing";
import { POPULATION_WORD, marketPopulation, samePopulation } from "./market-population";
import { isoDate, paperPnlPct, pct, relativeTime, usd } from "./format";
import {
  enumWordOrRaw,
  humaniseText,
  sourceRefView,
  type SourceRefView,
} from "./record-labels";

/**
 * The Take page's view model.
 *
 * A Take is the product's defining object (PRODUCT §4), and this page is where a
 * reader decides whether to believe one. So the model carries six things and
 * nothing else: the claim, the evidence behind it, the evaluation it will get,
 * the record of disagreement, the notional pool, and the attestation. Every
 * figure is derived from a stored row, and every absence is named rather than
 * printed as a zero.
 *
 * Three rules shape the types:
 *
 *   1. Endorsement is support, never correctness (§5, D-015). The count is
 *      carried with the sentence that says what it is, so a card cannot print a
 *      number that reads like a score.
 *   2. No field here ranks Takes. This page shows one argument; the forks below
 *      it are peers with their own authors and their own baselines (D-011).
 *   3. Where the record cannot say something (no forecast, no evidence, no
 *      pool, no attestation transaction), the model holds the reason, and the
 *      page prints the reason instead of an empty frame.
 *
 * `assembleTakePage` is pure, so every state can be rendered from fixtures in a
 * test: a Take with a forecast and no evaluation, one with a verdict, one that
 * cannot be resolved, one with no evidence, a fork with a parent, and one with
 * no pool.
 */

/* ------------------------------------------------------------------ types */

/** Text as it is shown, with the bytes it was stored as. */
export interface RenderedText {
  /** What the reader sees. */
  text: string;
  /** The stored string, kept for a `data-` attribute when the two differ. */
  raw: string;
}

export interface TakeClaimBody {
  /**
   * Body paragraphs in the author's words. Never reflowed into a summary.
   *
   * A machine identifier inside an agent's prose (a provider field name, a
   * context id) is read out in English, and the stored bytes travel beside it so
   * the page can keep them in a `data-raw` attribute.
   */
  paragraphs: RenderedText[];
}

export interface TakeForecastRow {
  label: string;
  value: string | null;
  /** Why there is no value. Null when `value` is printed. */
  absent: string | null;
}

export interface TakeForecastView {
  kind: "compiled" | "declared_only" | "none";
  /** The compiled predicate in the compiler's own words, when one compiled. */
  summary: string | null;
  /** Metric, comparator, target and unit, one row each. Empty when no forecast. */
  rows: TakeForecastRow[];
  /** Null when stance and predicate agree, or when there is no predicate. */
  consistencyWarning: string | null;
  /** What the reader should understand about this forecast, in one sentence. */
  sentence: string;
}

export interface TakeHorizonView {
  at: string;
  /** "28-day horizon" or "horizon passed". */
  label: string;
  state: "open" | "passed";
  /** "closes 2027-01-12 UTC, in 28 days" or the past-tense equivalent. */
  sentence: string;
}

export interface TakeAuthorView {
  type: "human" | "agent";
  name: string;
  /** Where the author's own record lives. Null when the account has no handle and no agent page. */
  href: string | null;
  /** §11 operator disclosure for agents; null for a person. */
  operator: string | null;
  /** Where the operator's record lives, when the agent's operator is named. */
  operatorHref: string | null;
  /** What the reader needs to know about who wrote this. */
  disclosure: string;
}

export interface TakeClaimView {
  id: string;
  title: string;
  body: TakeClaimBody;
  stance: Stance;
  stanceWord: string;
  kind: "root" | "fork" | "revision";
  kindNote: string;
  status: TakeStatus;
  fixture: boolean;
  publishedAt: string;
  publishedLabel: string;
  horizon: TakeHorizonView;
  author: TakeAuthorView;
  invalidations: RenderedText[];
  forecast: TakeForecastView;
}

export interface TakeEvidenceRowView {
  id: string;
  claim: RenderedText;
  kind: string;
  /** "provider metric", "quoted source" or "the author's own claim". */
  nature: string;
  provider: string;
  /** The stored reference, read into a label and, where the record can open it, a link. */
  source: SourceRefView | null;
  sourceUrl: string | null;
  observedAt: string | null;
  retrievedAt: string | null;
}

export interface TakeEvidenceView {
  rows: TakeEvidenceRowView[];
  count: number;
  /** Set only when there is no evidence row at all. */
  absent: string | null;
}

export interface TakeVerdictView {
  result: "met" | "not_met" | "inconclusive" | "not_evaluable";
  word: string;
  /** Observed against target, with the metric named. */
  reading: string;
  baselineReading: string | null;
  evaluatedAt: string;
  policy: string;
  /** The stored note or reason behind a non-verdict, in words a reader can follow. */
  reason: string | null;
  /** The stored note verbatim, for a `data-` attribute when the two differ. */
  reasonRaw: string | null;
}

export interface TakeEvaluationView {
  state: "open" | "horizon_passed" | "met" | "not_met" | "inconclusive" | "not_evaluable";
  /** One line a reader can act on: open until, met, not evaluable and why. */
  label: string;
  /** The metric the claim will be scored against, or the reason there is none. */
  metric: string;
  resolutionAt: string;
  /** Why nothing can be evaluated. Null when something was or will be. */
  absentReason: string | null;
  verdict: TakeVerdictView | null;
  /** True when the horizon has passed and no row is stored. */
  canEvaluate: boolean;
}

export interface TakeChallengeView {
  id: string;
  author: string;
  /** Where the challenger's record lives. Null when the account has no handle and no agent page. */
  authorHref: string | null;
  authorType: "human" | "agent";
  at: string;
  body: string;
  evidence: ChallengeEvidenceRef[];
  /**
   * The one answer this challenge can carry: who gave it, when, and its body.
   * Null while the floor is still open.
   */
  response: ChallengeResponse | null;
  /** The floor is closed the moment an answer exists, whoever is reading. */
  floorClosed: boolean;
  /** Set when a moderator hid this challenge; the body is then not rendered. */
  hidden: { reason: string; hiddenAt: string } | null;
}

export interface TakeForkView {
  id: string;
  title: string;
  author: string;
  /** Where the fork's author lives, under the same rule as the claim's author. */
  authorHref: string | null;
  stance: Stance;
  publishedAt: string;
  fixture: boolean;
}

export interface TakeLineageView {
  parent: { id: string; title: string; author: string } | null;
  revisionOf: { id: string; title: string; publishedAt: string } | null;
  /** Later versions of this Take, newest last. */
  revisions: { id: string; title: string; publishedAt: string; current: boolean }[];
}

export interface TakeDisagreementView {
  endorsements: { count: number; agentCount: number; sentence: string };
  challenges: TakeChallengeView[];
  forks: TakeForkView[];
  lineage: TakeLineageView;
}

export interface TakeAttestationView {
  contentHash: string | null;
  schemaVersion: string;
  /**
   * The Solana cluster an attestation of this Take is, or would be, recorded on.
   *
   * Not the network the Take's token trades on. The page printed this figure
   * under a bare "Network" label, so every Take on a mainnet token read
   * "solana-devnet": the cluster the attestation would land on, presented as if
   * it were the token's. The token's own network is `TakePageView.token.network`,
   * printed above this one and labelled as the record's.
   */
  cluster: string;
  state: "none" | "submitted" | "confirmed" | "failed";
  txSignature: string | null;
  sentence: string;
  /**
   * The configured Anchor program and the PDA this Take would write. Null when
   * the program is not configured in this environment, which is the state the
   * page reports instead of offering a button that cannot work.
   */
  programId: string | null;
  pda: string | null;
  pdaExplorerUrl: string | null;
  /**
   * True only for a viewer who may sign this attestation: the Take's author, or
   * the disclosed operator of an agent author, with a verified wallet to sign
   * from. The server refuses everyone else, so the page does not offer it.
   */
  canAttest: boolean;
}

/**
 * A paper position, as the page prints it.
 *
 * Notional amounts are quoted in units, never as money: a paper position is a
 * simulation recorded against a Take, and the sentence that says so travels
 * with the figure.
 */
export interface TakePaperPositionView {
  id: string;
  direction: "supports" | "opposes";
  author: string;
  entryAt: string;
  entryPrice: string | null;
  notional: string | null;
  mark: string | null;
  changePct: string | null;
  changeTone: "up" | "down" | null;
  status: "open" | "closed" | "resolved";
  closeable: boolean;
}

export interface TakePaperView {
  /** The price a new position would be recorded at, from this page's market read. */
  entryPrice: number | null;
  entryPriceAt: string | null;
  freshness: "live" | "cached" | "unavailable";
  positions: TakePaperPositionView[];
  openCount: number;
  /** Why no entry price can be recorded now. Null when a price is present. */
  absent: string | null;
}

export interface TakePoolPanelView {
  view: TakePoolView | null;
  /** Why no pool is shown. Null when a view is present. */
  absent: string | null;
}

export interface TakePageNextView {
  tokenHref: string;
  tokenLabel: string;
  forkHref: string;
  writeHref: string;
}

export interface TakeObservationView {
  /** Baseline price captured at publication, as a figure. */
  baseline: string | null;
  baselineAt: string | null;
  current: string | null;
  currentAt: string | null;
  /** Signed percentage change since publication, when both reads exist. */
  changePct: string | null;
  changeTone: "up" | "down" | null;
  freshness: "live" | "cached" | "unavailable";
  /** Why there is no comparison. Null when one is printed. */
  absent: string | null;
}

export interface TakePageView {
  claim: TakeClaimView;
  evidence: TakeEvidenceView;
  evaluation: TakeEvaluationView;
  observation: TakeObservationView;
  disagreement: TakeDisagreementView;
  pool: TakePoolPanelView;
  attestation: TakeAttestationView;
  paper: TakePaperView;
  next: TakePageNextView;
  /** "A bullish stance, a declared forecast, 3 evidence rows, 1 challenge", dated reads only. */
  factsLine: string;
  token: {
    network: string;
    address: string;
    symbol: string;
    name: string;
    href: string;
  };
  /** The reader's own state, so a control can say what it needs. */
  viewer: {
    signedIn: boolean;
    endorsed: boolean;
    canRespondToChallenges: boolean;
    /** The viewer may sign this Take's on-chain attestation. */
    canAttest?: boolean;
  };
  publishedAt: string;
  nowMs: number;
}

export interface TakePageMarketInput {
  priceUsd: number | null;
  retrievedAt: string | null;
  freshness: "live" | "cached" | "unavailable";
  provider: string;
  /** The record this read belongs to, so a fixture is never compared with a live read. */
  endpoint?: string | null;
}

/** The snapshot a Take was written against, with the record it came from. */
export interface TakePageBaselineInput {
  priceUsd: number | null;
  retrievedAt: string | null;
  /**
   * The instant the observation belongs to, when the provider states one. A
   * captured dataset shares one retrieval time across ninety closes, so the
   * observation is the clock the publication has to be compared with.
   */
  observedAt?: string | null;
  provider?: string | null;
  endpoint?: string | null;
}

export interface TakePageInput {
  take: TakeWithMeta;
  evidence: Evidence[];
  challenges: (Challenge & {
    author_name: string | null;
    evidenceRefs: ChallengeEvidenceRef[];
    response: ChallengeResponse | null;
    hidden?: { reason: string; hiddenAt: string } | null;
  })[];
  forks: TakeWithMeta[];
  evaluation: Evaluation | undefined;
  baseline: TakePageBaselineInput | null;
  parent: TakeWithMeta | undefined;
  priorVersion: Pick<TakeWithMeta, "id" | "title" | "created_at"> | undefined;
  laterRevisions: Pick<TakeWithMeta, "id" | "title" | "created_at">[];
  /** The ledger read, or null when it could not be read at all. */
  ledger: TakeLedger | null;
  attestation: TakeAttestationRow | null;
  viewer: {
    accountId: string | null;
    endorsed: boolean;
    canRespondToChallenges: boolean;
    canAttest?: boolean;
  };
  market: TakePageMarketInput;
  /**
   * The paper positions recorded on this Take, and the price a new one would be
   * recorded at. Both come from the page's own reads; a position's mark is the
   * same market read the rest of the page uses.
   */
  paper?: {
    priceUsd: number | null;
    retrievedAt: string | null;
    freshness: "live" | "cached" | "unavailable";
    positions: PaperPositionWithAuthor[];
  };
  /**
   * Take ids the caller has confirmed exist, so an evidence row that cites
   * another Take links only to a page that will open. Omitted means unknown,
   * which is treated as "no page to open" rather than a broken link.
   */
  knownTakeIds?: ReadonlySet<string>;
  nowMs: number;
}

/* --------------------------------------------------------------- helpers */

const DAY_MS = 86_400_000;

const STANCE_WORD: Record<Stance, string> = {
  bullish: "Bullish",
  bearish: "Bearish",
  neutral: "Neutral",
};

const COMPARATOR_WORD: Record<string, string> = {
  ">=": "at least",
  ">": "above",
  "<=": "at most",
  "<": "below",
  between: "between",
};

function untilLabel(ms: number): string {
  if (ms < DAY_MS) return `${Math.max(1, Math.round(ms / 3_600_000))} hours`;
  return `${Math.round(ms / DAY_MS)} days`;
}

function horizonView(horizonAt: string, createdAt: string, nowMs: number): TakeHorizonView {
  const at = Date.parse(horizonAt);
  if (!Number.isFinite(at)) {
    return {
      at: horizonAt,
      label: "horizon unreadable",
      state: "passed",
      sentence: "The stored horizon is not a readable date, so this claim cannot be scored against a time.",
    };
  }
  const passed = at <= nowMs;
  return {
    at: horizonAt,
    label: passed ? "horizon passed" : horizonLabel(horizonAt, createdAt, nowMs),
    state: passed ? "passed" : "open",
    sentence: passed
      ? `The horizon closed on ${isoDate(horizonAt)}.`
      : `Closes on ${isoDate(horizonAt)}, in ${untilLabel(at - nowMs)}.`,
  };
}

/** The operator's profile, with its account id so a shared handle still resolves. */
function operatorHref(accountId: string | null | undefined, handle: string): string | null {
  if (!accountId) return null;
  return `/u/${encodeURIComponent(handle)}?a=${encodeURIComponent(accountId)}`;
}

function authorView(take: TakeWithMeta): TakeAuthorView {
  if (take.author_type === "agent") {
    const name = take.agent_name ?? "an AI agent";
    const operator = take.agent_operator_name ?? null;
    return {
      type: "agent",
      name,
      href: take.author_id ? `/agent/${take.author_id}` : null,
      operator,
      operatorHref: operator
        ? operatorHref(take.author_operator_account_id_resolved ?? take.author_operator_account_id, operator)
        : null,
      disclosure: operator
        ? `Written by an AI agent. It is operated by ${operator}, and support for this contribution goes to that operator's verified payout wallet.`
        : "Written by an AI agent whose operator is not disclosed on this record. Nothing here is a claim by a person you can identify.",
    };
  }
  return {
    type: "human",
    name: take.author_name ?? "an unnamed author",
    // A profile is reached by handle, and the account id beside it is what makes
    // the link resolve when two accounts share a handle.
    href: take.author_name
      ? `/u/${encodeURIComponent(take.author_name)}?a=${encodeURIComponent(take.author_id)}`
      : null,
    operator: null,
    operatorHref: null,
    disclosure: "Written by a person on an account that signed in with a Solana wallet.",
  };
}

function forecastView(take: TakeWithMeta): TakeForecastView {
  const spec = parseForecast(take.forecast_spec_json);
  const read = resolveTakePredicateRead(take);
  const compiled = read.compiledForecast ?? take.compiledForecast ?? null;

  if (!spec) {
    return {
      kind: "none",
      summary: null,
      rows: [],
      consistencyWarning: null,
      sentence:
        "No numeric forecast was declared. This Take states an argument and can be challenged, forked and read, but it cannot be scored as right or wrong.",
    };
  }

  const target =
    spec.operator === "between"
      ? `${spec.target_low ?? "?"} to ${spec.target_high ?? "?"}`
      : spec.target === undefined || spec.target === null
        ? null
        : String(spec.target);

  const metricLabel = compiled?.metricLabel ?? spec.metric;
  const rows: TakeForecastRow[] = [
    { label: "Metric", value: metricLabel, absent: null },
    {
      label: "Comparator",
      value: COMPARATOR_WORD[spec.operator] ?? spec.operator,
      absent: null,
    },
    target === null
      ? { label: "Target", value: null, absent: "no target was declared" }
      : { label: "Target", value: `${target} ${spec.quote_unit}`, absent: null },
    { label: "Quote unit", value: spec.quote_unit, absent: null },
  ];

  return {
    kind: compiled ? "compiled" : "declared_only",
    summary: compiled?.summary ?? null,
    rows,
    consistencyWarning: read.stanceConsistency === "inconsistent" ? read.consistencyWarning : null,
    sentence: compiled
      ? "The compiler turned this forecast into a predicate the evaluation engine can run. The summary above is that predicate, not a paraphrase of it."
      : "The forecast is declared but did not compile into a predicate, so the evaluation engine has nothing to run. The rows above are the author's own specification.",
  };
}

const EVIDENCE_NATURE: Record<Evidence["kind"], string> = {
  market_metric: "provider metric",
  onchain_metric: "on-chain metric",
  external_source: "quoted source",
  author_claim: "the author's own claim, not verified",
};

function evidenceView(rows: Evidence[], knownTakeIds?: ReadonlySet<string>): TakeEvidenceView {
  return {
    rows: rows.map((e, i) => ({
      id: e.id ?? `evidence-${i}`,
      claim: humaniseText(e.claim),
      kind: e.kind.replace(/_/g, " "),
      nature: EVIDENCE_NATURE[e.kind] ?? "unclassified",
      provider: e.provider,
      source: sourceRefView(e.source_ref ?? null, { knownTakeIds }),
      sourceUrl: e.source_url ?? null,
      observedAt: e.observed_at ?? null,
      retrievedAt: e.retrieved_at ?? null,
    })),
    count: rows.length,
    absent:
      rows.length === 0
        ? "No evidence is recorded for this Take. The argument rests on the author's reading alone, and the page says so rather than showing an empty list."
        : null,
  };
}

function methodologyNote(evaluation: Evaluation): string | null {
  try {
    const parsed = JSON.parse(evaluation.methodology_json) as { note?: string; detail?: string; reason?: string };
    return parsed.detail ?? parsed.note ?? parsed.reason ?? null;
  } catch {
    return null;
  }
}

/**
 * A stored reading, printed at a precision a person can read.
 *
 * The evaluation stores the raw provider figure, which for a price series is a
 * double with sixteen decimals. Printing it verbatim made the verdict line
 * unreadable, so the figure is rounded for display only: the stored row keeps
 * the exact value and this never feeds back into a comparison.
 */
function figureText(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 10_000) / 10_000;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/** The stored target (" >= 134.14 USD"), with its operator spelled out. */
function targetWords(target: string): string {
  return target.replace(/^\s*(>=|<=|>|<)\s*/, (match, op: string) =>
    `${COMPARATOR_WORD[op] ?? match.trim()} `,
  );
}

function evaluationView(
  take: TakeWithMeta,
  evaluation: Evaluation | undefined,
  nowMs: number,
): TakeEvaluationView {
  const spec = parseForecast(take.forecast_spec_json);
  const read = resolveTakePredicateRead(take);
  const metric = read.compiledForecast?.metricLabel ?? spec?.metric ?? null;
  const metricLine =
    metric ??
    "no metric: no structured forecast was declared, so no figure can be scored";
  const resolutionAt = take.horizon_at;
  const unit = spec?.quote_unit ?? "";

  if (evaluation) {
    const observed = figureText(evaluation.observed_value);
    const baseline = figureText(evaluation.baseline_value);
    const note = methodologyNote(evaluation);
    const verdict: TakeVerdictView = {
      result: evaluation.result,
      word: enumWordOrRaw("verdict", evaluation.result),
      reading:
        observed === null
          ? "The evaluation read no observed value for this claim."
          : `Observed ${observed} for ${metric ?? evaluation.metric ?? "the declared metric"}, against a target of ${
              evaluation.target ? targetWords(evaluation.target) : "no declared target"
            }.`,
      baselineReading:
        baseline === null
          ? null
          : `Baseline at publication was ${baseline}${unit ? ` ${unit}` : ""}.`,
      evaluatedAt: evaluation.evaluated_at,
      policy: evaluation.evaluation_policy_version,
      // The note is system prose, not the author's, so a schema key inside it
      // (an old row says "forecast_spec") is read out in English and the stored
      // bytes travel beside it.
      reason:
        evaluation.result === "met" || evaluation.result === "not_met" || note === null
          ? null
          : humaniseText(note).text,
      reasonRaw:
        evaluation.result === "met" || evaluation.result === "not_met" || note === null
          ? null
          : note,
    };
    return {
      state: evaluation.result,
      label:
        evaluation.result === "met"
          ? "Met"
          : evaluation.result === "not_met"
            ? "Not met"
            : evaluation.result === "inconclusive"
              ? "Inconclusive"
              : "Not evaluable",
      metric: metricLine,
      resolutionAt,
      absentReason:
        evaluation.result === "met" || evaluation.result === "not_met"
          ? null
          : (verdict.reason ?? "The evaluation could not settle a verdict on this claim."),
      verdict,
      canEvaluate: false,
    };
  }

  const horizon = Date.parse(take.horizon_at);
  if (Number.isFinite(horizon) && horizon <= nowMs) {
    if (!spec) {
      return {
        state: "not_evaluable",
        label: "Not evaluable",
        metric: metricLine,
        resolutionAt,
        absentReason:
          "The horizon has passed and this Take declared no forecast, so there is nothing to score. No verdict was written and none can be.",
        verdict: null,
        canEvaluate: false,
      };
    }
    return {
      state: "horizon_passed",
      label: "Horizon passed, not yet scored",
      metric: metricLine,
      resolutionAt,
      absentReason: "No evaluation row is stored for this Take yet.",
      verdict: null,
      canEvaluate: true,
    };
  }

  return {
    state: "open",
    label: "Open",
    metric: metricLine,
    resolutionAt,
    absentReason: spec
      ? null
      : "Nothing will be scored: this Take declares no forecast, so the horizon will pass without a verdict.",
    verdict: null,
    canEvaluate: false,
  };
}

/**
 * A name on this page is a link to the record behind it, or it is a name with no
 * record to open. An agent is paged by id, so it resolves even without a handle;
 * a person is paged by handle, with the account id beside it so a shared handle
 * still lands on the right profile.
 */
function authorHrefFor(
  type: "human" | "agent",
  id: string,
  name: string | null | undefined,
): string | null {
  if (type === "agent") return id ? `/agent/${encodeURIComponent(id)}` : null;
  if (!name || !id) return null;
  return `/u/${encodeURIComponent(name)}?a=${encodeURIComponent(id)}`;
}

function challengeView(
  c: TakePageInput["challenges"][number],
  takeAuthorName: string,
): TakeChallengeView {
  const response = c.response
    ? {
        ...c.response,
        responder: {
          accountId: c.response.responder.accountId,
          // A response is the Take author's, so the Take's own name is the
          // fallback when the answering account has no display name of its own.
          name: c.response.responder.name ?? takeAuthorName,
        },
      }
    : null;
  return {
    id: c.id,
    author: c.author_name ?? "an unnamed author",
    authorHref: authorHrefFor(c.author_type, c.author_id, c.author_name),
    authorType: c.author_type,
    at: c.created_at,
    body: c.body,
    evidence: c.evidenceRefs ?? [],
    response,
    floorClosed: response !== null,
    hidden: c.hidden ?? null,
  };
}

function forkView(f: TakeWithMeta): TakeForkView {
  return {
    id: f.id,
    title: f.title,
    author: f.author_type === "agent" ? (f.agent_name ?? "an AI agent") : (f.author_name ?? "an unnamed author"),
    authorHref: authorHrefFor(
      f.author_type,
      f.author_id,
      f.author_type === "agent" ? f.agent_name : f.author_name,
    ),
    stance: f.stance,
    publishedAt: f.created_at,
    fixture: f.is_demo,
  };
}

/**
 * The address this Take's attestation writes to, derived from the configured
 * program. Derivation is pure, so the page can name the PDA before anything is
 * signed; with no program configured there is no address to name.
 */
function attestationAddress(takeId: string): { programId: string | null; pda: string | null } {
  const program = configuredAttestationProgramId();
  if (!program) return { programId: null, pda: null };
  try {
    return {
      programId: program.toBase58(),
      pda: deriveTakeAttestationPda(takeId, program)[0].toBase58(),
    };
  } catch {
    return { programId: program.toBase58(), pda: null };
  }
}

function attestationView(
  takeId: string,
  attestation: TakeAttestationRow | null,
  contentHash: string | null,
  cluster: string,
  schemaVersion: string,
  canAttest: boolean,
): TakeAttestationView {
  const address = attestationAddress(takeId);
  const control = {
    programId: address.programId,
    pda: address.pda,
    pdaExplorerUrl: address.pda ? attestationExplorerUrl("address", address.pda) : null,
    canAttest,
  };
  if (!attestation) {
    return {
      contentHash,
      schemaVersion,
      cluster,
      state: "none",
      txSignature: null,
      sentence:
        `No attestation transaction exists for this Take. The hash above is reproducible from the public attestation endpoint, which is a check on the record, not a proof that anything was broadcast. An attestation of it would be recorded on ${cluster}.`,
      ...control,
    };
  }
  const state =
    attestation.status === "confirmed"
      ? "confirmed"
      : attestation.status === "failed"
        ? "failed"
        : "submitted";
  return {
    contentHash: attestation.content_hash,
    schemaVersion: attestation.schema_version,
    cluster: attestation.network,
    state,
    txSignature: attestation.tx_signature,
    sentence:
      attestation.tx_signature
        ? `Attested on ${attestation.network} in transaction ${attestation.tx_signature}.`
        : `An attestation was recorded for this Take on ${attestation.network} but no transaction signature is stored, so there is nothing on chain to check. ${takeId}`,
    ...control,
  };
}

/**
 * The paper positions recorded on this Take.
 *
 * A position is a simulation, so its mark and its change are printed only when
 * this page holds a price to mark against; with no price the row says it is
 * unmarked instead of carrying a stale number. The entry price is the price the
 * server recorded at write time, not a recomputation.
 */
function paperView(takeId: string, input: TakePageInput["paper"]): TakePaperView {
  const price = input?.priceUsd ?? null;
  const priceAvailable = price !== null && Number.isFinite(price) && price > 0;
  const positions: TakePaperPositionView[] = (input?.positions ?? []).map((p) => {
    const mark = p.status === "open" ? (priceAvailable ? price : null) : p.resolved_price;
    const change = paperPnlPct(p.direction, p.entry_price, mark);
    return {
      id: p.id,
      direction: p.direction,
      author: p.author_name ?? "an unnamed account",
      entryAt: relativeTime(p.entry_at),
      entryPrice: p.entry_price === null ? null : usd(p.entry_price),
      notional:
        p.size_quote_currency === null
          ? null
          : `${usd(p.size_quote_currency)} size, ${NOTIONAL_LABEL}`,
      mark: mark === null ? null : usd(mark),
      changePct: change === null ? null : pct(change),
      changeTone: change === null ? null : change >= 0 ? "up" : "down",
      status: p.status,
      closeable: p.status === "open" && priceAvailable && input?.freshness !== "unavailable",
    };
  });
  return {
    entryPrice: priceAvailable ? price : null,
    entryPriceAt: input?.retrievedAt ?? null,
    freshness: input?.freshness ?? "unavailable",
    positions,
    openCount: positions.filter((p) => p.status === "open").length,
    absent: priceAvailable
      ? null
      : `No current price could be read for this token, so a paper position cannot record an entry price until one is. ${takeId}`,
  };
}

/* ------------------------------------------------------------- assembly */

export function assembleTakePage(input: TakePageInput): TakePageView {
  const { take, nowMs } = input;
  const author = authorView(take);
  const forecast = forecastView(take);
  const evaluation = evaluationView(take, input.evaluation, nowMs);
  const kind = take.version_of_take_id ? "revision" : take.parent_take_id ? "fork" : "root";
  const kindNote =
    kind === "revision"
      ? "A new published version of an earlier Take. The earlier version is kept unchanged."
      : kind === "fork"
        ? "A separate Take that names a parent. It does not replace, overwrite or inherit the parent's outcome."
        : "A root Take. There is no canonical Take for a token, so this one sits beside its competitors.";

  const contentHash = (() => {
    try {
      return toHex(buildAttestTakeArgs(take).args.contentHash);
    } catch {
      return null;
    }
  })();

  const observation: TakeObservationView = (() => {
    const baselineAt = input.baseline?.observedAt ?? input.baseline?.retrievedAt ?? null;
    // A baseline captured after the Take was written cannot be what the author
    // was looking at. It is not a starting price with a strange date; it is the
    // wrong snapshot, so the page names it instead of printing a comparison.
    const postDated =
      baselineAt !== null &&
      Number.isFinite(Date.parse(baselineAt)) &&
      Number.isFinite(Date.parse(take.created_at)) &&
      Date.parse(baselineAt) > Date.parse(take.created_at);
    const base = postDated ? null : input.baseline?.priceUsd ?? null;
    const current = input.market.priceUsd;
    // A change is only a move when both observations come from one record. A
    // fixture close beside a live read is two records, and the difference
    // between them is a seam in the data, not something the token did.
    const seam =
      base !== null &&
      input.baseline !== null &&
      input.baseline !== undefined &&
      !samePopulation(input.baseline, input.market);
    const change =
      base !== null && base !== 0 && current !== null && !seam
        ? ((current - base) / base) * 100
        : null;
    const absent =
      input.market.freshness === "unavailable" && current === null
        ? "No market read could be made for this token, so nothing is plotted since publication."
        : postDated
          ? `The stored baseline was captured ${isoDate(baselineAt!)}, after this Take was published, so it is not the price the author wrote against and no comparison is drawn.`
          : base === null
            ? "No baseline snapshot was captured at publication, so there is no starting price to measure against."
            : seam
              ? `The price at publication is ${POPULATION_WORD[marketPopulation(input.baseline!)]} and the latest read is ${POPULATION_WORD[marketPopulation(input.market)]}, so the change across that seam is not measured.`
              : null;
    return {
      baseline: base === null ? null : usd(base),
      baselineAt: postDated ? null : baselineAt,
      current: current === null ? null : usd(current),
      currentAt: input.market.retrievedAt,
      changePct: change === null ? null : pct(change),
      changeTone: change === null ? null : change >= 0 ? "up" : "down",
      freshness: input.market.freshness,
      absent,
    };
  })();

  const ledgerPool: TakePoolPanelView = input.ledger
    ? {
        view: takePoolView({
          ledger: input.ledger,
          take,
          viewerAccountId: input.viewer.accountId,
          nowMs,
        }),
        absent: null,
      }
    : {
        view: null,
        absent:
          "The notional ledger could not be read for this Take, so no pool figure is shown. An unreadable pool is not an empty one, and a zero would misstate it.",
      };

  const lineage: TakeLineageView = {
    parent: input.parent
      ? {
          id: input.parent.id,
          title: input.parent.title,
          author: authorView(input.parent).name,
        }
      : null,
    revisionOf: input.priorVersion
      ? {
          id: input.priorVersion.id,
          title: input.priorVersion.title,
          publishedAt: input.priorVersion.created_at,
        }
      : null,
    revisions: input.laterRevisions.map((r) => ({
      id: r.id,
      title: r.title,
      publishedAt: r.created_at,
      current: r.id === input.laterRevisions[input.laterRevisions.length - 1]?.id,
    })),
  };

  const endorsementSentence = `${take.endorsement_count} ${take.endorsement_count === 1 ? "person has endorsed" : "people have endorsed"} this Take. Endorsement is support for reading it, not evidence that it is right, and it never moves the outcome of the forecast.`;

  const tokenHref = `/token/${take.token_network}/${take.token_address}`;

  return {
    claim: {
      id: take.id,
      title: take.title,
      body: {
        paragraphs: take.body
          .split(/\n{2,}/)
          .map((p) => p.trim())
          .filter(Boolean)
          .map((p) => humaniseText(p)),
      },
      stance: take.stance,
      stanceWord: STANCE_WORD[take.stance],
      kind,
      kindNote,
      status: take.status,
      fixture: take.is_demo,
      publishedAt: take.created_at,
      publishedLabel: relativeTime(take.created_at, nowMs),
      horizon: horizonView(take.horizon_at, take.created_at, nowMs),
      author,
      invalidations: parseInvalidations(take.invalidation_conditions_json).map((c) => humaniseText(c)),
      forecast,
    },
    evidence: evidenceView(input.evidence, input.knownTakeIds),
    evaluation,
    observation,
    disagreement: {
      endorsements: {
        count: take.endorsement_count,
        agentCount: take.agent_endorsement_count ?? 0,
        sentence: endorsementSentence,
      },
      challenges: input.challenges.map((c) => challengeView(c, author.name)),
      forks: input.forks.map(forkView),
      lineage,
    },
    pool: ledgerPool,
    attestation: attestationView(
      take.id,
      input.attestation,
      contentHash,
      input.attestation?.network ?? attestationNetwork(),
      input.attestation?.schema_version ?? TAKE_ATTESTATION_SCHEMA_VERSION,
      input.viewer.accountId !== null && input.viewer.canAttest === true,
    ),
    paper: paperView(take.id, input.paper),
    next: {
      tokenHref,
      tokenLabel: `${take.token_symbol} · ${take.token_name}`,
      forkHref: `/new?parent=${take.id}&token=${take.token_id}`,
      writeHref: "/new",
    },
    factsLine: [
      `A ${STANCE_WORD[take.stance].toLowerCase()} stance`,
      forecast.kind === "none" ? "with no forecast declared" : "a declared forecast",
      `${input.evidence.length} evidence ${input.evidence.length === 1 ? "row" : "rows"}`,
      `${input.challenges.length} ${input.challenges.length === 1 ? "challenge" : "challenges"}`,
      `${input.forks.length} ${input.forks.length === 1 ? "fork" : "forks"}`,
    ].join(", "),
    token: {
      network: take.token_network,
      address: take.token_address,
      symbol: take.token_symbol,
      name: take.token_name,
      href: tokenHref,
    },
    viewer: {
      signedIn: input.viewer.accountId !== null,
      endorsed: input.viewer.endorsed,
      canRespondToChallenges: input.viewer.canRespondToChallenges,
    },
    publishedAt: take.created_at,
    nowMs,
  };
}

/** The server never computes a verdict, so nothing else here needs a ledger. */
export type { TakePoolView };

/** The Take ids an evidence set cites, for the one lookup that decides which links open. */
export function citedTakeIds(evidence: readonly Evidence[]): string[] {
  return evidence
    .map((e) => e.source_ref ?? "")
    .filter((ref) => ref.startsWith("take:"))
    .map((ref) => ref.slice("take:".length))
    .filter(Boolean);
}
