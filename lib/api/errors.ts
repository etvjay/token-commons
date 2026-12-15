import { NextResponse } from "next/server";
import { unavailableEntry, type Provenance } from "./provenance";

/**
 * One error shape for the public read API (#48).
 *
 * `{ error, code, detail }` is the shape `POST /api/takes` already returns for
 * a forecast it refuses, so an agent that learned one route can read every
 * other one. `provenance` is present on errors too, and says `unavailable` with
 * the same reason: a failed read is a fact about the data, not only about the
 * request.
 */
export const API_ERROR_CODES = {
  unknownToken: "unknown_token",
  unknownTake: "unknown_take",
  unknownAgent: "unknown_agent",
  invalidQuery: "invalid_query",
  rateLimited: "rate_limited",
  internal: "internal_error",
  /** A moderator hid the item: it exists, and its content is not published. */
  hidden: "hidden",
} as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

export interface ApiErrorBody {
  error: string;
  code: ApiErrorCode;
  detail: string | null;
  provenance: Provenance;
}

export function apiErrorBody(args: {
  code: ApiErrorCode;
  error: string;
  detail?: string | null;
  /** Provenance key naming what failed, e.g. `tokens`, `take`, `request`. */
  source?: string;
  now?: string;
}): ApiErrorBody {
  const detail = args.detail ?? null;
  const source = args.source ?? "request";
  return {
    error: args.error,
    code: args.code,
    detail,
    // The reason is the failure itself, not the pointer in `detail`: a caller
    // reading only provenance still learns why the read produced nothing.
    provenance: {
      [source]: unavailableEntry("token-commons", args.error),
    },
  };
}

export function jsonError(
  status: number,
  args: {
    code: ApiErrorCode;
    error: string;
    detail?: string | null;
    source?: string;
    now?: string;
    headers?: Record<string, string>;
  },
): NextResponse {
  return NextResponse.json(apiErrorBody(args), {
    status,
    headers: { "cache-control": "no-store", ...(args.headers ?? {}) },
  });
}

/**
 * 500 for an unexpected read failure. The raw message is logged server-side and
 * never echoed: a driver error can carry a connection string, and this surface
 * is public.
 */
export function internalError(source: string, err: unknown): NextResponse {
  console.error(`[api/v1] ${source} read failed:`, err);
  return jsonError(500, {
    code: API_ERROR_CODES.internal,
    error: "read failed",
    detail: `${source} could not be read; the failure was logged server-side`,
    source,
  });
}
