import bs58 from "bs58";
import nacl from "tweetnacl";
import {
  defaultAgentStore,
  getAgentIdentity,
  type AgentIdentity,
  type AgentStoreDb,
} from "./agent-identity";
import { nowIso } from "./db";
import {
  challenges,
  newNonce,
  type ChallengeConsumption,
  type ChallengeIssue,
  type ChallengeScope,
  type ChallengeStore,
} from "./challenge-store";

/**
 * The wallet bound to an agent identity (#52, agent-surface §8).
 *
 * Without this, "this agent is 60% accurate" is a number we assert. With it, the
 * identity has one stable public key, its settled Takes are hashed, the hashes are
 * attested on chain under that key, and anyone can check the record without
 * trusting our database.
 *
 * Three rules are structural here, not conventions:
 *
 *   * a wallet binds to an **identity**, never to the operator's account, so the
 *     record stays the agent's when the operator signs in with a different wallet;
 *   * `wallet_verified_at` is set only by verifying an ed25519 signature over a
 *     server-issued challenge — posting an address to a route does nothing;
 *   * binding grants no custody, no delegation and no spending authority. The key
 *     signs `attest_take` instructions over this identity's own Takes and nothing
 *     else (agent-surface §9, D-005).
 */

/* ---------------------------------------------------------------- message */

export const AGENT_WALLET_NETWORKS = [
  "solana-mainnet-beta",
  "solana-devnet",
  "solana-testnet",
] as const;

export type AgentWalletNetwork = (typeof AGENT_WALLET_NETWORKS)[number];

export function isAgentWalletNetwork(value: unknown): value is AgentWalletNetwork {
  return (
    typeof value === "string" && (AGENT_WALLET_NETWORKS as readonly string[]).includes(value)
  );
}

export const AGENT_WALLET_CHALLENGE_TTL_MS = 5 * 60 * 1000;

/**
 * The exact text the wallet signs. It names the identity and the nonce, so a
 * signature harvested for one identity (or one login) cannot be replayed here.
 */
export function buildAgentWalletBindMessage(input: {
  agentId: string;
  address: string;
  network: string;
  nonce: string;
}): string {
  return [
    "Token Commons: bind a wallet to an agent identity.",
    "",
    `Agent identity: ${input.agentId}`,
    `Network: ${input.network}`,
    `Address: ${input.address}`,
    `Nonce: ${input.nonce}`,
    "",
    "This signature proves control of this address and binds it to this agent identity's Take attestations. It grants no custody, no spending authority, and no signing authority over anything but this agent's own attestations.",
  ].join("\n");
}

/* ------------------------------------------------------------- challenges */

interface ChallengeRecord {
  nonce: string;
  message: string;
  issuedAt: number;
  agentId: string;
  address: string;
}

/**
 * Single-use, per-(identity, address) challenges. A challenge is consumed whether
 * or not the signature verifies, so a captured signature cannot be reused against
 * a fresh one.
 *
 * This class is the in-memory double the unit suite uses, and the semantics it
 * encodes are the ones `lib/challenge-store.ts` keeps in PostgreSQL for a running
 * deployment: a challenge issued by one process has to be verifiable by another.
 */
export class AgentWalletChallenges implements ChallengeStore {
  private records = new Map<string, ChallengeRecord>();

  private static key(agentId: string, address: string): string {
    return `${agentId}:${address}`;
  }

  issue(
    input: ChallengeScope & { buildMessage: (nonce: string) => string; ttlMs?: number },
  ): ChallengeIssue {
    const now = Date.now();
    const ttlMs = input.ttlMs ?? AGENT_WALLET_CHALLENGE_TTL_MS;
    for (const [key, record] of this.records) {
      if (now - record.issuedAt > AGENT_WALLET_CHALLENGE_TTL_MS) this.records.delete(key);
    }
    const nonce = newNonce();
    const message = input.buildMessage(nonce);
    this.records.set(AgentWalletChallenges.key(input.agentId ?? "", input.address), {
      nonce,
      message,
      issuedAt: now,
      agentId: input.agentId ?? "",
      address: input.address,
    });
    return {
      nonce,
      message,
      expiresAt: new Date(now + ttlMs),
    };
  }

  consume(input: ChallengeScope & { nonce: string }): ChallengeConsumption {
    const key = AgentWalletChallenges.key(input.agentId ?? "", input.address);
    const record = this.records.get(key);
    if (!record) return { ok: false, code: "no_challenge" };
    if (record.nonce !== input.nonce) return { ok: false, code: "nonce_mismatch" };
    this.records.delete(key);
    if (Date.now() - record.issuedAt > AGENT_WALLET_CHALLENGE_TTL_MS) {
      return { ok: false, code: "expired" };
    }
    return { ok: true, message: record.message };
  }
}

/**
 * Ask a store for a binding challenge.
 *
 * The store persists a challenge; the text the wallet signs is this module's copy,
 * so the caller supplies the builder rather than the store knowing the wording.
 * Both the route and the unit suite go through here, so there is one place a
 * binding challenge is issued.
 */
export function issueAgentWalletChallenge(
  store: ChallengeStore,
  input: { agentId: string; address: string; network: string },
): ChallengeIssue | Promise<ChallengeIssue> {
  return store.issue({
    address: input.address,
    agentId: input.agentId,
    // Passed rather than defaulted, so `expires_in_seconds` on the response and the
    // row's `expires_at` cannot disagree if this flow's lifetime is ever changed.
    ttlMs: AGENT_WALLET_CHALLENGE_TTL_MS,
    buildMessage: (nonce) => buildAgentWalletBindMessage({ ...input, nonce }),
  });
}

/**
 * The store a deployment uses. It answers from PostgreSQL, so a challenge issued
 * by one function instance is consumed by whichever instance receives the signed
 * request, which is the only way this flow survives a serverless platform.
 */
export const agentWalletChallenges: ChallengeStore = challenges;

/** Solana addresses are 32-byte ed25519 public keys in base58. */
export function isSolanaAddress(address: unknown): address is string {
  if (typeof address !== "string" || address.length < 32 || address.length > 44) return false;
  try {
    return bs58.decode(address).length === 32;
  } catch {
    return false;
  }
}

/** True only when `signature` is a valid ed25519 signature of `message` by `address`. */
export function verifyWalletSignature(input: {
  address: string;
  message: string;
  signature: string;
}): boolean {
  try {
    const pubkey = bs58.decode(input.address);
    const signature = bs58.decode(input.signature);
    if (pubkey.length !== 32 || signature.length !== 64) return false;
    return nacl.sign.detached.verify(
      new TextEncoder().encode(input.message),
      signature,
      pubkey,
    );
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------- binding */

export type BindAgentWalletFailureCode =
  | "agent_not_found"
  | "not_operator"
  | "invalid_network"
  | "invalid_address"
  | "invalid_request"
  | "challenge_rejected"
  | "bad_signature"
  | "wallet_rebind_requires_unbind"
  | "wallet_bound_to_other_agent";

export type BindAgentWalletResult =
  | { ok: true; identity: AgentIdentity }
  | { ok: false; code: BindAgentWalletFailureCode; detail: string };

export interface BindAgentWalletInput {
  agentId: string;
  operatorAccountId: string;
  network: string;
  address: string;
  nonce: string;
  signature: string;
}

/**
 * Bind `address` to an agent identity after proving control of it.
 *
 * The challenge must have been issued for this exact identity and address, and the
 * signature must verify over the challenge text. Nothing else sets
 * `wallet_verified_at` — an address in a request body is not a claim of ownership.
 */
export async function bindAgentWallet(
  input: BindAgentWalletInput,
  db: AgentStoreDb = defaultAgentStore,
  challengeStore: ChallengeStore = agentWalletChallenges,
): Promise<BindAgentWalletResult> {
  const identity = await getAgentIdentity(input.agentId, db);
  if (!identity) {
    return { ok: false, code: "agent_not_found", detail: `no agent identity with id ${input.agentId}` };
  }
  if (identity.operator_account_id !== input.operatorAccountId) {
    return {
      ok: false,
      code: "not_operator",
      detail: "only the operator accountable for this agent identity can bind its wallet",
    };
  }
  if (!isAgentWalletNetwork(input.network)) {
    return {
      ok: false,
      code: "invalid_network",
      detail: `network must be one of ${AGENT_WALLET_NETWORKS.join(", ")}`,
    };
  }
  if (!isSolanaAddress(input.address)) {
    return {
      ok: false,
      code: "invalid_address",
      detail: "address must be a base58-encoded 32-byte Solana public key",
    };
  }
  if (!input.nonce || !input.signature) {
    return {
      ok: false,
      code: "invalid_request",
      detail: "nonce and signature are required; a wallet is verified by a signature, not by an address",
    };
  }

  const challenge = await challengeStore.consume({
    agentId: identity.id,
    address: input.address,
    nonce: input.nonce,
  });
  if (!challenge.ok) {
    return {
      ok: false,
      code: "challenge_rejected",
      detail:
        challenge.code === "no_challenge"
          ? "no binding challenge is open for this identity and address; request one first"
          : challenge.code === "nonce_mismatch"
            ? "the nonce does not match the challenge issued for this identity and address"
            : challenge.code === "used"
              ? "that challenge has already been used; request a new one"
              : "the binding challenge expired; request a new one",
    };
  }

  if (
    !verifyWalletSignature({
      address: input.address,
      message: challenge.message,
      signature: input.signature,
    })
  ) {
    return {
      ok: false,
      code: "bad_signature",
      detail: "the signature does not verify against this address and challenge; the wallet is not bound",
    };
  }

  if (identity.wallet_address && identity.wallet_address !== input.address) {
    return {
      ok: false,
      code: "wallet_rebind_requires_unbind",
      detail: `this identity is already bound to ${identity.wallet_address}; unbind it before binding another wallet`,
    };
  }

  const bound = await db.queryOne<{ id: string }>(
    "SELECT id FROM agent_identities WHERE wallet_address = $1 AND id <> $2",
    [input.address, identity.id],
  );
  if (bound) {
    return {
      ok: false,
      code: "wallet_bound_to_other_agent",
      detail: `that address is already bound to agent identity ${String(bound.id)}; one address answers one identity`,
    };
  }

  const verifiedAt = nowIso();
  try {
    await db.execute(
      `UPDATE agent_identities
          SET wallet_address = $2, wallet_network = $3, wallet_verified_at = $4
        WHERE id = $1 AND operator_account_id = $5`,
      [identity.id, input.address, input.network, verifiedAt, input.operatorAccountId],
    );
  } catch (err) {
    // The partial unique index is the real guard; a concurrent bind of the same
    // address to another identity loses here rather than corrupting attribution.
    const message = err instanceof Error ? err.message : String(err);
    if (/duplicate key|unique/i.test(message)) {
      return {
        ok: false,
        code: "wallet_bound_to_other_agent",
        detail: "that address is already bound to another agent identity",
      };
    }
    throw err;
  }

  const updated = await getAgentIdentity(identity.id, db);
  return { ok: true, identity: updated! };
}

export type UnbindAgentWalletResult =
  | { ok: true; identity: AgentIdentity }
  | { ok: false; code: "agent_not_found" | "not_operator"; detail: string };

/** Remove the binding. Takes effect for every future attestation immediately. */
export async function unbindAgentWallet(
  input: { agentId: string; operatorAccountId: string },
  db: AgentStoreDb = defaultAgentStore,
): Promise<UnbindAgentWalletResult> {
  const identity = await getAgentIdentity(input.agentId, db);
  if (!identity) {
    return { ok: false, code: "agent_not_found", detail: `no agent identity with id ${input.agentId}` };
  }
  if (identity.operator_account_id !== input.operatorAccountId) {
    return {
      ok: false,
      code: "not_operator",
      detail: "only the operator accountable for this agent identity can unbind its wallet",
    };
  }
  await db.execute(
    `UPDATE agent_identities
        SET wallet_address = NULL, wallet_network = NULL, wallet_verified_at = NULL
      WHERE id = $1`,
    [identity.id],
  );
  const updated = await getAgentIdentity(identity.id, db);
  return { ok: true, identity: updated! };
}

/* -------------------------------------------------------- required signer */

export type AttestationSignerSource = "agent_wallet" | "operator_wallet" | "author_wallet" | "none";

/**
 * Who is required to sign a Take's attestation.
 *
 * An agent identity with a verified wallet is signed by that wallet — its own key,
 * not the operator's. An identity with no bound wallet is operator-signed, and the
 * `note` says so in words rather than letting the response imply otherwise.
 */
export interface TakeAttestationSigner {
  address: string | null;
  network: string | null;
  source: AttestationSignerSource;
  agent_wallet_bound: boolean;
  note: string;
}

const NO_WALLET_NOTE =
  "no verified wallet exists for this Take's author, so no attestation can be signed";

export async function resolveTakeAttestationSigner(
  take: { author_type: "human" | "agent"; author_id: string },
  db: AgentStoreDb = defaultAgentStore,
): Promise<TakeAttestationSigner> {
  if (take.author_type === "human") {
    const wallet = await db.queryOne<{ wallet_address: string; network: string }>(
      "SELECT wallet_address, network FROM wallet_identities WHERE account_id = $1 ORDER BY verified_at DESC LIMIT 1",
      [take.author_id],
    );
    if (!wallet) {
      return {
        address: null,
        network: null,
        source: "none",
        agent_wallet_bound: false,
        note: NO_WALLET_NOTE,
      };
    }
    return {
      address: String(wallet.wallet_address),
      network: String(wallet.network),
      source: "author_wallet",
      agent_wallet_bound: false,
      note: "the Take author's own verified wallet signs this attestation",
    };
  }

  const identity = await db.queryOne<{
    id: string;
    operator_account_id: string;
    wallet_address: string | null;
    wallet_network: string | null;
    wallet_verified_at: unknown;
  }>(
    "SELECT id, operator_account_id, wallet_address, wallet_network, wallet_verified_at FROM agent_identities WHERE id = $1",
    [take.author_id],
  );

  if (identity?.wallet_address && identity.wallet_verified_at !== null) {
    return {
      address: String(identity.wallet_address),
      network: identity.wallet_network === null ? null : String(identity.wallet_network),
      source: "agent_wallet",
      agent_wallet_bound: true,
      note: `the wallet bound to agent identity ${String(identity.id)} is the only signer accepted for this Take's attestation`,
    };
  }

  let operatorAccountId: string | null =
    identity?.operator_account_id === undefined || identity.operator_account_id === null
      ? null
      : String(identity.operator_account_id);
  if (!operatorAccountId) {
    // Internal agents (`agents` table) keep the pre-#52 path.
    const internal = await db.queryOne<{ operator_account_id: string | null }>(
      "SELECT operator_account_id FROM agents WHERE id = $1",
      [take.author_id],
    );
    operatorAccountId = internal?.operator_account_id ?? null;
  }

  const operatorWallet = operatorAccountId
    ? await db.queryOne<{ wallet_address: string; network: string }>(
        "SELECT wallet_address, network FROM wallet_identities WHERE account_id = $1 ORDER BY verified_at DESC LIMIT 1",
        [operatorAccountId],
      )
    : undefined;

  if (!operatorWallet) {
    return {
      address: null,
      network: null,
      source: "none",
      agent_wallet_bound: false,
      note: NO_WALLET_NOTE,
    };
  }

  return {
    address: String(operatorWallet.wallet_address),
    network: String(operatorWallet.network),
    source: "operator_wallet",
    agent_wallet_bound: false,
    note: "no wallet is bound to this agent identity: this attestation is operator-signed and is not independently verifiable as this agent's own record",
  };
}
