import {
  defaultPoolLedgerDeps,
  deposit,
  type PoolLedgerDeps,
} from "./pool-ledger";
import { NOTIONAL_LABEL } from "./pool-view";

/**
 * The deposit request, as the API answers it (#64).
 *
 * The route does three things and no more: authenticate, parse, and hand the request to
 * `deposit()` in `lib/pool-ledger.ts`. This module owns the mapping from the ledger's
 * outcomes to HTTP, so the refusal after the cutoff is testable without a browser or a
 * session cookie — the ledger decides, the route reports, and neither can accept a
 * deposit the other would refuse.
 *
 * No branch here builds, signs or submits anything: a "deposit" is a row in an append-only
 * notional ledger, and every response says so in words.
 */

export interface DepositRequest {
  takeId: string;
  accountId: string;
  body: unknown;
}

export interface DepositResponse {
  status: number;
  body: Record<string, unknown>;
}

function readField(body: unknown, key: string): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return undefined;
  return (body as Record<string, unknown>)[key];
}

export async function requestDeposit(
  request: DepositRequest,
  deps: PoolLedgerDeps = defaultPoolLedgerDeps,
): Promise<DepositResponse> {
  const side = readField(request.body, "side");
  const amount = readField(request.body, "amount");

  if (typeof side !== "string" || (typeof amount !== "string" && typeof amount !== "number")) {
    return {
      status: 400,
      body: {
        ok: false,
        code: "invalid_request",
        error: 'a deposit needs { "side": "yes" | "no", "amount": "<decimal>" }',
      },
    };
  }

  const outcome = await deposit({ takeId: request.takeId, accountId: request.accountId, side, amount }, deps);

  if (!outcome.ok) {
    if (outcome.code === "take_not_found") {
      return { status: 404, body: { ok: false, code: outcome.code, error: "unknown take" } };
    }
    if (outcome.code === "deposits_closed") {
      return {
        status: 409,
        body: {
          ok: false,
          code: outcome.code,
          error: `deposits closed at ${outcome.closedAt}; this pool takes no stake after that instant`,
          closedAt: outcome.closedAt,
          horizonAt: outcome.horizonAt,
          notional: NOTIONAL_LABEL,
        },
      };
    }
    return {
      status: 400,
      body: { ok: false, code: outcome.code, error: outcome.detail },
    };
  }

  return {
    status: 201,
    body: {
      ok: true,
      deposit: outcome.deposit,
      pool: outcome.pool,
      acceptedAt: outcome.acceptedAt,
      cutoffAt: outcome.cutoffAt,
      notional: NOTIONAL_LABEL,
      note: "Notional deposit recorded. No funds were held or transferred, and no transaction exists.",
    },
  };
}
