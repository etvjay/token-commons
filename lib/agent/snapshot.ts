import type { MarketSnapshotPayload } from "../coingecko";
import { CITABLE_FIELDS, type CitableField } from "./types";

/**
 * The bounded view of one stored snapshot.
 *
 * The agent sees this object and nothing else: no other token, no other
 * snapshot, no live endpoint, no web. What is not here cannot be claimed.
 */

export interface BoundedSnapshot {
  snapshotId: string;
  tokenId: string;
  symbol: string;
  name: string;
  network: string;
  address: string;
  provider: string;
  endpoint: string;
  observedAt: string | null;
  retrievedAt: string;
  /** Non-null numeric fields only. Absent means "not in the evidence". */
  numbers: Partial<Record<CitableField, number>>;
  strings: Record<string, string>;
}

const REQUIRED_NUMERIC: CitableField[] = [
  "current_price",
  "total_volume",
  "price_change_percentage_24h",
  "price_change_percentage_7d_in_currency",
];

/** Default policy. Env overrides exist so a deployment can tighten, never loosen. */
export const FRESHNESS_POLICY = {
  maxSnapshotAgeMs: Number(process.env.AGENT_MAX_SNAPSHOT_AGE_MS ?? 15 * 60_000),
  minVolumeUsd: Number(process.env.AGENT_MIN_VOLUME_USD ?? 100_000),
  required: REQUIRED_NUMERIC,
};

export type EvidenceVerdict = "ok" | "stale" | "thin" | "unavailable";

export interface EvidenceGrade {
  verdict: EvidenceVerdict;
  reason: string | null;
  ageMs: number | null;
  requiredMissing: CitableField[];
}

export function toBoundedSnapshot(args: {
  snapshotId: string;
  tokenId: string;
  symbol: string;
  name: string;
  network: string;
  address: string;
  provider: string;
  endpoint: string;
  observedAt: string | null;
  retrievedAt: string;
  payload: MarketSnapshotPayload | null;
}): BoundedSnapshot {
  const numbers: Partial<Record<CitableField, number>> = {};
  if (args.payload) {
    for (const field of CITABLE_FIELDS) {
      const raw = (args.payload as unknown as Record<string, unknown>)[field];
      if (typeof raw === "number" && Number.isFinite(raw)) numbers[field] = raw;
    }
  }
  const strings: Record<string, string> = {};
  if (args.payload?.id) strings.coingecko_id = String(args.payload.id);

  return {
    snapshotId: args.snapshotId,
    tokenId: args.tokenId,
    symbol: args.symbol,
    name: args.name,
    network: args.network,
    address: args.address,
    provider: args.provider,
    endpoint: args.endpoint,
    observedAt: args.observedAt,
    retrievedAt: args.retrievedAt,
    numbers,
    strings,
  };
}

/**
 * Grade whether this snapshot can support a directional claim.
 *
 * This is the product decision that abstention exists for: a stale read or a
 * bare one is not evidence, and a Take built on it would be a fabricated
 * market view wearing a citation. The gate runs before the model is called.
 */
export function gradeEvidence(
  snapshot: BoundedSnapshot,
  policy: typeof FRESHNESS_POLICY = FRESHNESS_POLICY,
  now: number = Date.now(),
): EvidenceGrade {
  const observed = snapshot.observedAt ? Date.parse(snapshot.observedAt) : NaN;
  const retrieved = Date.parse(snapshot.retrievedAt);
  const ages = [retrieved, observed].filter((t) => Number.isFinite(t)).map((t) => now - t);
  const ageMs = ages.length ? Math.max(...ages) : null;

  if (!Number.isFinite(retrieved)) {
    return {
      verdict: "unavailable",
      reason: "snapshot has no valid retrieval time, so its freshness cannot be established",
      ageMs: null,
      requiredMissing: [],
    };
  }

  const price = snapshot.numbers.current_price;
  if (price === undefined || !(price > 0)) {
    return {
      verdict: "thin",
      reason: "snapshot carries no usable current price; a market view cannot be built from it",
      ageMs,
      requiredMissing: ["current_price"],
    };
  }

  if (ageMs !== null && ageMs > policy.maxSnapshotAgeMs) {
    const mins = Math.round(ageMs / 60_000);
    return {
      verdict: "stale",
      reason: `snapshot is ${mins} minutes old (policy allows ${Math.round(
        policy.maxSnapshotAgeMs / 60_000,
      )}); a directional claim on a stale read is not evidence`,
      ageMs,
      requiredMissing: [],
    };
  }

  const requiredMissing = policy.required.filter((f) => snapshot.numbers[f] === undefined);
  if (requiredMissing.length > 0) {
    return {
      verdict: "thin",
      reason: `snapshot lacks ${requiredMissing.join(", ")}; without them there is no observable trend to claim`,
      ageMs,
      requiredMissing,
    };
  }

  const volume = snapshot.numbers.total_volume;
  if (volume !== undefined && volume < policy.minVolumeUsd) {
    return {
      verdict: "thin",
      reason: `24h volume of ${Math.round(volume)} USD is below the ${Math.round(
        policy.minVolumeUsd,
      )} USD floor; thin markets produce noise, not direction`,
      ageMs,
      requiredMissing: [],
    };
  }

  return { verdict: "ok", reason: null, ageMs, requiredMissing: [] };
}

/** Every numeric value the agent is permitted to state, in any rendering. */
export function allowedNumbersOf(snapshot: BoundedSnapshot): number[] {
  return Object.values(snapshot.numbers).filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v),
  );
}
