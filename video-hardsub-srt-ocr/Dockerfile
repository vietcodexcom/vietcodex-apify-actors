FROM apify/actor-node:20 AS builder

WORKDIR /usr/src/app
COPY package*.json tsconfig.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY src ./src
RUN npm run build

FROM apify/actor-node:20

WORKDIR /usr/src/app
COPY package*.json ./
RUN npm --quiet set progress=false \
    && npm ci --omit=dev --omit=optional --no-audit --no-fund \
    && rm -rf ~/.npm

COPY --from=builder /usr/src/app/dist ./dist
COPY .actor ./.actor

CMD ["node", "dist/main.js"]
