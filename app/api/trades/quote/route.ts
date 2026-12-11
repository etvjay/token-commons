import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Connection } from "@solana/web3.js";
import { DEVNET_RPC, readPoolReserves, quoteExactIn, WSOL_MINT, TEST_MINT } from "@/lib/devnet-swap";
import { QUOTE_SYMBOL, TEST_TOKEN_SYMBOL, POOL_VENUE_LABEL, DEMO_POOL_ADDRESS } from "@/lib/swap-config";

export const dynamic = "force-dynamic";

const QuoteSchema = z.object({
  inputMint: z.string().min(32).max(44),
  amountIn: z.string().regex(/^\d+$/),
  slippageBps: z.number().int().min(1).max(1000).default(100),
});

/**
 * Quote a devnet swap against the live CPMM pool.
 *
 * The quote comes from reserves read at request time, not from a constant, and
 * it always returns the pool id and cluster so the UI can name what it priced
 * against. A quote that cannot be sourced is an error, never a zero.
 */
export async function POST(req: NextRequest) {
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const parsed = QuoteSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid quote request", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }

  const { inputMint, amountIn, slippageBps } = parsed.data;
  const known = [WSOL_MINT.toBase58(), TEST_MINT.toBase58()];
  if (!known.includes(inputMint)) {
    return NextResponse.json({ error: `unsupported input mint; expected one of ${known.join(", ")}` }, { status: 400 });
  }

  try {
    const conn = new Connection(DEVNET_RPC, "confirmed");
    const reserves = await readPoolReserves(conn);
    const quote = quoteExactIn(reserves, inputMint, BigInt(amountIn), slippageBps);
    return NextResponse.json({ ok: true, quote });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "quote failed" },
      { status: 503 },
    );
  }
}

/**
 * Read what the swap panel needs before it can price anything: which mints the
 * pool actually holds, at which decimals, and how much liquidity stands behind
 * the quote. Decimals come from the mint accounts, never from a guess, so the
 * browser can convert a typed amount to atomic units exactly.
 */
export async function GET() {
  try {
    const conn = new Connection(DEVNET_RPC, "confirmed");
    const reserves = await readPoolReserves(conn);
    const decimalsOf = (mint: string) =>
      mint === reserves.mint0 ? reserves.decimals0 : reserves.decimals1;
    const reserveOf = (mint: string) =>
      mint === reserves.mint0 ? reserves.reserve0 : reserves.reserve1;

    const tokenMint = TEST_MINT.toBase58();
    const quoteMint = WSOL_MINT.toBase58();

    return NextResponse.json({
      ok: true,
      cluster: "devnet",
      venue: POOL_VENUE_LABEL,
      pool: DEMO_POOL_ADDRESS,
      token: { mint: tokenMint, symbol: TEST_TOKEN_SYMBOL, decimals: decimalsOf(tokenMint) },
      quote: { mint: quoteMint, symbol: QUOTE_SYMBOL, decimals: decimalsOf(quoteMint) },
      reserves: {
        token: reserveOf(tokenMint).toString(),
        quote: reserveOf(quoteMint).toString(),
      },
      fetchedAt: reserves.fetchedAt,
      note: "POST { inputMint, amountIn, slippageBps } for a live quote.",
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        cluster: "devnet",
        error: err instanceof Error ? err.message : "could not read the devnet pool",
      },
      { status: 503 },
    );
  }
}
