import { NextResponse } from "next/server";
import { clearSessionCookie, currentAccountId } from "@/lib/session";
import { getAccount } from "@/lib/repo";
import { queryOne } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * Who is signed in, if anyone.
 *
 * Returns only an opaque account id and the wallet address the account proved
 * control of. It never returns a signature, a nonce, or any session material.
 */
export async function GET() {
  const accountId = await currentAccountId();
  if (!accountId) return NextResponse.json({ signedIn: false });

  const account = await getAccount(accountId);
  if (!account) return NextResponse.json({ signedIn: false });

  const wallet = await queryOne<{ wallet_address: string; network: string }>(
    "SELECT wallet_address, network FROM wallet_identities WHERE account_id = $1 ORDER BY verified_at ASC LIMIT 1",
    [accountId],
  );

  return NextResponse.json({
    signedIn: true,
    accountId,
    displayName: account.display_name,
    walletAddress: wallet?.wallet_address ?? null,
    network: wallet?.network ?? null,
  });
}

/** Sign out. Only clears our own cookie — the wallet stays connected in the browser. */
export async function DELETE() {
  await clearSessionCookie();
  return NextResponse.json({ ok: true, signedIn: false });
}
