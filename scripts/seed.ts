/**
 * Seed the demo with real CoinGecko data and a realistic Take graph.
 *
 * Two sources, both real:
 *
 *   - **Six Solana tokenized equities** (NVDAx, NVDAon, TSLAx, GOOGLx, MSTRx,
 *     CRCLx) from the captured CoinGecko dataset in
 *     `data/tokenized-stocks-capture-2026-12-15.json`: ~90 daily USD closes with
 *     the timestamps CoinGecko reported them, the market rows behind each
 *     token's current price, and the top Solana pools from GeckoTerminal. The
 *     rows carry their honest provider and two distinct times — `observed_at`
 *     for the observation, `retrieved_at` for the one capture that retrieved
 *     them — so nothing here is mislabelled as a fixture and no backfill is
 *     passed off as a live read.
 *   - **JUP**, the one crypto token kept as a long-tail contrast, either live
 *     from CoinGecko when a credential is configured or from the embedded
 *     fixture when one is not. A missing key is a reason not to call a provider,
 *     so the seed says which of the two it used.
 *
 * Nothing is invented. The seeded Takes are written from the numbers stored
 * beside them and checked against those numbers before they are written; the
 * check fails the seed rather than shipping prose the data contradicts
 * (`checkSeededProse`).
 *
 * Run: npm run seed
 */
// tsx does not read .env the way Next does, so load it explicitly before the
// db module is imported and the pool is created.
import { config as loadEnv } from "dotenv";
loadEnv();

import { closePool, execute, queryOne } from "../lib/db";
import { createTake, insertSnapshot, listTokens, upsertToken } from "../lib/repo";
import { evaluateTake } from "../lib/evaluate";
import { ingestEventsForToken } from "../lib/events";
import {
  ONCHAIN_TOKEN_POOLS_ENDPOINT,
  getJson,
  type CoinGeckoOnchainPool,
  type CoinGeckoOnchainPoolRaw,
  type MarketSnapshotPayload,
} from "../lib/coingecko";
import { refreshAllTokenProfiles } from "../lib/token-profile";
import { POOL_PROVIDER, insertPoolSnapshots } from "../lib/pools";
import {
  CAPTURE_PROVIDER,
  STOCK_CAPTURE_FILE,
  UNDERLYING_BY_SYMBOL,
  capturedSnapshotRows,
  readStockCapture,
} from "../lib/stock-capture";
import {
  wrapperBasisPct,
  wrapperBasisSentence,
  type WrapperQuote,
} from "../lib/tokenized-equity";
import {
  DEMO_ENGAGEMENT_PLAN,
  EMBEDDED_DEMO_MARKETS,
  buildBackdatedDemoSnapshots,
  checkSeededProse,
  describeMove,
  formatSeedPrice,
  isoDaysAgo,
  proseBasketOf,
  type DerivedFigure,
} from "../lib/seed-timeline";

/** The one crypto token kept beside the wrappers, as the long-tail contrast. */
const CRYPTO_CONTRAST = {
  cg: "jupiter-exchange-solana",
  net: "solana-mainnet-beta",
  addr: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
  sym: "JUP",
  name: "Jupiter",
};

function uid(prefix: string) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
}

async function main() {
  const capture = readStockCapture();
  console.log(
    `→ captured dataset ${STOCK_CAPTURE_FILE}: ${capture.tokens.length} tokenized equities, captured ${capture.capturedAt}`,
  );

  // ---- the crypto contrast ----------------------------------------------
  // A provider credential is what makes a live call responsible. Without one the
  // seed states that it is seeding a fixture instead of quietly calling the
  // public tier and mixing a live read into a captured universe.
  let jupMarket: MarketSnapshotPayload;
  let usedLiveMarkets = false;
  if (process.env.COINGECKO_API_KEY?.trim()) {
    try {
      console.log("→ fetching live market data from CoinGecko for JUP");
      const markets = await getJson<MarketSnapshotPayload[]>(
        `/coins/markets?vs_currency=usd&ids=${CRYPTO_CONTRAST.cg}&price_change_percentage=7d`,
        0,
      );
      const row = markets[0];
      if (!row) throw new Error("provider returned no row for JUP");
      jupMarket = row;
      usedLiveMarkets = true;
    } catch (err) {
      console.warn(
        `  ! CoinGecko unavailable (${err instanceof Error ? err.message : String(err)}); using the embedded JUP fixture`,
      );
      jupMarket = EMBEDDED_DEMO_MARKETS[CRYPTO_CONTRAST.cg];
    }
  } else {
    jupMarket = EMBEDDED_DEMO_MARKETS[CRYPTO_CONTRAST.cg];
    console.log("  · no COINGECKO_API_KEY: JUP seeded from the embedded fixture, no provider call");
  }

  // Fresh demo: clear the tables this script owns, keep the schema.
  await execute("TRUNCATE challenge_responses, moderation_hides, reports, take_event_links, take_evidence, take_endorsements, take_challenges, take_evaluations, support_intents, paper_positions, trade_receipts, trade_intents, agent_runs, takes, market_snapshots, token_profiles, pool_snapshots, token_events, tokens, agents, wallet_identities, accounts RESTART IDENTITY CASCADE");

  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const accountsCreatedAt = isoDaysAgo(nowMs, 30);

  // ---- accounts (demo humans) -------------------------------------------
  // A handle, not a full name: `/u/[handle]` resolves an account by the label it
  // chose, and these three are the labels they chose (PRODUCT §6, `lib/identity.ts`).
  const people = [
    { id: uid("acc"), name: "mira-okonjo", wallet: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU" },
    { id: uid("acc"), name: "dele-achebe", wallet: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" },
    { id: uid("acc"), name: "sana-iqbal", wallet: "3xJjKzCkFbLmMkUzLhNcz4eZQ2RZk1oRnY5aQf6zXy7b" },
  ];
  for (const p of people) {
    await execute("INSERT INTO accounts (id, display_name, created_at) VALUES ($1,$2,$3)", [p.id, p.name, accountsCreatedAt]);
    await execute(
      "INSERT INTO wallet_identities (id, account_id, network, wallet_address, verified_at, is_payout_wallet) VALUES ($1,$2,$3,$4,$5,true)",
      [uid("wid"), p.id, "solana-mainnet-beta", p.wallet, accountsCreatedAt],
    );
  }

  interface SeededToken {
    id: string;
    cg: string;
    sym: string;
    address: string;
    /** The snapshot a Take on this token cites as its baseline. */
    snapId: string;
    /** When the snapshot the baseline cites was retrieved, for a replay's clock. */
    retrievedAt: string;
    market: MarketSnapshotPayload;
  }
  const tokenRows: SeededToken[] = [];
  /**
   * Every stored snapshot for each token, oldest first, with the instant its
   * observation belongs to. A Take cites the snapshot of its own publication
   * day: a Take cannot have been written against a snapshot captured three
   * weeks after it was published, and the page used to show exactly that.
   */
  const historyBySym = new Map<string, { id: string; at: string; payload: MarketSnapshotPayload }[]>();
  const record = (sym: string, id: string, at: string, payload: MarketSnapshotPayload) => {
    const list = historyBySym.get(sym) ?? [];
    list.push({ id, at, payload });
    historyBySym.set(sym, list);
  };

  // ---- tokenized equities, from the captured closes ----------------------
  for (const captured of capture.tokens) {
    const rows = capturedSnapshotRows(captured, capture.capturedAt);
    if (rows.length === 0) {
      console.warn(`  ! ${captured.symbol}: the capture holds no closes, skipping`);
      continue;
    }
    const underlying = UNDERLYING_BY_SYMBOL[captured.symbol] ?? null;
    if (!underlying) {
      throw new Error(`${captured.symbol} has no underlying in UNDERLYING_BY_SYMBOL; the page could not name the equity`);
    }

    const tokenRow = await upsertToken({
      network: captured.network,
      address: captured.address,
      symbol: captured.symbol,
      name: captured.name,
      coingecko_id: captured.coingeckoId,
      decimals: 9,
      metadata_source: "coingecko",
      asset_class: "tokenized_equity",
      underlying_symbol: underlying,
    } as Parameters<typeof upsertToken>[0]);

    let quotSnapId: string | null = null;
    for (const row of rows) {
      const id = await insertSnapshot({
        tokenId: tokenRow.id,
        provider: row.provider,
        payload: row.payload,
        observedAt: row.observedAt,
        endpoint: row.endpoint,
        retrievedAt: row.retrievedAt,
      });
      if (row.isQuote) quotSnapId = id;
      record(captured.symbol, id, row.observedAt, row.payload);
    }
    if (!quotSnapId) throw new Error(`${captured.symbol}: the capture produced no live quote row`);

    // The captured pool data is GeckoTerminal data: onchain reserves and DEX
    // volume, not a market price. It is stored in `pool_snapshots` under that
    // provider and never under CoinGecko. The capture did not record which DEX
    // each pool runs on, so the venue says so rather than guessing a name.
    if (captured.pools.length > 0) {
      const pools: CoinGeckoOnchainPool[] = captured.pools.map((p) => ({
        poolAddress: p.address,
        poolName: p.name,
        dex: "unreported",
        reserveInUsd: p.reserveUsd,
        volume24hUsd: p.volume24hUsd,
        observedAt: capture.capturedAt,
        poolCreatedAt: null,
        raw: p as unknown as CoinGeckoOnchainPoolRaw,
      }));
      await insertPoolSnapshots({
        tokenId: tokenRow.id,
        provider: POOL_PROVIDER,
        sourceEndpoint: ONCHAIN_TOKEN_POOLS_ENDPOINT(captured.address),
        retrievedAt: capture.capturedAt,
        pools,
      });
    } else {
      console.log(`  · ${captured.symbol}: the capture holds no pool read, so no pool row is written`);
    }

    const quote = rows[rows.length - 1];
    tokenRows.push({
      id: tokenRow.id,
      cg: captured.coingeckoId,
      sym: captured.symbol,
      address: captured.address,
      snapId: quotSnapId,
      retrievedAt: quote.retrievedAt,
      market: quote.payload,
    });
    console.log(
      `  ${captured.symbol} ${formatSeedPrice(quote.payload.current_price)} (${captured.address.slice(0, 6)}…, ${rows.length} observations, ${captured.pools.length} pools)`,
    );
  }

  // ---- JUP: the crypto contrast -----------------------------------------
  {
    const tokenRow = await upsertToken({
      network: CRYPTO_CONTRAST.net,
      address: CRYPTO_CONTRAST.addr,
      symbol: CRYPTO_CONTRAST.sym,
      name: CRYPTO_CONTRAST.name,
      coingecko_id: CRYPTO_CONTRAST.cg,
      decimals: 6,
      metadata_source: usedLiveMarkets ? "coingecko" : "demo-fixture",
      asset_class: "crypto",
      underlying_symbol: null,
    } as Parameters<typeof upsertToken>[0]);

    // Backdated daily snapshots so the conviction/price chart renders on a fresh
    // seed (#40). These are scaled fixtures from an anchor price, so they carry
    // the fixture label even when the anchor itself was fetched live.
    const backdated = buildBackdatedDemoSnapshots(CRYPTO_CONTRAST.sym, jupMarket, nowMs);
    for (const snap of backdated) {
      const backfillId = await insertSnapshot({
        tokenId: tokenRow.id,
        provider: usedLiveMarkets ? "CoinGecko (demo backfill)" : "demo-fixture",
        payload: snap.payload,
        observedAt: snap.observedAt,
        endpoint: `/coins/markets?ids=${CRYPTO_CONTRAST.cg}#demo-backfill`,
        retrievedAt: snap.retrievedAt,
      });
      record(CRYPTO_CONTRAST.sym, backfillId, snap.observedAt, snap.payload);
    }

    const snapId = await insertSnapshot({
      tokenId: tokenRow.id,
      provider: usedLiveMarkets ? "CoinGecko" : "demo-fixture",
      payload: jupMarket,
      observedAt: jupMarket.last_updated ?? now,
      endpoint: `/coins/markets?ids=${CRYPTO_CONTRAST.cg}`,
      retrievedAt: now,
    });
    record(CRYPTO_CONTRAST.sym, snapId, jupMarket.last_updated ?? now, jupMarket);

    tokenRows.push({
      id: tokenRow.id,
      cg: CRYPTO_CONTRAST.cg,
      sym: CRYPTO_CONTRAST.sym,
      address: CRYPTO_CONTRAST.addr,
      snapId,
      retrievedAt: now,
      market: jupMarket,
    });
    console.log(
      `  ${CRYPTO_CONTRAST.sym} ${formatSeedPrice(jupMarket.current_price)} (${jupMarket.price_change_percentage_24h?.toFixed(2)}% 24h, +${backdated.length} backfilled snapshots, provider ${usedLiveMarkets ? "CoinGecko" : "fixture"})`,
    );
  }

  const bySym = new Map(tokenRows.map((t) => [t.sym, t]));

  // ---- agent ------------------------------------------------------------
  const agentId = uid("agt");
  await execute(
    "INSERT INTO agents (id, name, operator_account_id, description, model_label, mandate_json, is_demo, created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,true,$7)",
    [
      agentId,
      "Commons Analyst",
      people[0].id,
      "Reads the latest CoinGecko snapshot for one token and writes one evidence-bound Take. Abstains when the snapshot is stale or thin.",
      // No language model is configured in this environment. The label states
      // what actually produced the text rather than naming a model that never ran.
      "deterministic-stub (no model endpoint configured)",
      JSON.stringify({
        scope: "single_token_single_snapshot",
        can_trade: false,
        can_sign: false,
        must_cite_snapshot: true,
        abstain_when_stale: true,
        max_snapshot_age_minutes: 15,
        min_volume_usd: 100_000,
      }),
      accountsCreatedAt,
    ],
  );

  // ---- takes ------------------------------------------------------------
  const planByKey = new Map(DEMO_ENGAGEMENT_PLAN.map((p) => [p.takeKey, p]));
  const takeIdByKey = new Map<string, string>();
  const takeAuthorByKey = new Map<string, { type: "human" | "agent"; id: string }>();
  /** Challenges written below, kept so the demo can answer and report them. */
  const seededChallenges: { id: string; takeId: string; takeKey: string }[] = [];

  // Every seeded Take body is checked against the snapshot it cites before it is
  // written: a hardcoded price or a movement the data contradicts fails the seed
  // instead of shipping as demo content the agent is right to reject.
  const proseProblems: string[] = [];

  /**
   * The stored observation each token had on a given instant, or the newest one
   * before it. This is what every seeded Take is written against, so a body
   * published three weeks ago quotes that day's close rather than today's.
   */
  const viewAt = (instantMs: number): Map<string, MarketSnapshotPayload> => {
    const view = new Map<string, MarketSnapshotPayload>();
    for (const [sym, rows] of historyBySym) {
      const ordered = [...rows].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const atOrBefore = ordered.filter((r) => Date.parse(r.at) <= instantMs);
      const chosen = atOrBefore.length > 0 ? atOrBefore[atOrBefore.length - 1] : ordered[0];
      if (chosen) view.set(sym, chosen.payload);
    }
    return view;
  };

  /** The snapshot id a Take on `sym` cites as its baseline at `instantMs`. */
  const baselineAt = (sym: string, instantMs: number): { id: string; at: string } | null => {
    const rows = [...(historyBySym.get(sym) ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const atOrBefore = rows.filter((r) => Date.parse(r.at) <= instantMs);
    const chosen = atOrBefore.length > 0 ? atOrBefore[atOrBefore.length - 1] : rows[0];
    return chosen ? { id: chosen.id, at: chosen.at } : null;
  };

  let asOf: Map<string, MarketSnapshotPayload> | null = null;
  const basket = () => proseBasketOf([...viewAt(asOfInstant).values()]);
  let asOfInstant = nowMs;

  const marketOf = (sym: string) => asOf?.get(sym) ?? bySym.get(sym)?.market ?? null;
  const px = (sym: string) => marketOf(sym)?.current_price ?? null;
  const ch24 = (sym: string) => marketOf(sym)?.price_change_percentage_24h ?? null;
  const ch7 = (sym: string) => marketOf(sym)?.price_change_percentage_7d_in_currency ?? null;
  const movePhrase = (sym: string, window: "24h" | "7d") =>
    describeMove(window === "24h" ? ch24(sym) : ch7(sym), window);

  async function addTake(args: {
    takeKey: string;
    sym: string;
    authorType: "human" | "agent";
    authorId: string;
    title: string;
    /**
     * The claim. A function when the body quotes a figure, so it is built after
     * the publication-day observation is in scope.
     */
    body: string | (() => string);
    stance: "bullish" | "bearish" | "neutral";
    days: number;
    /**
     * An explicit horizon, for a Take whose horizon has to land on a stored
     * snapshot so the engine can read a value at it.
     */
    horizonAt?: string;
    /** Publication date in days before now, for a Take outside the engagement plan. */
    createdDaysAgo?: number;
    invalidations: string[];
    /**
     * The claim's predicate. A function when the target is derived from the
     * price, so it is computed from the publication-day close.
     */
    forecast?:
      | { metric: string; operator: string; target?: number; quote_unit: string }
      | (() => { metric: string; operator: string; target?: number; quote_unit: string });
    parent?: string;
    /** Numbers this body cites that the seed derived from stored data. */
    derived?: DerivedFigure[] | (() => DerivedFigure[]);
    evidence: Array<{
      claim: string;
      /** `onchain` for GeckoTerminal data (pool depth), `market` for CoinGecko. */
      source?: "market" | "onchain";
    }>;
  }): Promise<string | null> {
    const tok = bySym.get(args.sym);
    if (!tok) return null;
    const plan = planByKey.get(args.takeKey);
    const createdAt =
      args.createdDaysAgo !== undefined
        ? isoDaysAgo(nowMs, args.createdDaysAgo)
        : plan
          ? isoDaysAgo(nowMs, plan.takeDaysAgo)
          : now;
    // The body is written against the record as it stood when the Take was
    // published, and it is built after this is set so `px`, `movePhrase` and
    // `quote` all answer with that day's observation.
    asOfInstant = Date.parse(createdAt);
    asOf = viewAt(asOfInstant);
    const body = typeof args.body === "function" ? args.body() : args.body;
    const market = marketOf(args.sym);
    const proseText = `${args.title}\n${body}\n${args.invalidations.join("\n")}`;
    proseProblems.push(
      ...checkSeededProse({
        label: `${args.sym}/${args.takeKey}`,
        text: proseText,
        own: {
          price: market?.current_price ?? null,
          change24h: market?.price_change_percentage_24h ?? null,
          change7d: market?.price_change_percentage_7d_in_currency ?? null,
          high24h: market?.high_24h ?? null,
          low24h: market?.low_24h ?? null,
        },
        basket: basket(),
        derived: typeof args.derived === "function" ? args.derived() : args.derived,
      }),
    );
    // The Take cites the snapshot of its own publication day. A baseline newer
    // than the publication is not a starting price with a strange date; it is
    // the wrong row, and the page now refuses to print one.
    const forecast = typeof args.forecast === "function" ? args.forecast() : args.forecast;
    const baseline = baselineAt(args.sym, asOfInstant);
    if (!baseline) throw new Error(`${args.sym}/${args.takeKey}: no snapshot exists at or before its publication`);
    const horizonAt = args.horizonAt ?? new Date(nowMs + args.days * 86_400_000).toISOString();
    // A captured token's evidence is CoinGecko data whichever market the crypto
    // fallback used, and a pool claim is GeckoTerminal data. Neither is ever
    // attributed to the other provider.
    const marketProvider = tok.sym === CRYPTO_CONTRAST.sym
      ? usedLiveMarkets
        ? "CoinGecko"
        : "demo-fixture"
      : CAPTURE_PROVIDER;
    const id = await createTake({
      tokenId: tok.id,
      authorType: args.authorType,
      authorId: args.authorId,
      title: args.title,
      body,
      stance: args.stance,
      horizonAt,
      invalidationConditions: args.invalidations,
      forecast: forecast
        ? {
            metric: forecast.metric,
            operator: forecast.operator as ">" | ">=" | "<" | "<=" | "between",
            target: forecast.target,
            quote_unit: forecast.quote_unit ?? "USD",
          }
        : null,
      baselineSnapshotId: baseline.id,
      parentTakeId: args.parent ?? null,
      isDemo: true,
      createdAt,
      evidence: args.evidence.map((e) => {
        const onchain = e.source === "onchain";
        return {
          kind: "market_metric" as const,
          claim: e.claim,
          provider: onchain ? POOL_PROVIDER : marketProvider,
          source_ref: onchain
            ? `geckoterminal:solana:${tok.address}`
            : `coingecko:${tok.cg}`,
          source_url: onchain
            ? `https://www.geckoterminal.com/solana/pools/${tok.address}`
            : `https://www.coingecko.com/en/coins/${tok.cg}`,
          observed_at: onchain ? capture.capturedAt : createdAt,
          retrieved_at: onchain ? capture.capturedAt : createdAt,
        };
      }),
    });
    takeIdByKey.set(args.takeKey, id);
    takeAuthorByKey.set(args.takeKey, { type: args.authorType, id: args.authorId });
    return id;
  }

  /**
   * Noon UTC of a day that has a stored snapshot, which is where the backdated
   * series puts every historical point (`buildBackdatedDemoSnapshots`). A record
   * whose horizon lands anywhere else has no value at it, and the engine rightly
   * calls that inconclusive rather than scoring the latest price.
   */
  const horizonNoon = (daysAgo: number) =>
    new Date(Math.floor((nowMs - daysAgo * 86_400_000) / 86_400_000) * 86_400_000 + 12 * 3_600_000).toISOString();

  const nvdax = bySym.get("NVDAx");
  const nvdaon = bySym.get("NVDAon");
  const jup = bySym.get("JUP");

  /**
   * One wrapper's quote at the observation the Take in hand cites. Same equity,
   * two issuers, two prices: the strongest argument in the data, and it is only
   * an argument when both prices are read at the same instant.
   */
  const quote = (sym: string): WrapperQuote | null => {
    const tok = bySym.get(sym);
    const market = marketOf(sym);
    if (!tok || !market || market.current_price === null) return null;
    const at = market.last_updated ?? capture.capturedAt;
    return {
      symbol: sym,
      name: market.name ?? tok.sym,
      priceUsd: market.current_price,
      observedAt: at,
      retrievedAt: at,
    };
  };
  const basisSentence = (a: string, b: string): string => {
    const qa = quote(a);
    const qb = quote(b);
    if (!qa || !qb) throw new Error(`no stored quote for ${a} or ${b} at the Take's observation`);
    return wrapperBasisSentence(qa, qb);
  };
  /** The basis as the magnitude a body writes, with its direction in words. */
  const basisMagnitude = (): number | null => {
    const qa = quote("NVDAx");
    const qb = quote("NVDAon");
    if (!qa || !qb) return null;
    const pct = wrapperBasisPct(qa.priceUsd, qb.priceUsd);
    return pct === null ? null : Number(Math.abs(pct).toFixed(2));
  };

  if (nvdax && nvdaon) {
    const basisFigure = (): DerivedFigure[] => [
      {
        label: "NVDAx price against NVDAon, from the closes both were quoted at",
        kind: "percent",
        value: basisMagnitude()!,
      },
    ];

    await addTake({
      takeKey: "nvdax_lag",
      sym: "NVDAx",
      authorType: "human",
      authorId: people[0].id,
      title: "NVDAx reprices the US session after it closes, not during it",
      body: () => `NVDAx trades at ${formatSeedPrice(px("NVDAx"))}, ${movePhrase("NVDAx", "24h")} on the day and ${movePhrase(
        "NVDAx",
        "7d",
      )} on the week. The claim is about timing rather than direction. This token's day is the on-chain day: it contains the US session and the hours after it, so a move that happens in the last hour of the equity session reaches this price once the shares have stopped trading. If the token were the equity with a label on it, the two would print the same number at the same instant and the page would not need to tell you which clock it is on. My falsifier is a week in which the on-chain move and the equity session move have the same sign and the same size every day.`,
      stance: "bullish",
      days: 28,
      forecast: () => ({
        metric: "price_usd",
        operator: ">=",
        target: Math.round((px("NVDAx") ?? 0) * 1.08 * 100) / 100,
        quote_unit: "USD",
      }),
      invalidations: [
        "A full week in which the token prints the equity session's move at the same instant",
        "The wrapper basis to NVDAon closes within five basis points and stays there",
      ],
      evidence: [
        { claim: `NVDAx on-chain 24h ${movePhrase("NVDAx", "24h")} against 7d ${movePhrase("NVDAx", "7d")}`, source: "market" },
        { claim: `The same equity at two prices: ${basisSentence("NVDAx", "NVDAon")}`, source: "market" },
      ],
    });

    await addTake({
      takeKey: "nvdax_lag_fork",
      sym: "NVDAx",
      authorType: "human",
      authorId: people[1].id,
      title: "Fork: a lag is a measurement, so measure it",
      body: `Forking the timing argument because I think it is right and underspecified. "The session's move arrives on-chain after the close" is a claim about a delay, and a delay is something you can measure: the interval between the equity session's last print and the on-chain print that carries it. As written, the Take would survive if the token moved first. The narrower claim I would defend is that this token reprices the equity's final hour within the first hour after 16:00 ET, and the falsifier is a session whose move shows up on-chain before the shares have closed.`,
      stance: "neutral",
      days: 26,
      parent: takeIdByKey.get("nvdax_lag"),
      invalidations: ["A session move appears on-chain before the shares close"],
      evidence: [
        { claim: `NVDAx 24h ${movePhrase("NVDAx", "24h")}, measured on the on-chain clock`, source: "market" },
      ],
    });

    await addTake({
      takeKey: "nvdax_basis",
      sym: "NVDAx",
      authorType: "human",
      authorId: people[2].id,
      title: "NVDAx and NVDAon are one equity at two prices, and the gap is the measurable fact",
      body: () => `${basisSentence("NVDAx", "NVDAon")}, at the same close: ${formatSeedPrice(
        px("NVDAx")!,
      )} against ${formatSeedPrice(px("NVDAon")!)}. Both tokens claim NVDA, so the ${basisMagnitude()?.toFixed(
        2,
      )}% gap is not a disagreement about the equity. It is a wrapper basis: two issuers, two custody arrangements, two redemption paths, and two pools a seller has to reach. I am not claiming which wrapper is right and I am not calling either one the share price. I am claiming the basis is the fact on this page you can measure, and that a month of it is worth more than a session of anyone's direction. My falsifier: a month in which the two trade inside five basis points of each other every day.`,
      stance: "neutral",
      days: 30,
      invalidations: ["Thirty consecutive days inside five basis points of each other"],
      derived: basisFigure,
      evidence: [
        {
          claim: `${basisSentence("NVDAx", "NVDAon")}; ${formatSeedPrice(
            px("NVDAx")!,
          )} and ${formatSeedPrice(px("NVDAon")!)} observed at the same close`,
          source: "market",
        },
      ],
    });

    await addTake({
      takeKey: "nvdaon_issuer",
      sym: "NVDAon",
      authorType: "human",
      authorId: people[1].id,
      title: "NVDAon is the dearer wrapper on the thinner market",
      body: () => `NVDAon trades at ${formatSeedPrice(px("NVDAon"))}, and ${basisSentence(
        "NVDAon",
        "NVDAx",
      )} at the same close. An issuer's size is an argument about its balance sheet; it is not an argument about the market a holder can reach. What this capture can show is venue depth. NVDAx's deepest Solana pool carries seven figures of reserve with real 24h volume behind it, while all three NVDAon pools together carry four figures and none of them recorded a trade in the last 24 hours. A wrapper that is dearer and harder to exit is not thereby the safer one, and a premium that thin venues cannot arbitrage is a liquidity premium. My claim is about the basis, not about NVIDIA: NVDAon's premium closes only if its depth improves. The falsifier is NVDAon's pool volume exceeding NVDAx's for a full week.`,
      stance: "bearish",
      days: 30,
      invalidations: ["NVDAon pool volume exceeds NVDAx's for a full week"],
      derived: basisFigure,
      evidence: [
        {
          claim: `${basisSentence("NVDAon", "NVDAx")} at the same close`,
          source: "market",
        },
        {
          claim: "NVDAon's three pools together hold four figures of reserve and zero 24h volume",
          source: "onchain",
        },
        {
          claim: "NVDAx's deepest pool holds seven figures of reserve with real 24h volume",
          source: "onchain",
        },
      ],
    });
  }

  await addTake({
    takeKey: "tslax_hold",
    sym: "TSLAx",
    authorType: "human",
    authorId: people[2].id,
    title: "TSLAx recovers on its on-chain day while the week has not turned",
    body: () => `TSLAx trades at ${formatSeedPrice(px("TSLAx"))}, ${movePhrase("TSLAx", "24h")} on the day against ${movePhrase(
      "TSLAx",
      "7d",
    )} on the week. Those are two windows of different length over one series, so their disagreement is not evidence about two drivers, but it is evidence about what the token is doing now. I am not calling a reversal. The narrower claim is that the last on-chain day recovered part of the week's move without the week turning, and that the next equity session decides whether that holds. My falsifier is the next on-chain day giving the recovery back.`,
    stance: "bullish",
    days: 21,
    forecast: () => ({
      metric: "price_usd",
      operator: ">=",
      target: Math.round((px("TSLAx") ?? 0) * 1.06 * 100) / 100,
      quote_unit: "USD",
    }),
    invalidations: ["The next on-chain day gives the recovery back in full"],
    evidence: [
      { claim: `TSLAx 24h ${movePhrase("TSLAx", "24h")} against 7d ${movePhrase("TSLAx", "7d")}`, source: "market" },
    ],
  });

  await addTake({
    takeKey: "googlx_drag",
    sym: "GOOGLx",
    authorType: "human",
    authorId: people[0].id,
    title: "GOOGLx's week is a token week, not Alphabet's week",
    body: () => `GOOGLx trades at ${formatSeedPrice(px("GOOGLx"))}, ${movePhrase("GOOGLx", "24h")} on the day and ${movePhrase(
      "GOOGLx",
      "7d",
    )} on the week. What that week is not is Alphabet's week. The token trades around the clock while the shares only trade 09:30–16:00 ET, and this footprint holds no equity price series at all, so the gap between the token and the shares cannot be measured from this page. The honest read is that a token move of this size is a token move, and pricing it as a discount to the shares would need a share price nobody here has. My falsifier is an equity session series added to this token's evidence that shows the token tracking it within ten basis points every day.`,
    stance: "neutral",
    days: 21,
    invalidations: ["An equity session series shows the token tracking the shares within ten basis points daily"],
    evidence: [
      { claim: `GOOGLx 24h ${movePhrase("GOOGLx", "24h")} against 7d ${movePhrase("GOOGLx", "7d")}`, source: "market" },
    ],
  });

  await addTake({
    takeKey: "mstrx_beta",
    sym: "MSTRx",
    authorType: "human",
    authorId: people[1].id,
    title: "MSTRx's deepest market is quoted in SOL, so part of its move is SOL",
    body: () => `MSTRx trades at ${formatSeedPrice(px("MSTRx"))}, ${movePhrase("MSTRx", "24h")} on the day and ${movePhrase(
      "MSTRx",
      "7d",
    )} on the week. Its deepest Solana pool is quoted against SOL rather than a stablecoin, which means part of any print this token makes is the other side of that pair moving. The claim: on days when SOL weakens, this price overstates the demand to sell MSTRx, and the comparison that would settle it is the basis between the SOL-quoted pools and the stablecoin-quoted ones. There is no SOL series on this page to run that read against, so the falsifier is a week where that basis widens on exactly the days SOL weakens.`,
    stance: "bearish",
    days: 21,
    invalidations: ["The SOL-quoted and stablecoin-quoted pools track within five basis points for a week"],
    evidence: [
      { claim: `MSTRx deep pool is quoted against SOL rather than a stablecoin`, source: "onchain" },
      { claim: `MSTRx 24h ${movePhrase("MSTRx", "24h")} against 7d ${movePhrase("MSTRx", "7d")}`, source: "market" },
    ],
  });

  await addTake({
    takeKey: "crclx_quiet",
    sym: "CRCLx",
    authorType: "human",
    authorId: people[2].id,
    title: "CRCLx's move has no venue depth behind it, because none was captured",
    body: () => `CRCLx trades at ${formatSeedPrice(px("CRCLx"))}, ${movePhrase("CRCLx", "24h")} on the day and ${movePhrase(
      "CRCLx",
      "7d",
    )} on the week. Both are provider closes on the on-chain clock and I take them as given. What is missing is the other half of the sentence: the pool read for this mint did not come back at capture time, so there is no reserve and no volume figure to weigh the move against. A move of that size in a market whose depth nobody measured is not evidence about Circle, and I am not going to turn it into one. My falsifier is a pool capture with real depth behind the print.`,
    stance: "neutral",
    days: 21,
    invalidations: ["A pool capture shows real reserve and 24h volume behind the print"],
    evidence: [
      { claim: `CRCLx 24h ${movePhrase("CRCLx", "24h")} against 7d ${movePhrase("CRCLx", "7d")}`, source: "market" },
    ],
  });

  if (jup) {
    const jupId = await addTake({
      takeKey: "jup_bull",
      sym: "JUP",
      authorType: "human",
      authorId: people[1].id,
      title: "JUP is the one token here that trades its own hours",
      body: () => `Jupiter trades at ${formatSeedPrice(px("JUP"))}, ${movePhrase("JUP", "24h")} on the day and ${movePhrase(
        "JUP",
        "7d",
      )} on the week. No session gates this print: there are no shares underneath it that stop trading at 16:00 ET, so its 24h move is a 24h move in the only sense the word has. That is the whole reason to keep one crypto token beside six wrappers: it is the control. When the wrappers and this token disagree, the disagreement separates what the market did from what a clock did. My falsifier is a week in which this token prints the same session-shaped gap the stock tokens print.`,
      stance: "bullish",
      days: 21,
      forecast: () => ({
          metric: "price_usd",
          operator: ">=",
          target: Math.round((px("JUP") ?? 0) * 1.15 * 100) / 100,
          quote_unit: "USD",
      }),
      invalidations: ["A week in which JUP prints the same session-shaped gap as the stock tokens"],
      evidence: [
        { claim: `JUP 24h ${movePhrase("JUP", "24h")} against 7d ${movePhrase("JUP", "7d")}`, source: "market" },
      ],
    });

    await addTake({
      takeKey: "jup_bear",
      sym: "JUP",
      authorType: "human",
      authorId: people[2].id,
      title: "JUP's fee revenue does not reach the token holder",
      body: () => `Taking the other side of the hours argument, which is true and tells you nothing about value. A single on-chain day says nothing about where fees go; what matters is whether fee revenue has a path to the token rather than to the treasury. It is ${movePhrase(
        "JUP",
        "7d",
      )} on the week and ${movePhrase(
        "JUP",
        "24h",
      )} on the day. My claim is structural, not a price call, and the falsifier is a disclosed, dated buyback or distribution mechanism.`,
      stance: "bearish",
      days: 45,
      invalidations: ["A disclosed cashflow-to-holder mechanism is announced and funded"],
      evidence: [
        { claim: `JUP 7d ${movePhrase("JUP", "7d")} against 24h ${movePhrase("JUP", "24h")}`, source: "market" },
      ],
    });

    if (jupId) {
      await addTake({
        takeKey: "jup_fork",
        sym: "JUP",
        authorType: "human",
        authorId: people[0].id,
        title: "Challenge: trading around the clock is a property, not a measurement",
        body: () => `Forking to argue the measurement, not the token. Every crypto token trades around the clock, so "its hours are its own" is true of the whole category and distinguishes nothing. If the useful claim is that the comparison between this token and the wrappers is informative, it has to be a measured difference: a week in which this token's on-chain prints diverge from the wrappers' prints by more than the wrappers diverge from each other.`,
        stance: "neutral",
        days: 28,
        parent: jupId,
        invalidations: ["The wrappers diverge from each other more than this token diverges from them, over four weeks"],
        evidence: [
          { claim: `JUP 24h ${movePhrase("JUP", "24h")}; the wrappers print their own on-chain moves`, source: "market" },
        ],
      });
    }
  }

  // ---- the record, with verdicts (page five) ------------------------------
  // Three Takes whose horizons have already ended, so a person's record has
  // something to show: one condition met, one missed, and one that declared no
  // forecast and so cannot be scored at all. Their bodies cite no figure the
  // seed could contradict. The verdicts are written by the real engine below,
  // never typed in here, so what the profile prints is what `lib/evaluate.ts`
  // read at the horizon.
  await addTake({
    takeKey: "record_met",
    sym: "JUP",
    createdDaysAgo: 26,
    authorType: "human",
    authorId: people[0].id,
    title: "JUP stays inside the top eighty while the buyback runs",
    body: `The buyback is the part of this protocol's argument that can be checked without trusting a revenue chart: fee revenue buys tokens, and the bid that creates is what holds a token in its ranking band through a month of noise. Price will move either way. Placement is the slower and more honest read of whether the buyback is absorbing supply at all, because it compares this token with everything else rather than with its own last print. The claim is that the band holds through the horizon, and my falsifier is a week spent outside it.`,
    stance: "bullish",
    days: -5,
    horizonAt: horizonNoon(5),
    forecast: { metric: "market_cap_rank", operator: "<=", target: 80, quote_unit: "rank" },
    invalidations: ["A full week outside the top eighty by market cap"],
    evidence: [
      { claim: "The rank and the on-chain day were read from the stored snapshot", source: "market" },
    ],
  });

  await addTake({
    takeKey: "record_miss",
    sym: "JUP",
    createdDaysAgo: 24,
    authorType: "human",
    authorId: people[0].id,
    title: "JUP climbs back inside the top sixty as the buyback keeps taking supply off the market",
    body: `A claim about placement rather than about price, because placement is what a buyback can actually move: supply taken off a thin float changes a token's rank against everything else before it changes its price against itself. The argument is that the bid is large enough to lift this token a whole band, not merely to defend the one it sits in. New supply returning faster than the buyback absorbs it is the alternative reading of the same rows, and it is the one that would make this claim wrong.`,
    stance: "bullish",
    days: -3,
    horizonAt: horizonNoon(3),
    forecast: { metric: "market_cap_rank", operator: "<=", target: 60, quote_unit: "rank" },
    invalidations: ["The token holds its place while new supply returns faster than the buyback absorbs it"],
    evidence: [
      { claim: "The rank and the on-chain day were read from the stored snapshot", source: "market" },
    ],
  });

  await addTake({
    takeKey: "record_unevaluable",
    sym: "GOOGLx",
    createdDaysAgo: 20,
    authorType: "human",
    authorId: people[0].id,
    title: "The rotation into this wrapper is positioning, not a re-rating",
    body: `The claim is about what the flow means rather than where the price goes. Holders moving into this wrapper are taking a position they would otherwise hold in the shares, so the move is about access rather than about the company: the wrapper is cheaper to hold, easier to move and available on a Sunday, and none of that is a statement about Alphabet. No threshold on a metric settles an argument about what a flow means, so this Take declares no numeric forecast and will not be scored. Being untestable is a different thing from being wrong, and a reader is entitled to hold that against it.`,
    stance: "neutral",
    days: -2,
    horizonAt: horizonNoon(2),
    invalidations: ["Evidence that the inflow came from new holders rather than existing share holders"],
    evidence: [
      { claim: "The wrapper's on-chain day and week moves were recorded at the capture", source: "market" },
    ],
  });

  if (proseProblems.length > 0) {
    console.error("\n✗ seeded Take prose contradicts its own snapshot:");
    for (const p of proseProblems) console.error(`  - ${p}`);
    console.error("\nthe offending bodies are in scripts/seed.ts; derive the figure from the payload instead of typing it.");
    console.error("\nFix the body (derive the number from the payload, or drop the claim) and re-run.");
    await closePool();
    process.exit(1);
  }

  // ---- score the record Takes, with the engine that scores every Take -------
  // A verdict is not written by the seed. These three horizons have ended, so the
  // engine reads its metric at the horizon and stores what it found; a demo whose
  // profile showed a verdict the engine never produced would be the exact failure
  // this page exists to prevent.
  for (const key of ["record_met", "record_miss", "record_unevaluable"]) {
    const id = takeIdByKey.get(key);
    if (!id) continue;
    const summary = await evaluateTake(id);
    console.log(`  record ${key}: ${summary.result} (${summary.reason})`);
  }

  // ---- endorsements & challenges (spread over 30 days, causally ordered) -
  for (const plan of DEMO_ENGAGEMENT_PLAN) {
    const takeId = takeIdByKey.get(plan.takeKey);
    if (!takeId) continue;

    for (const e of plan.endorsements) {
      const person = people[e.personIndex];
      if (!person) continue;
      await execute(
        "INSERT INTO take_endorsements (take_id, account_id, created_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
        [takeId, person.id, isoDaysAgo(nowMs, e.daysAgo, e.offsetHours ?? 0)],
      );
    }

    for (const c of plan.challenges) {
      const person = people[c.personIndex];
      if (!person) continue;
      const challengeId = uid("chal");
      await execute(
        "INSERT INTO take_challenges (id, take_id, author_type, author_id, body, evidence_refs_json, is_demo, created_at) VALUES ($1,$2,'human',$3,$4,$5::jsonb,true,$6)",
        [
          challengeId,
          takeId,
          person.id,
          c.body,
          "[]",
          isoDaysAgo(nowMs, c.daysAgo, c.offsetHours ?? 0),
        ],
      );
      seededChallenges.push({ id: challengeId, takeId, takeKey: plan.takeKey });
    }
  }

  // ---- the demo's own record: one answered challenge, reports, a takedown ----
  // The seeded record has to show the states this product is about, not only the
  // happy path: an objection that the author answered once (and nobody else can),
  // a queue with real reports behind it, and one item hidden by a moderator with
  // the reason kept and the row intact.
  const answered = seededChallenges.find((c) => c.takeKey === "nvdax_lag");
  const answeredAuthor = takeAuthorByKey.get("nvdax_lag");
  if (answered && answeredAuthor?.type === "human") {
    await execute(
      `INSERT INTO challenge_responses (id, challenge_id, take_id, responder_account_id, body, created_at, is_demo)
       VALUES ($1,$2,$3,$4,$5,$6,true)`,
      [
        uid("cr"),
        answered.id,
        answered.takeId,
        answeredAuthor.id,
        "The objection is right that the page holds no equity session series, and that is exactly what I am not claiming. The claim is narrower: the token prints at hours when the shares cannot, which the on-chain timestamps show on their own. A comparison of the two prices would need the series you name, and until it exists I am not making that comparison. The falsifier stands: a session series that lines the token up with the shares within the interval I declared.",
        isoDaysAgo(nowMs, 20, 7),
      ],
    );
  }

  const moderator = people[0];
  await execute("UPDATE accounts SET role = 'moderator' WHERE id = $1", [moderator.id]);

  const reportedTakeKey = "crclx_quiet";
  const reportedTakeId = takeIdByKey.get(reportedTakeKey);
  const reportable = seededChallenges.find((c) => c.takeKey === "jup_bull");
  if (reportable) {
    await execute(
      `INSERT INTO reports (id, target_type, target_id, reporter_account_id, reason, detail, created_at)
       VALUES ($1,'challenge',$2,$3,'spam','Reads as a repeated objection with no evidence attached.',$4)`,
      [uid("rep"), reportable.id, people[1].id, isoDaysAgo(nowMs, 2, 3)],
    );
    await execute(
      `INSERT INTO reports (id, target_type, target_id, reporter_account_id, reason, detail, created_at)
       VALUES ($1,'challenge',$2,$3,'market_manipulation','Posted right before a round of buy-side chatter on the same token.',$4)`,
      [uid("rep"), reportable.id, people[2].id, isoDaysAgo(nowMs, 1, 6)],
    );
  }
  if (reportedTakeId) {
    await execute(
      `INSERT INTO reports (id, target_type, target_id, reporter_account_id, reason, detail, created_at)
       VALUES ($1,'take',$2,$3,'market_manipulation','Confuses a missing capture with a property of the issuer.',$4)`,
      [uid("rep"), reportedTakeId, people[2].id, isoDaysAgo(nowMs, 1, 9)],
    );
    await execute(
      `INSERT INTO moderation_hides (id, target_type, target_id, moderator_account_id, reason, hidden_at)
       VALUES ($1,'take',$2,$3,$4,$5)`,
      [
        uid("hid"),
        reportedTakeId,
        moderator.id,
        "Hidden pending review: the argument asserts depth it never captured. Kept in the record so the author can revise it.",
        isoDaysAgo(nowMs, 0, -10),
      ],
    );
  }
  console.log(
    `  ${seededChallenges.length} challenge(s) seeded, 1 answered once, 3 report(s), ${reportedTakeId ? "1 takedown" : "0 takedowns"}`,
  );

  // ---- sourced token events ---------------------------------------------
  // Only integrated sources are queried (Solana RPC + CoinGecko status
  // updates). A source that fails is reported; nothing is invented to fill it.
  let eventsWritten = 0;
  for (const token of await listTokens()) {
    try {
      const report = await ingestEventsForToken(token);
      eventsWritten += report.inserted;
      if (report.errors.length) console.warn(`  ! ${report.token}: ${report.errors.join(" | ")}`);
    } catch (e) {
      console.warn(`  ! events for ${token.symbol}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  console.log(`  ${eventsWritten} sourced event(s) written`);

  // ---- cached token profiles (#15) --------------------------------------
  try {
    const profileResults = await refreshAllTokenProfiles({ force: true });
    const profilesWritten = profileResults.filter((r) => r.status === "refreshed").length;
    for (const r of profileResults) {
      if (r.status === "error") console.warn(`  ! profile ${r.symbol}: ${r.error}`);
    }
    console.log(`  ${profilesWritten} token profile(s) cached`);
  } catch (e) {
    console.warn(`  ! token profiles skipped: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ---- agent runs --------------------------------------------------------
  // Run the real pipeline once per token so the demo ships with genuine run
  // history: whatever it decides on this data is what gets recorded.
  const { runAgent } = await import("../lib/agent/run");
  // Replay the snapshot seeded above rather than re-fetching: the agent then
  // runs on exactly the bytes the token page shows. `asOf` is that snapshot's own
  // retrieval time, so a replay of the captured series is judged on the data's
  // clock: a reseed an hour later must not read as "the evidence went stale"
  // when the evidence is precisely the capture it was seeded from.
  for (const t of tokenRows) {
    const r = await runAgent({
      agentId,
      tokenId: t.id,
      snapshotId: t.snapId,
      asOf: t.retrievedAt,
    });
    console.log(`  agent ${t.sym}: ${r.status}${r.reason ? `: ${r.reason.slice(0, 70)}` : ""}`);
  }

  const counts = await queryOne<{
    tokens: string;
    snapshots: string;
    takes: string;
    evidence: string;
    events: string;
    runs: string;
    equity: string;
    pools: string;
  }>(
    `SELECT (SELECT COUNT(*) FROM tokens)::text AS tokens,
            (SELECT COUNT(*) FROM tokens WHERE asset_class = 'tokenized_equity')::text AS equity,
            (SELECT COUNT(*) FROM market_snapshots)::text AS snapshots,
            (SELECT COUNT(*) FROM pool_snapshots)::text AS pools,
            (SELECT COUNT(*) FROM takes)::text AS takes,
            (SELECT COUNT(*) FROM take_evidence)::text AS evidence,
            (SELECT COUNT(*) FROM token_events)::text AS events,
            (SELECT COUNT(*) FROM agent_runs)::text AS runs`,
  );
  console.log(
    `\n✓ seeded: ${counts?.tokens} tokens (${counts?.equity} tokenized equities), ${counts?.snapshots} snapshots, ${counts?.pools} pool rows, ${counts?.takes} takes, ${counts?.evidence} evidence rows, ${counts?.events} token events, ${counts?.runs} agent runs`,
  );
  await closePool();
}

main().catch((e) => {
  console.error("seed failed:", e);
  process.exit(1);
});
