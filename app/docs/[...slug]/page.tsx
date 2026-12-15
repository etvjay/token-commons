import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocsArticle } from "@/components/docs/docs-article";
import { DOC_PAGES, docsIndex } from "@/lib/docs/registry";

/**
 * Every docs page except the overview.
 *
 * The static params come from the same array that builds the sidebar, so a page
 * cannot be linked from the navigation without existing, and an unknown path is
 * a 404 rather than an empty shell.
 */
export const dynamicParams = false;

export function generateStaticParams(): { slug: string[] }[] {
  return DOC_PAGES.filter((page) => page.slug !== "").map((page) => ({
    slug: page.slug.split("/"),
  }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string[] }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const page = DOC_PAGES.find((candidate) => candidate.slug === slug.join("/"));
  if (!page) return {};
  return { title: page.title, description: page.lede };
}

export default async function DocsPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  const page = DOC_PAGES.find((candidate) => candidate.slug === slug.join("/"));
  if (!page) notFound();

  return <DocsArticle page={page} index={docsIndex()} current={page.href} />;
}
