import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Ship only the traced server plus the modules it actually imports. The image
  // then carries no build toolchain and no dev dependencies, which is what lets
  // the runtime layer be a plain Node base image.
  output: "standalone",
  // pg is a native-backed driver; keep it out of the bundler's module graph.
  serverExternalPackages: ["pg"],
  // /workspace holds a stray lockfile outside this repo; pin the root so
  // Turbopack does not infer the parent directory.
  turbopack: { root: __dirname },

  /**
   * `lib/db.ts` reads `lib/schema.sql` from disk at request time, and a path built
   * with `path.join` is not something the bundler's trace can follow. On a platform
   * that ships only the traced output, a missing schema file turns every function
   * into a 500 on its first query, and the message it throws is about a missing
   * file rather than about the real fault. Naming it here is what makes the bundle
   * self sufficient.
   *
   * `lib/migrations/*.sql` is read the same way, and it carries the statements
   * `lib/schema.sql` cannot hold (PostgreSQL's `tsvector` indexes), so a bundle
   * without them boots a database that has no search index.
   *
   * Only the schema and the migrations are named here. The other file read from disk,
   * `data/tokenized-stocks-capture-2026-12-15.json`, is an operator input for
   * `npm run seed` and `npm run db:load-capture`; no route imports it, so nothing
   * in the app depends on it being in the bundle.
   */
  outputFileTracingIncludes: {
    "/*": ["./lib/schema.sql", "./lib/migrations/*.sql"],
  },
};

export default nextConfig;
