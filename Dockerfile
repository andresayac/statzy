# Statzy image: builds the server and the web app, then runs
# them on a small image with production dependencies only.

# Built once on the builder's own platform: the JavaScript it makes is the same for every architecture.
FROM --platform=$BUILDPLATFORM node:24-slim AS build
WORKDIR /app
RUN npm install -g pnpm@12.9.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json vite.config.ts vite.frame.config.ts vite.core.config.ts ./
COPY src ./src
COPY web ./web
# The server and the web app only. The core plugin is kept built in the repository (plugins/core/index.js,
# checked by test/core-build.test.ts) and the image takes plugins/ as committed, below: build:core is not run here.
RUN pnpm run build:server && pnpm run build:app

# slim, not alpine: the file store (DuckDB) ships native binaries built for glibc.
FROM node:24-slim
ARG VERSION=dev
LABEL org.opencontainers.image.title="Statzy" \
      org.opencontainers.image.description="Self-hosted dashboards with an AI assistant" \
      org.opencontainers.image.source="https://github.com/andresayac/statzy" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later" \
      org.opencontainers.image.version="$VERSION"
# Chromium prints dashboards as PDF for scheduled deliveries, with fonts for the
# symbols pages use (▲ ▼ ⚠ ✓). --build-arg PDF=false leaves it out (a smaller
# image; deliveries then go without the PDF).
ARG PDF=true
RUN if [ "$PDF" = "true" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends chromium fonts-dejavu-core fonts-liberation \
      && rm -rf /var/lib/apt/lists/*; \
    fi
# pg_dump and pg_restore for `cli backup` and `restore` on PostgreSQL, of the major version deploy/compose.yaml
# runs: a client older than the server refuses to copy it, and Debian's own is older. From the PostgreSQL
# project's packages; --build-arg PG_CLIENT=18 for a newer server, PG_CLIENT= to leave them out.
ARG PG_CLIENT=17
RUN if [ -n "$PG_CLIENT" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends postgresql-common ca-certificates \
      && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
      && apt-get install -y --no-install-recommends "postgresql-client-$PG_CLIENT" \
      && rm -rf /var/lib/apt/lists/*; \
    fi
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    PLUGINS_DIR=/app/plugins \
    DATA_DIR=/app/data \
    PDF_BROWSER=/usr/bin/chromium
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN npm install -g pnpm@12.9.1 \
 && pnpm install --prod --frozen-lockfile \
 && npm uninstall -g pnpm \
 && rm -rf /root/.local/share/pnpm /root/.cache /root/.npm
COPY --from=build /app/dist ./dist
COPY plugins ./plugins
# The licence goes with the program (AGPL).
COPY LICENSE ./
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]
