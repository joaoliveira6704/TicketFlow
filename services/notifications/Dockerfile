FROM node:22-alpine

WORKDIR /app

# Dependencies first, so this layer is cached when only the code changes
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY swagger.yaml ./
COPY src ./src

ENV NODE_ENV=production
USER node
EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/server.js"]
