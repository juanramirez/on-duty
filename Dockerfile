FROM node:22-slim AS deps
# git: one dependency (genetical) is installed from GitHub
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-slim
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY lib ./lib
COPY config ./config
COPY web ./web
# Run as the unprivileged user that comes with the image
USER node
EXPOSE 8080
# FIREBASE_PROJECT_ID (and ALLOWED_ORIGINS) must be set: without them the server refuses to listen on 0.0.0.0
CMD ["node", "lib/server.js"]
