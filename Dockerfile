# syntax=docker/dockerfile:1

# Token Commons ships two images from this one file.
#
#   runner  the application (default target): the traced standalone server, no
#           build toolchain, no dev dependencies, running as a non-root user.
#   tools   the same source with the dev toolchain, used only for the one-off
#           database step (`npm run db:init`) that applies the schema and seeds
#           the captured dataset. It is never started as a service.
#
# No `.env` is ever copied in: `.dockerignore` excludes every environment file,
# and every value is supplied at runtime, so no credential can end up in a layer.

# The repository's CI runs Node 24 (.github/workflows/ci.yml), so that is the
# line this image follows.
ARG NODE_VERSION=24-bookworm-slim

FROM node:${NODE_VERSION} AS base
ENV NEXT_TELEMETRY_DISABLED=1

# ---- dependencies ---------------------------------------------------------
FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---- build ----------------------------------------------------------------
FROM deps AS builder
WORKDIR /app
COPY . .
# Recorded in the image so /api/health can report the exact code it runs.
RUN node -p "require('./package.json').version" > VERSION
# Every route is dynamic and no secret is read at build time, so the build needs
# no database and produces an image with no credentials in it.
RUN npm run build \
 && rm -f .next/standalone/.env .next/standalone/.env.production \
          .next/standalone/.env.local .next/standalone/.env.production.local

# ---- runtime (default target) ---------------------------------------------
FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN groupadd --system --gid 1001 nodejs \
 && useradd --system --uid 1001 --gid nodejs --no-create-home nextjs

# The standalone tracing pulls in only the `dependencies` the server imports, so
# the runtime layer installs nothing and carries no package manager at all.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
# `lib/db.ts` loads the schema with fs at runtime, which tracing cannot see.
COPY --from=builder --chown=nextjs:nodejs /app/lib/schema.sql ./lib/schema.sql
COPY --from=builder --chown=nextjs:nodejs /app/VERSION ./VERSION
COPY --chown=nextjs:nodejs deploy/healthcheck.mjs ./healthcheck.mjs

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=40s --retries=5 \
  CMD ["node", "healthcheck.mjs"]

CMD ["node", "server.js"]

# ---- database step (never a running service) ------------------------------
FROM deps AS tools
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1
COPY . .
RUN node -p "require('./package.json').version" > VERSION
CMD ["npm", "run", "db:init"]
