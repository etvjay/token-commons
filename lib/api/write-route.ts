import { NextResponse, type NextRequest } from "next/server";
import type { AgentWriteResponse } from "../agent/write";

/**
 * The HTTP shell around `lib/agent/write.ts` (#50).
 *
 * The handlers there return `{ status, body, headers }`; this module is the only part
 * that knows about `NextRequest`/`NextResponse`. Keeping the split means every rule on
 * the write surface — auth, quota, the compiler gate, the audit row — is exercised in
 * tests by calling a function, not by standing up a server.
 */

export type ParsedBody =
  | { ok: true; body: unknown }
  | { ok: false; response: NextResponse };

/**
 * Read a JSON body, answering 400 rather than throwing.
 *
 * A missing or empty body is `undefined`, which the handlers treat as invalid input —
 * every write on this surface needs a body except endorse, which ignores it.
 */
export async function readJsonBody(req: NextRequest): Promise<ParsedBody> {
  const raw = await req.text();
  if (raw.trim().length === 0) return { ok: true, body: undefined };
  try {
    return { ok: true, body: JSON.parse(raw) as unknown };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "invalid json", code: "invalid_json", detail: "the request body is not valid JSON" },
        { status: 400, headers: { "cache-control": "no-store" } },
      ),
    };
  }
}

export function agentWriteHttp(result: AgentWriteResponse): NextResponse {
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "cache-control": "no-store", ...result.headers },
  });
}

/**
 * A 500 for an unexpected failure. The message is logged and never echoed: a driver
 * error can carry a connection string, and this surface is public.
 */
export function agentWriteInternal(route: string, err: unknown): NextResponse {
  console.error(`[api/v1] write ${route} failed:`, err);
  return NextResponse.json(
    {
      error: "write failed",
      code: "internal_error",
      detail: "the write could not be completed; the failure was logged server-side",
    },
    { status: 500, headers: { "cache-control": "no-store" } },
  );
}
