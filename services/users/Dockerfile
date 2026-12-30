FROM node:22-alpine

WORKDIR /app

# Dependencies first, so this layer is cached when only the code changes.
# bcryptjs is pure JavaScript, so no compiler is needed on Alpine.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=peer && npm cache clean --force

COPY src ./src

ENV NODE_ENV=production
USER node
EXPOSE 3000

# Used by Docker Compose and Docker Swarm to restart unhealthy containers
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/server.js"]
