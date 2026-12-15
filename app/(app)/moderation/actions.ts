"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { hideTarget, isModerator, releaseTarget } from "@/lib/moderation";
import { REPORT_TARGET_TYPES, type ReportTargetType } from "@/lib/reports";
import { currentAccountId } from "@/lib/session";

/**
 * The two moderator writes, and nothing else.
 *
 * Both check the role on the server for every call rather than trusting that
 * the page was only rendered for a moderator, and both record the acting
 * account. A refused act sends the moderator back to the queue with the reason
 * on screen instead of failing silently.
 */

function parseTarget(formData: FormData): { targetType: ReportTargetType; targetId: string } | null {
  const targetType = String(formData.get("targetType") ?? "");
  const targetId = String(formData.get("targetId") ?? "");
  if (!REPORT_TARGET_TYPES.includes(targetType as ReportTargetType) || !targetId) return null;
  return { targetType: targetType as ReportTargetType, targetId };
}

function back(params: Record<string, string>): never {
  const query = new URLSearchParams(params).toString();
  revalidatePath("/moderation");
  redirect(`/moderation${query ? `?${query}` : ""}`);
}

export async function hideReportedItem(formData: FormData): Promise<void> {
  const accountId = await currentAccountId();
  if (!(await isModerator(accountId))) notFoundLike();
  const target = parseTarget(formData);
  if (!target) back({ error: "That form did not name an item." });

  const result = await hideTarget({
    targetType: target.targetType,
    targetId: target.targetId,
    moderatorAccountId: accountId!,
    reason: String(formData.get("reason") ?? ""),
  });
  if (!result.ok) back({ error: result.error });
  back({ notice: "The item is hidden from the public record. The row is intact and the reason is shown on the item." });
}

export async function releaseReportedItem(formData: FormData): Promise<void> {
  const accountId = await currentAccountId();
  if (!(await isModerator(accountId))) notFoundLike();
  const target = parseTarget(formData);
  if (!target) back({ error: "That form did not name an item." });

  const result = await releaseTarget({
    targetType: target.targetType,
    targetId: target.targetId,
    moderatorAccountId: accountId!,
    reason: String(formData.get("reason") ?? ""),
  });
  if (!result.ok) back({ error: result.error });
  back({ notice: "The item is back on the public record, and both the hide and the release stay in its history." });
}

function notFoundLike(): never {
  back({ error: "Moderation actions need a moderator account." });
}
