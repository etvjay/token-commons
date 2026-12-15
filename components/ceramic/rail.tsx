"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/**
 * The snap rail.
 *
 * Native `overflow-x: auto` with `scroll-snap-type: x mandatory` — no carousel
 * library, no drag handler, no JS that has to run before the cards can be read.
 * The arrows and the progress bar are an enhancement over keyboard and touch
 * scrolling, which already work: the rail is focusable, and every card inside it
 * is reachable with Tab.
 *
 * Each card's width comes from the archetype ladder in CSS (404 · 306 · 352 ·
 * 272 at desktop, one step down at 390), so the fourth card is always cut by the
 * viewport edge and a reader can see the rail continues. That is why the step is
 * measured from the first two children rather than from a constant here: the
 * ladder lives in one place, and this only moves by it.
 */
export function Rail({ head, children }: { head: ReactNode; children: ReactNode }) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const progRef = useRef<HTMLElement | null>(null);
  const [atStart, setAtStart] = useState(true);
  const [atEnd, setAtEnd] = useState(false);

  const sync = useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;
    const max = rail.scrollWidth - rail.clientWidth;
    setAtStart(rail.scrollLeft <= 2);
    setAtEnd(rail.scrollLeft >= max - 2);
    if (progRef.current) {
      const pct = Math.max(12, Math.min(100, (rail.scrollLeft / (max || 1)) * 58 + 34));
      progRef.current.style.width = `${pct}%`;
    }
  }, []);

  useEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    sync();
    rail.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", sync);
    return () => {
      rail.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
    };
  }, [sync]);

  const step = useCallback(() => {
    const rail = railRef.current;
    if (!rail || rail.children.length < 2) return 428;
    const first = rail.children[0] as HTMLElement;
    const second = rail.children[1] as HTMLElement;
    return second.offsetLeft - first.offsetLeft;
  }, []);

  const scrollBy = useCallback(
    (direction: 1 | -1) => {
      const rail = railRef.current;
      if (!rail) return;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      rail.scrollBy({ left: direction * step(), behavior: reduced ? "auto" : "smooth" });
    },
    [step],
  );

  return (
    <>
      <div className="cj-wrap">
        <div className="cj-sechead">
          <div className="cj-l">{head}</div>
          <div className="cj-r">
            <button
              type="button"
              className="cj-railbtn"
              onClick={() => scrollBy(-1)}
              disabled={atStart}
              aria-label="Previous card"
            >
              ←
            </button>
            <button
              type="button"
              className="cj-railbtn"
              onClick={() => scrollBy(1)}
              disabled={atEnd}
              aria-label="Next card"
            >
              →
            </button>
          </div>
        </div>
      </div>

      <div className="cj-wrap-wide">
        <div className="cj-railwrap">
          <div className="cj-rail" ref={railRef} tabIndex={0} role="region" aria-label="Card archetypes">
            {children}
          </div>
          <div className="cj-railprog" aria-hidden="true">
            <i ref={progRef} />
          </div>
        </div>
      </div>
    </>
  );
}
