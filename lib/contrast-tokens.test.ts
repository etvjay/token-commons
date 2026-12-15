/**
 * The ceramic palette's contrast floor, as a read rather than an opinion.
 *
 * The landing page shipped with the ink ramp sampled from the reference image,
 * then had its floor deepened (notes.md §2) without re-deriving that ramp. The
 * result measured 2.43:1 for the card's own "Data provided by CoinGecko" line and
 * 3.38:1 for a signed delta in the ticker — under the 4.5:1 that WCAG 1.4.3 asks
 * of text this size, and the two wordings the attribution rule requires were the
 * worst offenders on the page.
 *
 * The surfaces below are read from the same stylesheet the page renders, not
 * retyped here:
 *
 *   - FLOOR_BEHIND_TEXT is the darkest floor pixel measured *behind live text*
 *     at 1440 against the seeded capture (#d1d1d6, the method section). The
 *     gradient's own last stop (`--floor-4`, #c7c7ca) is only reached in the
 *     bottom-right corner of the document box, where no text sits.
 *   - CARD is the darkest stop of the card fill ramp, which is where a card's
 *     fine print sits on long cards.
 *
 * Run: npm test
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const CSS = readFileSync(new URL("../components/ceramic/ceramic.css", import.meta.url), "utf8");

/** The darkest floor a reader's text actually sits on — measured, not assumed. */
const FLOOR_BEHIND_TEXT = "#d1d1d6";
/** The last stop of `--card-fill`, where a card's fine print lands. */
const CARD_BOTTOM = "#edf0f4";

function token(name: string): string {
  const match = CSS.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, "i"));
  assert.ok(match, `--${name} is not declared in ceramic.css`);
  return match[1].toLowerCase();
}

function fillStops(name: string): string[] {
  const match = CSS.match(new RegExp(`--${name}:\\s*linear-gradient\\([^;]+\\);`, "i"));
  assert.ok(match, `--${name} is not declared in ceramic.css`);
  return (match[0].match(/#[0-9a-f]{6}/gi) ?? []).map((v) => v.toLowerCase());
}

const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};
export function contrast(fg: string, bg: string): number {
  const a = luminance(fg);
  const b = luminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

test("the ink ramp clears 4.5:1 on the floor behind text and on a card", () => {
  const failures: string[] = [];
  for (const name of ["ink-2", "ink-3", "pos", "neg"]) {
    const value = token(name);
    for (const [surface, bg] of [
      ["floor behind text", FLOOR_BEHIND_TEXT],
      ["card bottom", CARD_BOTTOM],
    ] as const) {
      const ratio = contrast(value, bg);
      if (ratio < 4.5) failures.push(`--${name} ${value} on ${surface} ${bg}: ${ratio.toFixed(2)}:1`);
    }
  }
  assert.deepEqual(failures, []);
});

test("fine print (--ink-4) clears 4.5:1 on the card surfaces it is used on", () => {
  const value = token("ink-4");
  for (const bg of [CARD_BOTTOM, ...fillStops("card-fill")]) {
    const ratio = contrast(value, bg);
    assert.ok(ratio >= 4.5, `--ink-4 ${value} on ${bg}: ${ratio.toFixed(2)}:1`);
  }
});

test("the two wordings the attribution rule requires are legible where they are printed", () => {
  // Both attribution lines are set in the muted ink on a card, not in the body
  // colour: "Data provided by CoinGecko" measured 2.43:1 before this guard.
  const value = token("ink-4");
  assert.ok(contrast(value, CARD_BOTTOM) >= 4.5);
  // ...and the ticker's stamp sits straight on the floor.
  const stamp = token("ink-3");
  assert.ok(contrast(stamp, FLOOR_BEHIND_TEXT) >= 4.5, `ticker stamp ${stamp}: ${contrast(stamp, FLOOR_BEHIND_TEXT).toFixed(2)}:1`);
});

test("the guard itself fails a palette that was only decorative", () => {
  // A read that can only pass is not a read: the values this page shipped with
  // must fail it.
  assert.ok(contrast("#9ba0a8", CARD_BOTTOM) < 4.5, "the old --ink-4 must fail");
  assert.ok(contrast("#b5676d", FLOOR_BEHIND_TEXT) < 4.5, "the old --neg must fail");
  assert.ok(contrast("#777d87", FLOOR_BEHIND_TEXT) < 4.5, "the old --ink-3 must fail");
});
