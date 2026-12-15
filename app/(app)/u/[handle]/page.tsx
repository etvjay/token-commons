import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/ceramic/app-shell";
import { ProfilePageBody, SharedHandleBody } from "@/components/ceramic/profile-page-view";
import { currentAccountId } from "@/lib/session";
import { loadProfile } from "@/lib/profile";
import { REPORT_REASONS, REPORT_REASON_LABEL } from "@/lib/reports";

export const dynamic = "force-dynamic";

/**
 * `/u/[handle]`, page five of the interior rebuild.
 *
 * The record itself is `lib/profile.ts`: the queries, the buckets and the rule
 * that the buckets sum back to the number published. This file only decides what
 * a request means. A handle that matches no account is the real 404, a handle two
 * accounts share is a list of them rather than a guess, and everything else is the
 * same page for its owner and for a stranger.
 *
 * The read is cached per request so the title and the body are built from one
 * database pass rather than two.
 */
const profileRead = cache((handle: string, accountId: string | null, viewer: string | null) =>
  loadProfile({ handle, accountId, viewerAccountId: viewer }),
);

/**
 * A dynamic segment arrives percent-encoded on a raw request and decoded by the
 * router. `decodeURIComponent` throws on a name that genuinely contains a percent
 * sign, so a failure means the segment was already decoded and is used as it is.
 */
function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ handle: string }>;
}): Promise<Metadata> {
  const { handle } = await params;
  const viewer = await currentAccountId();
  const read = await profileRead(decodeSegment(handle), null, viewer);
  if (read.kind === "not_found") {
    return { title: "No such account · Token Commons", robots: { index: false } };
  }
  const name = read.kind === "profile" ? read.view.handle : read.handle;
  return {
    title: `${name ?? "An account"} · Token Commons`,
    // The title names the handle and nothing else: a page whose title carried a
    // count would publish a figure about someone before they read the page.
    description: "Takes published by this address, each with its declared condition and the verdict it received.",
  };
}

export default async function ProfilePage({
  params,
  searchParams,
}: {
  params: Promise<{ handle: string }>;
  searchParams: Promise<{ a?: string }>;
}) {
  const [{ handle }, query, viewer] = await Promise.all([params, searchParams, currentAccountId()]);
  const read = await profileRead(decodeSegment(handle), query.a ?? null, viewer);
  if (read.kind === "not_found") notFound();

  return (
    <AppShell current="">
      {read.kind === "shared" ? (
        <SharedHandleBody handle={read.handle} entries={read.entries} />
      ) : (
        <ProfilePageBody
          view={read.view}
          reportReasons={REPORT_REASONS.map((reason) => ({
            value: reason,
            label: REPORT_REASON_LABEL[reason],
          }))}
        />
      )}
    </AppShell>
  );
}
