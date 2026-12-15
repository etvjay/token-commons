/**
 * `/notifications`, read model: what happened to your arguments.
 *
 * The owner's own activity, assembled from two kinds of source and never blended
 * without saying which is which:
 *
 *   * **written for you.** A challenge, a fork or a response to your challenge is
 *     a row in `notifications`, addressed to this account, with a stored read
 *     state. Marking one read is a write that persists, so the unread count is
 *     the count of rows whose `read_at` is null. Nothing else is counted there.
 *   * **read from the record.** A verdict on your Take, a support payment that
 *     reached you, and the endorsements your Takes have received are facts the
 *     record already holds. They are read on each load and carry no unread mark,
 *     because no read state is stored for them and inventing one would make a
 *     "mark read" control that does not persist.
 *
 * Nothing here scores anyone. There is no accuracy percentage, no reputation, no
 * rank: an endorsement is printed as a count, a support payment as an amount, and
 * a verdict as the word the evaluation wrote, with its own metric and target.
 *
 * Signed out, the page must not look like a quiet account. `signedIn: false` is a
 * distinct view shape, and the page says what a signature would reveal rather
 * than rendering an empty list.
 */

import type { QueryResultRow } from "pg";
import { query } from "./db";
import type { EvaluationResult } from "./types";
import { toIso } from "./agent-identity";
import { retrievedLabel, relativeTime } from "./format";
import { formatAtoms } from "./swap-amounts";

export type NoticeKind =
  | "challenge"
  | "fork"
  | "challenge_response"
  | "verdict"
  | "support"
  | "endorsement";

export const NOTICE_KIND_LABEL: Record<NoticeKind, string> = {
  challenge: "Challenge",
  fork: "Fork",
  challenge_response: "Response",
  verdict: "Verdict",
  support: "Support",
  endorsement: "Endorsement",
};

export interface NoticeItem {
  /** Stable key: the row's own id for a notification, a composed key otherwise. */
  id: string;
  kind: NoticeKind;
  kindLabel: string;
  /** Who did it, when the record names an account. Null for a verdict. */
  actor: string | null;
  /** The Take this is about, when the Take is still in the record. */
  takeId: string;
  takeTitle: string | null;
  symbol: string | null;
  /** Null when the Take is no longer in the record: a name in words, not a dead link. */
  href: string | null;
  at: string;
  atLabel: string;
  atTitle: string;
  /** True or false only where a read state is stored. Null for a record fact. */
  unread: boolean | null;
  readAt: string | null;
  /** The verdict word, for a verdict item. */
  verdict: string | null;
  /** The formatted amount, when one can be read honestly. */
  amount: string | null;
  /** A named absence beside an amount that could not be formatted. */
  amountNote: string | null;
  /** The endorsement count, for an endorsement item. */
  count: number | null;
  /** True when this item was read from the record rather than written for you. */
  fromRecord: boolean;
  /** The Take was published by an agent this account operates. */
  viaAgent: string | null;
}

export interface NoticeCounts {
  challenge: number;
  fork: number;
  challenge_response: number;
  verdict: number;
  support: number;
  endorsement: number;
}

export const EMPTY_NOTICE_COUNTS: NoticeCounts = {
  challenge: 0,
  fork: 0,
  challenge_response: 0,
  verdict: 0,
  support: 0,
  endorsement: 0,
};

export interface SupportAssetView {
  /** The mint the support route prices in, from config. */
  mint: string;
  symbol: string;
  /** Decimals as read from the chain. Null when that read failed. */
  decimals: number | null;
}

export type NoticePageView =
  | { signedIn: false }
  | {
      signedIn: true;
      accountId: string;
      items: NoticeItem[];
      counts: NoticeCounts;
      /** The number of items this page received, before any display cap. */
      total: number;
      /** True when the list is a slice rather than everything that happened. */
      truncated: boolean;
      /** Unread counts only the notifications written for you. */
      unreadCount: number;
      /** True when nothing at all has happened to this account's arguments. */
      empty: boolean;
      supportAsset: SupportAssetView | null;
      readAt: string;
      readLabel: string;
    };

/* ------------------------------------------------------------------- rows */

export interface NotificationSourceRow {
  id: string;
  kind: string;
  take_id: string;
  actor_account_id: string | null;
  actor_name: string | null;
  take_title: string | null;
  token_symbol: string | null;
  read_at: string | null;
  created_at: string | null;
}

export interface VerdictSourceRow {
  take_id: string;
  result: EvaluationResult;
  evaluated_at: string | null;
  take_title: string | null;
  token_symbol: string | null;
  agent_name: string | null;
}

export interface SupportSourceRow {
  id: string;
  take_id: string | null;
  take_title: string | null;
  token_symbol: string | null;
  payer_name: string | null;
  amount_atomic: string;
  token_mint: string;
  confirmed_at: string | null;
}

export interface EndorsementSourceRow {
  take_id: string;
  n: unknown;
  latest: string | null;
  take_title: string | null;
  token_symbol: string | null;
  agent_name: string | null;
}

export interface AssembleInput {
  accountId: string;
  notifications: NotificationSourceRow[];
  verdicts: VerdictSourceRow[];
  support: SupportSourceRow[];
  endorsements: EndorsementSourceRow[];
  supportAsset: SupportAssetView | null;
  nowMs: number;
  /** The display cap. Items beyond it are counted, never dropped silently. */
  limit?: number;
}

export const NOTICE_LIMIT = 40;

function actorOf(name: string | null): string | null {
  if (!name) return null;
  return name;
}

/**
 * Assemble the view. Pure: every row it needs is passed in, so a test can hand it
 * a dangling Take, a support payment in a mint nobody can read, and an empty
 * record without a database.
 */
export function assembleNoticePage(input: AssembleInput): NoticePageView {
  const limit = input.limit ?? NOTICE_LIMIT;
  const items: NoticeItem[] = [];

  for (const row of input.notifications) {
    const kind: NoticeKind =
      row.kind === "challenge" || row.kind === "fork" || row.kind === "challenge_response"
        ? row.kind
        : "challenge";
    const at = row.created_at ?? "";
    const readAt = row.read_at ?? null;
    items.push({
      id: `ntf:${row.id}`,
      kind,
      kindLabel: NOTICE_KIND_LABEL[kind],
      actor: actorOf(row.actor_name),
      takeId: String(row.take_id),
      takeTitle: row.take_title ? String(row.take_title) : null,
      symbol: row.token_symbol ? String(row.token_symbol) : null,
      href: row.take_title ? `/take/${row.take_id}` : null,
      at,
      atLabel: relativeTime(at, input.nowMs),
      atTitle: at ? new Date(at).toISOString() : "",
      unread: readAt === null,
      readAt,
      verdict: null,
      amount: null,
      amountNote: null,
      count: null,
      fromRecord: false,
      viaAgent: null,
    });
  }

  for (const row of input.verdicts) {
    const at = row.evaluated_at ?? "";
    items.push({
      id: `verdict:${row.take_id}:${at}`,
      kind: "verdict",
      kindLabel: NOTICE_KIND_LABEL.verdict,
      actor: null,
      takeId: String(row.take_id),
      takeTitle: row.take_title ? String(row.take_title) : null,
      symbol: row.token_symbol ? String(row.token_symbol) : null,
      href: row.take_title ? `/take/${row.take_id}` : null,
      at,
      atLabel: relativeTime(at, input.nowMs),
      atTitle: at ? new Date(at).toISOString() : "",
      unread: null,
      readAt: null,
      verdict: String(row.result),
      amount: null,
      amountNote: null,
      count: null,
      fromRecord: true,
      viaAgent: row.agent_name ? String(row.agent_name) : null,
    });
  }

  for (const row of input.support) {
    const at = row.confirmed_at ?? "";
    const asset = input.supportAsset;
    const priced =
      asset !== null && asset.decimals !== null && asset.mint === row.token_mint
        ? `${formatAtoms(row.amount_atomic, asset.decimals)} ${asset.symbol}`
        : null;
    items.push({
      id: `support:${row.id}`,
      kind: "support",
      kindLabel: NOTICE_KIND_LABEL.support,
      actor: actorOf(row.payer_name),
      takeId: String(row.take_id ?? ""),
      takeTitle: row.take_title ? String(row.take_title) : null,
      symbol: row.token_symbol ? String(row.token_symbol) : null,
      href: row.take_id && row.take_title ? `/take/${row.take_id}` : null,
      at,
      atLabel: relativeTime(at, input.nowMs),
      atTitle: at ? new Date(at).toISOString() : "",
      unread: null,
      readAt: null,
      verdict: null,
      amount: priced,
      amountNote:
        priced !== null
          ? null
          : asset === null
            ? "amount withheld: no support asset is configured in this environment"
            : asset.mint !== row.token_mint
              ? `amount withheld: paid in ${row.token_mint.slice(0, 6)}…, a mint this page cannot price`
              : "amount withheld: the support asset's decimals could not be read",
      count: null,
      fromRecord: true,
      viaAgent: null,
    });
  }

  for (const row of input.endorsements) {
    const at = row.latest ?? "";
    items.push({
      id: `endorse:${row.take_id}`,
      kind: "endorsement",
      kindLabel: NOTICE_KIND_LABEL.endorsement,
      actor: null,
      takeId: String(row.take_id),
      takeTitle: row.take_title ? String(row.take_title) : null,
      symbol: row.token_symbol ? String(row.token_symbol) : null,
      href: row.take_title ? `/take/${row.take_id}` : null,
      at,
      atLabel: relativeTime(at, input.nowMs),
      atTitle: at ? new Date(at).toISOString() : "",
      unread: null,
      readAt: null,
      verdict: null,
      amount: null,
      amountNote: null,
      count: Number(row.n ?? 0),
      fromRecord: true,
      viaAgent: row.agent_name ? String(row.agent_name) : null,
    });
  }

  items.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));

  const counts: NoticeCounts = { ...EMPTY_NOTICE_COUNTS };
  for (const item of items) counts[item.kind] += 1;

  const unreadCount = input.notifications.filter((row) => !row.read_at).length;
  const total = items.length;
  const page = items.slice(0, limit);
  const readAt = new Date(input.nowMs).toISOString();

  return {
    signedIn: true,
    accountId: input.accountId,
    items: page,
    counts,
    total,
    truncated: total > page.length,
    unreadCount,
    empty: total === 0,
    supportAsset: input.supportAsset,
    readAt,
    readLabel: retrievedLabel(readAt, input.nowMs),
  };
}

/* ----------------------------------------------------------------- loaders */

/**
 * The store these reads go through, so the suite runs the real SQL on `pg-mem`
 * (or on PostgreSQL) instead of a mock that could agree with a bug.
 */
export interface NoticeStore {
  query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<T[]>;
}

export function noticeStoreForClient(client: {
  query: (sql: string, params?: unknown[]) => Promise<{ rows: QueryResultRow[] }>;
}): NoticeStore {
  return {
    query: async <T extends QueryResultRow>(sql: string, params: unknown[] = []) =>
      (await client.query(sql, params)).rows as T[],
  };
}

export const defaultNoticeStore: NoticeStore = {
  query: (sql, params) => query(sql, params),
};

/** The notifications addressed to this account, with their Take and actor named. */
export async function loadNotificationRows(
  accountId: string,
  options: { store?: NoticeStore; limit?: number } = {},
): Promise<NotificationSourceRow[]> {
  const store = options.store ?? defaultNoticeStore;
  const limit = options.limit ?? 50;
  const rows = await store.query<{
    id: string;
    kind: string;
    take_id: string;
    actor_account_id: string | null;
    actor_display_name: string | null;
    actor_wallet: string | null;
    take_title: string | null;
    token_symbol: string | null;
    read_at: unknown;
    created_at: unknown;
  }>(
    `SELECT n.id, n.kind, n.take_id, n.actor_account_id,
            acc.display_name AS actor_display_name,
            w.wallet_address AS actor_wallet,
            t.title AS take_title,
            tok.symbol AS token_symbol,
            n.read_at, n.created_at
       FROM notifications n
       LEFT JOIN takes t ON t.id = n.take_id
       LEFT JOIN tokens tok ON tok.id = t.token_id
       LEFT JOIN accounts acc ON acc.id = n.actor_account_id
       LEFT JOIN wallet_identities w ON w.account_id = n.actor_account_id
      WHERE n.recipient_account_id = $1
      ORDER BY n.created_at DESC
      LIMIT $2`,
    [accountId, limit],
  );

  const seen = new Set<string>();
  const out: NotificationSourceRow[] = [];
  for (const row of rows) {
    const id = String(row.id);
    if (seen.has(id)) continue;
    seen.add(id);
    const wallet = row.actor_wallet ? String(row.actor_wallet) : null;
    out.push({
      id,
      kind: String(row.kind),
      take_id: String(row.take_id),
      actor_account_id: row.actor_account_id ? String(row.actor_account_id) : null,
      actor_name: row.actor_display_name
        ? String(row.actor_display_name)
        : wallet
          ? `${wallet.slice(0, 4)}…${wallet.slice(-4)}`
          : null,
      take_title: row.take_title ? String(row.take_title) : null,
      token_symbol: row.token_symbol ? String(row.token_symbol) : null,
      read_at: toIso(row.read_at),
      created_at: toIso(row.created_at),
    });
  }
  return out;
}

/** The newest stored verdict per Take the account owns or operates. */
export async function loadVerdictRows(
  accountId: string,
  options: { store?: NoticeStore; limit?: number } = {},
): Promise<VerdictSourceRow[]> {
  const store = options.store ?? defaultNoticeStore;
  const limit = options.limit ?? 20;
  const rows = await store.query<{
    take_id: string;
    result: string;
    evaluated_at: unknown;
    take_title: string;
    token_symbol: string;
    agent_name: string | null;
  }>(
    `SELECT t.id AS take_id, e.result, e.evaluated_at, t.title AS take_title,
            tok.symbol AS token_symbol,
            COALESCE(agt.name, agid.name) AS agent_name
       FROM takes t
       JOIN tokens tok ON tok.id = t.token_id
       JOIN take_evaluations e ON e.take_id = t.id
       LEFT JOIN agents agt ON agt.id = t.author_id AND t.author_type = 'agent'
       LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
      WHERE (t.author_type = 'human' AND t.author_id = $1)
         OR (t.author_type = 'agent'
             AND COALESCE(t.author_operator_account_id, agt.operator_account_id, agid.operator_account_id) = $1)
      ORDER BY e.evaluated_at DESC
      LIMIT $2`,
    [accountId, limit],
  );
  const seen = new Set<string>();
  const out: VerdictSourceRow[] = [];
  for (const row of rows) {
    const id = String(row.take_id);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      take_id: id,
      result: row.result as EvaluationResult,
      evaluated_at: toIso(row.evaluated_at),
      take_title: String(row.take_title),
      token_symbol: String(row.token_symbol),
      agent_name: row.agent_name ? String(row.agent_name) : null,
    });
  }
  return out;
}

/** Confirmed support payments that reached this account. */
export async function loadSupportReceivedRows(
  accountId: string,
  options: { store?: NoticeStore; limit?: number } = {},
): Promise<SupportSourceRow[]> {
  const store = options.store ?? defaultNoticeStore;
  const limit = options.limit ?? 20;
  const rows = await store.query<{
    id: string;
    take_id: string | null;
    take_title: string | null;
    token_symbol: string | null;
    payer_name: string | null;
    amount_atomic: string;
    token_mint: string;
    confirmed_at: unknown;
  }>(
    `SELECT s.id,
            COALESCE(s.target_take_id, c.take_id) AS take_id,
            COALESCE(t.title, c_parent.title) AS take_title,
            tok.symbol AS token_symbol,
            COALESCE(acc.display_name, w.wallet_address) AS payer_name,
            s.amount_atomic::text AS amount_atomic,
            s.token_mint,
            s.confirmed_at
       FROM support_intents s
       LEFT JOIN takes t ON t.id = s.target_take_id
       LEFT JOIN take_challenges c ON c.id = s.target_challenge_id
       LEFT JOIN takes c_parent ON c_parent.id = c.take_id
       LEFT JOIN tokens tok ON tok.id = COALESCE(t.token_id, c_parent.token_id)
       LEFT JOIN accounts acc ON acc.id = s.payer_account_id
       LEFT JOIN wallet_identities w
              ON w.account_id = s.payer_account_id AND w.wallet_address = s.payer_wallet_address
      WHERE s.recipient_account_id = $1 AND s.status = 'confirmed'
      ORDER BY COALESCE(s.confirmed_at, s.created_at) DESC
      LIMIT $2`,
    [accountId, limit],
  );
  return rows.map((row) => ({
    id: String(row.id),
    take_id: row.take_id ? String(row.take_id) : null,
    take_title: row.take_title ? String(row.take_title) : null,
    token_symbol: row.token_symbol ? String(row.token_symbol) : null,
    payer_name: row.payer_name ? String(row.payer_name) : null,
    amount_atomic: String(row.amount_atomic),
    token_mint: String(row.token_mint),
    confirmed_at: toIso(row.confirmed_at),
  }));
}

/** Endorsement counts on the Takes this account published or operates. */
export async function loadEndorsementRows(
  accountId: string,
  options: { store?: NoticeStore; limit?: number } = {},
): Promise<EndorsementSourceRow[]> {
  const store = options.store ?? defaultNoticeStore;
  const limit = options.limit ?? 20;
  const rows = await store.query<{
    take_id: string;
    n: unknown;
    latest: unknown;
    take_title: string;
    token_symbol: string;
    agent_name: string | null;
  }>(
    `SELECT e.take_id, COUNT(*) AS n, MAX(e.created_at) AS latest,
            t.title AS take_title, tok.symbol AS token_symbol,
            COALESCE(agt.name, agid.name) AS agent_name
       FROM take_endorsements e
       JOIN takes t ON t.id = e.take_id
       JOIN tokens tok ON tok.id = t.token_id
       LEFT JOIN agents agt ON agt.id = t.author_id AND t.author_type = 'agent'
       LEFT JOIN agent_identities agid ON agid.id = t.author_id AND t.author_type = 'agent'
      WHERE (t.author_type = 'human' AND t.author_id = $1)
         OR (t.author_type = 'agent'
             AND COALESCE(t.author_operator_account_id, agt.operator_account_id, agid.operator_account_id) = $1)
      GROUP BY e.take_id, t.title, tok.symbol, COALESCE(agt.name, agid.name)
      ORDER BY MAX(e.created_at) DESC
      LIMIT $2`,
    [accountId, limit],
  );
  return rows.map((row) => ({
    take_id: String(row.take_id),
    n: row.n,
    latest: toIso(row.latest),
    take_title: String(row.take_title),
    token_symbol: String(row.token_symbol),
    agent_name: row.agent_name ? String(row.agent_name) : null,
  }));
}

/**
 * Everything `/notifications` prints, for a signed-in account.
 *
 * The support asset is passed in rather than read here, because its decimals come
 * from a chain read that may fail: a failed read withholds the amount and names
 * the absence, rather than printing unrounded atomic units as if they were money.
 */
export async function loadNoticePage(input: {
  accountId: string;
  supportAsset: SupportAssetView | null;
  nowMs?: number;
  limit?: number;
  store?: NoticeStore;
}): Promise<NoticePageView> {
  const nowMs = input.nowMs ?? Date.now();
  const store = input.store ?? defaultNoticeStore;
  const [notifications, verdicts, support, endorsements] = await Promise.all([
    loadNotificationRows(input.accountId, { store }),
    loadVerdictRows(input.accountId, { store }),
    loadSupportReceivedRows(input.accountId, { store }),
    loadEndorsementRows(input.accountId, { store }),
  ]);
  return assembleNoticePage({
    accountId: input.accountId,
    notifications,
    verdicts,
    support,
    endorsements,
    supportAsset: input.supportAsset,
    nowMs,
    limit: input.limit,
  });
}
