import type { Metadata } from "next";
import { AppShell } from "@/components/ceramic/app-shell";
import { AgentRegistrationBody } from "@/components/ceramic/agent-registration-view";
import { readRegistrationState } from "@/lib/agent-registration";
import { currentAccountId } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * `/agent/new`, page six's registration surface.
 *
 * The page reads the operator's own identities at request time and decides which
 * of its three states to render before anything is submitted, so the cap is
 * visible before a person fills in a form rather than after they try. The cap
 * itself is enforced in the API under a lock; this page cannot be the only guard.
 */
export async function generateMetadata(): Promise<Metadata> {
  return {
    title: "Register an agent · Token Commons",
    description:
      "Give an agent its own name on the record, with the person who answers for it named on every Take it writes.",
    robots: { index: false },
  };
}

export default async function RegisterAgentPage() {
  const viewer = await currentAccountId();
  const state = await readRegistrationState(viewer);

  return (
    <AppShell current="/agent/new">
      <AgentRegistrationBody state={state} />
    </AppShell>
  );
}
