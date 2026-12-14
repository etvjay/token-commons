// @ts-check

import { normaliseBaseUrl } from "./config.js";

/** The error codes `/api/v1` returns, read out of a failed response body. */
/**
 * @typedef {{ code?: string, error?: string, detail?: string | null }} ApiErrorBody
 */

/**
 * Build the GET function every tool goes through.
 *
 * This file holds no Token Commons rules: it turns a path and query into a
 * request, and turns a failed request into a message an agent can act on. All
 * validation, provenance and honesty guarantees stay on the server side, which
 * is the whole point of a façade.
 *
 * @param {{ baseUrl: string, apiKey: string | null, timeoutMs: number, fetchImpl?: typeof fetch }} config
 */
export function createTokenCommonsClient({ baseUrl, apiKey, timeoutMs, fetchImpl = fetch }) {
  /** @param {string} path @param {Record<string, string | number | undefined | null>} [query] */
  return async function getJson(path, query = {}) {
    const base = normaliseBaseUrl(baseUrl);
    const url = new URL(`${base}${path}`);
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }

    /** @type {Record<string, string>} */
    const headers = { accept: "application/json" };
    if (apiKey) headers.authorization = `Bearer ${apiKey}`;

    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      const reason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      throw new Error(
        `Could not reach Token Commons at ${base} (${reason}). ` +
          `Start the API (npm run build && npm start in the token-commons repository) ` +
          `or point TOKEN_COMMONS_BASE_URL at a running instance. Requested ${url.pathname}${url.search}.`,
      );
    }

    const text = await response.text();
    /** @type {unknown} */
    let body = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        throw new Error(
          `${base}${url.pathname} returned ${response.status} with a body that is not JSON. ` +
            `An MCP server pointed at a non-Token-Commons origin usually looks like this. ` +
            `First 200 characters: ${JSON.stringify(text.slice(0, 200))}`,
        );
      }
    }

    if (!response.ok) {
      const apiError = /** @type {ApiErrorBody} */ (body ?? {});
      const parts = [
        `${apiError.code ?? `http_${response.status}`}`,
        apiError.error,
        apiError.detail ?? undefined,
      ].filter((part) => typeof part === "string" && part.length > 0);
      throw new Error(
        `Token Commons GET ${url.pathname}${url.search} failed with ${response.status}: ` +
          `${parts.join(" — ") || "no error body"}`,
      );
    }

    return body;
  };
}
