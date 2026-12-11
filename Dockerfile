# syntax=docker/dockerfile:1

# Token Commons runs as a standard `next start` server: the production image
# carries the built `.next` output, the runtime dependencies and the schema file
# that `lib/db.ts` reads from disk. No `.env` is ever copied in — every value is
# supplied by the hosting platform at runtime.

# ---- dependencies (all, because the build needs the toolchain) --------------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# ---- build ----------------------------------------------------------------
FROM node:22-bookworm-slim AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# No secrets are read at build time: every route is dynamic, so the build is
# deterministic and the image contains no credentials.
RUN npm run build

# ---- runtime --------------------------------------------------------------
FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN groupadd --system --gid 1001 nodejs \
 && useradd --system --uid 1001 --gid nodejs --no-create-home nextjs

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force

COPY --from=builder --chown=nextjs:nodejs /app/.next ./.next
COPY --chown=nextjs:nodejs next.config.ts ./
# `lib/db.ts` loads the schema with fs at runtime, so it must exist on disk.
COPY --chown=nextjs:nodejs lib/schema.sql ./lib/schema.sql

USER nextjs
EXPOSE 3000

CMD ["npm", "run", "start"]
