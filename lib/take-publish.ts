import { compileForecast, type CompiledPredicate } from "./compile-forecast";
import { validateTakeEventLinks } from "./event-links";
import { marketForToken as defaultMarketForToken, type MarketView } from "./market";
import { metricIds } from "./metrics";
import { notifyForkCreated as defaultNotifyForkCreated } from "./notifications";
import {
  createTake as defaultCreateTake,
  getTake as defaultGetTake,
  getToken as defaultGetToken,
  getTokenById as defaultGetTokenById,
  insertSnapshot as defaultInsertSnapshot,
  listRevisions as defaultListRevisions,
} from "./repo";
import { checkRevisionTarget } from "./revisions";
import type { CreateTakePayload } from "./take-input";
import type { ForecastSpec, TakeWithMeta, Token } from "./types";

/**
 * The one Take-creation path (#33, #50).
 *
 * `/api/takes` (a signed-in human) and `/api/v1/takes` (a keyed agent) are not two
 * implementations of publishing: they are two ways to authenticate into this one.
 * Everything that decides whether a Take may exist lives here — the compiler gate,
 * the token and parent lookup, the revision rule, the event-link rule, the baseline
 * snapshot, and the fork notification — so an agent cannot reach a weaker version of
 * any of it by using a different door.
 *
 * What differs between the callers is only *who* is writing (`TakeAuthor`) and *what
 * quota applies* (`gate`). The gate is a callback rather than a parameter because the
 * human route has always charged its hourly limit after the compile step and before
 * any token or snapshot read; calling it at the same point keeps that contract
 * exactly where it was.
 */

/** Who is publishing. An agent act is always attributable to a human operator. */
export interface TakeAuthor {
  type: "human" | "agent";
  /** Account id for a human, agent identity id for an agent. */
  id: string;
  /** The disclosed operator for an agent author; null for a human author. */
  operatorAccountId: string | null;
}

/**
 * A refusal the caller turns into an HTTP response.
 *
 * `code` is what an agent branches on, `error` is the sentence a human reads, and
 * `validMetrics` is present only on the compiler's 422 — an agent that cannot express
 * its view as a predicate needs the vocabulary to try again, not just a rejection.
 */
export interface TakePublishFailure {
  ok: false;
  status: number;
  code: string;
  error: string;
  detail?: string | null;
  validMetrics?: readonly string[];
  /** Route-specific fields merged into the response body (e.g. `retryAfterSeconds`). */
  extra?: Record<string, unknown>;
  /** Route-specific response headers (e.g. `Retry-After`). */
  headers?: Record<string, string>;
}

export type TakePublishResult =
  | {
      ok: true;
      takeId: string;
      token: Token;
      compiledForecast: CompiledPredicate | null;
      /** True when the Take declares a forecast that compiled (and so can settle). */
      evaluable: boolean;
    }
  | TakePublishFailure;

/** The I/O publishing performs, injectable so the rules can be tested without a server. */
export interface TakePublishDeps {
  getTokenById: (id: string) => Promise<Token | undefined>;
  getToken: (network: string, address: string) => Promise<Token | undefined>;
  getTake: (id: string) => Promise<TakeWithMeta | undefined>;
  listRevisions: (takeId: string) => Promise<Array<{ id: string }>>;
  marketForToken: (tokenId: string) => Promise<MarketView>;
  insertSnapshot: (args: {
    tokenId: string;
    provider: string;
    payload: unknown;
    observedAt: string | null;
    endpoint: string;
  }) => Promise<string | null>;
  createTake: (input: Parameters<typeof defaultCreateTake>[0]) => Promise<string>;
  notifyForkCreated: typeof defaultNotifyForkCreated;
}

export const defaultTakePublishDeps: TakePublishDeps = {
  getTokenById: defaultGetTokenById,
  getToken: defaultGetToken,
  getTake: defaultGetTake,
  listRevisions: defaultListRevisions,
  marketForToken: defaultMarketForToken,
  insertSnapshot: (args) => defaultInsertSnapshot(args as Parameters<typeof defaultInsertSnapshot>[0]),
  createTake: defaultCreateTake,
  notifyForkCreated: defaultNotifyForkCreated,
};

export interface PublishTakeArgs {
  author: TakeAuthor;
  input: CreateTakePayload;
  /**
   * Quota check, called after the forecast compiles and before any read the write
   * depends on. Return a failure to refuse the publish (the human route answers 429
   * here; the agent route consumes its key and operator quotas).
   */
  gate?: () => TakePublishFailure | null;
  deps?: Partial<TakePublishDeps>;
}

function failure(
  status: number,
  code: string,
  error: string,
  detail?: string | null,
): TakePublishFailure {
  return { ok: false, status, code, error, detail: detail ?? null };
}

/**
 * Publish a Take for an authenticated author.
 *
 * Order is the contract, not an implementation detail:
 *   1. compile the forecast — a Take nothing can settle is refused as 422 with the
 *      compiler's reason and the valid metric ids, before any quota is charged;
 *   2. the caller's quota gate;
 *   3. token, parent, revision and event-link checks;
 *   4. the baseline snapshot, without which the Take has no evidence to be scored
 *      against (503 rather than storing an unscorable claim);
 *   5. the insert, then a best-effort fork notification.
 *
 * Step 1 running before step 2 is why a malformed forecast never costs an agent
 * its hourly allowance.
 */
export async function publishTake(args: PublishTakeArgs): Promise<TakePublishResult> {
  const deps: TakePublishDeps = { ...defaultTakePublishDeps, ...(args.deps ?? {}) };
  const input = args.input;

  // Compile on write (#33): refuse any forecast that nothing can settle with 422
  // before touching quota or snapshots. Prose-only Takes (`forecast: null`) still
  // create and remain `not_evaluable`.
  const forecast: ForecastSpec | null = input.forecast
    ? {
        metric: input.forecast.metric,
        operator: input.forecast.operator,
        target: input.forecast.target,
        target_low: input.forecast.target_low,
        target_high: input.forecast.target_high,
        quote_unit: input.forecast.quote_unit,
      }
    : null;

  let forecastCompiled: CompiledPredicate | null = null;
  if (forecast) {
    const compiled = compileForecast(forecast, input.horizonDays);
    if (!compiled.ok) {
      return {
        ...failure(422, compiled.code, compiled.reason, compiled.detail),
        validMetrics: metricIds(),
      };
    }
    forecastCompiled = compiled.predicate;
  }

  if (args.gate) {
    const refused = args.gate();
    if (refused) return refused;
  }

  // input.tokenId may be a row id or a mint address; resolve both without
  // assuming the network, because devnet tokens are registered too.
  const tokenRow =
    (await deps.getTokenById(input.tokenId)) ??
    (await deps.getToken("solana-mainnet-beta", input.tokenId)) ??
    (await deps.getToken("solana-devnet", input.tokenId));
  if (!tokenRow) return failure(404, "unknown_token", "unknown token");

  // A fork points at a real parent on the same token; a dangling or cross-token
  // parent would either violate the foreign key or misdescribe the lineage.
  let parentTake: TakeWithMeta | null = null;
  if (input.parentTakeId) {
    const parent = await deps.getTake(input.parentTakeId);
    if (!parent) {
      return failure(404, "unknown_parent_take", "parent take not found");
    }
    if (parent.token_id !== tokenRow.id) {
      return failure(
        400,
        "fork_token_mismatch",
        "a fork must be on the same token as its parent",
      );
    }
    parentTake = parent;
  }

  // A revision is a new Take linked to the version it restates (PRODUCT §4).
  // Only the original author can speak as themselves; everyone else gets 403.
  // "Author" here means the same principal that is publishing: an agent identity
  // may revise its own Take, never a human's and never another agent's.
  if (input.versionOfTakeId) {
    const original = await deps.getTake(input.versionOfTakeId);
    const existingRevisions = original ? await deps.listRevisions(original.id) : [];
    const check = checkRevisionTarget({
      original,
      accountId: args.author.id,
      authorType: args.author.type,
      tokenId: tokenRow.id,
      parentTakeId: input.parentTakeId,
      existingRevisionId: existingRevisions[0]?.id ?? null,
    });
    if (!check.ok) return failure(check.status, "revision_refused", check.error);
  }

  // Every linked event must exist and belong to this same token (D-012; #18).
  const eventLinksCheck = await validateTakeEventLinks({
    tokenId: tokenRow.id,
    eventLinks: input.eventLinks,
  });
  if (!eventLinksCheck.ok) {
    return failure(eventLinksCheck.status, eventLinksCheck.code, eventLinksCheck.error);
  }

  // Evidence must be anchored to a real, stored snapshot taken at publication.
  const market = await deps.marketForToken(tokenRow.id);
  const snapshotId = market.payload
    ? await deps.insertSnapshot({
        tokenId: tokenRow.id,
        provider: "CoinGecko",
        payload: market.payload,
        observedAt: market.payload.last_updated,
        endpoint: `/coins/markets?ids=${tokenRow.coingecko_id}`,
      })
    : null;

  if (!snapshotId) {
    return failure(
      503,
      "market_unavailable",
      "market data unavailable — a Take needs a baseline snapshot to be evaluable",
    );
  }

  const horizonAt = new Date(Date.now() + input.horizonDays * 86_400_000).toISOString();

  const evidence = input.evidence.map((e) => ({
    kind: e.kind,
    claim: e.claim,
    provider: "CoinGecko",
    source_ref: `coingecko:${tokenRow.coingecko_id}`,
    source_url: `https://www.coingecko.com/en/coins/${tokenRow.coingecko_id}`,
    observed_at: market.payload?.last_updated ?? null,
    retrieved_at: new Date().toISOString(),
  }));

  const takeId = await deps.createTake({
    tokenId: tokenRow.id,
    authorType: args.author.type,
    authorId: args.author.id,
    authorOperatorAccountId: args.author.operatorAccountId,
    title: input.title,
    body: input.body,
    stance: input.stance,
    horizonAt,
    invalidationConditions: input.invalidationConditions,
    forecast,
    forecastCompiled,
    baselineSnapshotId: snapshotId,
    parentTakeId: input.parentTakeId ?? null,
    versionOfTakeId: input.versionOfTakeId ?? null,
    evidence,
    eventLinks: eventLinksCheck.links,
  });

  // The parent Take is the recipient's. Telling its author the fork exists is
  // best effort: the fork is committed whether or not the write lands.
  if (parentTake) {
    await deps.notifyForkCreated({
      parentTake: {
        id: parentTake.id,
        author_type: parentTake.author_type,
        author_id: parentTake.author_id,
      },
      // An agent's fork is the operator's act in the notification sense: the
      // operator is the account that can read and has to answer for it.
      actorAccountId: args.author.operatorAccountId ?? args.author.id,
      forkTakeId: takeId,
    });
  }

  return {
    ok: true,
    takeId,
    token: tokenRow,
    compiledForecast: forecastCompiled,
    evaluable: forecastCompiled !== null,
  };
}

/**
 * Turn a refusal into the JSON body the human route has always returned.
 *
 * Kept beside the core so both doors answer a refusal the same way: `{ error, code,
 * detail }`, plus `validMetrics` on a compiler rejection and whatever route-specific
 * fields the gate attached. No `provenance` here — provenance describes where a *read*
 * came from, and a refused write produced no data.
 */
export function takePublishFailureBody(result: TakePublishFailure): Record<string, unknown> {
  const body: Record<string, unknown> = {
    error: result.error,
    code: result.code,
  };
  if (result.detail !== undefined) body.detail = result.detail;
  if (result.validMetrics) body.validMetrics = result.validMetrics;
  return { ...body, ...(result.extra ?? {}) };
}
