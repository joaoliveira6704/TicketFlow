# syntax=docker/dockerfile:1
FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

# Install production dependencies first so this layer is cached between code changes
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY swagger.yaml ./
COPY src ./src

# Run as the unprivileged user shipped with the node image
USER node
EXPOSE 3000

# Used by Docker Compose and Docker Swarm to restart unhealthy containers
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.js"]
