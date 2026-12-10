import { NextResponse } from "next/server";
import { queryOne } from "@/lib/db";
import { resolveCoinGeckoConfig } from "@/lib/coingecko";

export const dynamic = "force-dynamic";

export async function GET() {
  const checks: Record<string, string> = {};
  let ok = true;

  try {
    await queryOne("SELECT 1 AS x");
    checks.database = "ok";
  } catch (e) {
    checks.database = `error: ${e instanceof Error ? e.message : String(e)}`;
    ok = false;
  }

  const cg = resolveCoinGeckoConfig();
  checks.coingecko_key = process.env.COINGECKO_API_KEY?.trim() ? `configured (${cg.plan})` : "absent (free tier)";
  checks.coingecko_plan = `${cg.plan} -> ${cg.baseUrl}`;

  return NextResponse.json(
    { ok, checks, at: new Date().toISOString() },
    { status: ok ? 200 : 503 },
  );
}
