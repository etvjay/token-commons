"use client";

import { useState } from "react";

/** The fixed reasons, passed from the server so this file never imports the DB. */
export interface ReportReasonOption {
  value: string;
  label: string;
}

const ENDPOINT: Record<string, string> = {
  take: "takes",
  challenge: "challenges",
  account: "accounts",
};

/**
 * Report an item.
 *
 * The reason comes from a fixed list so a queue can be counted by reason; the
 * detail is optional and free text. Nothing here hides anything: the panel says
 * what reporting does and does not do, and on success the item stays exactly
 * where it was.
 *
 * Signed-out readers are told to sign in, because a report is attributed to an
 * account. Anonymous reports would be unactionable: a moderator could not tell
 * one determined reporter from fifty people agreeing.
 */
export function ReportControl({
  targetType,
  targetId,
  targetLabel,
  reasons,
  signedIn,
  compact = false,
}: {
  targetType: "take" | "challenge" | "account";
  targetId: string;
  targetLabel: string;
  reasons: ReportReasonOption[];
  signedIn: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<string>(reasons[0]?.value ?? "");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setError(null);
    setMessage(null);
    if (!reason) {
      setError("Choose a reason.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/${ENDPOINT[targetType]}/${targetId}/report`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ reason, detail: detail.trim() || undefined }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string; code?: string };
      if (res.status === 401) {
        setError("Sign in with a Solana wallet to report an item. A report is attributed to an account.");
        return;
      }
      if (!res.ok || !json.ok) {
        setError(json.error ?? `the report could not be recorded (${res.status})`);
        return;
      }
      setMessage(
        "Report recorded. A report is not a verdict: a moderator reviews it, and this item stays public until one acts.",
      );
      setDetail("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className={compact ? "cjmod-report cjmod-report-compact" : "cjmod-report"}
        onClick={() => setOpen(true)}
      >
        Report
      </button>
    );
  }

  return (
    <div className="cjmod-report-panel" role="dialog" aria-label={`Report ${targetLabel}`}>
      <p className="cjmod-report-title">Report {targetLabel}</p>
      <p className="cjmod-report-note">
        A report is a claim for a moderator to read, not a verdict and not a delete. Nothing changes
        for other readers until a moderator acts.
      </p>

      {!signedIn ? (
        <p className="cjmod-report-note">
          Sign in with a Solana wallet first. Reports are attributed to an account so one account
          cannot count as several.
        </p>
      ) : (
        <>
          <fieldset className="cjmod-report-reasons">
            <legend>Why</legend>
            {reasons.map((r) => (
              <label key={r.value}>
                <input
                  type="radio"
                  name={`reason-${targetType}-${targetId}`}
                  value={r.value}
                  checked={reason === r.value}
                  onChange={() => setReason(r.value)}
                />
                <span>{r.label}</span>
              </label>
            ))}
          </fieldset>
          <label className="cjmod-report-detail">
            <span>Detail (optional)</span>
            <textarea
              value={detail}
              maxLength={1000}
              rows={3}
              onChange={(e) => setDetail(e.target.value.slice(0, 1000))}
              placeholder="What should a moderator look at?"
            />
          </label>
        </>
      )}

      {message ? <p className="cjmod-report-ok">{message}</p> : null}
      {error ? <p className="cjmod-report-err">{error}</p> : null}

      <div className="cjmod-report-foot">
        <button type="button" className="cjtk-ghost-2" onClick={() => setOpen(false)} disabled={busy}>
          {message ? "Close" : "Cancel"}
        </button>
        {signedIn && !message ? (
          <button type="button" className="cjtk-primary" onClick={() => void submit()} disabled={busy}>
            {busy ? "Sending" : "Send report"}
          </button>
        ) : null}
      </div>
    </div>
  );
}
