"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { Transaction } from "@solana/web3.js";
import { abbreviateAddr, isoDate } from "@/lib/format";
import type { OnChainVerificationOutcome } from "@/lib/attestation";
import type { TakeAttestationRow } from "@/lib/attestation-store";
import type { TakeAttestationView } from "@/lib/take-page";
import { fetchSession, signInWithWallet, solanaProvider } from "@/lib/wallet-client";

interface AttestationPayload {
  dbRecord: (TakeAttestationRow & { txExplorerUrl: string | null }) | null;
  verification: OnChainVerificationOutcome;
  error?: string;
}

/**
 * The one control that writes a Take's attestation to Solana (#20, D-005).
 *
 * Custody: the app holds no key. The server builds the `attest_take`
 * transaction and names the signer, this browser hands that transaction to the
 * reader's own wallet, and the wallet approves or refuses it. Nothing is signed
 * on the reader's behalf and no private key ever reaches this app.
 *
 * Honesty: the page's on-chain state comes from a read of the chain, never from
 * this component's own optimism. After a submission the component re-reads the
 * verification endpoint and reports what that read says, including the case
 * where the server recorded a confirmation that the chain does not show.
 */
export function TakeAttestationAction({
  takeId,
  attestation,
}: {
  takeId: string;
  attestation: TakeAttestationView;
}) {
  const router = useRouter();
  const [verification, setVerification] = useState<OnChainVerificationOutcome | null>(null);
  const [record, setRecord] = useState<AttestationPayload["dbRecord"]>(null);
  const [checking, setChecking] = useState(false);
  const [attesting, setAttesting] = useState(false);
  const [stage, setStage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const confirmed = attestation.state === "confirmed" || verification?.status === "verified";

  const readChain = useCallback(async (): Promise<AttestationPayload | null> => {
    setChecking(true);
    setError(null);
    try {
      const res = await fetch(`/api/takes/${encodeURIComponent(takeId)}/attestation`, {
        cache: "no-store",
      });
      const json = (await res.json()) as AttestationPayload;
      if (!res.ok) {
        setError(json.error ?? `the chain could not be read (${res.status})`);
        return null;
      }
      setRecord(json.dbRecord);
      setVerification(json.verification);
      return json;
    } catch (err) {
      setError(err instanceof Error ? err.message : "the chain could not be read");
      return null;
    } finally {
      setChecking(false);
    }
  }, [takeId]);

  async function attestOnChain() {
    setError(null);
    setStage(null);
    setAttesting(true);
    try {
      let session = await fetchSession();
      if (!session.signedIn) {
        session = await signInWithWallet();
      }
      if (!session.signedIn) {
        setError("Signing in did not complete, so nothing was built and nothing was sent.");
        return;
      }

      const provider = solanaProvider();
      if (!provider || typeof provider.signTransaction !== "function") {
        setError(
          "No wallet that can sign transactions was found in this browser. Install Phantom, or open this page in a wallet browser.",
        );
        return;
      }

      setStage("Building the attestation transaction");
      const buildRes = await fetch(`/api/takes/${encodeURIComponent(takeId)}/attestation/build`, {
        method: "POST",
      });
      const buildJson = (await buildRes.json()) as {
        ok?: boolean;
        transactionBase64?: string;
        error?: string;
        network?: string;
      };
      if (!buildRes.ok || !buildJson.ok || !buildJson.transactionBase64) {
        setError(buildJson.error ?? `the transaction could not be built (${buildRes.status})`);
        return;
      }

      setStage(
        `Approve the attestation in your wallet. It writes one account on ${
          buildJson.network ?? attestation.network
        } and costs about 0.002 SOL of rent.`,
      );
      const unsigned = Transaction.from(base64ToBytes(buildJson.transactionBase64));
      let signed: Transaction;
      try {
        signed = await provider.signTransaction(unsigned);
      } catch (err) {
        setError(
          `The wallet did not sign, so nothing was broadcast. ${
            err instanceof Error ? err.message : ""
          }`.trim(),
        );
        return;
      }

      setStage("Sent. Waiting for the network to confirm it");
      let submitRes: Response;
      let submitJson: { ok?: boolean; error?: string; signature?: string; slot?: number | null };
      try {
        submitRes = await fetch(
          `/api/takes/${encodeURIComponent(takeId)}/attestation/submit`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ signedTransaction: bytesToBase64(signed.serialize()) }),
          },
        );
        submitJson = (await submitRes.json()) as typeof submitJson;
      } catch {
        setError(
          "The transaction was signed and sent, but its confirmation could not be read. Check the address on the explorer before trying again, because signing a second time could send a second attestation.",
        );
        return;
      }

      if (!submitRes.ok) {
        setError(submitJson.error ?? `the submission failed (${submitRes.status})`);
        await readChain();
        return;
      }

      const confirmedSlot = submitJson.slot ?? null;
      const after = await readChain();
      if (after?.verification.status === "verified") {
        setStage(
          `Attested${
            confirmedSlot === null ? "" : ` in slot ${confirmedSlot}`
          }. The chain read above is the record of it.`,
        );
      } else {
        setStage(
          `The server recorded this transaction as confirmed${
            confirmedSlot === null ? "" : ` in slot ${confirmedSlot}`
          }, but the chain read that followed says ${
            after?.verification.status ?? "it could not be made"
          }, so treat the attestation as unverified until a later read shows it.`,
        );
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "the attestation could not be completed");
    } finally {
      setAttesting(false);
    }
  }

  if (!attestation.canAttest) return null;

  return (
    <div className="cjt-attest-write" data-control="attestation-write">
      <p className="cjt-note">
        {confirmed
          ? "This Take is attested on chain. The digest above and the account below are the whole proof; a reader can recompute one and check the other without trusting this page."
          : `Attesting writes one write-once account for this Take, at ${pdaLabel(attestation.pda)}, for about 0.002 SOL of rent. Your wallet signs the transaction; this app holds no key and cannot sign for you.`}
      </p>

      {!confirmed && attestation.programId ? (
        <button
          type="button"
          className="cj-btn cj-btn-primary cja-btn-sm"
          onClick={() => void attestOnChain()}
          disabled={attesting || checking}
        >
          {attesting
            ? "Attesting"
            : attestation.state === "failed"
              ? "Retry the on-chain attestation"
              : "Attest this Take on Solana"}
        </button>
      ) : null}

      {attestation.programId ? (
        <div className="cjt-attest-links">
          <button
            type="button"
            className="cj-btn cj-btn-ghost cja-btn-sm"
            onClick={() => void readChain()}
            disabled={checking || attesting}
          >
            {checking ? "Reading the chain" : "Read the chain now"}
          </button>
          {attestation.pdaExplorerUrl ? (
            <a
              href={attestation.pdaExplorerUrl}
              target="_blank"
              rel="noreferrer noopener"
              className="cjt-mono-note"
            >
              The account this writes: {abbreviateAddr(attestation.pda ?? "")}
            </a>
          ) : null}
        </div>
      ) : (
        <p className="cjt-note">
          No attestation program is configured on this server, so there is nothing for a wallet to
          sign here. The digest above is still checkable against the public endpoint.
        </p>
      )}

      {verification ? (
        <p className="cjt-note" data-chain-read={verification.status}>
          {verification.status === "verified" && verification.onChain
            ? `The chain holds this digest: written by ${abbreviateAddr(
                verification.onChain.author,
              )} at ${isoDate(verification.onChain.publishedAtIso)}.`
            : verification.status === "mismatch"
              ? `The account on chain does not match this record: ${verification.mismatches.join("; ")}.`
              : verification.status === "not_attested"
                ? "No account exists at that address yet, so nothing has been attested for this Take."
                : verification.status === "rpc_error"
                  ? `The chain could not be read: ${verification.error ?? "the RPC did not answer"}.`
                  : "The attestation program is not configured, so there is nothing on chain to read."}
        </p>
      ) : null}

      {record?.status === "failed" && record.error_message ? (
        <p className="cjtk-error">The last attempt failed: {record.error_message}</p>
      ) : null}
      {record?.tx_signature && record.txExplorerUrl ? (
        <p className="cjt-note">
          The stored transaction is{" "}
          <a href={record.txExplorerUrl} target="_blank" rel="noreferrer noopener">
            {abbreviateAddr(record.tx_signature)}
          </a>
          .
        </p>
      ) : null}
      {stage ? <p className="cjt-note">{stage}</p> : null}
      {error ? <p className="cjtk-error">{error}</p> : null}
    </div>
  );
}

function pdaLabel(pda: string | null): string {
  return pda ? abbreviateAddr(pda) : "an address derived from this Take's id";
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}
