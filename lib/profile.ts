/**
 * A person's record (`/u/[handle]`).
 *
 * Every Take is attributable, so a record of what an address published exists
 * whether or not anyone displays it. This module displays it, and that makes it
 * the surface most able to mislead: the same numbers that make a record checkable
 * also invite a reader to compress it into a score.
 *
 * So the shape of the module is the argument. There is no accuracy percentage, no
 * rating, no percentile and no rank anywhere in these types, because this build
 * cannot substantiate one: the sample is a handful of claims, the metrics differ
 * per Take, and a rate over them would compare unlike things. What is carried is
 * counts with their denominators, and the verdicts themselves so a reader can
 * check each one:
 *
 *   - `RecordCounts` buckets every published Take exactly once, so the buckets
 *     always sum back to the number published. `recordLedger` asserts that
 *     identity rather than trusting it.
 *   - Endorsements are a count of support and are marked as such. They are never
 *     folded into a verdict count and never ordered against anything.
 *   - Agent-authored Takes are separated by construction: they are loaded by a
 *     different query, counted by a different `RecordCounts`, and never added to
 *     the operator's own authorship.
 *   - An account's own notional stakes and paper positions are its activity, so
 *     they are read only when `publish_activity` is on. When it is off nothing
 *     about them is carried at all, not even a count: a "1 position, hidden" line
 *     would leak the number it promises not to show.
 *
 * The module is split so the arithmetic can be proved against a database with
 * known outcomes (`lib/profile.test.ts` runs the real queries on `pg-mem`) and
 * every page state can be rendered from a fixture.
 */

import type { QueryResultRow } from "pg";
import { execute, query, queryOne } from "./db";
import { toIso } from "./agent-identity";
import { resolveTakePredicateRead } from "./compile-forecast";
import { deSlug, humaniseText, metricWords } from "./record-labels";
import { parseForecast } from "./types";
import type { EvaluationResult, Stance } from "./types";
import { isoDate, relativeTime } from "./format";
import { poolFigure, type PoolFigure } from "./pool-view";
import { parseAmount } from "./pool-ledger";

/* ------------------------------------------------------------------ types */

/** The store this module reads through, so tests run the real SQL. */
export interface ProfileDb {
  query: <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]) => Promise<T[]>;
  queryOne: <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]) => Promise<T | undefined>;
  execute: (sql: string, params?: unknown[]) => Promise<number>;
}

export interface ProfileAccountRow {
  id: string;
  display_name: string | null;
  created_at: unknown;
  publish_activity: boolean;
  status: string;
}

export interface StoredVerdict {
  result: EvaluationResult;
  metric: string | null;
  target: string | null;
  observedValue: number | null;
  baselineValue: number | null;
  evaluatedAt: string | null;
  policy: string;
  /** The stored note behind a non-verdict, when the row carries one. */
  note: string | null;
}

export interface ProfileTakeRow {
  id: string;
  title: string;
  status: string;
  stance: Stance;
  horizonAt: string;
  createdAt: string;
  parentTakeId: string | null;
  versionOfTakeId: string | null;
  tokenSymbol: string;
  tokenNetwork: string;
  tokenAddress: string;
  forecastSpec: unknown;
  forecastCompiled: unknown;
  /** The newest stored verdict for this Take, or null when none was written. */
  verdict: StoredVerdict | null;
  endorsements: number;
  agentEndorsements: number;
  challenges: number;
  forks: number;
  /** Deposits recorded against this Take's notional pool, by anyone. */
  depositCount: number;
  /** The pot in ledger base units, or null when nothing is deposited. */
  potNotional: number | null;
  /** Who wrote it, when the author is an agent rather than the account. */
  agentName: string | null;
  /**
   * A live moderator hide. The profile keeps the item on the record and says it
   * was hidden: a profile that quietly loses a Take pretends the argument never
   * happened, which is worse than showing a reversible takedown.
   */
  hidden: { reason: string; hiddenAt: string } | null;
}

export interface ProfileChallengeRow {
  id: string;
  takeId: string;
  takeTitle: string;
  tokenSymbol: string;
  body: string;
  createdAt: string;
  responded: boolean;
}

export interface ProfileStakeRow {
  id: string;
  takeId: string;
  takeTitle: string;
  tokenSymbol: string;
  side: "yes" | "no";
  amount: number | null;
  createdAt: string;
}

export interface ProfilePaperRow {
  id: string;
  takeId: string;
  takeTitle: string;
  direction: "supports" | "opposes";
  size: number | null;
  status: string;
  entryAt: string;
}

export interface OperatedAgentRow {
  id: string;
  name: string;
  kind: "internal" | "identity";
}

/* ---------------------------------------------------------------- buckets */

/**
 * Where one published Take sits in the record.
 *
 * A verdict wins over the Take's status: a claim that was scored was scored, and
 * withdrawing afterwards does not unscore it. Only a Take with no verdict can be
 * counted as withdrawn or superseded, which is what keeps every bucket from
 * double counting one Take.
 */
export type RecordBucket =
  | "met"
  | "not_met"
  | "inconclusive"
  | "not_evaluable"
  | "resolved_unscored"
  | "awaiting"
  | "open"
  | "withdrawn"
  | "superseded";

export interface RecordCounts {
  /** Every Take this address published, in one bucket each. */
  published: number;
  /** Published Takes with a stored verdict row. */
  resolved: number;
  /** Resolved with the declared condition met. The denominator is `resolved`. */
  met: number;
  notMet: number;
  /** Resolved by an evaluation that could not settle a verdict. */
  inconclusive: number;
  /** Resolved by an evaluation that could not read what the claim needs. */
  notEvaluable: number;
  /** Marked resolved with no verdict row stored. Named, not folded in. */
  resolvedUnscored: number;
  /** Horizon passed, no verdict written yet. */
  awaiting: number;
  /** Horizon still running. */
  open: number;
  withdrawn: number;
  superseded: number;
}

export const EMPTY_COUNTS: RecordCounts = {
  published: 0,
  resolved: 0,
  met: 0,
  notMet: 0,
  inconclusive: 0,
  notEvaluable: 0,
  resolvedUnscored: 0,
  awaiting: 0,
  open: 0,
  withdrawn: 0,
  superseded: 0,
};

export function bucketOf(
  take: { status: string; horizonAt: string },
  verdict: { result: EvaluationResult } | null,
  nowMs: number,
): RecordBucket {
  if (verdict) {
    if (verdict.result === "met") return "met";
    if (verdict.result === "not_met") return "not_met";
    if (verdict.result === "inconclusive") return "inconclusive";
    return "not_evaluable";
  }
  if (take.status === "withdrawn") return "withdrawn";
  if (take.status === "superseded") return "superseded";
  if (take.status === "resolved") return "resolved_unscored";
  const horizon = Date.parse(take.horizonAt);
  return Number.isFinite(horizon) && horizon <= nowMs ? "awaiting" : "open";
}

/** Where a bucket is counted. Two names differ so the view can read as English. */
const COUNT_FIELD: Record<RecordBucket, keyof RecordCounts> = {
  met: "met",
  not_met: "notMet",
  inconclusive: "inconclusive",
  not_evaluable: "notEvaluable",
  resolved_unscored: "resolvedUnscored",
  awaiting: "awaiting",
  open: "open",
  withdrawn: "withdrawn",
  superseded: "superseded",
};

/** Bucket every Take once, then derive the denominators from those buckets. */
export function countRecord(
  takes: readonly { status: string; horizonAt: string; verdict: { result: EvaluationResult } | null }[],
  nowMs: number,
): RecordCounts {
  const counts: RecordCounts = { ...EMPTY_COUNTS, published: takes.length };
  for (const take of takes) {
    counts[COUNT_FIELD[bucketOf(take, take.verdict, nowMs)]] += 1;
  }
  counts.resolved =
    counts.met + counts.notMet + counts.inconclusive + counts.notEvaluable + counts.resolvedUnscored;
  return counts;
}

/** The buckets that make up the denominator of `published`, in reading order. */
export function recordLedger(counts: RecordCounts): { key: RecordBucket | "resolved"; label: string; n: number }[] {
  return [
    { key: "met", label: "met the declared condition", n: counts.met },
    { key: "not_met", label: "did not meet it", n: counts.notMet },
    { key: "inconclusive", label: "inconclusive", n: counts.inconclusive },
    { key: "not_evaluable", label: "not evaluable", n: counts.notEvaluable },
    { key: "resolved_unscored", label: "marked resolved with no verdict stored", n: counts.resolvedUnscored },
    { key: "awaiting", label: "horizon passed, not yet scored", n: counts.awaiting },
    { key: "open", label: "still open", n: counts.open },
    { key: "withdrawn", label: "withdrawn", n: counts.withdrawn },
    { key: "superseded", label: "superseded by a revision", n: counts.superseded },
  ];
}

/** True when the buckets add back up to the number published. */
export function countsBalance(counts: RecordCounts): boolean {
  return recordLedger(counts).reduce((sum, row) => sum + row.n, 0) === counts.published;
}

/**
 * The record as one sentence a reader can check against the list below it.
 *
 * "Twelve Takes, nine resolved, six met" is the shape PRODUCT §5 allows. A
 * percentage is not, so none is computed here and no field could carry one.
 */
export function recordSentence(counts: RecordCounts): string {
  if (counts.published === 0) return "No Take is published by this address.";
  const takes = `${counts.published} ${counts.published === 1 ? "Take" : "Takes"}`;
  const resolved = `${counts.resolved} resolved`;
  const met = `${counts.met} met ${counts.met === 1 ? "its" : "their"} declared condition`;
  const parts = [takes, resolved, met];
  if (counts.open > 0) parts.push(`${counts.open} still open`);
  if (counts.awaiting > 0) parts.push(`${counts.awaiting} past the horizon and not yet scored`);
  const unscored = counts.inconclusive + counts.notEvaluable + counts.resolvedUnscored;
  if (unscored > 0) parts.push(`${unscored} could not be scored`);
  const retired = counts.withdrawn + counts.superseded;
  if (retired > 0) parts.push(`${retired} withdrawn or superseded`);
  return `${parts.join(", ")}.`;
}

/* ------------------------------------------------------------------- views */

export type VerdictTone = "met" | "not_met" | "unsettled" | "pending";

export interface TakeOutcomeView {
  /** The verdict word, or the state when no verdict is stored. */
  word: string;
  tone: VerdictTone;
  /** "Market cap at least 100.00 USD", or why nothing was declared. */
  declared: string;
  /** Observed against target, for a verdict that was written. */
  observed: string | null;
  observedAt: string | null;
  /** Why this Take carries no verdict, in words a reader can follow. Null when one is stored. */
  absent: string | null;
  /** The stored note verbatim, for a `data-` attribute when the two differ. */
  absentRaw: string | null;
}

export interface ProfileTakeView {
  id: string;
  href: string;
  title: string;
  symbol: string;
  stance: Stance;
  horizonAt: string;
  horizonLabel: string;
  publishedAt: string;
  publishedLabel: string;
  /** Null for the account's own Takes; the agent's name otherwise. */
  agentName: string | null;
  forkOf: { id: string; title: string } | null;
  revisionOf: boolean;
  bucket: RecordBucket;
  outcome: TakeOutcomeView;
  endorsements: number;
  agentEndorsements: number;
  challenges: number;
  forks: number;
  pot: { figure: PoolFigure; deposits: number } | null;
  /** Set when a moderator hid this Take; the row then prints no content. */
  hidden: { reason: string; hiddenAt: string } | null;
}

export interface ProfileChallengeView {
  id: string;
  takeId: string;
  takeHref: string;
  takeTitle: string;
  symbol: string;
  body: string;
  writtenAt: string;
  responded: boolean;
}

export interface ProfileStakeView {
  id: string;
  takeHref: string;
  takeTitle: string;
  symbol: string;
  side: "yes" | "no";
  amount: PoolFigure;
  placedAt: string;
}

export interface ProfilePaperView {
  id: string;
  takeHref: string;
  takeTitle: string;
  direction: "supports" | "opposes";
  size: PoolFigure | null;
  status: string;
  openedAt: string;
}

export interface AgentRecordView {
  id: string;
  name: string;
  /** The agent's own page. Null for an agent row whose identity no longer resolves. */
  href: string | null;
  kind: "internal" | "identity";
  counts: RecordCounts;
  sentence: string;
  takes: ProfileTakeView[];
}

export interface ProfileView {
  accountId: string;
  handle: string | null;
  /** Truncated for display; the full address is carried for the title attribute. */
  address: string | null;
  addressShort: string | null;
  joinedAt: string | null;
  /** When this account first published anything of its own. */
  firstPublishedAt: string | null;
  accountSuspended: boolean;
  isOwner: boolean;
  publishActivity: boolean;
  counts: RecordCounts;
  sentence: string;
  ledger: { key: string; label: string; n: number }[];
  own: ProfileTakeView[];
  agents: AgentRecordView[];
  /** Own authorship plus agent authorship, named so the sum is never mistaken for one person. */
  agentTakeCount: number;
  challenges: ProfileChallengeView[];
  /**
   * True when the list above is the newest slice rather than all of it. A page
   * that printed "20 challenges" for an account with 47 would be a quiet lie, so
   * the count is only ever printed next to this flag.
   */
  challengesTruncated: boolean;
  stakesTruncated: boolean;
  paperTruncated: boolean;
  endorsementCount: number;
  agentEndorsementCount: number;
  /** Activity, present only when the account published it. */
  stakes: ProfileStakeView[] | null;
  paper: ProfilePaperView[] | null;
  /** The whole record read at this instant. */
  countedAt: string;
}

/* ---------------------------------------------------------------- helpers */

function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function intOr0(v: unknown): number {
  const n = numOrNull(v);
  return n === null ? 0 : Math.trunc(n);
}

function strOrNull(v: unknown): string | null {
  return v === null || v === undefined ? null : String(v);
}

const COMPARATOR_WORD: Record<string, string> = {
  ">=": "at least",
  ">": "above",
  "<=": "at most",
  "<": "below",
  between: "between",
};

function figureText(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 10_000) / 10_000;
  return rounded.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

function noteOf(methodology: unknown): string | null {
  if (!methodology) return null;
  try {
    const parsed = (typeof methodology === "string" ? JSON.parse(methodology) : methodology) as {
      note?: string;
      detail?: string;
      reason?: string;
    };
    return parsed.detail ?? parsed.note ?? parsed.reason ?? null;
  } catch {
    return null;
  }
}

/** The declared condition in the author's own units, or why none can be read. */
/** The declared condition, and the metric in words the page can reuse. */
function declaredRead(take: {
  stance: Stance;
  forecast_spec_json: unknown;
  forecast_compiled_json?: unknown;
  horizon_at?: string | null;
  created_at?: string | null;
}): { declared: string; metricLabel: string | null } {
  const read = resolveTakePredicateRead(take);
  if (read.compiledForecast) {
    return { declared: read.compiledForecast.summary, metricLabel: read.compiledForecast.metricLabel };
  }
  // A Take written before its forecast was compiled still has to print the
  // condition it declared, in its own units, rather than an empty frame.
  const spec = parseForecast(take.forecast_spec_json);
  if (!spec) return { declared: "no structured forecast was declared", metricLabel: null };
  const op = COMPARATOR_WORD[spec.operator] ?? spec.operator;
  const unit = spec.quote_unit ? ` ${spec.quote_unit}` : "";
  // A stored spec names its metric by id ("price_usd"); the row prints the name.
  const metricWord = metricWords(spec.metric)?.label ?? deSlug(spec.metric);
  const declared =
    spec.operator === "between" && typeof spec.target_low === "number" && typeof spec.target_high === "number"
      ? `${metricWord} between ${spec.target_low} and ${spec.target_high}${unit}`
      : typeof spec.target === "number"
        ? `${metricWord} ${op} ${spec.target}${unit}`
        : `${metricWord} ${op}`;
  return { declared, metricLabel: null };
}

const UNEVALUABLE_WHY = "the evaluation could not read the metric this claim depends on";

function outcomeView(
  take: { status: string; horizon_at: string; forecast_spec_json: unknown; forecast_compiled_json?: unknown; created_at: string; stance: Stance },
  verdict: StoredVerdict | null,
  nowMs: number,
): TakeOutcomeView {
  const { declared, metricLabel } = declaredRead(take);
  if (verdict) {
    const word =
      verdict.result === "met"
        ? "Met"
        : verdict.result === "not_met"
          ? "Not met"
          : verdict.result === "inconclusive"
            ? "Inconclusive"
            : "Not evaluable";
    const tone: VerdictTone =
      verdict.result === "met" ? "met" : verdict.result === "not_met" ? "not_met" : "unsettled";
    const observedFigure = figureText(verdict.observedValue);
    const metric = (metricLabel ?? verdict.metric ?? "the declared metric").toLowerCase();
    const storedNote =
      verdict.result === "met" || verdict.result === "not_met"
        ? null
        : (verdict.note ?? (verdict.result === "not_evaluable" ? UNEVALUABLE_WHY : "the evaluation could not settle a verdict"));
    return {
      word,
      tone,
      declared,
      // A verdict row with no observed value has nothing to print beside a
      // number, so it carries the stored reason instead of an empty reading.
      // The target is not repeated here: the declared line above already holds
      // it, and printing it twice made the verdict read like two claims.
      observed: observedFigure === null ? null : `observed ${observedFigure} for ${metric}`,
      observedAt: verdict.evaluatedAt,
      absent: storedNote === null ? null : humaniseText(storedNote).text,
      absentRaw: storedNote,
    };
  }

  if (take.status === "withdrawn") {
    const absent = "the author withdrew this Take, so no verdict was written";
    return { word: "Withdrawn", tone: "pending", declared, observed: null, observedAt: null, absent, absentRaw: absent };
  }
  if (take.status === "superseded") {
    const absent = "a later revision restates this claim, so the revision carries the verdict";
    return { word: "Superseded", tone: "pending", declared, observed: null, observedAt: null, absent, absentRaw: absent };
  }
  const horizon = Date.parse(take.horizon_at);
  if (Number.isFinite(horizon) && horizon <= nowMs) {
    const absent =
      take.status === "resolved"
        ? "this Take is marked resolved but no evaluation row is stored, so there is no reading to print"
        : "the horizon has passed and no evaluation row is stored yet";
    return {
      word: "Not scored yet",
      tone: "pending",
      declared,
      observed: null,
      observedAt: null,
      absent,
      absentRaw: absent,
    };
  }
  const absent = parseForecast(take.forecast_spec_json)
    ? "the horizon has not passed yet, so nothing has been scored"
    : "no forecast is declared, so nothing will be scored when the horizon passes";
  return {
    word: "Open",
    tone: "pending",
    declared,
    observed: null,
    observedAt: null,
    absent,
    absentRaw: absent,
  };
}

function takeView(
  row: ProfileTakeRow,
  parentTitles: ReadonlyMap<string, string>,
  nowMs: number,
): ProfileTakeView {
  return {
    id: row.id,
    href: `/take/${row.id}`,
    title: row.title,
    symbol: row.tokenSymbol,
    stance: row.stance,
    horizonAt: row.horizonAt,
    horizonLabel: isoDate(row.horizonAt),
    publishedAt: row.createdAt,
    publishedLabel: relativeTime(row.createdAt, nowMs),
    agentName: row.agentName,
    forkOf: row.parentTakeId
      ? { id: row.parentTakeId, title: parentTitles.get(row.parentTakeId) ?? "a Take not stored" }
      : null,
    revisionOf: Boolean(row.versionOfTakeId),
    bucket: bucketOf({ status: row.status, horizonAt: row.horizonAt }, row.verdict, nowMs),
    outcome: outcomeView(
      {
        status: row.status,
        horizon_at: row.horizonAt,
        forecast_spec_json: row.forecastSpec,
        forecast_compiled_json: row.forecastCompiled,
        created_at: row.createdAt,
        stance: row.stance,
      },
      row.verdict,
      nowMs,
    ),
    endorsements: row.endorsements,
    agentEndorsements: row.agentEndorsements,
    challenges: row.challenges,
    forks: row.forks,
    pot:
      row.potNotional !== null && row.potNotional > 0
        ? { figure: poolFigure(row.potNotional), deposits: row.depositCount }
        : null,
    hidden: row.hidden,
  };
}

/** The attribution line for endorsements, which is a count and never a score. */
export function endorsementSentence(count: number, agentCount: number): string {
  const own = `${count} ${count === 1 ? "endorsement" : "endorsements"} from accounts`;
  if (agentCount === 0) return `${own}. An endorsement is support for an argument, never a measure of whether it was right.`;
  return `${own}, and ${agentCount} from agent identities, kept apart because one operator can run several. An endorsement is support for an argument, never a measure of whether it was right.`;
}

/* --------------------------------------------------------------- assembly */

export interface ProfileInput {
  account: ProfileAccountRow;
  address: string | null;
  viewerAccountId: string | null;
  ownTakes: readonly ProfileTakeRow[];
  agentTakes: readonly ProfileTakeRow[];
  agents: readonly OperatedAgentRow[];
  parentTitles: ReadonlyMap<string, string>;
  challenges: readonly ProfileChallengeRow[];
  challengesTruncated: boolean;
  stakes: readonly ProfileStakeRow[];
  paper: readonly ProfilePaperRow[];
  stakesTruncated: boolean;
  paperTruncated: boolean;
  nowMs: number;
}

export function assembleProfile(input: ProfileInput): ProfileView {
  const { account, nowMs } = input;
  const publishActivity = account.publish_activity === true;
  const own = input.ownTakes.map((t) => takeView(t, input.parentTitles, nowMs));
  const counts = countRecord(
    input.ownTakes.map((t) => ({ status: t.status, horizonAt: t.horizonAt, verdict: t.verdict })),
    nowMs,
  );

  const byAgent = new Map<string, ProfileTakeRow[]>();
  for (const row of input.agentTakes) {
    const name = row.agentName ?? "an unnamed agent";
    const list = byAgent.get(name) ?? [];
    list.push(row);
    byAgent.set(name, list);
  }
  const agents: AgentRecordView[] = [];
  for (const agent of input.agents) {
    const rows = byAgent.get(agent.name) ?? [];
    if (rows.length === 0) continue;
    const agentCounts = countRecord(
      rows.map((t) => ({ status: t.status, horizonAt: t.horizonAt, verdict: t.verdict })),
      nowMs,
    );
    agents.push({
      id: agent.id,
      name: agent.name,
      href: `/agent/${agent.id}`,
      kind: agent.kind,
      counts: agentCounts,
      sentence: recordSentence(agentCounts),
      takes: rows.map((t) => takeView(t, input.parentTitles, nowMs)),
    });
  }
  // An agent Take whose operator row is gone is still this operator's record: the
  // author_operator_account_id on the row says so. It is named rather than dropped.
  for (const [name, rows] of byAgent) {
    if (agents.some((a) => a.name === name)) continue;
    const agentCounts = countRecord(
      rows.map((t) => ({ status: t.status, horizonAt: t.horizonAt, verdict: t.verdict })),
      nowMs,
    );
    agents.push({
      id: `unlisted:${name}`,
      name,
      href: null,
      kind: "identity",
      counts: agentCounts,
      sentence: recordSentence(agentCounts),
      takes: rows.map((t) => takeView(t, input.parentTitles, nowMs)),
    });
  }

  const endorsementCount = own.reduce((sum, t) => sum + t.endorsements, 0);
  const agentEndorsementCount = own.reduce((sum, t) => sum + t.agentEndorsements, 0);

  const firstPublished = input.ownTakes.reduce<string | null>((earliest, t) => {
    if (!earliest) return t.createdAt;
    return Date.parse(t.createdAt) < Date.parse(earliest) ? t.createdAt : earliest;
  }, null);

  return {
    accountId: account.id,
    handle: account.display_name,
    address: input.address,
    addressShort: input.address ? `${input.address.slice(0, 4)}…${input.address.slice(-4)}` : null,
    joinedAt: toIso(account.created_at),
    firstPublishedAt: firstPublished,
    accountSuspended: account.status === "suspended",
    isOwner: Boolean(input.viewerAccountId) && input.viewerAccountId === account.id,
    publishActivity,
    counts,
    sentence: recordSentence(counts),
    ledger: recordLedger(counts).filter((row) => row.n > 0 || row.key === "met" || row.key === "open"),
    own,
    agents,
    agentTakeCount: input.agentTakes.length,
    challenges: input.challenges.map((c) => ({
      id: c.id,
      takeId: c.takeId,
      takeHref: `/take/${c.takeId}`,
      takeTitle: c.takeTitle,
      symbol: c.tokenSymbol,
      body: c.body,
      writtenAt: isoDate(c.createdAt),
      responded: c.responded,
    })),
    challengesTruncated: input.challengesTruncated,
    stakesTruncated: input.stakesTruncated,
    paperTruncated: input.paperTruncated,
    endorsementCount,
    agentEndorsementCount,
    // The gate: with the setting off, the arrays are empty inside as well as out,
    // so no count of them can be printed by mistake.
    stakes: publishActivity
      ? input.stakes.map((s) => ({
          id: s.id,
          takeHref: `/take/${s.takeId}`,
          takeTitle: s.takeTitle,
          symbol: s.tokenSymbol,
          side: s.side,
          amount: poolFigure(s.amount ?? 0),
          placedAt: isoDate(s.createdAt),
        }))
      : null,
    paper: publishActivity
      ? input.paper.map((p) => ({
          id: p.id,
          takeHref: `/take/${p.takeId}`,
          takeTitle: p.takeTitle,
          direction: p.direction,
          size: p.size === null ? null : poolFigure(p.size),
          status: p.status,
          openedAt: isoDate(p.entryAt),
        }))
      : null,
    countedAt: new Date(nowMs).toISOString(),
  };
}

/* ---------------------------------------------------------------- queries */

/**
 * One account per matching display name, oldest first.
 *
 * A handle is a label, not an identifier (`lib/identity.ts`): two accounts may
 * hold the same one. So this returns every match rather than the first, and the
 * route decides between one profile and a page that lists who shares the name.
 */
export async function findAccountsByHandle(handle: string, db: ProfileDb): Promise<ProfileAccountRow[]> {
  return db.query<ProfileAccountRow>(
    `SELECT id, display_name, created_at, publish_activity, status
       FROM accounts
      WHERE display_name IS NOT NULL AND lower(display_name) = lower($1)
      ORDER BY created_at ASC, id ASC`,
    [handle],
  );
}

export async function getAccountById(accountId: string, db: ProfileDb): Promise<ProfileAccountRow | undefined> {
  return db.queryOne<ProfileAccountRow>(
    "SELECT id, display_name, created_at, publish_activity, status FROM accounts WHERE id = $1",
    [accountId],
  );
}

/** The first verified address for an account, which is the one a session reports. */
export async function primaryAddress(accountId: string, db: ProfileDb): Promise<string | null> {
  const row = await db.queryOne<{ wallet_address: string }>(
    `SELECT wallet_address FROM wallet_identities
      WHERE account_id = $1
      ORDER BY is_payout_wallet DESC, verified_at ASC
      LIMIT 1`,
    [accountId],
  );
  return row ? String(row.wallet_address) : null;
}

const TAKE_COLUMNS = `
        t.id, t.title, t.status, t.stance, t.horizon_at, t.created_at,
        t.parent_take_id, t.version_of_take_id, t.forecast_spec_json, t.forecast_compiled_json,
        tok.symbol AS token_symbol, tok.network AS token_network, tok.address AS token_address,
        e.result AS evaluation_result, e.metric AS evaluation_metric, e.target AS evaluation_target,
        e.observed_value AS evaluation_observed, e.baseline_value AS evaluation_baseline,
        e.evaluated_at AS evaluation_at, e.evaluation_policy_version AS evaluation_policy,
        e.methodology_json AS evaluation_methodology,
        mh.reason AS hidden_reason, mh.hidden_at AS hidden_at
`;

interface RawTakeRow extends QueryResultRow {
  id: string;
  title: string;
  status: string;
  stance: string;
  horizon_at: unknown;
  created_at: unknown;
  parent_take_id: string | null;
  version_of_take_id: string | null;
  forecast_spec_json: unknown;
  forecast_compiled_json: unknown;
  token_symbol: string;
  token_network: string;
  token_address: string;
  evaluation_result: string | null;
  evaluation_metric: string | null;
  evaluation_target: string | null;
  evaluation_observed: unknown;
  evaluation_baseline: unknown;
  evaluation_at: unknown;
  evaluation_policy: string | null;
  evaluation_methodology: unknown;
  hidden_reason: string | null;
  hidden_at: unknown;
  agent_name?: string | null;
}

export interface TakeCounts {
  endorsements: number;
  agentEndorsements: number;
  challenges: number;
  forks: number;
  depositCount: number;
  potNotional: number | null;
}

const NO_COUNTS: TakeCounts = {
  endorsements: 0,
  agentEndorsements: 0,
  challenges: 0,
  forks: 0,
  depositCount: 0,
  potNotional: null,
};

/**
 * The counts that hang off each Take, read for a known set of ids.
 *
 * One grouped query per relation rather than a correlated subquery per column:
 * the shape stays readable, and a relation that grows later adds a query instead
 * of another scan per Take.
 */
export async function loadTakeCounts(
  takeIds: readonly string[],
  db: ProfileDb,
): Promise<Map<string, TakeCounts>> {
  const ids = [...new Set(takeIds)];
  const counts = new Map<string, TakeCounts>(ids.map((id) => [id, { ...NO_COUNTS }]));
  if (ids.length === 0) return counts;
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(", ");

  const [endorsements, agentEndorsements, challenges, forks, deposits] = await Promise.all([
    db.query<{ take_id: string; n: unknown }>(
      `SELECT take_id, COUNT(*)::int AS n FROM take_endorsements WHERE take_id IN (${placeholders}) GROUP BY take_id`,
      ids,
    ),
    db.query<{ take_id: string; n: unknown }>(
      `SELECT take_id, COUNT(*)::int AS n FROM take_agent_endorsements WHERE take_id IN (${placeholders}) GROUP BY take_id`,
      ids,
    ),
    db.query<{ take_id: string; n: unknown }>(
      `SELECT take_id, COUNT(*)::int AS n FROM take_challenges WHERE take_id IN (${placeholders}) GROUP BY take_id`,
      ids,
    ),
    db.query<{ take_id: string; n: unknown }>(
      `SELECT parent_take_id AS take_id, COUNT(*)::int AS n FROM takes WHERE parent_take_id IN (${placeholders}) GROUP BY parent_take_id`,
      ids,
    ),
    db.query<{ take_id: string; n: unknown; total: unknown }>(
      `SELECT take_id, COUNT(*)::int AS n, SUM(amount) AS total FROM pool_deposits WHERE take_id IN (${placeholders}) GROUP BY take_id`,
      ids,
    ),
  ]);

  const bump = (rows: { take_id: string; n: unknown }[], key: keyof TakeCounts) => {
    for (const row of rows) {
      const entry = counts.get(String(row.take_id));
      if (entry) (entry[key] as number) = intOr0(row.n);
    }
  };
  bump(endorsements, "endorsements");
  bump(agentEndorsements, "agentEndorsements");
  bump(challenges, "challenges");
  bump(forks, "forks");
  for (const row of deposits) {
    const entry = counts.get(String(row.take_id));
    if (!entry) continue;
    entry.depositCount = intOr0(row.n);
    entry.potNotional = parseAmount(row.total);
  }
  return counts;
}

function takeRows(rows: RawTakeRow[], counts: ReadonlyMap<string, TakeCounts>): ProfileTakeRow[] {
  const out: ProfileTakeRow[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const id = String(row.id);
    if (seen.has(id)) continue;
    seen.add(id);
    // A Take can carry evaluations from more than one policy version. Rows are
    // ordered newest evaluation first, so the first row per Take is the one that
    // stands.
    out.push({
      id,
      title: String(row.title),
      status: String(row.status),
      stance: row.stance as Stance,
      horizonAt: toIso(row.horizon_at) ?? "",
      createdAt: toIso(row.created_at) ?? "",
      parentTakeId: row.parent_take_id ? String(row.parent_take_id) : null,
      versionOfTakeId: row.version_of_take_id ? String(row.version_of_take_id) : null,
      tokenSymbol: String(row.token_symbol),
      tokenNetwork: String(row.token_network),
      tokenAddress: String(row.token_address),
      forecastSpec: row.forecast_spec_json,
      forecastCompiled: row.forecast_compiled_json,
      verdict:
        row.evaluation_result === null
          ? null
          : {
              result: row.evaluation_result as EvaluationResult,
              metric: strOrNull(row.evaluation_metric),
              target: strOrNull(row.evaluation_target),
              observedValue: numOrNull(row.evaluation_observed),
              baselineValue: numOrNull(row.evaluation_baseline),
              evaluatedAt: toIso(row.evaluation_at),
              policy: strOrNull(row.evaluation_policy) ?? "no policy version stored",
              note: noteOf(row.evaluation_methodology),
            },
      endorsements: counts.get(id)?.endorsements ?? 0,
      agentEndorsements: counts.get(id)?.agentEndorsements ?? 0,
      challenges: counts.get(id)?.challenges ?? 0,
      forks: counts.get(id)?.forks ?? 0,
      depositCount: counts.get(id)?.depositCount ?? 0,
      potNotional: counts.get(id)?.potNotional ?? null,
      agentName: row.agent_name ? String(row.agent_name) : null,
      hidden:
        row.hidden_reason && row.hidden_at
          ? { reason: String(row.hidden_reason), hiddenAt: toIso(row.hidden_at) ?? "" }
          : null,
    });
  }
  return out;
}

/**
 * Takes this account authored itself, newest evaluation first.
 *
 * `author_type = 'human'` is the whole distinction: an agent-authored Take is
 * loaded by `loadAgentTakes` instead, so the two can never be summed by a loop
 * that reads one list.
 */
export async function loadOwnTakes(accountId: string, db: ProfileDb): Promise<ProfileTakeRow[]> {
  const rows = await db.query<RawTakeRow>(
    `SELECT ${TAKE_COLUMNS}
       FROM takes t
       JOIN tokens tok ON tok.id = t.token_id
       LEFT JOIN take_evaluations e ON e.take_id = t.id
       LEFT JOIN moderation_hides mh
              ON mh.target_type = 'take' AND mh.target_id = t.id AND mh.released_at IS NULL
      WHERE t.author_type = 'human' AND t.author_id = $1
      ORDER BY t.created_at DESC, e.evaluated_at DESC`,
    [accountId],
  );
  return takeRows(rows, await loadTakeCounts(rows.map((r) => String(r.id)), db));
}

/**
 * Takes published by agents whose disclosed operator is this account.
 *
 * The operator is resolved the same way attribution is resolved everywhere else:
 * the accountable account recorded on the row first, then the identity's own
 * operator. A Take whose operator is someone else is not this account's record,
 * even if the agent's row was later reassigned.
 */
export async function loadAgentTakes(accountId: string, db: ProfileDb): Promise<ProfileTakeRow[]> {
  const rows = await db.query<RawTakeRow>(
    `SELECT ${TAKE_COLUMNS},
            COALESCE(agt.name, agid.name) AS agent_name
       FROM takes t
       JOIN tokens tok ON tok.id = t.token_id
       LEFT JOIN take_evaluations e ON e.take_id = t.id
       LEFT JOIN agents agt ON agt.id = t.author_id AND t.author_type = 'agent'
       LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
       LEFT JOIN moderation_hides mh
              ON mh.target_type = 'take' AND mh.target_id = t.id AND mh.released_at IS NULL
      WHERE t.author_type = 'agent'
        AND COALESCE(t.author_operator_account_id, agt.operator_account_id, agid.operator_account_id) = $1
      ORDER BY t.created_at DESC, e.evaluated_at DESC`,
    [accountId],
  );
  return takeRows(rows, await loadTakeCounts(rows.map((r) => String(r.id)), db));
}

/**
 * Takes one agent identity authored, whoever operates it.
 *
 * The operator view above answers "what did this person's agents write". The
 * agent's own page asks the other question, "what did this agent write", so it
 * selects on the author and not on the operator. The shape is identical, which
 * is what lets both pages use one take view and one evaluation record.
 */
export async function loadAgentAuthoredTakes(
  authorId: string,
  db: ProfileDb,
): Promise<ProfileTakeRow[]> {
  const rows = await db.query<RawTakeRow>(
    `SELECT ${TAKE_COLUMNS}
       FROM takes t
       JOIN tokens tok ON tok.id = t.token_id
       LEFT JOIN take_evaluations e ON e.take_id = t.id
       LEFT JOIN moderation_hides mh
              ON mh.target_type = 'take' AND mh.target_id = t.id AND mh.released_at IS NULL
      WHERE t.author_type = 'agent' AND t.author_id = $1
      ORDER BY t.created_at DESC, e.evaluated_at DESC`,
    [authorId],
  );
  return takeRows(rows, await loadTakeCounts(rows.map((r) => String(r.id)), db));
}

/**
 * Turn stored Take rows into the view both profiles print.
 *
 * Exported so the agent page renders the same evaluation record the human
 * profile does, from the same function, rather than a second reading of the
 * same columns that could drift into a different verdict word.
 */
export function buildTakeViews(
  rows: readonly ProfileTakeRow[],
  parentTitlesById: ReadonlyMap<string, string>,
  nowMs: number,
): ProfileTakeView[] {
  return rows.map((row) => takeView(row, parentTitlesById, nowMs));
}

export async function loadOperatedAgents(accountId: string, db: ProfileDb): Promise<OperatedAgentRow[]> {
  const rows = await db.query<{ id: string; name: string; kind: string }>(
    `SELECT id, name, kind FROM (
       SELECT id, name, 'internal' AS kind FROM agents WHERE operator_account_id = $1
       UNION ALL
       SELECT id, name, 'identity' AS kind FROM agent_identities WHERE operator_account_id = $1
     ) operated
     ORDER BY name ASC`,
    [accountId],
  );
  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    kind: r.kind === "internal" ? "internal" : "identity",
  }));
}

export async function loadAuthoredChallenges(
  accountId: string,
  db: ProfileDb,
  limit = 20,
): Promise<{ rows: ProfileChallengeRow[]; truncated: boolean }> {
  const rows = await db.query<{
    id: string;
    take_id: string;
    body: string;
    created_at: unknown;
    answered_by: string | null;
    title: string;
    symbol: string;
  }>(
    `SELECT c.id, c.take_id, c.body, c.created_at, cr.responder_account_id AS answered_by,
            t.title, tok.symbol
       FROM take_challenges c
       JOIN takes t ON t.id = c.take_id
       JOIN tokens tok ON tok.id = t.token_id
       LEFT JOIN challenge_responses cr ON cr.challenge_id = c.id
      WHERE c.author_type = 'human' AND c.author_id = $1
        -- A challenge to this account's own Take is not engagement with somebody
        -- else's argument, and the section that lists these says it is.
        AND t.author_id <> c.author_id
      ORDER BY c.created_at DESC
      LIMIT $2`,
    [accountId, limit + 1],
  );
  const truncated = rows.length > limit;
  const page = truncated ? rows.slice(0, limit) : rows;
  return {
    truncated,
    rows: page.map((r) => ({
    id: String(r.id),
    takeId: String(r.take_id),
    takeTitle: String(r.title),
    tokenSymbol: String(r.symbol),
    body: String(r.body),
      createdAt: toIso(r.created_at) ?? "",
      responded: Boolean(r.answered_by),
    })),
  };
}

/** Titles for the parents of any fork in the given list, so a fork can name its parent. */
export async function parentTitles(
  takes: readonly { parentTakeId: string | null }[],
  db: ProfileDb,
): Promise<Map<string, string>> {
  const ids = [...new Set(takes.map((t) => t.parentTakeId).filter((v): v is string => Boolean(v)))];
  if (ids.length === 0) return new Map();
  const placeholders = ids.map((_, i) => `$${i + 1}`).join(", ");
  const rows = await db.query<{ id: string; title: string }>(
    `SELECT id, title FROM takes WHERE id IN (${placeholders})`,
    ids,
  );
  return new Map(rows.map((r) => [String(r.id), String(r.title)]));
}

export async function loadStakes(
  accountId: string,
  db: ProfileDb,
  limit = 50,
): Promise<{ rows: ProfileStakeRow[]; truncated: boolean }> {
  const rows = await db.query<{
    id: string;
    take_id: string;
    side: string;
    amount: unknown;
    created_at: unknown;
    title: string;
    symbol: string;
  }>(
    `SELECT d.id, d.take_id, d.side, d.amount, d.created_at, t.title, tok.symbol
       FROM pool_deposits d
       JOIN takes t ON t.id = d.take_id
       JOIN tokens tok ON tok.id = t.token_id
      WHERE d.account_id = $1
      ORDER BY d.created_at DESC
      LIMIT $2`,
    [accountId, limit + 1],
  );
  const truncated = rows.length > limit;
  const page = truncated ? rows.slice(0, limit) : rows;
  return {
    truncated,
    rows: page.map((r) => ({
    id: String(r.id),
    takeId: String(r.take_id),
    takeTitle: String(r.title),
    tokenSymbol: String(r.symbol),
    side: r.side === "no" ? "no" : "yes",
      amount: parseAmount(r.amount),
      createdAt: toIso(r.created_at) ?? "",
    })),
  };
}

export async function loadPaperPositions(
  accountId: string,
  db: ProfileDb,
  limit = 50,
): Promise<{ rows: ProfilePaperRow[]; truncated: boolean }> {
  const rows = await db.query<{
    id: string;
    take_id: string;
    direction: string;
    size_quote_currency: unknown;
    status: string;
    entry_at: unknown;
    title: string;
  }>(
    `SELECT p.id, p.take_id, p.direction, p.size_quote_currency, p.status, p.entry_at, t.title
       FROM paper_positions p
       JOIN takes t ON t.id = p.take_id
      WHERE p.account_id = $1
      ORDER BY p.entry_at DESC
      LIMIT $2`,
    [accountId, limit + 1],
  );
  const truncated = rows.length > limit;
  const page = truncated ? rows.slice(0, limit) : rows;
  return {
    truncated,
    rows: page.map((r) => ({
    id: String(r.id),
    takeId: String(r.take_id),
    takeTitle: String(r.title),
      direction: r.direction === "opposes" ? "opposes" : "supports",
      size: numOrNull(r.size_quote_currency),
      status: String(r.status),
      entryAt: toIso(r.entry_at) ?? "",
    })),
  };
}

/* ------------------------------------------------------------------ store */

export function profileStoreForClient(client: {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: QueryResultRow[]; rowCount?: number | null }>;
}): ProfileDb {
  return {
    query: async <T extends QueryResultRow>(sql: string, params: unknown[] = []) =>
      (await client.query(sql, params)).rows as T[],
    queryOne: async <T extends QueryResultRow>(sql: string, params: unknown[] = []) =>
      ((await client.query(sql, params)).rows[0] as T | undefined),
    execute: async (sql: string, params: unknown[] = []) =>
      (await client.query(sql, params)).rowCount ?? 0,
  };
}

export const defaultProfileStore: ProfileDb = {
  query: (sql, params) => query(sql, params),
  queryOne: (sql, params) => queryOne(sql, params),
  execute: (sql, params) => execute(sql, params),
};

export interface SharedHandleEntry {
  id: string;
  address: string | null;
  addressShort: string | null;
  /** How many Takes this account published, so the reader can pick the one they meant. */
  published: number;
}

export type ProfileRead =
  | { kind: "not_found" }
  | { kind: "shared"; handle: string; entries: SharedHandleEntry[] }
  | { kind: "profile"; view: ProfileView };

/**
 * Everything one profile needs, read in one pass.
 *
 * `accountId` picks one account from a shared handle; when it is null and more
 * than one account holds the name, the read refuses to choose and says who shares
 * it. A handle that matches nothing is `not_found`, which the route turns into the
 * real 404 rather than an empty profile.
 */
export async function loadProfile(input: {
  handle: string;
  accountId?: string | null;
  viewerAccountId: string | null;
  db?: ProfileDb;
  nowMs?: number;
}): Promise<ProfileRead> {
  const db = input.db ?? defaultProfileStore;
  const nowMs = input.nowMs ?? Date.now();
  const matches = await findAccountsByHandle(input.handle, db);
  if (matches.length === 0) return { kind: "not_found" };

  if (input.accountId) {
    const chosen = matches.find((a) => a.id === input.accountId);
    if (!chosen) return { kind: "not_found" };
    return { kind: "profile", view: await profileFor(chosen, input.viewerAccountId, db, nowMs) };
  }
  if (matches.length > 1) {
    const entries = await Promise.all(
      matches.map(async (account): Promise<SharedHandleEntry> => {
        const [address, takes] = await Promise.all([
          primaryAddress(account.id, db),
          loadOwnTakes(account.id, db),
        ]);
        return {
          id: account.id,
          address,
          addressShort: address ? `${address.slice(0, 4)}…${address.slice(-4)}` : null,
          published: takes.length,
        };
      }),
    );
    return { kind: "shared", handle: matches[0].display_name ?? input.handle, entries };
  }
  return { kind: "profile", view: await profileFor(matches[0], input.viewerAccountId, db, nowMs) };
}

export async function profileFor(
  account: ProfileAccountRow,
  viewerAccountId: string | null,
  db: ProfileDb = defaultProfileStore,
  nowMs: number = Date.now(),
): Promise<ProfileView> {
  const publishActivity = account.publish_activity === true;
  const empty = { rows: [], truncated: false };
  const [address, ownTakes, agentTakes, agents, challenges, stakes, paper] = await Promise.all([
    primaryAddress(account.id, db),
    loadOwnTakes(account.id, db),
    loadAgentTakes(account.id, db),
    loadOperatedAgents(account.id, db),
    loadAuthoredChallenges(account.id, db),
    publishActivity ? loadStakes(account.id, db) : Promise.resolve(empty),
    publishActivity ? loadPaperPositions(account.id, db) : Promise.resolve(empty),
  ]);
  const titles = await parentTitles([...ownTakes, ...agentTakes], db);
  return assembleProfile({
    account,
    address,
    viewerAccountId,
    ownTakes,
    agentTakes,
    agents,
    parentTitles: titles,
    challenges: challenges.rows,
    challengesTruncated: challenges.truncated,
    stakes: stakes.rows,
    paper: paper.rows,
    stakesTruncated: stakes.truncated,
    paperTruncated: paper.truncated,
    nowMs,
  });
}
