FROM node:22-bookworm-slim
WORKDIR /srv
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit && npm cache clean --force
COPY server.js email.js captcha.js codes.js mailer.js accounts.js delivery.js signals.js mailbox.js protocol.js http.js firestore.js ./
# Staged sources may inherit a private umask from the deploying shell.
RUN chmod 0644 ./*.js package.json package-lock.json
USER node
CMD ["node", "server.js"]
