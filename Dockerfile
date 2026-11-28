# syntax=docker/dockerfile:1
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:e9f565d32859f0cbfb52125eafe8be39390f24dac302dc3cdf566e8ba3ab21ee
FROM ${NODE_IMAGE} AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

FROM base AS dependencies
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM dependencies AS builder
ARG NEXT_PUBLIC_BASE_PATH=""
ENV NEXT_PUBLIC_BASE_PATH=${NEXT_PUBLIC_BASE_PATH}
COPY . .
RUN mkdir -p public && npm run build

FROM base AS production-dependencies
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM base AS app
ENV NODE_ENV=production PORT=3100 HOSTNAME=0.0.0.0 ROOST_DATA_DIR=/app/.data
RUN groupadd -g 10001 roost && useradd -u 10001 -g 10001 -M roost \
    && mkdir -p /app/.data && chown 10001:10001 /app/.data
COPY --from=builder --chown=10001:10001 /app/.next/standalone ./
COPY --from=builder --chown=10001:10001 /app/.next/static ./.next/static
COPY --from=builder --chown=10001:10001 /app/public ./public
COPY --chown=10001:10001 lib/schema.sql ./lib/schema.sql
COPY --chown=10001:10001 evals/*.json ./evals/
USER 10001:10001
EXPOSE 3100
CMD ["node", "server.js"]

FROM base AS worker
ENV NODE_ENV=production ROOST_DATA_DIR=/app/.data
RUN groupadd -g 10001 roost && useradd -u 10001 -g 10001 -M roost \
    && mkdir -p /app/.data && chown 10001:10001 /app/.data
COPY --from=production-dependencies --chown=10001:10001 /app/node_modules ./node_modules
COPY --chown=10001:10001 package.json tsconfig.json ./
COPY --chown=10001:10001 lib ./lib
COPY --chown=10001:10001 scripts/worker.ts scripts/migrate.ts ./scripts/
COPY --chown=10001:10001 evals/*.json ./evals/
COPY --chown=10001:10001 sandbox/*.mjs ./sandbox/
USER 10001:10001
CMD ["node", "--import", "tsx", "scripts/worker.ts"]
