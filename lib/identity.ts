/**
 * What an identity is, in words and rules.
 *
 * PRODUCT §6: a wallet connection proves control of an address; it does not
 * publish a portfolio or a trade history. This module holds the two things a
 * person needs in order to decide whether to sign in and what their signature
 * puts on the record: the handle rules, and the exact list of what is disclosed
 * and what is not. Both are used by the onboarding screen and by `/wallet`, so
 * the two screens cannot drift into saying different things.
 *
 * Pure, and free of I/O, so the rules are tested directly rather than through a
 * form.
 */

/** The session cookie's lifetime. `lib/session.ts` takes its max-age from here. */
export const SESSION_MAX_AGE_DAYS = 30;

export const HANDLE_MIN = 3;
export const HANDLE_MAX = 24;

/**
 * Names that would read as the platform speaking. The reason is not uniqueness
 * (two accounts may choose the same handle, and the address is what identifies
 * an author) but impersonation of the product or a role inside it.
 */
const RESERVED_HANDLES = new Set([
  "admin",
  "administrator",
  "tokencommons",
  "token-commons",
  "commons",
  "support",
  "official",
  "moderator",
  "mod",
  "staff",
  "team",
  "system",
  "root",
  "token",
]);

export type HandleCheck = { ok: true; value: string } | { ok: false; message: string };

/** Trim only. Case is the person's choice; the address is still the identity. */
export function normalizeHandle(input: unknown): string {
  return typeof input === "string" ? input.trim() : "";
}

/**
 * A handle is a label, so the rules are about reading and impersonation, not
 * about availability.
 */
export function validateHandle(input: unknown): HandleCheck {
  const value = normalizeHandle(input);
  if (value.length === 0) {
    return { ok: false, message: "A handle cannot be empty. Leave this step and your Takes carry your shortened address." };
  }
  if (value.length < HANDLE_MIN) {
    return { ok: false, message: `Use at least ${HANDLE_MIN} characters.` };
  }
  if (value.length > HANDLE_MAX) {
    return { ok: false, message: `Use at most ${HANDLE_MAX} characters.` };
  }
  if (/\s/.test(value)) {
    return { ok: false, message: "Use letters, numbers, hyphens or underscores, with no spaces." };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*[A-Za-z0-9]$/.test(value)) {
    return {
      ok: false,
      message: "Use letters, numbers, hyphens or underscores, starting and ending with a letter or a number.",
    };
  }
  if (RESERVED_HANDLES.has(value.toLowerCase())) {
    return { ok: false, message: "That name reads as the platform itself. Choose another." };
  }
  return { ok: true, value };
}

/* ------------------------------------------------------------ disclosure */

export interface DisclosureItem {
  key: string;
  label: string;
  detail: string;
}

/**
 * Everything a signature puts on the public record.
 *
 * The address leads the list because it is the part people do not expect: a
 * handle is optional, but an author's address is not, and it is on every Take,
 * challenge, fork and endorsement that account publishes.
 */
export const DISCLOSED_ITEMS: readonly DisclosureItem[] = [
  {
    key: "address",
    label: "Your wallet address",
    detail:
      "It is the author on every Take, challenge, fork and endorsement you publish, and anyone can read it. It is not a private identifier, so publishing ties your arguments to this address for good.",
  },
  {
    key: "handle",
    label: "Your handle, if you set one",
    detail:
      "Shown where an author's name is shown. Two accounts may choose the same handle, so the address stays the identifier.",
  },
  {
    key: "takes",
    label: "Everything you publish",
    detail:
      "Titles, thesis text, stance, horizon, evidence, forecast, invalidation conditions, challenges, forks and endorsements. A Take is never edited after publication, so its words stay as written.",
  },
  {
    key: "verdicts",
    label: "How your Takes were scored",
    detail:
      "When a horizon ends, the result is recorded against the Take: met, not met, inconclusive or not evaluable. It is part of the public record either way.",
  },
  {
    key: "payout",
    label: "Your payout address, when support is sent to it",
    detail:
      "A support intent names the recipient before it is signed, so that address is visible to the payer.",
  },
];

/** Everything a signature does not put on the record. */
export const PRIVATE_ITEMS: readonly DisclosureItem[] = [
  {
    key: "balance",
    label: "Your balance and holdings",
    detail: "Token Commons never asks a wallet for these and holds no key that could read them.",
  },
  {
    key: "trades",
    label: "Your trade history",
    detail:
      "Swap intents and receipts are attached to your account and shown to you on this page. No public surface lists them.",
  },
  {
    key: "support-paid",
    label: "Support payments you make",
    detail:
      "The recipient sees the payment. The record of what you paid is yours, not a public ledger line.",
  },
  {
    key: "session",
    label: "Your session and signature",
    detail:
      "The signature that proves ownership is verified and thrown away. The cookie holds an account id, never a signature or a key.",
  },
  {
    key: "others",
    label: "Anything about another account",
    detail: "This page reads only rows scoped to your account id.",
  },
];

export interface IdentityCounts {
  takes: number;
  challenges: number;
  endorsements: number;
}

/**
 * What is already on the record under this address.
 *
 * Every number here comes from a query, and a zero is written as a zero because
 * it was counted rather than because nothing was displayed.
 */
export function recordSentence(counts: IdentityCounts): string {
  const n = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.trunc(v)) : 0);
  const plural = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
  return [
    plural(n(counts.takes), "Take", "Takes"),
    plural(n(counts.challenges), "challenge", "challenges"),
    plural(n(counts.endorsements), "endorsement", "endorsements"),
  ].join(" · ");
}

/** The session, in one sentence a cautious reader can check against the code. */
export function sessionSentence(): string {
  return `The session is a signed cookie holding your account id, valid for ${SESSION_MAX_AGE_DAYS} days. It carries no signature, no key and no address beyond the one stored against your account.`;
}
