import { fetchStatusUpdates } from "./coingecko";
import { getMintAccount, RpcError, uiAmount } from "./rpc";
import { insertTokenEvent, updateTokenDecimals, type InsertTokenEventInput } from "./repo";
import type { Token } from "./types";

/**
 * Token event ingestion.
 *
 * Only sources that are actually integrated are queried, and only what they
 * returned is written (§8):
 *
 *   - Solana RPC: the mint account's authority and supply at a slot. These are
 *     verifiable facts with an on-chain reference, not commentary.
 *   - CoinGecko: status updates the provider published for the coin, with the
 *     provider's own timestamp.
 *
 * Nothing here paraphrases news, infers significance, or fills a gap with a
 * plausible-sounding sentence. A token with no source records gets no events,
 * which is the honest answer.
 */

export interface EventIngestReport {
  token: string;
  inserted: number;
  skippedDuplicates: number;
  sources: string[];
  errors: string[];
}

const SOLANA_MAINNET = "solana-mainnet-beta";
const NATIVE_SOL_MINT = "So11111111111111111111111111111111111111112";

function explorerMintUrl(address: string): string {
  return `https://explorer.solana.com/address/${address}`;
}

/**
 * Mint authority state is a durable, checkable fact: a null authority means no
 * further supply can be created. The reference includes the supply so a change
 * in either value is a distinct observation rather than a duplicate.
 */
async function ingestOnchainFacts(token: Token): Promise<{
  events: InsertTokenEventInput[];
  errors: string[];
}> {
  const errors: string[] = [];

  // The native SOL mint is a system-level account: its "supply" is always zero
  // and its authority is null by construction. Reporting either would describe
  // the mint, not the asset, so no on-chain observation is recorded for it.
  if (token.address === NATIVE_SOL_MINT) {
    return { events: [], errors: [] };
  }

  let state;
  try {
    state = await getMintAccount(token.address);
  } catch (err) {
    errors.push(err instanceof RpcError ? err.message : String(err));
    return { events: [], errors };
  }

  // The mint account is the authority on decimals; the registry copy is a cache.
  await updateTokenDecimals(token.id, state.decimals);

  const supplyUi = uiAmount(state.supply, state.decimals);
  const authority = state.mintAuthority;
  const supplyLabel =
    supplyUi === null ? "unknown supply" : `${supplyUi.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

  const events: InsertTokenEventInput[] = [
    {
      tokenId: token.id,
      eventType: "security",
      title: authority
        ? `Mint authority is active (${token.symbol})`
        : `Mint authority is revoked (${token.symbol})`,
      summary: authority
        ? `The mint account still grants a mint authority, so supply can increase. Verified from the parsed mint account at slot ${state.slot}.`
        : `The mint account has no mint authority, so no further supply can be minted. Verified from the parsed mint account at slot ${state.slot}.`,
      sourceProvider: "Solana RPC",
      sourceRef: `mint-authority:${token.address}:${authority ?? "revoked"}:${state.supply ?? "unknown"}`,
      sourceUrl: explorerMintUrl(token.address),
      occurredAt: null,
      publishedAt: null,
      payload: {
        method: "getAccountInfo",
        encoding: "jsonParsed",
        slot: state.slot,
        mintAuthority: authority,
        freezeAuthority: state.freezeAuthority,
        decimals: state.decimals,
        supplyRaw: state.supply,
        supplyUi,
      },
      isDemo: false,
    },
  ];

  events.push({
    tokenId: token.id,
    eventType: "market_observation",
    title: `On-chain supply is ${supplyLabel} ${token.symbol}`,
    summary: `Total minted supply read from the mint account at slot ${state.slot}. This is a supply observation, not a price or a forecast.`,
    sourceProvider: "Solana RPC",
    sourceRef: `supply:${token.address}:${state.supply ?? "unknown"}`,
    sourceUrl: explorerMintUrl(token.address),
    occurredAt: null,
    publishedAt: null,
    payload: {
      method: "getAccountInfo",
      encoding: "jsonParsed",
      slot: state.slot,
      supplyRaw: state.supply,
      supplyUi,
      decimals: state.decimals,
    },
    isDemo: false,
  });

  return { events, errors };
}

async function ingestCoinGeckoUpdates(token: Token): Promise<{
  events: InsertTokenEventInput[];
  errors: string[];
}> {
  if (!token.coingecko_id) return { events: [], errors: [] };
  try {
    const updates = await fetchStatusUpdates(token.coingecko_id);
    const events: InsertTokenEventInput[] = updates.map((u) => ({
      tokenId: token.id,
      eventType: "protocol_update",
      title: u.title.slice(0, 200),
      summary: (u.description ?? "").replace(/\s+/g, " ").slice(0, 600) || null,
      sourceProvider: "CoinGecko",
      sourceRef: `status:${token.coingecko_id}:${u.created_at ?? "undated"}:${u.title.slice(0, 80)}`,
      sourceUrl: `https://www.coingecko.com/en/coins/${token.coingecko_id}`,
      occurredAt: u.created_at,
      publishedAt: u.created_at,
      payload: {
        created_at: u.created_at,
        user: u.user,
        user_title: u.user_title,
      },
      isDemo: false,
    }));
    return { events, errors: [] };
  } catch (err) {
    return {
      events: [],
      errors: [
        `CoinGecko status updates unavailable: ${
          err instanceof Error ? err.message.slice(0, 140) : String(err)
        }`,
      ],
    };
  }
}

export async function ingestEventsForToken(token: Token): Promise<EventIngestReport> {
  if (token.network !== SOLANA_MAINNET) {
    return {
      token: token.symbol,
      inserted: 0,
      skippedDuplicates: 0,
      sources: [],
      errors: [`${token.network} is not an integrated on-chain source`],
    };
  }

  const [onchain, coingecko] = await Promise.all([
    ingestOnchainFacts(token),
    ingestCoinGeckoUpdates(token),
  ]);

  let inserted = 0;
  let skippedDuplicates = 0;
  for (const e of [...onchain.events, ...coingecko.events]) {
    const wrote = await insertTokenEvent(e);
    if (wrote) inserted += 1;
    else skippedDuplicates += 1;
  }

  return {
    token: token.symbol,
    inserted,
    skippedDuplicates,
    sources: [
      ...(onchain.errors.length === 0 ? ["Solana RPC"] : []),
      ...(coingecko.errors.length === 0 && token.coingecko_id ? ["CoinGecko"] : []),
    ],
    errors: [...onchain.errors, ...coingecko.errors],
  };
}

/**
 * A manually verified record.
 *
 * The product allows an explicit manual entry when a human has checked a
 * source. The caller must supply the provider and reference; nothing is
 * inferred. Such rows are marked demo so the feed never presents a hand-entered
 * record as observed telemetry.
 */
export async function recordManualEvent(args: {
  token: Token;
  title: string;
  summary: string;
  sourceProvider: string;
  sourceUrl: string;
  occurredAt: string;
}): Promise<boolean> {
  if (!args.sourceProvider.trim() || !args.sourceUrl.trim()) {
    throw new Error("a manual event needs a source provider and a source URL");
  }
  return insertTokenEvent({
    tokenId: args.token.id,
    eventType: "other",
    title: args.title.slice(0, 200),
    summary: args.summary.slice(0, 600),
    sourceProvider: args.sourceProvider,
    sourceRef: `manual:${args.sourceUrl}:${args.title.slice(0, 60)}`,
    sourceUrl: args.sourceUrl,
    occurredAt: args.occurredAt,
    publishedAt: args.occurredAt,
    payload: { entered: "manual", verified_by: "operator" },
    isDemo: true,
  });
}
