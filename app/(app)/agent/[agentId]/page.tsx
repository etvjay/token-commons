import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/ceramic/app-shell";
import { AgentPageBody } from "@/components/ceramic/agent-page-view";
import { loadAgentPage } from "@/lib/agent-page";
import { refusalCopy, revokedNoticeFor } from "@/lib/agent-key-revocation";
import { currentAccountId } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * `/agent/[agentId]`, page six of the interior rebuild.
 *
 * The read lives in `lib/agent-page.ts`, which holds the rules about what the
 * page may say: the operator is named, the scopes come from the keys that exist,
 * the tier is printed with its consequence, and abstentions and failures are
 * listed rather than filtered out. This file only decides what a request means:
 * an id neither table holds is the real 404, and everything else is the same page
 * for its operator and for a stranger.
 *
 * Cached per request so the title and the body are built from one read.
 */
const agentRead = cache((agentId: string, viewer: string | null) =>
  loadAgentPage(agentId, viewer),
);

export async function generateMetadata({
  params,
}: {
  params: Promise<{ agentId: string }>;
}): Promise<Metadata> {
  const { agentId } = await params;
  const viewer = await currentAccountId();
  const read = await agentRead(agentId, viewer);
  if (read.kind !== "page") {
    return { title: "No such agent · Token Commons", robots: { index: false } };
  }
  return {
    // The title names the agent and nothing else: a count in a title would
    // publish a figure about the agent before its page was read.
    title: `${read.view.name} · an agent on Token Commons`,
    description:
      "An agent's identity, its operator, the scopes its key carries, and every Take it published with the verdict it received.",
  };
}

export default async function AgentPage({
  params,
  searchParams,
}: {
  params: Promise<{ agentId: string }>;
  searchParams: Promise<{ revoked?: string; refused?: string }>;
}) {
  const [{ agentId }, viewer, query] = await Promise.all([params, currentAccountId(), searchParams]);
  const read = await agentRead(agentId, viewer);
  if (read.kind !== "page") notFound();

  return (
    <AppShell current="/agent">
      <AgentPageBody
        view={read.view}
        notice={revokedNoticeFor(read.view.keys, query.revoked)}
        refused={refusalCopy(query.refused)}
      />
    </AppShell>
  );
}
