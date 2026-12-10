import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { currentAccountId } from "@/lib/session";
import { marketForToken } from "@/lib/market";
import {
  closePaperPosition,
  createPaperPosition,
  getPaperPosition,
  getTake,
  listPaperPositionsForTake,
} from "@/lib/repo";

export const dynamic = "force-dynamic";

const CreateSchema = z.object({
  takeId: z.string().min(1),
  direction: z.enum(["supports", "opposes"]),
  sizeQuote: z.number().positive().max(10_000_000).nullable().optional(),
});

const CloseSchema = z.object({
  id: z.string().min(1),
});

/**
 * Paper positions (PRODUCT §5, ARCH §3).
 *
 * A paper position is a simulation: it records that a reader took a directional
 * view on a Take at the price shown on the page. No wallet is asked to sign, no
 * transaction is built, and no row here is ever presented as money moved —
 * which is why this lives in its own route rather than in the trade flow.
 *
 * An entry price is mandatory. When the market read cannot source a price, the
 * write is refused instead of storing a null entry that could later be marked
 * to market against any convenient number.
 */
export async function POST(req: NextRequest) {
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const parsed = CreateSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid paper position", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const { takeId, direction, sizeQuote } = parsed.data;
  const take = await getTake(takeId);
  if (!take) return NextResponse.json({ error: "unknown take" }, { status: 404 });

  const market = await marketForToken(take.token_id);
  const price = market.payload?.current_price ?? null;

  if (price === null || !Number.isFinite(price) || price <= 0) {
    return NextResponse.json(
      {
        error: `no current ${take.token_symbol} price is available, so no entry price can be recorded`,
        freshness: market.freshness,
        provider: "CoinGecko",
      },
      { status: 409 },
    );
  }

  const position = await createPaperPosition({
    accountId,
    takeId,
    direction,
    entryPrice: price,
    sizeQuote: sizeQuote ?? null,
  });

  return NextResponse.json({
    ok: true,
    position,
    price: {
      provider: "CoinGecko",
      value: price,
      retrievedAt: market.retrievedAt,
      freshness: market.freshness,
    },
    note: "Paper position recorded. It is a simulation: no funds moved and no transaction was signed.",
  });
}

/** Close an open position at the current observed price, recording it as a simulation. */
export async function PATCH(req: NextRequest) {
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const parsed = CloseSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid close request" }, { status: 400 });
  }

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const existing = await getPaperPosition(parsed.data.id);
  if (!existing) return NextResponse.json({ error: "unknown paper position" }, { status: 404 });
  if (existing.account_id !== accountId) {
    return NextResponse.json({ error: "that paper position belongs to another account" }, { status: 403 });
  }
  if (existing.status !== "open") {
    return NextResponse.json({ error: `position is already ${existing.status}` }, { status: 409 });
  }

  const take = await getTake(existing.take_id);
  if (!take) return NextResponse.json({ error: "the position's Take no longer exists" }, { status: 404 });

  const market = await marketForToken(take.token_id);
  const price = market.payload?.current_price ?? null;
  if (price === null || !Number.isFinite(price) || price <= 0) {
    return NextResponse.json(
      { error: `no current ${take.token_symbol} price is available, so the position stays open` },
      { status: 409 },
    );
  }

  const closed = await closePaperPosition({ id: existing.id, accountId, resolvedPrice: price });
  if (!closed) return NextResponse.json({ error: "position could not be closed" }, { status: 409 });

  return NextResponse.json({
    ok: true,
    position: closed,
    price: { provider: "CoinGecko", value: price, retrievedAt: market.retrievedAt, freshness: market.freshness },
  });
}

/** Read the paper positions recorded against one Take. */
export async function GET(req: NextRequest) {
  const takeId = req.nextUrl.searchParams.get("takeId");
  if (!takeId) return NextResponse.json({ error: "takeId is required" }, { status: 400 });
  const positions = await listPaperPositionsForTake(takeId);
  return NextResponse.json({ ok: true, positions });
}
