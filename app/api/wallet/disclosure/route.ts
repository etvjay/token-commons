import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { currentAccountId } from "@/lib/session";
import { setPublishActivity } from "@/lib/repo";

export const dynamic = "force-dynamic";

const DisclosureSchema = z.object({ publishActivity: z.boolean() });

/**
 * Store whether the account opts in to publishing its activity publicly.
 *
 * PRODUCT §6: connecting a wallet never publishes a portfolio or trade history.
 * This only records an explicit choice; it defaults to false and no public
 * surface reads it yet.
 */
export async function POST(req: NextRequest) {
  const accountId = await currentAccountId();
  if (!accountId) {
    return NextResponse.json({ error: "sign in with a Solana wallet first" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const parsed = DisclosureSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "invalid disclosure setting",
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      },
      { status: 400 },
    );
  }

  const updated = await setPublishActivity(accountId, parsed.data.publishActivity);
  if (!updated) {
    return NextResponse.json({ error: "could not update the setting" }, { status: 409 });
  }

  return NextResponse.json({ ok: true, publishActivity: parsed.data.publishActivity });
}
