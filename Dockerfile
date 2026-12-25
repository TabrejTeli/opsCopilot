FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY src ./src
COPY src/services ./services

ARG ENTRYPOINT=src/index.ts
RUN ./node_modules/.bin/esbuild "${ENTRYPOINT}" \
    --bundle \
    --platform=node \
    --target=node22 \
    --outfile=dist/server.js

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production

COPY --from=builder --chown=node:node /app/dist/server.js ./dist/server.js

RUN rm -rf /usr/local/lib/node_modules/npm \
    /usr/local/bin/npm \
    /usr/local/bin/npx \
    /usr/local/bin/corepack \
    /usr/local/bin/yarn \
    /usr/local/bin/yarnpkg \
    /opt/yarn*

USER node
CMD ["node", "dist/server.js"]

