import { isoDate, relativeTime } from "./format";
import { matchReasonSentence, type EntityMatch } from "./news-match";
import { BRIEF_LABEL, type BriefSource } from "./news-brief";

/**
 * What a surface renders for a brief.
 *
 * Two things have to be impossible on screen: a brief that does not say what it
 * is (a model's summary, from the sources named under it), and a source list
 * that does not lead anywhere. So the view carries the label, the window, the
 * time it was written, and one link per cited item, and `buildBriefView` refuses
 * to drop a cited id silently: an id with no stored item is counted and said.
 */

export interface BriefSourceView {
  id: string;
  title: string;
  publisher: string;
  url: string;
  publishedAt: string | null;
  publishedLabel: string;
  /** The term that attached this item to the token, and where it fired. */
  reason: string | null;
}

/** The longest a one-line headline is allowed to run before it is cut. */
const HEADLINE_MAX = 96;

/**
 * The brief's own first sentence, as the headline a compact card prints.
 *
 * Not a title invented for the card: it is the model's first sentence, unedited,
 * cut at a word boundary with an ellipsis when it runs long. A card that wrote its
 * own headline would be attributing a sentence to the model that the model did not
 * write.
 */
export function briefHeadline(body: string): string {
  const text = body.replace(/\s+/g, " ").trim();
  if (text.length === 0) return "";
  const end = text.search(/[.!?](?:\s|$)/);
  const first = end === -1 ? text : text.slice(0, end + 1);
  if (first.length <= HEADLINE_MAX) return first;
  const cut = first.slice(0, HEADLINE_MAX);
  const at = cut.lastIndexOf(" ");
  const head = (at > HEADLINE_MAX * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:.\-]+$/, "");
  return `${head}…`;
}

export interface NewsBriefView {
  id: string;
  body: string;
  model: string;
  label: string;
  windowStart: string;
  windowEnd: string;
  windowLabel: string;
  writtenAt: string;
  writtenLabel: string;
  sources: BriefSourceView[];
  /** Cited ids with no stored item: printed rather than quietly dropped. */
  sourcesMissing: number;
}

export interface BriefRowInput {
  id: string;
  body: string;
  model: string;
  window_start: string;
  window_end: string;
  written_at: string;
  cited_item_ids: string[];
}

export interface BriefItemInput {
  id: string;
  title: string;
  publisher: string;
  url: string;
  publishedAt: string | null;
  match?: EntityMatch | null;
}

/** "2026-12-15 00:00 UTC to 2026-12-15 15:00 UTC": the window, in full. */
export function windowLabel(start: string, end: string): string {
  return `${isoDate(start)} to ${isoDate(end)}`;
}

export function buildBriefView(
  brief: BriefRowInput,
  items: readonly BriefItemInput[],
  nowMs: number,
): NewsBriefView {
  const byId = new Map(items.map((i) => [i.id, i]));
  const sources: BriefSourceView[] = [];
  let missing = 0;

  for (const id of brief.cited_item_ids) {
    const item = byId.get(id);
    if (!item) {
      missing += 1;
      continue;
    }
    sources.push({
      id: item.id,
      title: item.title,
      publisher: item.publisher,
      url: item.url,
      publishedAt: item.publishedAt,
      publishedLabel: item.publishedAt ? isoDate(item.publishedAt) : "publication time not stated",
      reason: item.match ? matchReasonSentence(item.match) : null,
    });
  }

  return {
    id: brief.id,
    body: brief.body,
    model: brief.model,
    label: BRIEF_LABEL,
    windowStart: brief.window_start,
    windowEnd: brief.window_end,
    windowLabel: windowLabel(brief.window_start, brief.window_end),
    writtenAt: brief.written_at,
    writtenLabel: `${isoDate(brief.written_at)} (${relativeTime(brief.written_at, nowMs)})`,
    sources,
    sourcesMissing: missing,
  };
}

/** A cited source as the ingest knows it, mapped to the view's shape. */
export function briefItemInput(source: BriefSource, match?: EntityMatch | null): BriefItemInput {
  return {
    id: source.id,
    title: source.title,
    publisher: source.publisher,
    url: source.url,
    publishedAt: source.publishedAt,
    match: match ?? null,
  };
}
