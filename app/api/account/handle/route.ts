import { NextRequest, NextResponse } from "next/server";
import { currentAccountId } from "@/lib/session";
import { setDisplayName } from "@/lib/repo";
import { normalizeHandle, validateHandle } from "@/lib/identity";

export const dynamic = "force-dynamic";

/**
 * Set the display handle on the signed-in account.
 *
 * The account id comes from the session cookie and never from the body, so this
 * can only ever rename the caller. The rules live in `lib/identity.ts` and are
 * the same ones the onboarding form shows, so a client that skips the form is
 * held to exactly the same standard.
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

  const raw = normalizeHandle((body as { handle?: unknown })?.handle);
  const check = validateHandle(raw);
  if (!check.ok) {
    return NextResponse.json({ error: check.message }, { status: 400 });
  }

  const updated = await setDisplayName(accountId, check.value);
  if (!updated) {
    return NextResponse.json({ error: "could not save the handle" }, { status: 409 });
  }

  return NextResponse.json({ ok: true, handle: check.value });
}
