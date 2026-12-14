FROM node:22-alpine

ARG APP_VERSION=0.0.0-dev

ENV NODE_ENV=production \
    APP_VERSION=$APP_VERSION \
    HOST=0.0.0.0 \
    PORT=3000 \
    TZ=Asia/Shanghai \
    DATA_DIR=/app/data \
    MUSIC_SCRIPT_DIR=/app/data/musicScript

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY tsconfig.json ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/data /app/data/scripts /app/data/custom /app/data/musicScript
VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--import", "tsx", "src/http/server.ts"]
