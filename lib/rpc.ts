/**
 * Minimal Solana JSON-RPC client.
 *
 * Only the read calls the token feed needs: mint account state and supply.
 * Nothing here signs, sends, or holds a key.
 *
 * The public endpoint rate-limits aggressively (HTTP 429) and occasionally
 * rejects a request outright, so every call retries with backoff and reports
 * failure as failure instead of a fabricated value.
 */

const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";

export class RpcError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

function endpoint(): string {
  return process.env.SOLANA_MAINNET_RPC_URL ?? DEFAULT_RPC;
}

async function call<T>(method: string, params: unknown[], attempts = 3): Promise<T> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * 2 ** attempt));
    let res: Response;
    try {
      res = await fetch(endpoint(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        cache: "no-store",
        signal: AbortSignal.timeout(12_000),
      });
    } catch (err) {
      lastError = err;
      continue;
    }
    if (res.status === 429) {
      lastError = new RpcError(`${method} rate-limited`, 429);
      continue;
    }
    if (!res.ok) {
      lastError = new RpcError(`${method} -> ${res.status}`, res.status);
      continue;
    }
    const json = (await res.json()) as { result?: T; error?: { message?: string } };
    if (json.error) throw new RpcError(`${method}: ${json.error.message ?? "rpc error"}`);
    if (json.result !== undefined) return json.result;
    lastError = new RpcError(`${method}: empty result`);
  }

  const message = lastError instanceof Error ? lastError.message : String(lastError);
  throw new RpcError(message, lastError instanceof RpcError ? lastError.status : undefined);
}

export interface MintAccountState {
  address: string;
  decimals: number | null;
  supply: string | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  slot: number;
}

/**
 * Read the parsed mint account. `mintAuthority: null` is a verifiable claim:
 * no new tokens can be minted for this mint.
 */
export async function getMintAccount(address: string): Promise<MintAccountState> {
  const result = await call<{
    context?: { slot?: number };
    value?: {
      data?: {
        parsed?: {
          info?: {
            decimals?: number;
            supply?: string;
            mintAuthority?: string | null;
            freezeAuthority?: string | null;
          };
        };
      };
    };
  }>("getAccountInfo", [address, { encoding: "jsonParsed" }]);

  const info = result?.value?.data?.parsed?.info;
  if (!info) throw new RpcError(`mint ${address} is not a parsed token mint`);

  return {
    address,
    decimals: info.decimals ?? null,
    supply: info.supply ?? null,
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority: info.freezeAuthority ?? null,
    slot: result.context?.slot ?? 0,
  };
}

/** lamports -> UI amount using the mint's decimals, as a decimal string. */
export function uiAmount(raw: string | null, decimals: number | null): number | null {
  if (raw === null || decimals === null) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return n / 10 ** decimals;
}
