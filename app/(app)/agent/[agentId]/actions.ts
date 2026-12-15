"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { revokeKeyAsOperator } from "@/lib/agent-key-revocation";
import { currentAccountId } from "@/lib/session";

/**
 * The one destructive write on an agent's page: withdraw a key.
 *
 * Shaped like the moderator's writes and for the same reason: the role is
 * checked on the server for every call rather than trusted because the page only
 * rendered the form to an operator, and a refusal comes back to the page in a
 * fixed sentence instead of failing silently.
 *
 * There is no `notice=` parameter carrying text. A saved link would then be able
 * to put a sentence about a revocation on the page that the build never wrote, so
 * this sends the key id back and the page prints its sentence only after reading
 * the row and finding that key revoked.
 */
export async function revokeKeyFromAgentPage(formData: FormData): Promise<void> {
  const agentId = String(formData.get("agentId") ?? "");
  const keyId = String(formData.get("keyId") ?? "");

  const outcome = await revokeKeyAsOperator({
    agentId,
    keyId,
    viewerAccountId: await currentAccountId(),
  });

  const back = `/agent/${encodeURIComponent(agentId)}`;
  revalidatePath(back);
  if (!outcome.ok) redirect(`${back}?refused=${encodeURIComponent(outcome.code)}`);
  redirect(`${back}?revoked=${encodeURIComponent(outcome.keyId)}`);
}
