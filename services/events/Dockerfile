FROM node:22-alpine

WORKDIR /app

# Dependencies first, so this layer is cached when only the code changes
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --omit=peer && npm cache clean --force

COPY swagger.yaml ./
COPY src ./src

ENV NODE_ENV=production
USER node
EXPOSE 3000

CMD ["node", "src/server.js"]
