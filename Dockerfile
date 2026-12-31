# Agent-O-Phone in one container: API, calls, jobs and the web pages. Everything it must keep is in /data.
#   docker build -t agent-o-phone . && docker run --env-file .env -e NODE_ENV=production -v agent-o-phone:/data -p 8080:8080 agent-o-phone
FROM node:24-bookworm-slim AS base
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/cli/package.json packages/cli/
COPY packages/core/package.json packages/core/
COPY packages/ui/package.json packages/ui/

FROM base AS web
RUN pnpm install --frozen-lockfile --filter "@pah/web..."
COPY packages packages
COPY apps/web apps/web
RUN pnpm --filter @pah/web build

FROM base
# Chromium reads and sends website forms (src/forms); tini passes on stop signals and cleans up after it.
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-noto-core tini && rm -rf /var/lib/apt/lists/*
RUN pnpm install --frozen-lockfile --prod --filter "@pah/server..."
COPY packages/core packages/core
COPY apps/server apps/server
COPY --from=web /app/apps/web/dist apps/web/dist
# The speech model is kept in data/ too, so it is downloaded only once.
RUN ln -s /data apps/server/data
ENV NODE_ENV=production PORT=8080 HOME=/home/node BROWSER_PATH=/usr/bin/chromium DATABASE_URL=file:/data/pah.db BACKUP_DIR=/data/backups
WORKDIR /app/apps/server
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["tini", "--"]
# Hosts mount the disk as root, so it is handed to the ordinary user the server then runs as.
CMD ["sh", "-c", "chown node:node /data && exec setpriv --reuid=node --regid=node --init-groups node --import tsx src/index.ts"]
