FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/app/data \
    MUSIC_SCRIPT_DIR=/app/data/musicScript \
    TZ=Asia/Shanghai

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY nuxt.config.ts tsconfig.json ./
COPY admin ./admin
COPY public ./public
COPY typings ./typings
COPY scripts ./scripts
RUN npm run build:admin && npm prune --omit=dev && npm cache clean --force
COPY src ./src

RUN mkdir -p /app/data /app/data/scripts /app/data/custom /app/data/musicScript
VOLUME ["/app/data"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--import", "tsx", "src/http/server.ts"]
