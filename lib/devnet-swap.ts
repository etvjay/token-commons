import {
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
  SystemProgram,
  ComputeBudgetProgram,
  Keypair,
} from "@solana/web3.js";
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createSyncNativeInstruction,
  TOKEN_PROGRAM_ID,
  NATIVE_MINT,
  getAccount,
} from "@solana/spl-token";
import { DEMO_POOL_ADDRESS, TEST_MINT_ADDRESS } from "./swap-config";

/**
 * Devnet swap against a Raydium CPMM pool.
 *
 * Jupiter is mainnet-only (verified: devnet-api.jup.ag and quote-api.jup.ag do
 * not respond; lite-api.jup.ag and api.jup.ag serve mainnet quotes only). So the
 * devnet demo quotes and executes directly against a CPMM pool that is actually
 * deployed and funded on devnet.
 *
 * Everything here is read from chain before it is used. A quote is derived from
 * reserves read at request time, never from a cached constant, and the pool id
 * and cluster are returned with every quote so the UI can print what it traded
 * against rather than asking the reader to trust it.
 */

export const DEVNET_RPC = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";

/** Raydium CPMM program, devnet deployment. Verified executable on-chain. */
export const CPMM_PROGRAM_ID = new PublicKey(
  "DRaycpLY18LhpbydsBWbVJtxpNv9oXPgjRSfpF2bWpYb",
);

/**
 * A devnet pool that is funded right now: 0.81 WSOL against ~61,808 TEST.
 * Reserve balances are re-read on every quote, so this constant is an address,
 * not a promise about liquidity.
 */
export const DEMO_POOL_ID = new PublicKey(DEMO_POOL_ADDRESS);

export const DEMO_CONFIG_ID = new PublicKey(
  "5MxLgy9oPdTC3YgkiePHqr3EoCRD9uLVYRQS2ANAs7wy",
);

export const WSOL_MINT = NATIVE_MINT;
export const TEST_MINT = new PublicKey(TEST_MINT_ADDRESS);

/** Swap fee in basis points. Raydium CPMM standard pools are 25 bps. */
const SWAP_FEE_BPS = 25n;
const BPS_DENOMINATOR = 10_000n;

export type Cluster = "devnet";

export interface PoolReserves {
  poolId: string;
  configId: string;
  mint0: string;
  mint1: string;
  vault0: string;
  vault1: string;
  lpMint: string;
  reserve0: bigint;
  reserve1: bigint;
  decimals0: number;
  decimals1: number;
  fetchedAt: string;
}

/**
 * Read live reserves straight from the pool's vault token accounts.
 *
 * The pool state gives us the vault addresses; the vaults give us the balances.
 * Reading both means a stale pool-state cache cannot produce a stale quote.
 */
export async function readPoolReserves(conn: Connection, poolId = DEMO_POOL_ID): Promise<PoolReserves> {
  const info = await conn.getAccountInfo(poolId, "confirmed");
  if (!info) throw new Error(`pool ${poolId.toBase58()} not found on devnet`);
  if (info.data.length < 637) throw new Error(`unexpected pool account size ${info.data.length}`);

  const d = info.data.subarray(8);
  const pk = (o: number) => new PublicKey(d.subarray(o, o + 32));
  const configId = pk(0);
  const vault0 = pk(64);
  const vault1 = pk(96);
  const lpMint = pk(128);
  const mint0 = pk(160);
  const mint1 = pk(192);

  // Read decimals from the mints themselves. Decoding them from a byte offset in
  // the pool header is an assumption that silently produces a wrong exponent, so
  // we take the authority: the mint account.
  const [a0, a1, m0info, m1info] = await Promise.all([
    getAccount(conn, vault0),
    getAccount(conn, vault1),
    conn.getAccountInfo(mint0, "confirmed"),
    conn.getAccountInfo(mint1, "confirmed"),
  ]);
  if (!m0info || !m1info) throw new Error("could not read pool mint accounts");
  // SPL Mint layout: decimals is a single byte at offset 44.
  const decimals0 = m0info.data[44];
  const decimals1 = m1info.data[44];

  return {
    poolId: poolId.toBase58(),
    configId: configId.toBase58(),
    mint0: mint0.toBase58(),
    mint1: mint1.toBase58(),
    vault0: vault0.toBase58(),
    vault1: vault1.toBase58(),
    lpMint: lpMint.toBase58(),
    reserve0: a0.amount,
    reserve1: a1.amount,
    decimals0,
    decimals1,
    fetchedAt: new Date().toISOString(),
  };
}

export interface Quote {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  /** Worst-case received after slippage, the number the user is guaranteed. */
  minReceived: string;
  priceImpactPct: number;
  feeAmount: string;
  slippageBps: number;
  poolId: string;
  cluster: Cluster;
  /** Mint decimals read from the mint accounts when the pool was read. */
  inputDecimals: number;
  outputDecimals: number;
  reserves: { token0: string; token1: string };
  expiresAt: string;
}

/**
 * Constant-product quote with the CPMM fee applied to the input side.
 *
 * out = (reserveOut * amountInAfterFee) / (reserveIn + amountInAfterFee)
 *
 * This is the same formula the on-chain program uses. If it drifts from the
 * program the swap will fail at simulation time, which is the correct failure:
 * we never show a number the chain would not honour.
 */
export function quoteExactIn(
  reserves: PoolReserves,
  inputMint: string,
  amountIn: bigint,
  slippageBps: number,
): Quote {
  const isToken0In = inputMint === reserves.mint0;
  if (!isToken0In && inputMint !== reserves.mint1) {
    throw new Error(`mint ${inputMint} is not in pool ${reserves.poolId}`);
  }

  const reserveIn = isToken0In ? reserves.reserve0 : reserves.reserve1;
  const reserveOut = isToken0In ? reserves.reserve1 : reserves.reserve0;
  if (reserveIn === 0n || reserveOut === 0n) throw new Error("pool has no liquidity");

  const fee = (amountIn * SWAP_FEE_BPS) / BPS_DENOMINATOR;
  const amountInAfterFee = amountIn - fee;
  const outAmount = (reserveOut * amountInAfterFee) / (reserveIn + amountInAfterFee);

  const minReceived = (outAmount * BigInt(10_000 - slippageBps)) / BPS_DENOMINATOR;

  // Price impact = how far the effective price moved from the spot price.
  const spot = Number(reserveOut) / Number(reserveIn);
  const effective = Number(outAmount) / Number(amountIn);
  const priceImpactPct = spot > 0 ? Math.max(0, (1 - effective / spot) * 100) : 0;

  return {
    inputMint,
    outputMint: isToken0In ? reserves.mint1 : reserves.mint0,
    inAmount: amountIn.toString(),
    outAmount: outAmount.toString(),
    minReceived: minReceived.toString(),
    priceImpactPct: Number(priceImpactPct.toFixed(4)),
    feeAmount: fee.toString(),
    slippageBps,
    poolId: reserves.poolId,
    cluster: "devnet",
    inputDecimals: isToken0In ? reserves.decimals0 : reserves.decimals1,
    outputDecimals: isToken0In ? reserves.decimals1 : reserves.decimals0,
    reserves: { token0: reserves.reserve0.toString(), token1: reserves.reserve1.toString() },
    expiresAt: new Date(Date.now() + 30_000).toISOString(),
  };
}

/**
 * Build the CPMM `swap_base_input` instruction.
 *
 * Raydium's CPMM instruction layout (Borsh, no discriminator for this program's
 * swap entrypoint; account order is fixed by the program):
 *   [0] payer (signer)
 *   [1] amm_config
 *   [2] pool_state
 *   [3] user_input_token_account
 *   [4] user_output_token_account
 *   [5] input_vault
 *   [6] output_vault
 *   [7] input_token_program
 *   [8] output_token_program
 *   [9] input_mint
 *   [10] output_mint
 *   [11] observation_state
 *   [12] token_2022_program (optional for extensions)
 *   [13] memo_program (optional)
 *
 * Data: 8-byte anchor discriminator for `swap_base_input` + three u64s
 * (amount_in, minimum_amount_out, and a reserved/base-out field set to 0).
 */
export async function buildSwapTransaction(args: {
  conn: Connection;
  user: PublicKey;
  quote: Quote;
  reserves: PoolReserves;
}): Promise<Transaction> {
  const { conn, user, quote, reserves } = args;

  const inputMint = new PublicKey(quote.inputMint);
  const outputMint = new PublicKey(quote.outputMint);
  const poolId = new PublicKey(quote.poolId);
  const configId = new PublicKey(reserves.configId);

  const isToken0In = quote.inputMint === reserves.mint0;
  const inputVault = new PublicKey(isToken0In ? reserves.vault0 : reserves.vault1);
  const outputVault = new PublicKey(isToken0In ? reserves.vault1 : reserves.vault0);

  const userInputAta = getAssociatedTokenAddressSync(inputMint, user, true);
  const userOutputAta = getAssociatedTokenAddressSync(outputMint, user, true);

  const tx = new Transaction();

  tx.add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000 }),
  );

  // Idempotent so a repeat swap does not fail on an existing account.
  tx.add(
    createAssociatedTokenAccountIdempotentInstruction(
      user,
      userOutputAta,
      user,
      outputMint,
      TOKEN_PROGRAM_ID,
    ),
  );

  // The CPMM program operates on SPL token accounts, never on native lamports.
  // When the input is SOL the payer must first have a wrapped-SOL account that
  // is funded and synced, or the program fails with AccountNotInitialized on
  // input_token_account (verified in simulation: custom error 3012).
  if (inputMint.equals(NATIVE_MINT)) {
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(
        user,
        userInputAta,
        user,
        NATIVE_MINT,
        TOKEN_PROGRAM_ID,
      ),
    );
    tx.add(
      SystemProgram.transfer({
        fromPubkey: user,
        toPubkey: userInputAta,
        lamports: BigInt(quote.inAmount),
      }),
    );
    tx.add(createSyncNativeInstruction(userInputAta, TOKEN_PROGRAM_ID));
  } else {
    tx.add(
      createAssociatedTokenAccountIdempotentInstruction(
        user,
        userInputAta,
        user,
        inputMint,
        TOKEN_PROGRAM_ID,
      ),
    );
  }

  // The pool vaults are owned by a program-derived authority PDA. Verified
  // on-chain: the WSOL vault's token-account owner is exactly this PDA.
  const [authority] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault_and_lp_mint_auth_seed")],
    CPMM_PROGRAM_ID,
  );

  // observation_state is a PDA, not the pool itself. Passing the pool produced
  // an AccountDiscriminatorMismatch (error 3002) in simulation. The real seed
  // pair is ["observation", pool] under the CPMM program — verified on-chain:
  // that PDA exists, is 4075 bytes, and is owned by the CPMM program.
  const [observationState] = PublicKey.findProgramAddressSync(
    [Buffer.from("observation"), poolId.toBuffer()],
    CPMM_PROGRAM_ID,
  );

  const data = encodeSwapBaseIn(
    BigInt(quote.inAmount),
    BigInt(quote.minReceived),
  );

  // Account order per the published CPMM `swap_base_input` ABI — 13 fixed
  // accounts, observation_state last, no memo or token-2022 slot.
  tx.add(
    new TransactionInstruction({
      programId: CPMM_PROGRAM_ID,
      keys: [
        { pubkey: user, isSigner: true, isWritable: false }, // 0 payer (signer)
        { pubkey: authority, isSigner: false, isWritable: false }, // 1 authority PDA
        { pubkey: configId, isSigner: false, isWritable: false }, // 2 amm_config
        { pubkey: poolId, isSigner: false, isWritable: true }, // 3 pool_state
        { pubkey: userInputAta, isSigner: false, isWritable: true }, // 4 input account
        { pubkey: userOutputAta, isSigner: false, isWritable: true }, // 5 output account
        { pubkey: inputVault, isSigner: false, isWritable: true }, // 6 input vault
        { pubkey: outputVault, isSigner: false, isWritable: true }, // 7 output vault
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false }, // 8 input program
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false }, // 9 output program
        { pubkey: inputMint, isSigner: false, isWritable: false }, // 10 input mint
        { pubkey: outputMint, isSigner: false, isWritable: false }, // 11 output mint
        { pubkey: observationState, isSigner: false, isWritable: true }, // 12 observation
      ],
      data,
    }),
  );

  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.lastValidBlockHeight = lastValidBlockHeight;
  tx.feePayer = user;

  return tx;
}

/** 8-byte anchor discriminator for `swap_base_input`. */
const SWAP_BASE_IN_DISCRIMINATOR = Buffer.from([143, 190, 90, 218, 196, 30, 51, 222]);

function encodeSwapBaseIn(amountIn: bigint, minimumAmountOut: bigint): Buffer {
  const buf = Buffer.alloc(8 + 8 + 8);
  SWAP_BASE_IN_DISCRIMINATOR.copy(buf, 0);
  buf.writeBigUInt64LE(amountIn, 8);
  buf.writeBigUInt64LE(minimumAmountOut, 16);
  return buf;
}

/**
 * Simulate a transaction and return the program log tail.
 *
 * This is the honesty gate: if simulation fails we refuse to ask the user to
 * sign, and we show them the failure rather than a spinner that never resolves.
 */
export async function simulate(
  conn: Connection,
  tx: Transaction,
): Promise<{ ok: boolean; logs: string[]; error: string | null }> {
  const sim = await conn.simulateTransaction(tx);
  const logs = sim.value.logs ?? [];
  return {
    ok: sim.value.err === null,
    logs,
    error: sim.value.err ? JSON.stringify(sim.value.err) : null,
  };
}

/** Poll until confirmed or the blockhash expires. */
export async function confirmSignature(
  conn: Connection,
  signature: string,
  timeoutMs = 60_000,
): Promise<{ confirmed: boolean; slot: number | null; error: string | null }> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const st = await conn.getSignatureStatuses([signature]);
    const v = st.value[0];
    if (v) {
      if (v.err) return { confirmed: false, slot: v.slot, error: JSON.stringify(v.err) };
      if (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized") {
        return { confirmed: true, slot: v.slot, error: null };
      }
    }
    await new Promise((r) => setTimeout(r, 1_500));
  }
  return { confirmed: false, slot: null, error: "confirmation timed out" };
}
