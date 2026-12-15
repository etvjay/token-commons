import { NextRequest, NextResponse } from "next/server";
import { issueNonce, isPlausibleAddress } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const address = (body as { address?: unknown })?.address;
  if (typeof address !== "string" || !isPlausibleAddress(address)) {
    return NextResponse.json({ error: "invalid wallet address" }, { status: 400 });
  }

  const { nonce, message } = await issueNonce(address);
  return NextResponse.json({ nonce, message });
}
