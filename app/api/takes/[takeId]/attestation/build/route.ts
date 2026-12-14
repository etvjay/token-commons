import { NextRequest, NextResponse } from "next/server";
import { PublicKey } from "@solana/web3.js";
import { currentAccountId } from "@/lib/session";
import { getTake } from "@/lib/repo";
import {
  attestationConnection,
  attestationNetwork,
  buildAttestTakeTransaction,
  configuredAttestationProgramId,
  fetchOnChainAttestation,
  toHex,
} from "@/lib/attestation";
import { canAccountAttestTake, getTakeAttestation } from "@/lib/attestation-store";
import { resolveTakeAttestationSigner } from "@/lib/agent-wallet";

export const dynamic = "force-dynamic";

/**
 * Build an unsigned `attest_take` Solana transaction for the Take author (or
 * agent operator) to sign directly in their wallet (#20).
 *
 * Refuses honestly if the Anchor program is not configured, if the caller is
 * not the Take's author/operator, or if the Take is already attested on-chain.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const programId = configuredAttestationProgramId();
  if (!programId) {
    return NextResponse.json(
      {
        error:
          "TAKE_ATTESTATION_PROGRAM_ID is not configured on this server; deploy programs/take_attestation first",
        code: "attestation_program_unconfigured",
      },
      { status: 503 },
    );
  }

  const take = await getTake(takeId);
  if (!take) {
    return NextResponse.json({ error: "unknown take" }, { status: 404 });
  }

  const allowed = await canAccountAttestTake(take, accountId);
  if (!allowed) {
    return NextResponse.json(
      {
        error: "only the Take's author (or agent operator) can attest this Take on-chain",
        code: "author_only",
      },
      { status: 403 },
    );
  }

  // The required signer is the agent identity's own bound wallet when it has one
  // (#52); otherwise it falls back to the operator's verified wallet exactly as before.
  const signer = await resolveTakeAttestationSigner(take);
  const walletAddress = signer.address;
  if (!walletAddress) {
    return NextResponse.json({ error: signer.note, code: "no_verified_signer" }, { status: 403 });
  }

  const existingRecord = await getTakeAttestation(take.id);
  if (existingRecord?.status === "confirmed") {
    return NextResponse.json(
      {
        error: "this Take is already attested on-chain",
        code: "already_attested",
        pda: existingRecord.pda_address,
        txSignature: existingRecord.tx_signature,
      },
      { status: 409 },
    );
  }

  const conn = attestationConnection();
  try {
    const existingOnChain = await fetchOnChainAttestation(conn, take.id, programId);
    if (existingOnChain.exists) {
      return NextResponse.json(
        {
          error: "an on-chain attestation PDA already exists for this Take",
          code: "already_attested",
          pda: existingOnChain.pda.toBase58(),
        },
        { status: 409 },
      );
    }

    const built = await buildAttestTakeTransaction({
      conn,
      programId,
      authorWallet: new PublicKey(walletAddress),
      take,
    });

    return NextResponse.json({
      ok: true,
      network: attestationNetwork(),
      programId: programId.toBase58(),
      pda: built.pda.toBase58(),
      bump: built.bump,
      authorWallet: walletAddress,
      signer: {
        source: signer.source,
        agent_wallet_bound: signer.agent_wallet_bound,
        note: signer.note,
      },
      takeIdHash: toHex(built.args.takeId),
      contentHash: toHex(built.args.contentHash),
      canonicalJson: built.canonicalJsonText,
      transactionBase64: built.transactionBase64,
      blockhash: built.blockhash,
      lastValidBlockHeight: built.lastValidBlockHeight,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "could not build attestation transaction";
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
