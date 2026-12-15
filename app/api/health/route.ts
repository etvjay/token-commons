import { NextResponse } from "next/server";
import { readFileSync } from "node:fs";
import path from "node:path";
import { queryOne } from "@/lib/db";
import { resolveCoinGeckoConfig } from "@/lib/coingecko";
import { resolveAppVersion } from "@/lib/app-version";

export const dynamic = "force-dynamic";

/**
 * GET /api/health
 *
 * Liveness plus one dependency read: whether PostgreSQL answers. It never
 * reports a credential, a connection string, or a host: the body names state
 * ("ok" / "error"), the plan in use, and the version, and nothing else.
 */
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
    {
      ok,
      version: resolveAppVersion({
        readFile: (p) => readFileSync(p, "utf8"),
        cwd: process.cwd(),
        env: process.env,
        join: path.join,
      }),
      checks,
      at: new Date().toISOString(),
    },
    { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } },
  );
}
