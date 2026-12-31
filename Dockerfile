# syntax=docker/dockerfile:1

# Noviant (Next.js App Router + Prisma + pgvector). One image, two roles:
#   web:    docker run --rm -p 3000:3000 --env-file .env corely
#   worker: docker run --rm --env-file .env corely npm run worker
# docker-compose.yml runs both. The app needs Postgres with pgvector (DATABASE_URL).
#
# Stages: base (OS packages) → deps (all packages, for the build) → builder (next build)
#         → prod-deps (runtime packages only) → runner (non-root, no dev tools, no build cache).


# ── base ──────────────────────────────────────────────────────────────────────
# Debian slim, not Alpine: the Prisma engine needs OpenSSL/glibc. ca-certificates for HTTPS to
# OpenAI, Notion, Google and the other providers.
FROM node:22-bookworm-slim AS base
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1


# ── deps: every package, needed to build ─────────────────────────────────────
FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci


# ── builder ──────────────────────────────────────────────────────────────────
FROM base AS builder
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NODE_ENV=production
# The type-check step of `next build` needs more than Node's default ~2 GB heap.
ENV NODE_OPTIONS=--max-old-space-size=4096
# `npm run build` = prisma generate + next build. No database or API keys needed at build time.
RUN npm run build


# ── prod-deps: runtime packages only ─────────────────────────────────────────
FROM base AS prod-deps
COPY package.json package-lock.json ./
# Three packages the app needs at run time are listed under devDependencies in package.json:
# @prisma/adapter-pg and pg (lib/db.ts) and tsx (npm run worker, scripts). Inside this stage only,
# move them to dependencies, then install production packages. npm keeps the versions pinned in
# package-lock.json. (Once package.json lists them under dependencies, the node line can go.)
RUN node -e "const fs=require('fs');const p=require('./package.json');for(const n of ['@prisma/adapter-pg','pg','tsx']){if(p.devDependencies&&p.devDependencies[n]){p.dependencies[n]=p.devDependencies[n];delete p.devDependencies[n];}}fs.writeFileSync('package.json',JSON.stringify(p,null,2));" \
    && npm install --omit=dev --no-audit --no-fund \
    && npm cache clean --force
# The generated Prisma client (and its engine) comes from the build stage.
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma


# ── runner ───────────────────────────────────────────────────────────────────
FROM base AS runner
ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/package.json /app/next.config.ts /app/tsconfig.json /app/prisma.config.ts ./
COPY --from=builder --chown=node:node /app/.next ./.next
COPY --from=builder --chown=node:node /app/public ./public
# Sources the worker and scripts run directly through tsx, plus the schema for prisma CLI commands.
COPY --from=builder --chown=node:node /app/lib ./lib
COPY --from=builder --chown=node:node /app/modules ./modules
COPY --from=builder --chown=node:node /app/workers ./workers
COPY --from=builder --chown=node:node /app/scripts ./scripts
COPY --from=builder --chown=node:node /app/prisma ./prisma
# Build leftovers the server never reads (the build cache alone is ~1 GB).
RUN rm -rf .next/cache .next/trace .next/types

# Non-root. The node image ships a "node" user.
USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "run", "start"]


# ── Notes ────────────────────────────────────────────────────────────────────
# Env: pass at run time (--env-file). Nothing secret is baked into the image (.dockerignore).
#
# Database setup, once per database (see learning/12-jobs-pipeline.md for the migrations plan):
#   docker run --rm --env-file .env corely npx prisma migrate deploy   # or `prisma db push` until migrations exist
#   docker run --rm --env-file .env corely npx tsx scripts/init-pgvector.ts
#   psql "$DATABASE_URL" -f prisma/sql/010_jobs.sql   (and the other prisma/sql files)
