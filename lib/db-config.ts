/**
 * How to reach PostgreSQL, decided from the environment alone.
 *
 * Nothing here opens a socket, so every rule below is testable without a
 * database. `lib/db.ts` is the only caller that turns this into a pool.
 *
 * Two decisions live in this file, and both are deliberate:
 *
 *   1. **TLS is decided by `sslmode` in `DATABASE_URL`**, following libpq, plus
 *      `DATABASE_SSL_CA` for a certificate the host does not already trust. A
 *      connection string written by an operator against a managed database
 *      (`?sslmode=require`) therefore behaves the way that operator expects. The
 *      next section of this file has the full table.
 *
 *   2. **TLS is required in production.** A production process will not open a
 *      plaintext connection to a host that is not loopback, because the app on
 *      Vercel reaches the database across the public internet. The one way past
 *      that is `DATABASE_TLS=off`, which is an explicit, documented operator
 *      choice for a trusted private network and says so in the log.
 *
 * The `sslmode` query parameters are stripped from the string handed to `pg`
 * rather than left for the driver to interpret. Two measured reasons: `pg` merges
 * the parsed connection string over any explicit `ssl` option, so an explicit
 * object would be silently replaced; and `sslrootcert/...` makes the driver read
 * that path off the local filesystem during parse, which throws on a platform
 * where the file was never there.
 */

/** A certificate bundle or CA path, as npm's `pg` understands it. */
export interface TlsOptions {
  ca?: string;
  rejectUnauthorized: boolean;
  checkServerIdentity?: () => undefined;
}

export type TlsMode = "disable" | "require" | "verify-ca" | "verify-full" | "no-verify";

/** The subset of the environment this module reads. Passed in so tests can drive it. */
export interface DatabaseEnv {
  DATABASE_URL?: string;
  DATABASE_SSL_CA?: string;
  DATABASE_TLS?: string;
  NODE_ENV?: string;
  VERCEL?: string;
  AWS_LAMBDA_FUNCTION_NAME?: string;
  TOKEN_COMMONS_SERVERLESS?: string;
  TOKEN_COMMONS_AUTO_MIGRATE?: string;
  TOKEN_COMMONS_DB_POOL_MAX?: string;
}

export interface ResolvedTls {
  /** `false` for a plaintext connection. */
  ssl: false | TlsOptions;
  /** The mode that was applied, or `off` when no TLS was configured at all. */
  mode: TlsMode | "off";
  /** True only when the server certificate is actually checked. */
  verified: boolean;
  /** One line for the log when the connection is weaker than the default. Never a credential. */
  warning: string | null;
}

/** Modes libpq defines and this app implements. `prefer` is deliberately absent. */
const SSL_MODES: readonly TlsMode[] = ["disable", "require", "verify-ca", "verify-full", "no-verify"];

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/**
 * Split the connection string into "what pg should see" and "the TLS parameters".
 *
 * Everything before the first `?` is preserved byte for byte, because a password
 * with a percent escape in it must not be re-encoded by a URL round trip. Only
 * the query string is rewritten, and only to remove the keys this module owns.
 */
export function splitTlsParams(connectionString: string): {
  connectionString: string;
  sslmode: string | null;
} {
  const q = connectionString.indexOf("?");
  if (q < 0) return { connectionString, sslmode: null };

  const head = connectionString.slice(0, q);
  const params = new URLSearchParams(connectionString.slice(q + 1));

  const sslmode = params.get("sslmode");
  // `ssl=true` is the other spelling pg accepts for "use TLS". libpq has no such
  // parameter, but a URL written for node-postgres may carry it, so it is read
  // and removed here too instead of producing two competing answers.
  const sslFlag = params.get("ssl");
  const owned = ["sslmode", "sslrootcert", "sslcert", "sslkey", "ssl"];
  for (const key of owned) params.delete(key);

  const rest = params.toString();
  const cleaned = rest ? `${head}?${rest}` : head;

  let mode = sslmode;
  if (!mode && (sslFlag === "true" || sslFlag === "1")) mode = "verify-full";

  return { connectionString: cleaned, sslmode: mode };
}

/**
 * The host pg will dial, or null when the URL asks for a Unix socket.
 *
 * Only used to answer "is this a network hop", so it reads the authority itself
 * rather than routing the string through `URL`, which would also mangle a
 * password that was not percent-encoded.
 */
export function databaseHost(connectionString: string): string | null {
  const withoutQuery = connectionString.split("?")[0];
  const schemeAt = withoutQuery.indexOf("://");
  let authority = schemeAt >= 0 ? withoutQuery.slice(schemeAt + 3) : withoutQuery;
  // postgres:///dbname and postgres://%2Fvar%2Frun: "the local socket".
  if (!authority || authority.startsWith("/")) return null;
  const at = authority.lastIndexOf("@");
  if (at >= 0) authority = authority.slice(at + 1);
  // Drop the path, keeping the authority.
  const slash = authority.indexOf("/");
  if (slash >= 0) authority = authority.slice(0, slash);
  if (!authority) return null;
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    return close > 0 ? authority.slice(0, close + 1) : authority;
  }
  const colon = authority.lastIndexOf(":");
  return colon >= 0 ? authority.slice(0, colon) : authority;
}

export function isLoopbackHost(host: string | null): boolean {
  if (host === null) return true;
  return LOOPBACK_HOSTS.has(host.toLowerCase());
}

/**
 * Read the certificate an operator supplied.
 *
 * It is either the PEM text itself or a path to it. A PEM pasted into a hosting
 * dashboard usually keeps its newlines as the two characters `\n`, so that form
 * is accepted as well; without this a certificate looks present and fails every
 * handshake.
 */
export function readCertificate(raw: string | undefined, exists: (p: string) => boolean, read: (p: string) => string): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  if (value.includes("BEGIN CERTIFICATE")) return value.replace(/\\n/g, "\n");
  if (exists(value)) return read(value);
  throw new Error(
    "DATABASE_SSL_CA is neither PEM text (it has no BEGIN CERTIFICATE line) nor a file that exists. " +
      "Set it to the certificate body, or to an absolute path on this machine.",
  );
}

function sslError(mode: string): Error {
  return new Error(
    `DATABASE_URL has sslmode=${mode}, which this app does not implement. ` +
      `Use one of disable, require, verify-ca, verify-full, no-verify. ` +
      `sslmode=prefer is refused on purpose: the driver has no fallback, so it would silently mean something else.`,
  );
}

/**
 * Decide the TLS options for one connection string.
 *
 * The table, which is libpq's and is the one an operator reading psql's manual
 * will expect:
 *
 * | sslmode        | encrypted | certificate checked | hostname checked |
 * |----------------|-----------|---------------------|------------------|
 * | disable        | no        | n/a                 | n/a              |
 * | require        | yes       | no                  | no               |
 * | no-verify      | yes       | no                  | no               |
 * | verify-ca      | yes       | yes, against the CA | no               |
 * | verify-full    | yes       | yes, against the CA | yes              |
 *
 * No mode is chosen by default: an absent `sslmode` on a loopback host is a
 * plaintext local connection, and anywhere else in production it is refused.
 */
export function resolveTls(env: DatabaseEnv, deps: { exists: (p: string) => boolean; read: (p: string) => string }): ResolvedTls {
  const url = env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Copy .env.example to .env and fill it in, or set it in the deployment environment.",
    );
  }

  const { sslmode } = splitTlsParams(url);
  const host = databaseHost(url);
  const loopback = isLoopbackHost(host);
  const production = env.NODE_ENV === "production";
  const tlsForcedOff = (env.DATABASE_TLS ?? "").trim().toLowerCase() === "off";

  if (sslmode !== null && !(SSL_MODES as readonly string[]).includes(sslmode)) throw sslError(sslmode);

  const plaintext = (): ResolvedTls => {
    if (tlsForcedOff) {
      return {
        ssl: false,
        mode: "off",
        verified: false,
        warning:
          "DATABASE_TLS=off: the connection to PostgreSQL is unencrypted. " +
          "This is only correct on a trusted private network.",
      };
    }
    if (production && !loopback) {
      throw new Error(
        `PostgreSQL at ${host ?? "the local socket"} would be reached without TLS. ` +
          `Add sslmode=verify-ca (with DATABASE_SSL_CA) or sslmode=require to DATABASE_URL. ` +
          `If this host is on a trusted private network with no other option, set DATABASE_TLS=off and record why.`,
      );
    }
    return { ssl: false, mode: "off", verified: false, warning: null };
  };

  if (sslmode === "disable") return plaintext();

  if (sslmode === null) return plaintext();

  const ca = readCertificate(env.DATABASE_SSL_CA, deps.exists, deps.read);

  if (sslmode === "require" || sslmode === "no-verify") {
    return {
      ssl: { ...(ca ? { ca } : {}), rejectUnauthorized: false },
      mode: sslmode,
      verified: false,
      warning:
        `sslmode=${sslmode}: the connection to PostgreSQL is encrypted but the server certificate is not checked. ` +
        `sslmode=verify-ca plus DATABASE_SSL_CA checks it.`,
    };
  }

  if (sslmode === "verify-ca") {
    if (!ca) {
      throw new Error(
        "sslmode=verify-ca needs the certificate to verify. Set DATABASE_SSL_CA to the CA " +
          "that signed the server certificate (PEM text or a path). Use sslmode=require only if you " +
          "have decided not to check it.",
      );
    }
    // libpq's verify-ca checks the chain and not the hostname, which is what makes
    // it usable with a certificate issued for an internal name.
    return {
      ssl: { ca, rejectUnauthorized: true, checkServerIdentity: () => undefined },
      mode: sslmode,
      verified: true,
      warning: null,
    };
  }

  return {
    ssl: { ...(ca ? { ca } : {}), rejectUnauthorized: true },
    mode: "verify-full",
    verified: true,
    warning: null,
  };
}

export interface PoolLimits {
  max: number;
  idleTimeoutMillis: number;
  connectionTimeoutMillis: number;
  statementTimeoutMs: number;
  queryTimeoutMs: number;
  allowExitOnIdle: boolean;
  serverless: boolean;
}

/** True on a platform that runs the app as short lived, many way parallel instances. */
export function isServerless(env: DatabaseEnv): boolean {
  return Boolean(env.VERCEL) || Boolean(env.AWS_LAMBDA_FUNCTION_NAME) || env.TOKEN_COMMONS_SERVERLESS === "1";
}

/**
 * Pool sizes, and why they are these numbers.
 *
 * A serverless platform runs one copy of this process per concurrent invocation
 * burst and freezes it between requests. Every copy holds whatever connections
 * its pool opened, so the total is `pool max x live instances`, which is a number
 * nobody controls. That is why the per-instance ceiling is small:
 *
 *   - `max: 2` is the ceiling a managed PostgreSQL can survive being multiplied
 *     by. A page issues up to six reads at once (the profile page), so two means
 *     those reads run in waves of two and a queued statement waits for a socket
 *     rather than failing; the pool hands the next free connection to whoever is
 *     waiting. The cost is a little latency on the widest pages, and the gain is
 *     that a hundred instances cannot ask for three hundred connections. Behind
 *     PgBouncer in transaction mode a connection is far cheaper, so
 *     `TOKEN_COMMONS_DB_POOL_MAX=3` (or more) is comfortable there; that is an
 *     operator's call and not a different code path.
 *   - `idleTimeoutMillis: 5000` releases a connection soon after a burst. A frozen
 *     instance cannot close its sockets, so the shorter the window it holds one
 *     for, the fewer zombies the database has to reap.
 *   - `connectionTimeoutMillis: 5000` fails fast. A function that waits 10s for a
 *     socket and then runs a query has already spent most of its budget.
 *   - `statement_timeout: 8000` and `query_timeout: 9000` keep a slow query from
 *     outliving the function that issued it, which is where a connection gets
 *     orphaned mid-statement.
 *
 * A long lived server keeps the values it had: 10 connections, 30s idle, 30s
 * statement budget. One code path, sized by the environment it is running in.
 */
export function poolLimits(env: DatabaseEnv): PoolLimits {
  const serverless = isServerless(env);
  const override = Number(env.TOKEN_COMMONS_DB_POOL_MAX ?? "");
  const max = Number.isFinite(override) && override >= 1 ? Math.floor(override) : serverless ? 2 : 10;
  return {
    max,
    idleTimeoutMillis: serverless ? 5_000 : 30_000,
    connectionTimeoutMillis: serverless ? 5_000 : 10_000,
    statementTimeoutMs: serverless ? 8_000 : 30_000,
    queryTimeoutMs: serverless ? 9_000 : 30_000,
    allowExitOnIdle: serverless,
    serverless,
  };
}

/**
 * Whether the app may apply `lib/schema.sql` by itself on first use.
 *
 * On by default, because that is what makes a fresh database boot from nothing.
 * A production deployment turns it off and runs `npm run db:migrate` with a role
 * that may change the schema, so the role the app runs as only ever needs to read
 * and write rows.
 */
export function autoMigrate(env: DatabaseEnv): boolean {
  const raw = (env.TOKEN_COMMONS_AUTO_MIGRATE ?? "").trim().toLowerCase();
  if (raw === "") return true;
  return !(raw === "0" || raw === "off" || raw === "false" || raw === "no");
}
