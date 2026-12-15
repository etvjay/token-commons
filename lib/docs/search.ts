import type { SearchChunk } from "./types";

/**
 * Docs search, scoped to the docs.
 *
 * The app already has a token search, which answers a different question. This
 * one is bounded twice: it only ever sees chunks produced from `lib/docs`, and
 * every result links into `/docs` with an anchor. A search for "attestation"
 * here returns a page and a heading, never a list of tokens.
 *
 * Ranking is deliberately simple and explainable: a term in the page title is
 * worth more than a term in a heading, which is worth more than a term in the
 * section text. Every term must appear somewhere in the chunk (or its page
 * title), so two words narrow the result instead of widening it.
 */

export interface SearchHit {
  href: string;
  pageTitle: string;
  section: string;
  heading: string | null;
  /** A window of the section text around the first matching term. */
  excerpt: string;
  score: number;
}

const TITLE_WEIGHT = 8;
const HEADING_WEIGHT = 6;
const TEXT_WEIGHT = 1;
const MAX_HITS = 8;
const EXCERPT_RADIUS = 90;

function normalise(value: string): string {
  return value.toLowerCase().replace(/\s+/g, " ").trim();
}

function occurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    count += 1;
    at = haystack.indexOf(needle, at + needle.length);
  }
  return count;
}

function excerptAround(text: string, term: string): string {
  const at = text.toLowerCase().indexOf(term);
  if (at === -1) return text.slice(0, EXCERPT_RADIUS * 2).trim();
  const start = Math.max(0, at - EXCERPT_RADIUS);
  const end = Math.min(text.length, at + term.length + EXCERPT_RADIUS);
  const prefix = start > 0 ? "… " : "";
  const suffix = end < text.length ? " …" : "";
  return `${prefix}${text.slice(start, end).trim()}${suffix}`;
}

export function searchDocs(query: string, chunks: readonly SearchChunk[]): SearchHit[] {
  const terms = normalise(query)
    .split(" ")
    .map((term) => term.trim())
    .filter((term) => term.length > 1);
  if (terms.length === 0) return [];

  const hits: SearchHit[] = [];
  for (const chunk of chunks) {
    const title = normalise(chunk.pageTitle);
    const heading = normalise(chunk.heading ?? "");
    const text = normalise(chunk.text);
    const href = chunk.anchor ? `${chunk.href}#${chunk.anchor}` : chunk.href;

    let matchesEveryTerm = true;
    let score = 0;
    for (const term of terms) {
      const inTitle = title.includes(term);
      const inHeading = heading.includes(term);
      const inText = text.includes(term);
      if (!inTitle && !inHeading && !inText) {
        matchesEveryTerm = false;
        break;
      }
      score +=
        (inTitle ? TITLE_WEIGHT : 0) +
        (inHeading ? HEADING_WEIGHT : 0) +
        (inText ? TEXT_WEIGHT : 0) +
        Math.min(occurrences(text, term), 3);
    }
    if (!matchesEveryTerm) continue;

    hits.push({
      href,
      pageTitle: chunk.pageTitle,
      section: chunk.section,
      heading: chunk.heading,
      excerpt: excerptAround(chunk.text, terms[0]),
      score,
    });
  }

  hits.sort((a, b) => b.score - a.score || a.href.localeCompare(b.href));

  // One hit per anchor is enough: a reader looking for "attestation" does not
  // need the same section twice because it mentions the word four times.
  const seen = new Set<string>();
  const unique: SearchHit[] = [];
  for (const hit of hits) {
    if (seen.has(hit.href)) continue;
    seen.add(hit.href);
    unique.push(hit);
    if (unique.length === MAX_HITS) break;
  }
  return unique;
}
