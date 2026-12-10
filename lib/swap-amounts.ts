/**
 * Amount conversion between what a person types and what the chain counts.
 *
 * A swap amount is an integer number of atomic units on chain and a decimal
 * string in the UI, and the two must agree exactly. Doing that with
 * `parseFloat(x) * 10 ** decimals` silently loses precision above ~2^53 and
 * rounds a typed amount to something the user did not ask for, so every
 * conversion here is done on the digits.
 */

/** Strip grouping characters a person might paste in and reject anything else. */
function normalise(input: string): string {
  return input.trim().replace(/,/g, "").replace(/^\$/, "");
}

/**
 * Convert a decimal string to atomic units for `decimals`.
 *
 * Returns `null` when the text is not a positive number with no more decimal
 * places than the mint supports — the caller shows an error instead of trading
 * a rounded amount.
 */
export function parseDecimalToAtoms(input: string, decimals: number): bigint | null {
  if (!Number.isInteger(decimals) || decimals < 0) return null;
  const text = normalise(input);
  if (!/^\d*(\.\d*)?$/.test(text) || text === "" || text === ".") return null;

  const [whole, fraction = ""] = text.split(".");
  if (fraction.length > decimals) return null;

  const digits = `${whole || "0"}${fraction.padEnd(decimals, "0")}`;
  const atoms = BigInt(digits);
  return atoms > 0n ? atoms : null;
}

/**
 * Render atomic units as a decimal string.
 *
 * Fraction digits beyond `maxFractionDigits` are dropped, never rounded up: a
 * displayed amount is never larger than the amount actually credited.
 */
export function formatAtoms(atoms: bigint | string, decimals: number, maxFractionDigits = 6): string {
  const value = typeof atoms === "string" ? BigInt(atoms) : atoms;
  if (!Number.isInteger(decimals) || decimals < 0) return "—";
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).slice(0, Math.max(0, maxFractionDigits));
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const trimmed = fraction.replace(/0+$/, "");
  return `${negative ? "-" : ""}${grouped}${trimmed ? `.${trimmed}` : ""}`;
}
