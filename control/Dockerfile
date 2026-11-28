# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

# AWA's control plane for Google Cloud Run.
#
# Built from the repository root, since the control plane bundles `core/` and reads `agent/`:
#
#   docker build -f control/Dockerfile -t awa-control .
#
# The build stage installs the control workspace with its dev dependencies and bundles
# `src/main.ts` (and `@awa/core`) into `dist/main.js` with esbuild. The runtime stage installs only
# production dependencies, which include the Claude Agent SDK's `claude` binary for this platform,
# and runs as the unprivileged `node` user on Cloud Run's `PORT`. npm 11 is used because npm 10's
# installer fails on this workspace.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY control/package.json control/
COPY web/package.json web/
RUN npx -y npm@11 ci --workspace control
COPY catalog.json ./
COPY core core
COPY control control
RUN npm run build --workspace control

FROM node:22-slim
# The agent's child process verifies TLS with the system's certificates.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    PORT=8080 \
    AWA_AGENT_DIR=/app/agent \
    AWA_AGENT_HOME=/tmp/awa-agent
WORKDIR /app
COPY package.json package-lock.json ./
COPY core/package.json core/
COPY control/package.json control/
COPY web/package.json web/
RUN npx -y npm@11 ci --omit=dev --workspace control && npm cache clean --force && rm -rf /root/.npm
COPY --from=build /app/control/dist control/dist
COPY agent agent
USER node
WORKDIR /app/control
EXPOSE 8080
CMD ["node", "dist/main.js"]
