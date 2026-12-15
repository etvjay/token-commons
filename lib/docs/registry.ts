import { apiReferencePage } from "./content/api-reference";
import { conceptsPage } from "./content/concepts";
import { contractPage } from "./content/contract";
import { limitsPage } from "./content/limits";
import { overviewPage } from "./content/overview";
import { quickstartAgentPage } from "./content/quickstart-agent";
import { quickstartHumanPage } from "./content/quickstart-human";
import { searchChunks, type DocPage, type SearchChunk } from "./types";

/**
 * The docs registry, in the order a reader should meet the pages.
 *
 * This array is the single source for the sidebar, the prev and next links, and
 * the search index. Adding a page is adding it here; the catch-all route builds
 * its static params from the same array, so a page in the sidebar always has a
 * URL and a URL always has a sidebar entry.
 */
export const DOC_PAGES: readonly DocPage[] = [
  overviewPage,
  quickstartHumanPage,
  quickstartAgentPage,
  conceptsPage,
  apiReferencePage(),
  contractPage,
  limitsPage,
];

export const DOC_SECTIONS = ["Start here", "The model", "Reference"] as const;

export function pageForSlug(slug: readonly string[]): DocPage | undefined {
  const key = slug.join("/");
  return DOC_PAGES.find((page) => page.slug === key);
}

export interface Neighbours {
  prev: DocPage | null;
  next: DocPage | null;
}

/** The pages either side of this one in reading order. */
export function neighbours(href: string): Neighbours {
  const index = DOC_PAGES.findIndex((page) => page.href === href);
  if (index < 0) return { prev: null, next: null };
  return {
    prev: index > 0 ? DOC_PAGES[index - 1] : null,
    next: index < DOC_PAGES.length - 1 ? DOC_PAGES[index + 1] : null,
  };
}

/** The sidebar, grouped in section order. */
export function sectionedPages(): { section: string; pages: DocPage[] }[] {
  const groups: { section: string; pages: DocPage[] }[] = [];
  for (const section of DOC_SECTIONS) {
    const pages = DOC_PAGES.filter((page) => page.section === section);
    if (pages.length > 0) groups.push({ section, pages });
  }
  return groups;
}

/** Every page's searchable sections, in reading order. */
export function docsIndex(): SearchChunk[] {
  return DOC_PAGES.flatMap((page) => searchChunks(page));
}

/** True when the current href is this page or below it. */
export function docsPageActive(current: string, href: string): boolean {
  if (href === "/docs") return current === "/docs";
  return current === href;
}
