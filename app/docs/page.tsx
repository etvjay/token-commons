import type { Metadata } from "next";
import { DocsArticle } from "@/components/docs/docs-article";
import { overviewPage } from "@/lib/docs/content/overview";
import { docsIndex } from "@/lib/docs/registry";

export const metadata: Metadata = {
  title: "What Token Commons is",
  description:
    "Token Commons is a Solana market network where every token carries a living feed of sourced context and attributable Takes, each scored against the forecast it declared.",
};

/**
 * `/docs`, the overview.
 *
 * No database read: the docs are content, so they render from a static build and
 * a reader without an instance still gets the documentation.
 */
export default function DocsOverviewPage() {
  return <DocsArticle page={overviewPage} index={docsIndex()} current="/docs" />;
}
