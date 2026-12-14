import type { QueryResultRow } from "pg";
import { fetchSnapshot, type MarketSnapshotPayload } from "./coingecko";
import { execute, query } from "./db";
import { listTokens } from "./repo";

/**
 * Scheduled market snapshots (#63).
 *
 * A Take on `market_cap_rank`, `fdv_usd`, `circulating_supply` or `high_24h_usd` settles
 * from the stored snapshot nearest its horizon, because CoinGecko publishes no history
 * series for those fields. Before this module, the only snapshots that existed were the
 * ones a page view happened to take: a pool could refund *because nobody looked*, which
 * is not a settlement rule anyone can defend.
 *
 * `captureHourlySnapshots` writes exactly one `market_snapshots` row per token per UTC
 * hour. Idempotency is structural, not a guard around the write: the row id is derived
 * from the token and the hour, so a second run inside the same hour collides on the
 * primary key and inserts nothing. The read before the write decides only what the run
 * reports — "written" versus "already captured" — never whether a duplicate can exist.
 *
 * The rows are marked `capture_kind = 'scheduled'`. That is the distinct provenance the
 * horizon read reports in `take_evaluations.methodology_json`: a metric resolved from a
 * scheduled capture is not the same evidence as one resolved because a reader was on the
 * page at the right moment.
 *
 * Nothing here reads a wallet, a key or a chain. It fetches a public market payload and
 * stores it.
 */

/**
 * How a `market_snapshots` row came to exist. Stored in `capture_kind`; the page-view
 * path keeps the column's default and never has to mention it.
 */
export const SNAPSHOT_CAPTURE = {
  pageView: "page_view",
  scheduled: "scheduled",
} as const;

export type SnapshotCapture = (typeof SNAPSHOT_CAPTURE)[keyof typeof SNAPSHOT_CAPTURE];

export const SCHEDULED_PROVIDER = "CoinGecko";

/**
 * The endpoint a scheduled capture records. It is the same public read a page view
 * makes — the difference is *why* it was taken, which is what `capture_kind` says. No
 * query parameter is invented to carry that meaning.
 */
export function scheduledEndpoint(coingeckoId: string): string {
  return `/coins/markets?ids=${coingeckoId}`;
}

const HOUR_MS = 3_600_000;

/** The UTC hour an instant falls in, as an ISO timestamp at the top of the hour. */
export function utcHourBucket(ms: number): string {
  if (!Number.isFinite(ms)) throw new Error(`not a finite timestamp: ${ms}`);
  return new Date(Math.floor(ms / HOUR_MS) * HOUR_MS).toISOString();
}

/**
 * The id a scheduled capture for `tokenId` in `bucket` always has.
 *
 * `2026-12-14T22:00:00.000Z` becomes `2026121422`, so the id sorts by hour and two runs
 * in the same hour cannot both write. The token id is appended rather than hashed:
 * collisions are impossible on the primary key, and a row is readable without joining.
 */
export function scheduledSnapshotId(tokenId: string, bucket: string): string {
  const hour = bucket.slice(0, 13).replace(/[-:T]/g, "");
  if (!/^\d{10}$/.test(hour)) throw new Error(`not an hour bucket: ${bucket}`);
  return `snap_sched_${hour}_${tokenId}`;
}

/* ------------------------------------------------------------------ capture */

/** The token fields a capture needs. A token with no CoinGecko id cannot be captured. */
export interface SnapshotToken {
  id: string;
  symbol: string;
  coingecko_id: string | null;
}

export interface ScheduledSnapshotRow {
  id: string;
  tokenId: string;
  provider: string;
  payload: MarketSnapshotPayload;
  observedAt: string | null;
  endpoint: string;
  retrievedAt: string;
}

export interface SnapshotStore {
  listTokens(): Promise<SnapshotToken[]>;
  /** True when a row with this capture id already exists for the hour it names. */
  hasCapture(id: string): Promise<boolean>;
  /** Write the row. The primary key is the guard; the caller checks `hasCapture` first. */
  insertCapture(row: ScheduledSnapshotRow): Promise<void>;
}

/** The two SQL runners this store needs: one reader, one writer. */
export interface SnapshotRunners {
  query<T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<number>;
}

/**
 * Bind the scheduled-capture store to a connection.
 *
 * `hasCapture` is what makes the run's report honest — "written" means nothing was
 * stored for this token and hour before this run, not that an INSERT was attempted. The
 * INSERT itself still carries `ON CONFLICT (id) DO NOTHING`, so two runs that race both
 * see "no row yet", both write, one wins on the primary key, and the hour holds exactly
 * one capture either way.
 */
export function snapshotStoreFor(
  runners: SnapshotRunners,
  listTokenRows: () => Promise<SnapshotToken[]> = listTokens,
): SnapshotStore {
  return {
    listTokens: listTokenRows,
    hasCapture: async (id) => {
      const rows = await runners.query<{ id: string }>("SELECT id FROM market_snapshots WHERE id = $1", [id]);
      return rows.length > 0;
    },
    insertCapture: async (row) => {
      await runners.execute(
        `INSERT INTO market_snapshots
           (id, token_id, provider, payload_json, observed_at, retrieved_at, source_endpoint, capture_kind)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, 'scheduled')
         ON CONFLICT (id) DO NOTHING`,
        [row.id, row.tokenId, row.provider, JSON.stringify(row.payload), row.observedAt, row.retrievedAt, row.endpoint],
      );
    },
  };
}

/** The store the scheduled job uses: the app's own connection pool. */
export const defaultSnapshotStore: SnapshotStore = snapshotStoreFor({ query, execute });

export interface SnapshotDeps {
  store: SnapshotStore;
  fetchSnapshot: (coingeckoId: string) => Promise<MarketSnapshotPayload>;
  now: () => number;
}

export const defaultSnapshotDeps: SnapshotDeps = {
  store: defaultSnapshotStore,
  fetchSnapshot,
  now: () => Date.now(),
};

/** One token's outcome in a run. `written` false means the row for this hour already existed. */
export interface CaptureLine {
  tokenId: string;
  symbol: string;
  snapshotId: string;
  written: boolean;
}

export interface CaptureFailure {
  tokenId: string;
  symbol: string;
  coingeckoId: string;
  error: string;
}

export interface CaptureReport {
  /** The UTC hour this run belongs to. */
  bucket: string;
  ranAt: string;
  /** Tokens with a CoinGecko id that this run considered. */
  attempted: number;
  /** Rows written by this run. */
  written: number;
  /** Tokens whose row for this hour already existed, so nothing was written. */
  unchanged: number;
  /** One line per attempted token, in token order. */
  captures: CaptureLine[];
  /** Tokens with no CoinGecko id, which cannot be captured at all. */
  noProviderId: { tokenId: string; symbol: string }[];
  failed: CaptureFailure[];
}

/**
 * Capture one snapshot per token for the UTC hour `now()` falls in.
 *
 * A provider error on one token is reported and does not stop the others: the hourly run
 * is more useful capturing four tokens than none. With nothing failed,
 * `written + unchanged === attempted`, so a caller can tell "nothing needed writing" from
 * "nothing worked".
 *
 * A token whose hour is already captured is not fetched at all. A repeat run therefore
 * makes no provider calls, which matters on a rate-limited key and means a retry is not
 * reported as a failure when the provider is briefly down.
 */
export async function captureHourlySnapshots(
  deps: SnapshotDeps = defaultSnapshotDeps,
): Promise<CaptureReport> {
  const nowMs = deps.now();
  const bucket = utcHourBucket(nowMs);
  const retrievedAt = new Date(nowMs).toISOString();
  const tokens = await deps.store.listTokens();

  const report: CaptureReport = {
    bucket,
    ranAt: retrievedAt,
    attempted: 0,
    written: 0,
    unchanged: 0,
    captures: [],
    noProviderId: [],
    failed: [],
  };

  for (const token of tokens) {
    if (!token.coingecko_id) {
      report.noProviderId.push({ tokenId: token.id, symbol: token.symbol });
      continue;
    }
    report.attempted += 1;
    const id = scheduledSnapshotId(token.id, bucket);
    if (await deps.store.hasCapture(id)) {
      report.captures.push({ tokenId: token.id, symbol: token.symbol, snapshotId: id, written: false });
      report.unchanged += 1;
      continue;
    }
    try {
      const payload = await deps.fetchSnapshot(token.coingecko_id);
      await deps.store.insertCapture({
        id,
        tokenId: token.id,
        provider: SCHEDULED_PROVIDER,
        payload,
        observedAt: payload.last_updated ?? null,
        endpoint: scheduledEndpoint(token.coingecko_id),
        retrievedAt,
      });
      report.captures.push({ tokenId: token.id, symbol: token.symbol, snapshotId: id, written: true });
      report.written += 1;
    } catch (err) {
      report.failed.push({
        tokenId: token.id,
        symbol: token.symbol,
        coingeckoId: token.coingecko_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return report;
}

/* ---------------------------------------------------------------- env gate */

/** What this step needs before it can do anything useful, and why each one matters. */
export interface EnvGate {
  ready: boolean;
  missing: { name: string; why: string }[];
}

/**
 * The scheduled capture needs a database to write to and a provider credential to read
 * with. Missing either is a skip, never a failure: an hourly job that goes red because a
 * secret was never configured trains people to ignore it (#67's failure mode).
 */
export function snapshotEnvGate(env: Record<string, string | undefined>): EnvGate {
  const missing: EnvGate["missing"] = [];
  if (!env.DATABASE_URL?.trim()) {
    missing.push({ name: "DATABASE_URL", why: "there is no database to record snapshots in" });
  }
  if (!env.COINGECKO_API_KEY?.trim()) {
    missing.push({ name: "COINGECKO_API_KEY", why: "there is no provider credential to read markets with" });
  }
  return { ready: missing.length === 0, missing };
}
