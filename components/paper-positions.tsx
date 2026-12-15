"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { DataAttribution } from "@/components/data-attribution";
import { relativeTime, usd } from "@/lib/format";
import type { TakePaperView } from "@/lib/take-page";
import type { PaperDirection } from "@/lib/types";
import { fetchSession, signInWithWallet, type SessionInfo } from "@/lib/wallet-client";

/**
 * Paper positions (PRODUCT §5, §9 item 11; ARCH §3).
 *
 * A paper position is a simulation of directional exposure to a Take, recorded
 * against the price on the page at the moment it is written. It is kept in its
 * own surface, with its own words, so it can never be read as a trade: nothing
 * here asks a wallet to sign, nothing is broadcast, and no row in this list is
 * ever printed beside a confirmed receipt.
 *
 * The list arrives with the page's own reads, so a mark and a change are only
 * printed when the page holds a price to mark against. A position with no price
 * says it is unmarked rather than carrying a number from an earlier render.
 */

const DIRECTION_COPY: Record<PaperDirection, { label: string; detail: string }> = {
  supports: { label: "Supports this Take", detail: "Gains if the thesis holds and the price rises." },
  opposes: { label: "Opposes this Take", detail: "Gains if the thesis fails and the price falls." },
};

export function TakePaperPositions({
  takeId,
  symbol,
  paper,
  signedInInitially,
}: {
  takeId: string;
  symbol: string;
  paper: TakePaperView;
  signedInInitially: boolean;
}) {
  const router = useRouter();
  const [session, setSession] = useState<SessionInfo>({ signedIn: signedInInitially });
  const [direction, setDirection] = useState<PaperDirection>("supports");
  const [size, setSize] = useState("100");
  const [busy, setBusy] = useState<null | "signin" | "record" | "close">(null);
  const [error, setError] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<{ entry: string | null; direction: PaperDirection } | null>(
    null,
  );

  useEffect(() => {
    fetchSession()
      .then(setSession)
      .catch(() => setSession({ signedIn: false }));
  }, []);

  const signIn = useCallback(async () => {
    setError(null);
    setBusy("signin");
    try {
      const next = await signInWithWallet();
      setSession(next);
      if (!next.signedIn) setError("Signing in did not complete, so nothing was recorded.");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, []);

  const sizeValue = Number(size);
  const sizeValid = size.trim() !== "" && Number.isFinite(sizeValue) && sizeValue > 0;
  const priceAvailable = paper.entryPrice !== null && paper.entryPrice > 0;

  async function record() {
    setError(null);
    setBusy("record");
    try {
      const res = await fetch("/api/paper-positions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ takeId, direction, sizeQuote: sizeValid ? sizeValue : null }),
      });
      if (res.status === 401) {
        setSession({ signedIn: false });
        setError("Your session expired. Sign in again to record a paper position.");
        return;
      }
      const json = (await res.json()) as {
        ok?: boolean;
        error?: string;
        position?: { entry_price: number | null; direction: PaperDirection };
      };
      if (!res.ok || !json.ok || !json.position) {
        setError(json.error ?? `could not record the position (${res.status})`);
        return;
      }
      setRecorded({
        entry: json.position.entry_price === null ? null : usd(json.position.entry_price),
        direction: json.position.direction,
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  async function close(id: string) {
    setError(null);
    setBusy("close");
    try {
      const res = await fetch("/api/paper-positions", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const json = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? `could not close the position (${res.status})`);
        return;
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="cjt-paper" data-control="paper-position">
      <div className="cj-card cjt-paper-form">
        <p className="cjt-trade-copy">
          A paper position records that you took a side on this Take, at the price this page reads
          for {symbol}. It is a simulation for tracking the thesis, not a trade: no wallet signs it,
          nothing is broadcast, and it is never shown next to a confirmed transaction.
        </p>

        <div className="cjt-paper-side" role="group" aria-label="Which side of this Take">
          {(["supports", "opposes"] as PaperDirection[]).map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={direction === d}
              onClick={() => setDirection(d)}
              disabled={busy !== null}
              className="cjt-paper-pick"
            >
              <span className="cjt-paper-pick-label">{DIRECTION_COPY[d].label}</span>
              <span className="cjt-paper-pick-detail">{DIRECTION_COPY[d].detail}</span>
            </button>
          ))}
        </div>

        <div className="cjt-paper-size">
          <label className="cjt-paper-size-field">
            <span>Size in USD</span>
            <input
              className="cjtk-input cjt-paper-fig"
              inputMode="decimal"
              value={size}
              onChange={(e) => setSize(e.target.value.slice(0, 14))}
              disabled={busy !== null}
              aria-label="Size in USD"
            />
          </label>
          <p className="cjt-note">
            {priceAvailable ? (
              <>
                Entry price {usd(paper.entryPrice)} from the read at{" "}
                {paper.entryPriceAt ? relativeTime(paper.entryPriceAt) : "an unrecorded time"}
                {paper.freshness === "live" ? "" : ", which is a stored read rather than a live one"}.
              </>
            ) : (
              paper.absent
            )}
          </p>
        </div>

        {priceAvailable ? <DataAttribution source="market" tone="ceramic" /> : null}

        {!sizeValid && size.trim() !== "" ? (
          <p className="cjtk-error">The size has to be a positive number.</p>
        ) : null}

        {session.signedIn ? (
          <button
            type="button"
            className="cj-btn cj-btn-primary cja-btn-sm"
            onClick={() => void record()}
            disabled={busy !== null || !sizeValid || !priceAvailable}
          >
            {busy === "record" ? "Recording" : "Record paper position"}
          </button>
        ) : (
          <button
            type="button"
            className="cj-btn cj-btn-primary cja-btn-sm"
            onClick={() => void signIn()}
            disabled={busy !== null}
          >
            {busy === "signin" ? "Waiting for wallet" : "Sign in to record a paper position"}
          </button>
        )}

        {recorded ? (
          <p className="cjt-note">
            Recorded: {recorded.direction === "supports" ? "supports" : "opposes"}
            {recorded.entry ? ` at ${recorded.entry}` : " with no entry price"}. A simulation only, no
            transaction.
          </p>
        ) : null}
        {error ? <p className="cjtk-error">{error}</p> : null}
      </div>

      <div className="cjt-paper-list">
        <p className="cjtk-sub-k">
          {paper.positions.length === 0
            ? "No paper positions"
            : `${paper.positions.length} recorded, ${paper.openCount} still open`}
        </p>
        {paper.positions.length === 0 ? (
          <p className="cjt-note">
            The first one records a simulated side at the price on this page, so the thesis can be
            followed without a trade.
          </p>
        ) : (
          <ul className="cjt-paper-rows">
            {paper.positions.map((p) => (
              <li className="cjt-paper-row" key={p.id}>
                <span className={p.direction === "supports" ? "cjt-paper-up" : "cjt-paper-down"}>
                  {p.direction === "supports" ? "Supports" : "Opposes"}
                </span>
                <span>{p.author}</span>
                <span className="cjt-note">{p.entryAt}</span>
                <span className="cjt-paper-fig">
                  {p.entryPrice ? `entry ${p.entryPrice}` : "entry price not stored"}
                  {p.mark ? `, mark ${p.mark}` : ", unmarked"}
                </span>
                <span
                  className={`cjt-paper-fig ${
                    p.changeTone === "up" ? "cjt-paper-up" : p.changeTone === "down" ? "cjt-paper-down" : ""
                  }`}
                >
                  {p.changePct ?? "no change measured"}
                </span>
                {p.notional ? <span className="cjt-note">{p.notional}</span> : null}
                {p.status !== "open" ? <span className="cjt-note">{p.status}</span> : null}
                {p.closeable ? (
                  <button
                    type="button"
                    className="cj-btn cj-btn-ghost cja-btn-sm"
                    onClick={() => void close(p.id)}
                    disabled={busy !== null}
                  >
                    {busy === "close" ? "Closing" : "Close at the mark"}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
