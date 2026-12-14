"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { fetchSession, signInWithWallet, type SessionInfo } from "@/lib/wallet-client";
import { isoDate, paperPnlPct, pct, relativeTime, usd } from "@/lib/format";
import { Badge } from "@/components/ui";
import { DataAttribution } from "@/components/data-attribution";
import type { PaperDirection, PaperPositionWithAuthor } from "@/lib/types";

/**
 * Paper positions (PRODUCT §5, §9 item 11; ARCH §3).
 *
 * A paper position is a simulation of directional exposure to a Take. It is
 * kept in its own surface — its own form, its own list, its own label — so it
 * can never be read as a real transaction. Nothing here asks a wallet to sign,
 * and no row in this list is displayed beside a confirmed on-chain receipt.
 */

const DIRECTION_COPY: Record<PaperDirection, { label: string; detail: string }> = {
  supports: { label: "Supports this Take", detail: "Gains if the thesis holds and price rises." },
  opposes: { label: "Opposes this Take", detail: "Gains if the thesis fails and price falls." },
};

export function PaperPositionForm({
  takeId,
  symbol,
  entryPrice,
  entryPriceAt,
  entryPriceFreshness,
}: {
  takeId: string;
  symbol: string;
  entryPrice: number | null;
  entryPriceAt: string | null;
  entryPriceFreshness: string;
}) {
  const router = useRouter();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [direction, setDirection] = useState<PaperDirection>("supports");
  const [size, setSize] = useState("100");
  const [busy, setBusy] = useState<null | "signin" | "record">(null);
  const [error, setError] = useState<string | null>(null);
  const [recorded, setRecorded] = useState<{ entry: number; at: string; direction: PaperDirection } | null>(null);

  useEffect(() => {
    fetchSession().then(setSession).catch(() => setSession({ signedIn: false }));
  }, []);

  const signIn = useCallback(async () => {
    setError(null);
    setBusy("signin");
    try {
      setSession(await signInWithWallet());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, []);

  const sizeValue = Number(size);
  const sizeValid = Number.isFinite(sizeValue) && sizeValue > 0;
  const priceAvailable = entryPrice !== null && entryPrice > 0;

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
        position?: { entry_price: number | null; entry_at: string; direction: PaperDirection };
      };
      if (!res.ok || !json.ok || !json.position) {
        setError(json.error ?? `could not record the position (${res.status})`);
        return;
      }
      setRecorded({
        entry: json.position.entry_price ?? 0,
        at: json.position.entry_at,
        direction: json.position.direction,
      });
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-dashed border-ink-600 bg-ink-950/40 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2 text-[12px] font-semibold text-ink-200">
          Record paper position
          <Badge tone="violet">simulation</Badge>
        </span>
        <span className="text-[10.5px] uppercase tracking-wider text-ink-500">no wallet · no funds</span>
      </div>

      <p className="text-[11px] leading-relaxed text-ink-500">
        A paper position records that you took a side on this Take, at the price on this page. It is a
        simulation for tracking the thesis, not a trade: nothing is signed, nothing is broadcast, and it
        is never shown next to a confirmed transaction.
      </p>

      <div className="flex flex-col gap-2">
        {(["supports", "opposes"] as PaperDirection[]).map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => setDirection(d)}
            disabled={busy !== null}
            className={`rounded-md border px-3 py-2 text-left transition disabled:opacity-60 ${
              direction === d
                ? "border-violet-500/50 bg-violet-500/10"
                : "border-ink-700 bg-ink-850 hover:border-ink-600"
            }`}
          >
            <span className={`block text-[12px] font-medium ${direction === d ? "text-violet-200" : "text-ink-200"}`}>
              {DIRECTION_COPY[d].label}
            </span>
            <span className="block text-[10.5px] text-ink-500">{DIRECTION_COPY[d].detail}</span>
          </button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 rounded-md border border-ink-700 bg-ink-850 px-2.5 py-1.5">
          <span className="text-[11px] text-ink-400">Notional</span>
          <input
            inputMode="decimal"
            value={size}
            onChange={(e) => setSize(e.target.value.slice(0, 14))}
            disabled={busy !== null}
            className="tnum w-20 bg-transparent text-[13px] text-ink-100 outline-none"
            aria-label="Notional size in USD"
          />
          <span className="text-[11px] text-ink-500">USD</span>
        </label>
        <span className="text-[11px] text-ink-500">
          {priceAvailable ? (
            <>
              Entry price {usd(entryPrice)}
              {entryPriceAt ? (
                <>
                  {" "}
                  · {entryPriceFreshness === "live" ? "retrieved" : "cached"} {relativeTime(entryPriceAt)}
                </>
              ) : null}
            </>
          ) : (
            <span className="text-rose-400">
              No current {symbol} price, so an entry price cannot be recorded.
            </span>
          )}
        </span>
        {!sizeValid && size.trim() !== "" ? (
          <span className="text-[11px] text-rose-400">Notional must be a positive number.</span>
        ) : null}
      </div>

      {priceAvailable ? <DataAttribution source="market" /> : null}

      {session === null ? null : session.signedIn ? (
        <button
          type="button"
          onClick={() => void record()}
          disabled={busy !== null || !sizeValid || !priceAvailable}
          className="w-fit rounded-md border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-[12px] font-medium text-violet-300 transition hover:bg-violet-500/20 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy === "record" ? "Recording…" : "Record paper position"}
        </button>
      ) : (
        <button
          type="button"
          onClick={() => void signIn()}
          disabled={busy !== null}
          className="w-fit rounded-md border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-[12px] font-medium text-violet-300 transition hover:bg-violet-500/20 disabled:opacity-50"
        >
          {busy === "signin" ? "Waiting for wallet…" : "Sign in to record a paper position"}
        </button>
      )}

      {recorded ? (
        <p className="text-[11.5px] text-jade-400">
          Recorded: {recorded.direction === "supports" ? "supports" : "opposes"} at {usd(recorded.entry)} ·{" "}
          {isoDate(recorded.at)}. Simulation only — no transaction.
        </p>
      ) : null}
      {error ? <p className="text-[11.5px] text-rose-400">{error}</p> : null}
    </div>
  );
}

export function PaperPositionsList({
  positions,
  currentPrice,
  currentPriceAt,
}: {
  positions: PaperPositionWithAuthor[];
  currentPrice: number | null;
  currentPriceAt: string | null;
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function close(id: string) {
    setError(null);
    setBusyId(id);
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
      setBusyId(null);
    }
  }

  if (positions.length === 0) {
    return (
      <p className="text-[11.5px] text-ink-500">
        No paper positions on this Take yet. The first one records a simulated side, with the price it was
        taken at.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <h3 className="text-[12px] font-semibold text-ink-200">
          Paper positions <span className="text-ink-500">({positions.length})</span>
        </h3>
        <span className="text-[10.5px] uppercase tracking-wider text-ink-500">simulated · not transactions</span>
      </div>
      {currentPrice === null ? (
        <p className="text-[11px] text-amber-400">
          No current price is available, so open positions are not marked to market right now.
        </p>
      ) : currentPriceAt ? (
        <div className="flex flex-col gap-1">
          <p className="text-[10.5px] text-ink-500">Marked to {usd(currentPrice)}, retrieved {relativeTime(currentPriceAt)}.</p>
          <DataAttribution source="market" />
        </div>
      ) : null}
      <ul className="flex flex-col divide-y divide-ink-800/70">
        {positions.map((p) => {
          const mark = p.status === "open" ? currentPrice : p.resolved_price;
          const pnl = paperPnlPct(p.direction, p.entry_price, mark);
          return (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0">
              <div className="flex flex-col gap-0.5">
                <span className="flex items-center gap-2 text-[12px] text-ink-200">
                  <span className={p.direction === "supports" ? "text-jade-400" : "text-rose-400"}>
                    {p.direction === "supports" ? "Supports" : "Opposes"}
                  </span>
                  <span className="text-ink-500">·</span>
                  <span className="text-ink-300">{p.author_name ?? "unknown"}</span>
                  <span className="text-ink-500">·</span>
                  <span className="text-[11px] text-ink-500">{relativeTime(p.entry_at)}</span>
                  {p.status !== "open" ? <Badge>{p.status}</Badge> : null}
                </span>
                <span className="tnum text-[11px] text-ink-500">
                  entry {usd(p.entry_price)}
                  {p.size_quote_currency ? ` · ${usd(p.size_quote_currency)} notional` : ""}
                  {mark !== null ? ` · mark ${usd(mark)}` : ""}
                </span>
              </div>
              <div className="flex items-center gap-3">
                <span
                  className={`tnum text-[12.5px] font-semibold ${
                    pnl === null ? "text-ink-500" : pnl >= 0 ? "text-jade-400" : "text-rose-400"
                  }`}
                >
                  {pnl === null ? "—" : pct(pnl)}
                </span>
                {p.status === "open" ? (
                  <button
                    type="button"
                    onClick={() => void close(p.id)}
                    disabled={busyId !== null || currentPrice === null}
                    className="rounded border border-ink-600 bg-ink-800 px-2 py-1 text-[11px] text-ink-200 hover:bg-ink-700 disabled:opacity-40"
                  >
                    {busyId === p.id ? "Closing…" : "Close at mark"}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {error ? <p className="text-[11.5px] text-rose-400">{error}</p> : null}
    </div>
  );
}
