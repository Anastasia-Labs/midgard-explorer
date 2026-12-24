# The explorer for a public Midgard node, as two images: `api` (backend) and
# `web` (frontend). docker-compose.public.yml runs them. Nothing secret goes in,
# and everything but the build arguments below is read when a container starts.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /app
RUN corepack enable

FROM base AS api-build
COPY backend/package.json backend/pnpm-lock.yaml backend/pnpm-workspace.yaml backend/prisma.config.ts ./
COPY backend/prisma prisma
COPY backend/vendor vendor
RUN pnpm install --frozen-lockfile
COPY backend/tsconfig.json backend/tsconfig.build.json ./
COPY backend/src src
RUN pnpm build && CI=1 pnpm prune --prod --ignore-scripts

FROM base AS api
ENV NODE_ENV=production EXPLORER_DOTENV=off L2_SOURCE=public BACKEND_PORT=3101 \
  LOG_LOCATION=/tmp/explorer MIDGARD_MANIFEST_PATH=/config/deployment-manifest.json \
  RECENT_BLOCKS_LIMIT=10 RECENT_TRANSACTIONS_LIMIT=10 TRANSACTIONS_PER_PAGE=20 BLOCKS_PER_PAGE=20
COPY --from=api-build /app/package.json ./
COPY --from=api-build /app/node_modules node_modules
COPY --from=api-build /app/prisma/explorer-client prisma/explorer-client
COPY --from=api-build /app/dist dist
USER node
EXPOSE 3101
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3101/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/index.js"]

FROM base AS web-build
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
COPY frontend/app/package.json app/
COPY frontend/contracts/package.json contracts/
COPY frontend/ui/package.json ui/
RUN pnpm install --frozen-lockfile
COPY frontend .
# Compiled into the pages, so another network needs another build.
ARG NEXT_PUBLIC_NETWORK_LABEL=Preprod
ARG NEXT_PUBLIC_L1_EXPLORER_NAME=CExplorer
ARG NEXT_PUBLIC_L1_EXPLORER_TX_URL=https://preprod.cexplorer.io/tx/{hash}
ARG NEXT_PUBLIC_L1_EXPLORER_ADDRESS_URL=https://preprod.cexplorer.io/address/{address}
ENV NEXT_STANDALONE=1 MG_STRICT_CONFIG=1 NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_BASE=""
RUN pnpm build

FROM base AS web
ENV NODE_ENV=production MG_STRICT_CONFIG=1 HOSTNAME=0.0.0.0 PORT=3011 API_BASE_SERVER=http://api:3101
COPY --from=web-build /app/app/.next/standalone ./
COPY --from=web-build /app/app/.next/static app/.next/static
COPY --from=web-build /app/app/public app/public
USER node
EXPOSE 3011
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3011/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "app/server.js"]
