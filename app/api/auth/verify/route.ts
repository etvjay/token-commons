import { NextRequest, NextResponse } from "next/server";
import { verifySignature, isPlausibleAddress } from "@/lib/auth";
import { setSessionCookie } from "@/lib/session";
import { createAccountWithWallet, findAccountByWallet } from "@/lib/repo";

export const dynamic = "force-dynamic";

const NETWORK = "solana-mainnet-beta";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const { address, signature, nonce } = (body ?? {}) as Record<string, unknown>;
  if (
    typeof address !== "string" ||
    typeof signature !== "string" ||
    typeof nonce !== "string" ||
    !isPlausibleAddress(address)
  ) {
    return NextResponse.json({ error: "address, signature and nonce are required" }, { status: 400 });
  }

  const result = await verifySignature(address, signature, nonce);
  if (!result.ok) {
    return NextResponse.json({ error: `verification failed: ${result.reason}` }, { status: 401 });
  }

  const existing = await findAccountByWallet(NETWORK, address);
  const accountId = existing
    ? existing.id
    : await createAccountWithWallet(NETWORK, address, null);

  await setSessionCookie(accountId);
  // `firstRun` is what sends a brand new account to onboarding. It is true only
  // when this signature created the account, never when an existing one signed in.
  return NextResponse.json({
    ok: true,
    accountId,
    firstRun: !existing,
    displayName: existing?.display_name ?? null,
  });
}
