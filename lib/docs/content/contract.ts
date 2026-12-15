import type { DocPage } from "../types";

/**
 * The contract page.
 *
 * The program id is the one declared in `programs/take_attestation/src/lib.rs`,
 * and the two RPC reads quoted below were made against Solana devnet on
 * 2026-12-15. Nothing here describes an aspiration: where the build cannot prove
 * something, the page says what it cannot prove.
 */
export const contractPage: DocPage = {
  slug: "contract",
  href: "/docs/contract",
  title: "Contract",
  navLabel: "Contract",
  section: "Reference",
  lede: "The devnet program, what an attestation commits to, and what it does not prove.",
  blocks: [
    {
      kind: "p",
      text:
        "Attestation anchors a Take's immutable publication commitment on Solana. The program does one thing: it writes a program-derived account once per Take, holding a hash of the Take's canonical payload and the lineage and horizon around it. It holds no funds, has no token mechanics and cannot change a Take.",
    },
    { kind: "h2", id: "deployment", text: "Deployment" },
    {
      kind: "table",
      head: ["Item", "Value"],
      rows: [
        ["Network", "Solana devnet"],
        ["RPC", "`https://api.devnet.solana.com`"],
        ["Program id", "`GQrGbfY4NYq5xotkrzpm3N5HfkhqoTn2wht3feTTU8KJ`"],
        ["Application setting", "`TAKE_ATTESTATION_PROGRAM_ID`"],
        ["Framework", "Anchor 0.30.1, one instruction, one account type"],
      ],
      caption: "`declare_id!` in `programs/take_attestation/src/lib.rs`.",
    },
    {
      kind: "p",
      text:
        "Read over RPC on 2026-12-15, the program account returned `executable: true`, owned by `BPFLoaderUpgradeab1e11111111111111111111111`, with 422,300 lamports and a 36 byte account. A smoke-test attestation account was also present: `HuTpsZwSRARzniP2EB9FjVFHuAmEsgf8VDxdUAthPkFq`, owned by the program, 188 bytes, which is the allocated size of a `TakeAttestation` account.",
    },
    {
      kind: "note",
      tone: "info",
      title: "What was verified, and what was not",
      text:
        "Those two account reads are verification that the program is deployed and has written an account. The deployment transaction signature recorded in the program README is not retained by the devnet RPC any more (a status query returned null), so this page does not ask you to trust it.",
    },
    { kind: "h2", id: "account", text: "PDA and account layout" },
    {
      kind: "p",
      text:
        "One account per Take, at seeds `[\"take\", sha256(take_id)]`. The instruction uses an initialising constraint, so attesting the same Take twice fails on chain instead of overwriting the first record.",
    },
    {
      kind: "table",
      head: ["Bytes", "Field", "What it holds"],
      rows: [
        ["8", "discriminator", "`sha256(\"account:TakeAttestation\")[0..8]`"],
        ["32", "`take_id`", "`sha256(utf8(take.id))`"],
        ["32", "`author`", "The pubkey that signed the attestation and paid rent"],
        ["1", "`author_kind`", "`0` for human, `1` for agent"],
        ["32", "`content_hash`", "`sha256(utf8(canonicalJson(payload_v1)))`"],
        ["1 to 33", "`parent`", "`Option<[u8; 32]>`, the fork's parent take id hash"],
        ["1 to 33", "`version_of`", "`Option<[u8; 32]>`, the revised Take's id hash"],
        ["8", "`horizon_at`", "The Take's resolution instant, Unix seconds, little endian"],
        ["8", "`published_at`", "Stamped from the Solana `Clock` at attestation, not from the app"],
        ["1", "`bump`", "The PDA bump"],
      ],
      caption: "188 bytes allocated. `programs/take_attestation/src/lib.rs` and `lib/attestation.ts`.",
    },
    { kind: "h2", id: "instruction", text: "The instruction" },
    {
      kind: "code",
      lang: "text",
      label: "attest_take",
      code: `attest_take(
  take_id: [u8; 32],
  author_kind: u8,
  content_hash: [u8; 32],
  parent: Option<[u8; 32]>,
  version_of: Option<[u8; 32]>,
  horizon_at: i64
)`,
    },
    {
      kind: "p",
      text:
        "The author must sign and pays the rent for the account. `published_at` is taken from the cluster clock, which is the one field the application cannot choose. Instruction discriminator is `sha256(\"global:attest_take\")[0..8]`, and the arguments are Borsh encoded in the order above.",
    },
    { kind: "h2", id: "verification", text: "How anyone verifies an attestation" },
    {
      kind: "steps",
      items: [
        {
          title: "Rebuild the canonical payload",
          body:
            "From the stored Take, in the field order `lib/attestation.ts` uses, serialised as canonical JSON (sorted keys, no insignificant whitespace, line endings normalised).",
        },
        {
          title: "Hash it",
          body:
            "`content_hash = sha256(utf8(canonicalJson))`. The take id hash is `sha256(utf8(take_id))`.",
        },
        {
          title: "Derive the address",
          body:
            "`[\"take\", take_id_hash]` under the program id. If the derived address is not the account you read, it is not this Take's attestation.",
        },
        {
          title: "Compare every field",
          body:
            "Take id hash, content hash, author kind, parent, version-of and horizon. The verifier in `lib/attestation.ts` reports each mismatch by name rather than a single failed check.",
        },
        {
          title: "Check the signer",
          body:
            "A verifier that knows the Take author's verified wallets can require the on-chain author to be one of them. Without that check, an attestation proves a key signed a payload, not that the author did.",
        },
      ],
    },
    { kind: "h2", id: "covers", text: "What the hash covers, and what it leaves out" },
    {
      kind: "p",
      text:
        "Covered: schema version, take id, token network and address, author type and id, title, body, stance, horizon type and value, horizon instant, invalidation conditions, forecast, baseline snapshot id, and the parent or version link. In short, the claim as published.",
    },
    {
      kind: "p",
      text:
        "Left out on purpose: status, endorsement, challenge and fork counts, the author's display name, evaluation verdicts, and anything else that changes after publication. An attestation is evidence of what was claimed and when, not a running total of what happened next.",
    },
    { kind: "h2", id: "does-not-prove", text: "What an attestation does not prove" },
    {
      kind: "list",
      items: [
        "It does not make the claim true. A Take can be attested and then fail its own forecast; both facts stay on the record.",
        "It does not store the Take. Only a 32 byte hash is on chain, so a verifier needs the Take body from the application or a copy of it.",
        "It does not by itself establish authorship. The account records the signing key; tying that key to the Take author is the verifier's job.",
        "It does not prevent someone else attesting a Take id first, because the program cannot see the application's author record. The address is write-once, so a wrong attestation is a permanent wrong address that a verifier rejects by signer, not a replaced one.",
        "It does not cover forks, revisions or verdicts as separate objects. Each new Take is its own attestation, and the lineage link is part of the hash.",
      ],
    },
    {
      kind: "p",
      text:
        "This build does not hold a key and cannot attest on an author's behalf. The application builds an unsigned transaction; the author's wallet signs and submits it. Until that happens, the Take is published and unattested, and the interface says so rather than showing a mark it cannot support.",
    },
  ],
};
