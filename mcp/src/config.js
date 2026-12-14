// @ts-check

/** Default matches `npm start` in the repository root. */
export const DEFAULT_BASE_URL = "http://127.0.0.1:3000";
export const DEFAULT_TIMEOUT_MS = 15000;

/**
 * Read the server's configuration from the environment.
 *
 * Nothing is validated here on purpose: a bad base URL must still let the
 * server start and list its tools, and fail with a clear message on the first
 * call. A server that refuses to start tells an agent less than one that says
 * "cannot reach http://...".
 *
 * @param {Record<string, string | undefined>} [env]
 */
export function readConfig(env = process.env) {
  const rawBase = (env.TOKEN_COMMONS_BASE_URL ?? "").trim() || DEFAULT_BASE_URL;
  const rawTimeout = (env.TOKEN_COMMONS_TIMEOUT_MS ?? "").trim();
  const timeoutMs = rawTimeout ? Number(rawTimeout) : DEFAULT_TIMEOUT_MS;

  return {
    baseUrl: rawBase,
    apiKey: (env.TOKEN_COMMONS_API_KEY ?? "").trim() || null,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_TIMEOUT_MS,
  };
}

/**
 * Parse and sanity-check the base URL.
 *
 * @param {string} baseUrl
 * @returns {string} the URL without a trailing slash
 */
export function normaliseBaseUrl(baseUrl) {
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new Error(
      `TOKEN_COMMONS_BASE_URL is not a valid URL: ${JSON.stringify(baseUrl)}. ` +
        `Set it to the Token Commons origin, for example http://127.0.0.1:3000.`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `TOKEN_COMMONS_BASE_URL must be http or https, got ${parsed.protocol}.`,
    );
  }
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
}
