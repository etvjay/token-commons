import { randomBytes } from "node:crypto";
import bs58 from "bs58";
import { execute, queryOne } from "./db";

/**
 * Where a wallet challenge is issued and consumed.
 *
 * A challenge is short lived and single use, and it has to be visible to whichever
 * process verifies it. That is why it lives in PostgreSQL rather than in a `Map`:
 * a serverless platform runs many short lived instances, and a nonce issued by one
 * is invisible to the next, so a sign-in would fail with "no nonce" on a retry that
 * happened to land elsewhere. One store serves both deployments and both flows,
 * because a sign-in challenge and an agent wallet binding challenge are the same
 * object with a different scope (`agent_id` is null for the first).
 *
 * Three properties, and each one is tested:
 *
 *   - **One live challenge per scope.** Issuing replaces whatever the same address
 *     (and agent identity, if any) already had, so a wallet can hold one open
 *     signature request rather than a pile of them.
 *   - **Consumed on attempt, not on success.** A signature that fails to verify
 *     burns the nonce, so a captured signature cannot be retried against it. The
 *     update that marks it used is conditional, which is what makes that hold when
 *     two instances verify the same nonce at once.
 *   - **Expiry is the database's clock.** The expiry timestamp is computed by
 *     PostgreSQL, not by the function, so a host whose clock drifts cannot extend
 *     or shorten a challenge.
 */

export const CHALLENGE_TTL_MS = 5 * 60 * 1000;

export interface ChallengeScope {
  address: string;
  /** The agent identity a binding challenge belongs to. Null for a sign-in challenge. */
  agentId: string | null;
}

export type ChallengeFailure = "no_challenge" | "nonce_mismatch" | "expired" | "used";

export interface ChallengeIssue {
  nonce: string;
  message: string;
  expiresAt: Date;
}

export type ChallengeConsumption = { ok: true; message: string } | { ok: false; code: ChallengeFailure };

/**
 * The contract, written to allow a synchronous answer.
 *
 * The PostgreSQL store is asynchronous because every operation is a round trip.
 * The in-memory double the unit suite uses answers immediately, and `await` on a
 * plain value is no different from `await` on a promise, so both satisfy one type
 * and the callers have one shape to handle.
 */
export interface ChallengeStore {
  issue(
    input: ChallengeScope & { buildMessage: (nonce: string) => string; ttlMs?: number },
  ): ChallengeIssue | Promise<ChallengeIssue>;
  consume(input: ChallengeScope & { nonce: string }): ChallengeConsumption | Promise<ChallengeConsumption>;
}

/** 128 random bits, base58, so a nonce is short enough to sign by eye and long enough not to guess. */
export function newNonce(): string {
  return bs58.encode(randomBytes(16));
}

/**
 * The store the app uses.
 *
 * `agent_id IS NOT DISTINCT FROM $2` rather than `= $2` is what lets one function
 * serve a null scope: `= NULL` is never true in SQL, so a sign-in challenge would
 * silently never match its own row.
 */
export class PostgresChallenges implements ChallengeStore {
  async issue(input: ChallengeScope & { buildMessage: (nonce: string) => string; ttlMs?: number }): Promise<ChallengeIssue> {
    const nonce = newNonce();
    const message = input.buildMessage(nonce);
    const ttlMs = input.ttlMs ?? CHALLENGE_TTL_MS;

    // Collect expired rows here rather than on a timer: nothing in this app runs
    // between requests on a serverless platform, so a timer would never fire.
    await execute(
      `DELETE FROM nonces
        WHERE expires_at <= now()
           OR (wallet_address = $1 AND agent_id IS NOT DISTINCT FROM $2)`,
      [input.address, input.agentId],
    );
    const row = await queryOne<{ expires_at: Date }>(
      `INSERT INTO nonces (nonce, wallet_address, message, expires_at, agent_id)
       VALUES ($1, $2, $3, now() + make_interval(secs => $4), $5)
       RETURNING expires_at`,
      [nonce, input.address, message, ttlMs / 1000, input.agentId],
    );
    return { nonce, message, expiresAt: row?.expires_at ?? new Date(Date.now() + ttlMs) };
  }

  async consume(input: ChallengeScope & { nonce: string }): Promise<ChallengeConsumption> {
    // One statement both reads the challenge and marks it used, so two instances
    // racing on the same nonce cannot both succeed: the second finds `used_at` set
    // and its update matches no row.
    const row = await queryOne<{ message: string; expired: boolean }>(
      `UPDATE nonces SET used_at = now()
        WHERE nonce = $1
          AND wallet_address = $2
          AND agent_id IS NOT DISTINCT FROM $3
          AND used_at IS NULL
        RETURNING message, expires_at <= now() AS expired`,
      [input.nonce, input.address, input.agentId],
    );
    if (row) {
      return row.expired ? { ok: false, code: "expired" } : { ok: true, message: row.message };
    }

    // Nothing was consumed. Say which of the reasons it was, because a caller
    // asking for a new challenge and a caller who signed the wrong text need
    // different answers.
    const known = await queryOne<{ used_at: Date | null }>(
      `SELECT used_at FROM nonces
        WHERE nonce = $1 AND wallet_address = $2 AND agent_id IS NOT DISTINCT FROM $3`,
      [input.nonce, input.address, input.agentId],
    );
    if (known) return { ok: false, code: "used" };

    // A nonce that exists for this address under a different scope is not a
    // mismatch: nothing was ever issued for this scope with that nonce, and saying
    // "wrong nonce" would send the caller looking for a challenge that cannot exist.
    const otherScope = await queryOne<{ x: number }>(
      "SELECT 1 AS x FROM nonces WHERE nonce = $1 AND wallet_address = $2",
      [input.nonce, input.address],
    );
    if (otherScope) return { ok: false, code: "no_challenge" };

    const open = await queryOne<{ x: number }>(
      `SELECT 1 AS x FROM nonces
        WHERE wallet_address = $1 AND agent_id IS NOT DISTINCT FROM $2 AND used_at IS NULL`,
      [input.address, input.agentId],
    );
    return { ok: false, code: open ? "nonce_mismatch" : "no_challenge" };
  }
}

export const challenges: ChallengeStore = new PostgresChallenges();
