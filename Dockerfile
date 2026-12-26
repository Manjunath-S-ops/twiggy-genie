FROM node:24-bookworm-slim AS seed
WORKDIR /app
COPY package.json ./
COPY scripts/seed.js ./scripts/
COPY data/ ./data/
RUN node scripts/seed.js

FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && mkdir /app/.runtime && chown node:node /app/.runtime
COPY --from=seed /app/.seed/catalogue.json ./.seed/
COPY src/ ./src/
COPY scripts/migrate.js ./scripts/
COPY public/ ./public/
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DB_PATH=/app/.runtime/twiggy.sqlite
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","src/main.js"]
