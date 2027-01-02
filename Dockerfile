# CARMEN Multi-Stage Production Web Application Image
# Target: Web Full-Stack AI App Builder (Node.js 26 LTS + PostgreSQL platform DB + Vite SPA bundle)

FROM docker:27-cli AS docker-cli

# ── Stage 1: Build Vite frontend production bundle ────────────────────────────
FROM node:26-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json vite.config.ts index.html metadata.json ./
COPY public ./public
COPY shared ./shared
COPY src ./src

RUN npm run build \
    && test -f /app/dist/index.html

# ── Stage 2: Install clean production-only dependencies ───────────────────────
FROM node:26-bookworm-slim AS prod-deps

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
    && npm cache clean --force

# ── Stage 3: Minimal non-root runtime image ───────────────────────────────────
FROM node:26-bookworm-slim AS runner

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    CARMEN_DB_DRIVER=postgres \
    CARMEN_DATA_DIR=/app/data \
    CHROMIUM_PATH=/usr/bin/chromium

WORKDIR /app

# util-linux provides unshare/setpriv/prlimit for Linux namespace workspace isolation;
# iproute2 provides `ip link set lo up` for loopback inside network-isolated sandboxes;
# git supports workspace git workflows; chromium + liberation fonts enable isolated verify_browser checks
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates util-linux iproute2 git chromium fonts-liberation \
    && rm -rf /var/lib/apt/lists/*

COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/public/logos ./public/logos

COPY package.json package-lock.json tsconfig.json server.ts ./
COPY scripts/create-admin.ts ./scripts/create-admin.ts
COPY server ./server
COPY shared ./shared
COPY src/types.ts ./src/types.ts

RUN find /app/server -name '*.test.ts' -delete \
    && test -x /app/node_modules/.bin/tsx \
    && /app/node_modules/.bin/tsx --version \
    && test -f /app/server/db/runMigrations.ts \
    && test -f /app/scripts/create-admin.ts \
    && test -d /app/public/logos \
    && mkdir -p /app/skills /app/data/builtin-skills /app/data/sandboxes /app/data/artifacts \
    && chown -R root:root /app/server /app/shared /app/scripts /app/skills /app/public /app/dist \
    && chmod 755 /app/skills \
    && chmod -R u=rwX,go=rX /app/public/logos \
    && chown -R node:node /app/data \
    && chmod 750 /app/data /app/data/builtin-skills /app/data/sandboxes /app/data/artifacts

VOLUME ["/app/data"]

USER node

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const p=process.env.PORT||8080;fetch('http://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["./node_modules/.bin/tsx", "server.ts"]
