/**
 * The four inline forms the docs use, parsed once so the renderer has no policy.
 *
 * Docs copy needs exactly four things inside a sentence: `code`, **strong**,
 * [a link](href), and plain text. Rather than ship a markdown parser for that,
 * this reads those four and leaves everything else literal. An unmatched
 * delimiter stays in the text instead of throwing, because a stray backtick in
 * prose must not take a documentation page down.
 *
 * Nesting is deliberately unsupported: a link label and a code span are plain
 * text. The content in `lib/docs/content` is written to that limit, and
 * `lib/docs/docs.test.ts` holds it there.
 */

import type { InlineToken } from "./types";

const PATTERN = /`([^`]+)`|\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let last = 0;
  for (const match of text.matchAll(PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) tokens.push({ kind: "text", text: text.slice(last, index) });
    if (match[1] !== undefined) tokens.push({ kind: "code", text: match[1] });
    else if (match[2] !== undefined) tokens.push({ kind: "strong", text: match[2] });
    else if (match[3] !== undefined && match[4] !== undefined) {
      tokens.push({ kind: "link", text: match[3], href: match[4] });
    }
    last = index + match[0].length;
  }
  if (last < text.length) tokens.push({ kind: "text", text: text.slice(last) });
  return tokens;
}

/** The reading text of an inline string, with the markup removed. */
export function inlineText(text: string): string {
  return parseInline(text)
    .map((token) => token.text)
    .join("");
}
