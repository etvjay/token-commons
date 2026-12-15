/**
 * Crew rule 9 as code: no em dash in copy we write.
 *
 * The rule exists because the owner has asked twice. It is enforced in two
 * places, because they catch different failures:
 *
 *   - `emDashCopyLines` reads source. It finds a dash written into a string
 *     literal before anything renders, and it ignores comments, which are not
 *     copy. A page three added to `CERAMIC_SHELL_ROUTES` is scanned the moment
 *     it is listed, because the scan walks the modules the route imports.
 *   - `stripProviderQuotes` plus a rendered-page count finds a dash that came
 *     from data rather than from source: seeded prose, or a provider's own
 *     description. Those are the two paths a source scan cannot see.
 *
 * Third-party text is quoted, not edited. A provider's description is its
 * words, and rewriting them to satisfy our style rule would misquote the
 * source on a page whose whole claim is that it does not do that. So the block
 * that carries it is marked with `data-provider-quote` in the markup, labelled
 * as quoted in the copy beside it, and excluded here by name.
 */

export const EM_DASH = "\u2014";

export function emDashCount(text: string): number {
  return (text.match(new RegExp(EM_DASH, "g")) ?? []).length;
}

/** Comment lines are explanation, not copy, and may use the dash. */
export function isCommentLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*/") ||
    trimmed.startsWith("{/*")
  );
}

/**
 * The spans of a line that are regular-expression literals.
 *
 * `lib/landing.ts` trims trailing punctuation with a character class that
 * contains a dash (`/[\s,;:.—-]+$/`). That dash is code, not copy, so the scan
 * has to know where a regex starts and ends rather than skipping the whole line.
 */
function regexSpans(line: string): [number, number][] {
  const spans: [number, number][] = [];
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] !== "/") continue;
    const prev = line[i - 1] ?? "";
    if (prev !== "" && !/[=(,:;[\]{}!&|?+\-*%\s]/.test(prev)) continue;
    let j = i + 1;
    let inClass = false;
    while (j < line.length) {
      const ch = line[j];
      if (ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === "[") inClass = true;
      else if (ch === "]") inClass = false;
      else if (ch === "/" && !inClass) break;
      j += 1;
    }
    if (j < line.length) {
      spans.push([i, j]);
      i = j;
    }
  }
  return spans;
}

/** True when every dash on the line sits inside a regular expression. */
function dashesAreCode(line: string): boolean {
  const spans = regexSpans(line);
  if (spans.length === 0) return false;
  for (let index = line.indexOf(EM_DASH); index !== -1; index = line.indexOf(EM_DASH, index + 1)) {
    if (!spans.some(([start, end]) => index > start && index < end)) return false;
  }
  return true;
}

/**
 * The lines of a source file that would put an em dash on a screen.
 *
 * A comment line is excluded, and a dash inside a regular expression is code
 * rather than copy. A line mixing comment and copy is not excluded, because
 * excluding it would hide real copy behind a `//`.
 */
export function emDashCopyLines(source: string): number[] {
  return source
    .split("\n")
    .flatMap((line, index) =>
      line.includes(EM_DASH) && !isCommentLine(line) && !dashesAreCode(line) ? [index + 1] : [],
    );
}

/** Markup with third-party quoted blocks removed, so only our words remain. */
export function stripProviderQuotes(markup: string): string {
  return markup.replace(/<blockquote[^>]*data-provider-quote[^>]*>[\s\S]*?<\/blockquote>/gi, "");
}

/** Em dashes in the markup we wrote, with provider quotations excluded. */
export function renderedEmDashes(markup: string): number {
  return emDashCount(stripProviderQuotes(markup));
}
