import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { currentAccountId } from "@/lib/session";
import { createTake, getTake, getToken, getTokenById, insertSnapshot, listRevisions, listRootTakesForToken, recentTakes } from "@/lib/repo";
import { marketForToken } from "@/lib/market";
import { notifyForkCreated } from "@/lib/notifications";
import { RATE_LIMITS, rateLimiter } from "@/lib/ratelimit";
import { checkRevisionTarget } from "@/lib/revisions";
import type { ForecastSpec, TakeWithMeta } from "@/lib/types";

export const dynamic = "force-dynamic";

const CreateTakeSchema = z.object({
  tokenId: z.string().min(1),
  title: z.string().trim().min(6).max(160),
  body: z.string().trim().min(40).max(8000),
  stance: z.enum(["bullish", "bearish", "neutral"]),
  horizonDays: z.number().int().min(1).max(365),
  invalidationConditions: z.array(z.string().trim().min(3).max(240)).max(6),
  forecast: z
    .object({
      metric: z.string().trim().min(1).max(40),
      operator: z.enum([">", ">=", "<", "<=", "between"]),
      target: z.number().optional(),
      target_low: z.number().optional(),
      target_high: z.number().optional(),
      quote_unit: z.string().trim().min(1).max(12),
    })
    .nullable()
    .optional(),
  parentTakeId: z.string().nullable().optional(),
  /** A revision restates an existing Take; the prior version is preserved (PRODUCT §4). */
  versionOfTakeId: z.string().nullable().optional(),
  evidence: z
    .array(
      z.object({
        claim: z.string().trim().min(3).max(400),
        kind: z
          .enum(["market_metric", "onchain_metric", "external_source", "author_claim"])
          .default("market_metric"),
      }),
    )
    .max(8)
    .default([]),
});

export async function GET(req: NextRequest) {
  const tokenId = req.nextUrl.searchParams.get("tokenId");
  const takes = tokenId ? await listRootTakesForToken(tokenId) : await recentTakes(30);
  return NextResponse.json({ takes });
}

export async function POST(req: NextRequest) {
  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const parsed = CreateTakeSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid take", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }
  const input = parsed.data;

  // Take creation writes to the feed and DB, so cap each account before any
  // token lookup or snapshot insert. See RATE_LIMITS in lib/ratelimit.ts.
  const decision = rateLimiter.consume([
    { key: `take:account:${accountId}`, limit: RATE_LIMITS.takePerAccount },
  ]);
  if (!decision.allowed) {
    return NextResponse.json(
      {
        error: `rate limited: ${RATE_LIMITS.takePerAccount} Takes per hour per account`,
        retryAfterSeconds: decision.retryAfterSeconds,
      },
      { status: 429, headers: { "Retry-After": String(decision.retryAfterSeconds) } },
    );
  }

  // input.tokenId may be a row id or a mint address; resolve both without
  // assuming the network, because devnet tokens are registered too.
  const tokenRow =
    (await getTokenById(input.tokenId)) ??
    (await getToken("solana-mainnet-beta", input.tokenId)) ??
    (await getToken("solana-devnet", input.tokenId));
  if (!tokenRow) return NextResponse.json({ error: "unknown token" }, { status: 404 });

  // A fork points at a real parent on the same token; a dangling or cross-token
  // parent would either violate the foreign key or misdescribe the lineage.
  let parentTake: TakeWithMeta | null = null;
  if (input.parentTakeId) {
    const parent = await getTake(input.parentTakeId);
    if (!parent) return NextResponse.json({ error: "parent take not found" }, { status: 404 });
    if (parent.token_id !== tokenRow.id) {
      return NextResponse.json({ error: "a fork must be on the same token as its parent" }, { status: 400 });
    }
    parentTake = parent;
  }

  // A revision is a new Take linked to the version it restates (PRODUCT §4).
  // Only the original author can speak as themselves; everyone else gets 403.
  if (input.versionOfTakeId) {
    const original = await getTake(input.versionOfTakeId);
    const existingRevisions = original ? await listRevisions(original.id) : [];
    const check = checkRevisionTarget({
      original,
      accountId,
      tokenId: tokenRow.id,
      parentTakeId: input.parentTakeId,
      existingRevisionId: existingRevisions[0]?.id ?? null,
    });
    if (!check.ok) return NextResponse.json({ error: check.error }, { status: check.status });
  }

  // Evidence must be anchored to a real, stored snapshot taken at publication.
  const market = await marketForToken(tokenRow.id);
  const snapshotId = market.payload
    ? await insertSnapshot({
        tokenId: tokenRow.id,
        provider: "CoinGecko",
        payload: market.payload,
        observedAt: market.payload.last_updated,
        endpoint: `/coins/markets?ids=${tokenRow.coingecko_id}`,
      })
    : null;

  if (!snapshotId) {
    return NextResponse.json(
      { error: "market data unavailable — a Take needs a baseline snapshot to be evaluable" },
      { status: 503 },
    );
  }

  if (input.forecast) {
    if (input.forecast.operator === "between") {
      if (input.forecast.target_low === undefined || input.forecast.target_high === undefined) {
        return NextResponse.json(
          { error: "a 'between' forecast needs both target_low and target_high" },
          { status: 400 },
        );
      }
    } else if (typeof input.forecast.target !== "number") {
      return NextResponse.json({ error: "a numeric forecast needs a target" }, { status: 400 });
    }
  }

  const horizonAt = new Date(Date.now() + input.horizonDays * 86_400_000).toISOString();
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

  const evidence = input.evidence.map((e) => ({
    kind: e.kind,
    claim: e.claim,
    provider: "CoinGecko",
    source_ref: `coingecko:${tokenRow.coingecko_id}`,
    source_url: `https://www.coingecko.com/en/coins/${tokenRow.coingecko_id}`,
    observed_at: market.payload?.last_updated ?? null,
    retrieved_at: new Date().toISOString(),
  }));

  const takeId = await createTake({
    tokenId: tokenRow.id,
    authorType: "human",
    authorId: accountId,
    title: input.title,
    body: input.body,
    stance: input.stance,
    horizonAt,
    invalidationConditions: input.invalidationConditions,
    forecast,
    baselineSnapshotId: snapshotId,
    parentTakeId: input.parentTakeId ?? null,
    versionOfTakeId: input.versionOfTakeId ?? null,
    evidence,
  });

  // The parent Take is the recipient's. Telling its author the fork exists is
  // best effort: the fork is committed whether or not the write lands.
  if (parentTake) {
    await notifyForkCreated({
      parentTake: {
        id: parentTake.id,
        author_type: parentTake.author_type,
        author_id: parentTake.author_id,
      },
      forkTakeId: takeId,
      actorAccountId: accountId,
    });
  }

  return NextResponse.json({ ok: true, takeId }, { status: 201 });
}

