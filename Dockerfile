# syntax=docker/dockerfile:1
FROM node:24-trixie-slim AS base
RUN npm install -g pnpm@11 >/dev/null
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS web
RUN pnpm install --frozen-lockfile
COPY tsconfig.json vite.config.ts ./
COPY src/web src/web
RUN pnpm build

FROM base AS deps
RUN pnpm install --frozen-lockfile --prod

FROM node:24-trixie-slim
ARG CALIBRE_VERSION=9.20.0
# Calibre's bundled Qt needs these system libraries even headless; poppler and bsdtar handle PDFs and comic archives.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils poppler-utils libarchive-tools \
      libegl1 libopengl0 libglx0 libgbm1 libdrm2 libfontconfig1 libnss3 libasound2t64 libpulse0 \
      libxcb-cursor0 libxcb-icccm4 libxcb-keysyms1 libxcb-shape0 libxcb-xkb1 libxkbcommon0 libxkbcommon-x11-0 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxtst6 libxkbfile1 libxshmfence1 libice6 libsm6 \
      libwayland-cursor0 libwayland-egl1 \
 && arch=$(dpkg --print-architecture | sed 's/amd64/x86_64/') \
 && mkdir -p /opt/calibre \
 && curl -fsSL "https://github.com/kovidgoyal/calibre/releases/download/v${CALIBRE_VERSION}/calibre-${CALIBRE_VERSION}-${arch}.txz" | tar -xJ -C /opt/calibre \
 && apt-get purge -y curl xz-utils && apt-get autoremove -y && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data /config && chown node:node /data /config

ENV PATH=/opt/calibre:$PATH \
    QT_QPA_PLATFORM=offscreen \
    LANG=C.UTF-8 \
    HOME=/home/node \
    CALIBRE_CONFIG_DIRECTORY=/config \
    DATA_DIR=/data \
    WEB_DIR=/app/dist/web \
    PORT=3000 \
    NODE_ENV=production

WORKDIR /app
COPY --from=deps /app/node_modules node_modules
COPY --from=web /app/dist/web dist/web
COPY package.json ./
COPY src/server src/server

USER node
VOLUME ["/data", "/config"]
EXPOSE 3000
CMD ["node", "src/server/main.ts"]
