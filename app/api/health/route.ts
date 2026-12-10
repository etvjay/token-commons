import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  const checks: Record<string, string> = {};
  let ok = true;

  try {
    db().prepare("SELECT 1 AS x").get();
    checks.database = "ok";
  } catch (e) {
    checks.database = `error: ${e instanceof Error ? e.message : String(e)}`;
    ok = false;
  }

  checks.coingecko_key = process.env.COINGECKO_API_KEY ? "configured" : "absent (free tier)";

  return NextResponse.json(
    { ok, checks, at: new Date().toISOString() },
    { status: ok ? 200 : 503 },
  );
}
