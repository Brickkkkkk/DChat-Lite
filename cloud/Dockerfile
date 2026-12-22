FROM node:22-bookworm-slim
WORKDIR /srv
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit && npm cache clean --force
COPY server.js email.js accounts.js mailbox.js protocol.js http.js firestore.js ./
USER node
CMD ["node", "server.js"]
