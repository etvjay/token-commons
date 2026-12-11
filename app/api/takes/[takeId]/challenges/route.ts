import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { currentAccountId } from "@/lib/session";
import { createChallenge, getTake, listChallenges } from "@/lib/repo";
import { notifyChallengeCreated } from "@/lib/notifications";

export const dynamic = "force-dynamic";

const ChallengeSchema = z.object({
  body: z.string().trim().min(2).max(4000),
});

/**
 * A challenge is a one-level objection attached to a Take. It is a comment with
 * a specific job: disagree with the reasoning, and say why.
 *
 * It is deliberately *not* a fork. A fork is a separate Take with its own
 * author, baseline, horizon and evaluation. A challenge leaves the original
 * Take untouched, which is exactly what makes the record comparable.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;

  const take = await getTake(takeId);
  if (!take) return NextResponse.json({ error: "unknown take" }, { status: 404 });

  const raw = req.headers.get("content-type") ?? "";
  let body: string | null = null;
  if (raw.includes("application/json")) {
    try {
      const json = (await req.json()) as { body?: unknown };
      body = typeof json.body === "string" ? json.body : null;
    } catch {
      return NextResponse.json({ error: "invalid json" }, { status: 400 });
    }
  } else {
    try {
      const form = await req.formData();
      const v = form.get("body");
      body = typeof v === "string" ? v : null;
    } catch {
      return NextResponse.json({ error: "invalid form body" }, { status: 400 });
    }
  }

  const parsed = ChallengeSchema.safeParse({ body });
  if (!parsed.success) {
    return NextResponse.json(
      { error: "a challenge needs at least 2 characters" },
      { status: 400 },
    );
  }

  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  const id = await createChallenge({
    takeId,
    authorType: "human",
    authorId: accountId,
    body: parsed.data.body,
    evidenceRefs: [],
  });

  // The challenge is committed; telling the author is best effort and can never
  // turn their challenge into a failure.
  await notifyChallengeCreated({
    take: { id: take.id, author_type: take.author_type, author_id: take.author_id },
    challengeId: id,
    actorAccountId: accountId,
  });

  if (raw.includes("application/json")) {
    return NextResponse.json({ ok: true, challengeId: id, takeId }, { status: 201 });
  }
  return NextResponse.redirect(new URL(`/take/${takeId}`, req.url), { status: 303 });
}

export async function GET(_req: NextRequest, ctx: { params: Promise<{ takeId: string }> }) {
  const { takeId } = await ctx.params;
  return NextResponse.json({ challenges: await listChallenges(takeId) });
}
