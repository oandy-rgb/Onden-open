# syntax=docker/dockerfile:1
# Build context: monorepo root
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# patches/ before the install: the root postinstall (patch-package) applies
# them to node_modules (micromark's linear text resolver), and fails the
# build if one no longer applies.
COPY patches ./patches
COPY packages/frontend/package.json ./packages/frontend/package.json
COPY packages/backend/package.json ./packages/backend/package.json
COPY packages/markdown/package.json ./packages/markdown/package.json
COPY packages/site/package.json ./packages/site/package.json
COPY packages/contract/package.json ./packages/contract/package.json
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace=packages/frontend

FROM deps AS build
ARG PUBLIC_API_BASE_URL=/api
ENV PUBLIC_API_BASE_URL=$PUBLIC_API_BASE_URL
ARG ONDEN_BUILD_ID=
ENV ONDEN_BUILD_ID=$ONDEN_BUILD_ID
COPY packages/frontend/astro.config.mjs ./packages/frontend/astro.config.mjs
COPY packages/frontend/tsconfig.json   ./packages/frontend/tsconfig.json
COPY packages/frontend/src             ./packages/frontend/src
# The one Markdown pipeline (@onden/markdown), bundled from source (the
# frontend configs alias it to src/).
COPY packages/markdown/src             ./packages/markdown/src
# The website design package (@onden/site/react), bundled from source like markdown.
COPY packages/site/src                 ./packages/site/src
COPY packages/contract/src             ./packages/contract/src
# Where the Astro config reads those packages from.
COPY scripts/lib/workspaceAliases.mjs  ./scripts/lib/workspaceAliases.mjs
# 使用者看得到的更新說明（changes/README.md），build 時打包進前端。
COPY changes                           ./changes
COPY packages/frontend/public          ./packages/frontend/public
COPY packages/frontend/scripts         ./packages/frontend/scripts
# Licence notices of adapted code, copied into the built page (packages/frontend/scripts/codeNotices.mjs).
COPY packages/backend/notices          ./packages/backend/notices
# Node's own heap limit is a quarter of the machine's memory: 2 GB on an 8 GB server, which the build passed (exit 134).
RUN NODE_OPTIONS=--max-old-space-size=3072 npm run build --workspace=packages/frontend

# The browser version that keeps its own copy of the notes, served at /own/ beside the server page (src/lib/deviceMode.ts;
# docs/architecture/browser-app.md §24). It holds the backend too, so it needs every workspace. The same ONDEN_BUILD_ID as the page:
# one image, one version of both.
FROM node:22-alpine AS own-copy
WORKDIR /app
# Only so that this stage starts after the page's build: each of the two builds takes about 2.7 GB at its peak, and a host without swap
# cannot hold both.
COPY --from=build /app/packages/frontend/dist/client/favicon.svg /tmp/page-built
COPY package.json package-lock.json ./
COPY patches ./patches
COPY packages/frontend/package.json ./packages/frontend/package.json
COPY packages/backend/package.json ./packages/backend/package.json
COPY packages/markdown/package.json ./packages/markdown/package.json
COPY packages/site/package.json ./packages/site/package.json
COPY packages/contract/package.json ./packages/contract/package.json
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspace=packages/frontend --workspace=packages/backend --workspace=packages/markdown --workspace=packages/site --workspace=packages/contract
ARG ONDEN_BUILD_ID=
ENV ONDEN_BUILD_ID=$ONDEN_BUILD_ID
COPY scripts  ./scripts
COPY changes  ./changes
COPY packages ./packages
RUN NODE_OPTIONS=--max-old-space-size=3072 node scripts/build-browser.mjs --local-node --out=dist-own

FROM node:22-alpine AS runtime
WORKDIR /app/packages/frontend
COPY --from=build /app/packages/frontend/dist ./dist
COPY --from=own-copy /app/packages/frontend/dist-own ./dist/client/own
COPY --from=deps  /app/node_modules           /app/node_modules
COPY --from=deps  /app/packages/frontend/node_modules ./node_modules
ENV HOST=0.0.0.0
ENV PORT=80
EXPOSE 80
CMD ["node", "./dist/server/entry.mjs"]
