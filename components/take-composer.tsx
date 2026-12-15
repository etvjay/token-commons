"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import bs58 from "bs58";
import type { Stance } from "@/lib/types";
import type { RevisionPrefill } from "@/lib/revisions";
import {
  FALSIFIER_MAX,
  QUICK_PRESETS,
  QUICK_METRIC,
  QUICK_QUOTE_UNIT,
  SENTENCE_MAX,
  compileQuickTake,
  longDate,
  moneyLabel,
  readHorizon,
  type ForecastOp,
  type QuickForecastFields,
  type QuickPreset,
} from "@/lib/quick-take";

/**
 * The thirty second Take.
 *
 * Three questions, in the order a person already thinks in: what you think
 * happens, by when, and what would prove you wrong. Everything else the record
 * requires is inferred from those or compiled from them and the stored price, and
 * the preview says which is which before the writer commits.
 *
 * The screen is honest about its own arithmetic. Every figure it supplies is
 * named in the preview with where it came from, because a composer that quietly
 * fills in a target is a composer that can publish a claim the author never made.
 *
 * The payload is built by `compileQuickTake` and posted unchanged. The Advanced
 * panel edits the same draft the three questions edit, so the two paths produce
 * the same row: one compiler, one payload, one record.
 */

type SolanaProvider = {
  publicKey?: { toString(): string } | null;
  connect: (opts?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey: { toString(): string } }>;
  signMessage: (msg: Uint8Array, display?: string) => Promise<{ signature: Uint8Array }>;
  isPhantom?: boolean;
};

function provider(): SolanaProvider | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { phantom?: { solana?: SolanaProvider }; solana?: SolanaProvider };
  return w.phantom?.solana ?? w.solana ?? null;
}

/** The token, with the price the claim will be compiled against. */
export interface ComposerToken {
  id: string;
  symbol: string;
  name: string;
  priceUsd: number | null;
  priceProvider: string | null;
  priceAt: string | null;
}

const STANCE_LABEL: Record<Stance, string> = {
  bullish: "Bullish",
  bearish: "Bearish",
  neutral: "Neutral",
};

const OPERATOR_LABEL: Record<ForecastOp, string> = {
  ">": "above",
  ">=": "at or above",
  "<": "below",
  "<=": "at or below",
};

export function TakeComposer({
  tokens,
  preselectedTokenId,
  parentTakeId,
  parentTitle = null,
  revision,
  signedInInitially = false,
  addressInitially = null,
  nowMs,
}: {
  tokens: ComposerToken[];
  preselectedTokenId: string | null;
  parentTakeId: string | null;
  /** The Take being forked, named on screen so the writer knows what they are answering. */
  parentTitle?: string | null;
  /** When present, the composer opens pre-filled from the version being revised. */
  revision: RevisionPrefill | null;
  /**
   * The session the page already read on the server. Without it the form opened
   * saying "not signed in" to somebody who was, and only corrected itself after a
   * second signature.
   */
  signedInInitially?: boolean;
  addressInitially?: string | null;
  /** The clock the preview is computed on, read once on the server so the page and the request agree. */
  nowMs: number;
}) {
  const router = useRouter();

  const [address, setAddress] = useState<string | null>(addressInitially);
  const [signedIn, setSignedIn] = useState(signedInInitially);
  const [walletBusy, setWalletBusy] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  const [tokenId, setTokenId] = useState<string>(preselectedTokenId ?? tokens[0]?.id ?? "");
  const [sentence, setSentence] = useState(revision?.title ?? "");
  const [preset, setPreset] = useState<QuickPreset>(
    revision?.horizonDays === 90 ? "quarter" : revision?.horizonDays === 30 ? "month" : "week",
  );
  const [exactDate, setExactDate] = useState("");
  const [falsifier, setFalsifier] = useState(revision?.invalidationConditions[0] ?? "");
  const [stanceOverride, setStanceOverride] = useState<Stance | null>(revision?.stance ?? null);
  const [forecastEdit, setForecastEdit] = useState<QuickForecastFields | null>(
    revision?.forecast && revision.forecast.operator !== "between"
      ? {
          metric: revision.forecast.metric,
          operator: revision.forecast.operator,
          target: revision.forecast.target ?? null,
          quote_unit: revision.forecast.quote_unit,
        }
      : null,
  );
  const [invalidationsEdit, setInvalidationsEdit] = useState<string[] | null>(
    revision ? revision.invalidationConditions : null,
  );

  const [advancedOpen, setAdvancedOpen] = useState(Boolean(revision));
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const token = useMemo(() => tokens.find((t) => t.id === tokenId) ?? null, [tokens, tokenId]);
  const tokenPrice = token?.priceUsd ?? null;
  const horizon = useMemo(() => readHorizon(preset, exactDate, nowMs), [preset, exactDate, nowMs]);

  const compiled = useMemo(
    () =>
      compileQuickTake({
        sentence,
        tokenId,
        symbol: token?.symbol ?? "the token",
        priceUsd: tokenPrice,
        priceProvider: token?.priceProvider ?? null,
        priceAt: token?.priceAt ?? null,
        horizonDays: horizon.horizonDays,
        resolutionAt: horizon.resolutionAt,
        falsifier,
        stanceOverride,
        forecastOverride: forecastEdit,
        invalidationsOverride: invalidationsEdit,
        parentTakeId,
        versionOfTakeId: revision?.takeId ?? null,
        versionBody: revision?.body ?? null,
        nowMs,
      }),
    [
      sentence,
      tokenId,
      token,
      tokenPrice,
      horizon.horizonDays,
      horizon.resolutionAt,
      falsifier,
      stanceOverride,
      forecastEdit,
      invalidationsEdit,
      parentTakeId,
      revision,
      nowMs,
    ],
  );

  const preview = compiled.preview;
  const derivedStance = preview.stance;
  const tone = stanceOverride !== null;

  const connectAndSignIn = useCallback(async () => {
    setWalletError(null);
    const p = provider();
    if (!p) {
      setWalletError(
        "No Solana wallet found in this browser. Install Phantom, or open this page in a wallet browser.",
      );
      return;
    }
    setWalletBusy(true);
    try {
      const conn = await p.connect();
      const pubkey = conn.publicKey.toString();
      setAddress(pubkey);

      const nonceRes = await fetch("/api/auth/nonce", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: pubkey }),
      });
      const nonceJson = (await nonceRes.json()) as { nonce?: string; message?: string; error?: string };
      if (!nonceRes.ok || !nonceJson.nonce || !nonceJson.message) {
        throw new Error(nonceJson.error ?? `nonce request failed (${nonceRes.status})`);
      }

      const encoded = new TextEncoder().encode(nonceJson.message);
      const { signature } = await p.signMessage(encoded, "utf8");
      const sigB58 = bs58.encode(signature);

      const verifyRes = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: pubkey, signature: sigB58, nonce: nonceJson.nonce }),
      });
      const verifyJson = (await verifyRes.json()) as { ok?: boolean; error?: string };
      if (!verifyRes.ok || !verifyJson.ok) {
        throw new Error(verifyJson.error ?? `verification failed (${verifyRes.status})`);
      }
      setSignedIn(true);
      router.refresh();
    } catch (err) {
      setWalletError(err instanceof Error ? err.message : String(err));
    } finally {
      setWalletBusy(false);
    }
  }, [router]);

  async function submit() {
    if (!compiled.payload) return;
    setSubmitError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/takes", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(compiled.payload),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        takeId?: string;
        error?: string;
        detail?: string;
        issues?: string[];
      };

      if (res.status === 401) {
        setSignedIn(false);
        setSubmitError("Your session expired. Reconnect the wallet and try again.");
        return;
      }
      if (res.status === 503) {
        setSubmitError(
          json.error ??
            "Market data is unavailable, so no baseline snapshot can be attached. A claim without a baseline cannot be scored, so it was not published.",
        );
        return;
      }
      if (!res.ok || !json.ok || !json.takeId) {
        setSubmitError(
          [json.error, json.detail, ...(json.issues ?? [])].filter(Boolean).join(" · ") ||
            `publish failed (${res.status})`,
        );
        return;
      }
      router.push(`/take/${json.takeId}`);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  const showPreview = sentence.trim().length > 0;

  return (
    <div className="cjq">
      <section className="cjq-author">
        <div>
          <p className="cjq-eyebrow">Writing as</p>
          {signedIn && address ? (
            <p className="cjq-author-v">
              {address.slice(0, 4)}…{address.slice(-4)}
            </p>
          ) : (
            <p className="cjq-author-n">
              Not signed in. Signing proves you control the wallet. It moves no funds.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={connectAndSignIn}
          disabled={walletBusy || signedIn}
          className="cj-btn cj-btn-ghost"
        >
          {signedIn ? "Signed in" : walletBusy ? "Waiting for wallet…" : "Connect Solana wallet"}
        </button>
      </section>

      {walletError ? <p className="cjq-problem">{walletError}</p> : null}

      <div className="cjq-token">
        <label className="cjq-label" htmlFor="cjq-token">
          On which token
        </label>
        <select
          id="cjq-token"
          className="cjq-select"
          value={tokenId}
          onChange={(e) => setTokenId(e.target.value)}
        >
          {tokens.map((t) => (
            <option key={t.id} value={t.id}>
              {t.symbol} · {t.name}
            </option>
          ))}
        </select>
        <p className="cjq-hint">
          {tokenPrice === null
            ? `No price is stored for ${token?.symbol ?? "this token"}, so name the level yourself in the first answer.`
            : `The level is compiled against a stored price of ${moneyLabel(tokenPrice)}${
                token?.priceProvider ? ` from ${token.priceProvider}` : ""
              }.`}
        </p>
      </div>

      <ol className="cjq-questions">
        <li className="cjq-q">
          <label className="cjq-label" htmlFor="cjq-sentence">
            <span className="cjq-num" aria-hidden="true">
              1
            </span>
            What do you think happens?
          </label>
          <input
            id="cjq-sentence"
            className="cjq-input"
            value={sentence}
            onChange={(e) => setSentence(e.target.value.slice(0, SENTENCE_MAX))}
            placeholder="JUP trades above $0.19 into the January unlock"
            autoComplete="off"
            aria-describedby="cjq-sentence-hint"
          />
          <p className="cjq-hint" id="cjq-sentence-hint">
            One sentence, in your words. {sentence.trim().length}/{SENTENCE_MAX} characters. This becomes the
            claim on the record and the title on the feed.
          </p>

          <div className="cjq-stance">
            <span className="cjq-stance-label">Stance</span>
            <div className="cjq-stance-buttons" role="group" aria-label="Stance">
              {(["bullish", "bearish", "neutral"] as Stance[]).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`cjq-chip${derivedStance === s ? " on" : ""}`}
                  aria-pressed={derivedStance === s}
                  onClick={() => setStanceOverride(s)}
                >
                  {STANCE_LABEL[s]}
                </button>
              ))}
            </div>
            <p className="cjq-hint">
              {sentence.trim().length === 0
                ? "Optional. The direction is read from your sentence once there is one to read."
                : preview.stanceInferred
                  ? "Read from the direction words in your sentence. Change it if the reading is wrong."
                  : tone
                    ? "Set by you, not by the sentence."
                    : "Your sentence names no single direction, so this is a placeholder until you pick one."}
            </p>
          </div>
        </li>

        <li className="cjq-q">
          <span className="cjq-label">
            <span className="cjq-num" aria-hidden="true">
              2
            </span>
            By when?
          </span>
          <div className="cjq-presets" role="group" aria-label="By when">
            {QUICK_PRESETS.map((p) => (
              <button
                key={p.key}
                type="button"
                className={`cjq-chip${preset === p.key ? " on" : ""}`}
                aria-pressed={preset === p.key}
                onClick={() => setPreset(p.key)}
              >
                {p.label}
              </button>
            ))}
          </div>
          {preset === "exact" ? (
            <input
              type="date"
              className="cjq-input cjq-date"
              value={exactDate}
              onChange={(e) => setExactDate(e.target.value)}
              aria-label="The date this claim resolves"
            />
          ) : null}
          <p className="cjq-hint">
            {horizon.ok
              ? `Resolves on ${horizon.label}, which is ${horizon.horizonDays} days from today. The record scores it on that date.`
              : horizon.error}
          </p>
        </li>

        <li className="cjq-q">
          <label className="cjq-label" htmlFor="cjq-falsifier">
            <span className="cjq-num" aria-hidden="true">
              3
            </span>
            What would prove you wrong?
          </label>
          <input
            id="cjq-falsifier"
            className="cjq-input"
            value={falsifier}
            onChange={(e) => setFalsifier(e.target.value.slice(0, FALSIFIER_MAX))}
            placeholder={preview.falsifierDefault ?? "One line: the level that would settle it against you"}
            autoComplete="off"
            aria-describedby="cjq-falsifier-hint"
          />
          <p className="cjq-hint" id="cjq-falsifier-hint">
            {preview.falsifierDefault
              ? `Leave this blank and the record uses the level the price implies: ${preview.falsifierDefault}.`
              : "No price is stored for this token, so this line has to come from you."}
          </p>
        </li>
      </ol>

      {showPreview ? (
        <section className="cjq-preview" aria-live="polite">
          <p className="cjq-eyebrow">This is what you are putting on the record</p>
          <p className="cjq-claim">{preview.confirm}</p>

          <div className="cjq-supplied">
            <p className="cjq-supplied-head">Supplied for you, and where each came from</p>
            <ul>
              {preview.supplied.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </div>

          {preview.priceAbsent ? <p className="cjq-caution">{preview.priceAbsent}</p> : null}
          {compiled.cautions.map((line) => (
            <p className="cjq-caution" key={line}>
              {line}
            </p>
          ))}
          {compiled.blockers.length > 0 ? (
            <ul className="cjq-blockers">
              {compiled.blockers.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <details
        className="cjq-advanced"
        open={advancedOpen}
        onToggle={(e) => setAdvancedOpen(e.currentTarget.open)}
      >
        <summary>
          Advanced: the forecast fields, the invalidation list, and the parent claim
        </summary>
        <div className="cjq-advanced-body">
          <p className="cjq-hint">
            The three questions already filled these in. Edit anything here and the record uses what you
            type; the claim is still scored on the same predicate either way.
          </p>

          <div className="cjq-grid">
            <label className="cjq-field">
              <span className="cjq-field-label">Metric</span>
              <input
                className="cjq-input"
                value={forecastEdit?.metric ?? QUICK_METRIC}
                onChange={(e) =>
                  setForecastEdit({
                    metric: e.target.value,
                    operator: forecastEdit?.operator ?? ">=",
                    target: forecastEdit?.target ?? preview.target,
                    quote_unit: forecastEdit?.quote_unit ?? QUICK_QUOTE_UNIT,
                  })
                }
              />
            </label>
            <label className="cjq-field">
              <span className="cjq-field-label">Comparison</span>
              <select
                className="cjq-select"
                value={forecastEdit?.operator ?? (preview.operator === "between" ? ">=" : preview.operator)}
                onChange={(e) =>
                  setForecastEdit({
                    metric: forecastEdit?.metric ?? QUICK_METRIC,
                    operator: e.target.value as ForecastOp,
                    target: forecastEdit?.target ?? preview.target,
                    quote_unit: forecastEdit?.quote_unit ?? QUICK_QUOTE_UNIT,
                  })
                }
              >
                {([">", ">=", "<", "<="] as ForecastOp[]).map((op) => (
                  <option key={op} value={op}>
                    {OPERATOR_LABEL[op]}
                  </option>
                ))}
              </select>
            </label>
            <label className="cjq-field">
              <span className="cjq-field-label">Target</span>
              <input
                className="cjq-input cjq-tnum"
                inputMode="decimal"
                value={forecastEdit?.target != null ? String(forecastEdit.target) : (preview.target ?? "")}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  setForecastEdit({
                    metric: forecastEdit?.metric ?? QUICK_METRIC,
                    operator: forecastEdit?.operator ?? (preview.operator === "between" ? ">=" : preview.operator),
                    target: raw === "" ? null : Number(raw),
                    quote_unit: forecastEdit?.quote_unit ?? QUICK_QUOTE_UNIT,
                  });
                }}
              />
            </label>
            <label className="cjq-field">
              <span className="cjq-field-label">Unit</span>
              <input
                className="cjq-input"
                value={forecastEdit?.quote_unit ?? QUICK_QUOTE_UNIT}
                onChange={(e) =>
                  setForecastEdit({
                    metric: forecastEdit?.metric ?? QUICK_METRIC,
                    operator: forecastEdit?.operator ?? (preview.operator === "between" ? ">=" : preview.operator),
                    target: forecastEdit?.target ?? preview.target,
                    quote_unit: e.target.value,
                  })
                }
              />
            </label>
          </div>

          {forecastEdit ? (
            <button type="button" className="cjq-reset" onClick={() => setForecastEdit(null)}>
              Put the derived forecast back
            </button>
          ) : null}

          <label className="cjq-field">
            <span className="cjq-field-label">Invalidation list (one per line, up to 6)</span>
            <textarea
              className="cjq-textarea"
              rows={3}
              value={(invalidationsEdit ?? [preview.falsifier]).join("\n")}
              onChange={(e) =>
                setInvalidationsEdit(
                  e.target.value
                    .split("\n")
                    .map((s) => s.slice(0, 240))
                    .slice(0, 6),
                )
              }
            />
          </label>
          {invalidationsEdit ? (
            <button type="button" className="cjq-reset" onClick={() => setInvalidationsEdit(null)}>
              Put the derived falsifier back
            </button>
          ) : null}

          <p className="cjq-hint">
            {parentTitle
              ? `Parent claim, the one this answers: ${parentTitle}. A fork is a new record with its own baseline, horizon and verdict.`
              : "Parent claim: none. This starts its own argument."}
          </p>

          {preview.recorded ? (
            <>
              <p className="cjq-field-label">The argument the record will hold</p>
              <p className="cjq-recorded">{preview.recorded}</p>
            </>
          ) : null}
        </div>
      </details>

      {submitError ? <p className="cjq-problem">{submitError}</p> : null}

      <div className="cjq-actions">
        <p className="cjq-status">
          {!signedIn
            ? "Connect a wallet to publish."
            : compiled.ok
              ? `This will be recorded against ${token?.symbol ?? "the token"} and scored on ${longDate(
                  horizon.resolutionAt,
                )}. It cannot be edited afterwards.`
              : "Answer the three questions and the record opens up."}
        </p>
        <button
          type="button"
          className="cj-btn cj-btn-primary"
          onClick={submit}
          disabled={!signedIn || !compiled.ok || submitting}
        >
          {submitting ? "Recording…" : revision ? "Publish revision" : parentTakeId ? "Publish fork" : "Record this claim"}
        </button>
      </div>
    </div>
  );
}
