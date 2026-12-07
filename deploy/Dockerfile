FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --chown=node:node server.mjs deploy.config.json ./
COPY --chown=node:node lib ./lib
COPY --chown=node:node public ./public
COPY --chown=node:node data/home.json ./data/home.json
COPY --chown=node:node scripts/sync-catalog.mjs scripts/backup-accounts.mjs ./scripts/
RUN mkdir -p /app/.cache /app/private /var/lib/yoru && chown -R node:node /app /var/lib/yoru
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 YORU_DATA_DIR=/var/lib/yoru
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
