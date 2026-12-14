import { NextRequest, NextResponse } from "next/server";
import { currentAccountId } from "@/lib/session";
import { listRootTakesForToken, recentTakes } from "@/lib/repo";
import { resolveTakePredicateRead } from "@/lib/compile-forecast";
import { listLinkedEventsForTakes } from "@/lib/event-links";
import { RATE_LIMITS, rateLimiter } from "@/lib/ratelimit";
import { CreateTakeSchema } from "@/lib/take-input";
import { publishTake, takePublishFailureBody } from "@/lib/take-publish";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const tokenId = req.nextUrl.searchParams.get("tokenId");
  const takes = tokenId ? await listRootTakesForToken(tokenId) : await recentTakes(30);
  const linkedByTake = await listLinkedEventsForTakes(takes.map((t) => t.id));
  return NextResponse.json({
    takes: takes.map((t) => ({
      ...t,
      linkedEvents: linkedByTake.get(t.id) ?? [],
      ...resolveTakePredicateRead(t),
    })),
  });
}

/**
 * A human publishing a Take.
 *
 * This route is the session check, the body parse and the hourly account limit. The
 * write itself — compile, token and parent checks, snapshot, insert, fork notice —
 * lives in `lib/take-publish.ts`, which `/api/v1/takes` also calls (#50). One Take
 * creation path, two ways to authenticate into it.
 */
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

  const result = await publishTake({
    author: { type: "human", id: accountId, operatorAccountId: null },
    input: parsed.data,
    // Take creation writes to the feed and DB, so cap each account after the
    // compiler has had its say and before any token lookup or snapshot insert.
    // See RATE_LIMITS in lib/ratelimit.ts.
    gate: () => {
      const decision = rateLimiter.consume([
        { key: `take:account:${accountId}`, limit: RATE_LIMITS.takePerAccount },
      ]);
      if (decision.allowed) return null;
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        error: `rate limited: ${RATE_LIMITS.takePerAccount} Takes per hour per account`,
        extra: { retryAfterSeconds: decision.retryAfterSeconds },
        headers: { "Retry-After": String(decision.retryAfterSeconds) },
      };
    },
  });

  if (!result.ok) {
    return NextResponse.json(takePublishFailureBody(result), {
      status: result.status,
      headers: result.headers,
    });
  }

  return NextResponse.json(
    { ok: true, takeId: result.takeId, compiledForecast: result.compiledForecast },
    { status: 201 },
  );
}
