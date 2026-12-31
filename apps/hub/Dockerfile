# syntax=docker/dockerfile:1
# Build from the repository root: docker build -f apps/hub/Dockerfile .
# The image's pnpm switches to the version in devEngines.packageManager, and pnpm install
# fetches the Node.js in devEngines.runtime, so only the pnpm major is pinned here.
FROM ghcr.io/pnpm/pnpm:12 AS dependencies
WORKDIR /repo
# Fetch the pinned pnpm in its own layer, so only changes to the root manifest repeat it.
COPY package.json ./
RUN pnpm --version
COPY --parents pnpm-workspace.yaml pnpm-lock.yaml scripts/installHooks.mjs apps/*/package.json packages/*/package.json ./
# .dockerignore leaves out the projects the image doesn't build, and a frozen install of the whole
# workspace fails on their missing directories, so install only the hub and its dashboard.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @fleetfrog/hub... --filter @fleetfrog/web... \
    && cp --remove-destination "$(readlink -f node_modules/.bin/node)" node_modules/.bin/node
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm --filter @fleetfrog/hub deploy --prod --legacy /deploy

FROM dependencies AS build
# The build context keeps its owner's file modes; a strict umask would leave the dashboard
# unreadable by the unprivileged runtime user.
COPY --chmod=u=rwX,go=rX . .
ARG FLEETFROG_COMMIT
ARG FLEETFROG_RELEASE
RUN pnpm --filter @fleetfrog/web build && pnpm --filter @fleetfrog/hub build

FROM debian:13-slim
WORKDIR /app
ADD --chmod=644 --checksum=sha256:0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76 \
    https://www.postgresql.org/media/keys/ACCC4CF8.asc /etc/apt/keyrings/postgresql.asc
RUN echo "deb [signed-by=/etc/apt/keyrings/postgresql.asc] http://apt.postgresql.org/pub/repos/apt trixie-pgdg main" \
        > /etc/apt/sources.list.d/postgresql.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates libatomic1 postgresql-client-18 \
    && rm -rf /var/lib/apt/lists/*
# Match the uid and gid of the official Node.js image's user, which owns existing data volumes.
RUN groupadd --gid 1000 node \
    && useradd --uid 1000 --gid node --create-home --shell /usr/sbin/nologin node \
    && mkdir /data \
    && chown node:node /data \
    && ln -s /app/dist/command.mjs /usr/local/bin/fleetfrog-hub
# The runtime stage needs Node.js but not pnpm, so it takes the binary pnpm installed.
COPY --from=dependencies /repo/node_modules/.bin/node /usr/local/bin/node
COPY --from=dependencies /deploy/node_modules ./node_modules
COPY --from=build /repo/apps/hub/dist ./dist
COPY --from=build /repo/apps/web/dist ./web
ENV NODE_ENV=production \
    FLEETFROG_DATA_DIR=/data \
    FLEETFROG_WEB_ROOT=/app/web \
    UV_THREADPOOL_SIZE=16
USER node
VOLUME /data
EXPOSE 7420 7421
HEALTHCHECK --start-period=1h --start-interval=1s --interval=30s --timeout=10s \
    CMD ["/usr/local/bin/node", "-e", "fetch(`http://127.0.0.1:${process.env.FLEETFROG_DASHBOARD_PORT ?? 7420}/health`).then(({ ok }) => process.exit(ok ? 0 : 1), () => process.exit(1))"]
CMD ["/usr/local/bin/node", "dist/main.mjs"]
