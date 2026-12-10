import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  DEVNET_RPC,
  readPoolReserves,
  quoteExactIn,
  buildSwapTransaction,
  simulate,
  WSOL_MINT,
  TEST_MINT,
} from "@/lib/devnet-swap";

export const dynamic = "force-dynamic";

const BuildSchema = z.object({
  user: z.string().min(32).max(44),
  inputMint: z.string().min(32).max(44),
  amountIn: z.string().regex(/^\d+$/),
  slippageBps: z.number().int().min(1).max(1000).default(100),
});

/**
 * Build an unsigned swap transaction for the user's wallet to sign.
 *
 * This handler never holds a private key and never signs. It re-reads reserves,
 * re-quotes, builds the instruction, and simulates before returning — so if the
 * transaction would fail, the user is told now rather than after approving it.
 */
export async function POST(req: NextRequest) {
  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const parsed = BuildSchema.safeParse(payload);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid build request", issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) },
      { status: 400 },
    );
  }

  const { user, inputMint, amountIn, slippageBps } = parsed.data;
  const known = [WSOL_MINT.toBase58(), TEST_MINT.toBase58()];
  if (!known.includes(inputMint)) {
    return NextResponse.json({ error: "unsupported input mint" }, { status: 400 });
  }

  let userKey: PublicKey;
  try {
    userKey = new PublicKey(user);
  } catch {
    return NextResponse.json({ error: "invalid user public key" }, { status: 400 });
  }

  try {
    const conn = new Connection(DEVNET_RPC, "confirmed");
    const reserves = await readPoolReserves(conn);
    const quote = quoteExactIn(reserves, inputMint, BigInt(amountIn), slippageBps);

    const tx = await buildSwapTransaction({ conn, user: userKey, quote, reserves });
    const sim = await simulate(conn, tx);

    // Serialise unsigned; the browser signs with the wallet and returns it.
    const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false });

    return NextResponse.json({
      ok: true,
      quote,
      simulation: { ok: sim.ok, error: sim.error, logs: sim.logs.slice(-12) },
      transaction: serialized.toString("base64"),
      cluster: "devnet",
      note: sim.ok
        ? "Simulated successfully. Sign to execute."
        : "Simulation failed — do not sign. See simulation.logs.",
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "build failed" },
      { status: 503 },
    );
  }
}
