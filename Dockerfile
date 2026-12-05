FROM oven/bun:1.3.2-slim AS dependencies
WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM dependencies AS build
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN bun run build

FROM oven/bun:1.3.2-slim AS production
WORKDIR /app
ENV NODE_ENV=production

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production --ignore-scripts
COPY --from=build /app/dist ./dist

USER bun
EXPOSE 3000
CMD ["bun", "run", "start:prod"]

FROM node:24-bookworm-slim AS microservices
WORKDIR /app
ENV NODE_ENV=production

COPY --from=production /app/package.json ./package.json
COPY --from=production /app/node_modules ./node_modules
COPY --from=production /app/dist ./dist

USER node
EXPOSE 3000
CMD ["node", "dist/apps/core-api.js"]

FROM microservices AS microservices-fruit-count
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv \
    && python3 -m venv /opt/fruit-count \
    && /opt/fruit-count/bin/pip install --no-cache-dir onnxruntime pillow numpy \
    && rm -rf /var/lib/apt/lists/*
COPY scripts/count-fruit.py ./scripts/count-fruit.py
COPY deploy/fruit-inference/count_fruit.py ./deploy/fruit-inference/count_fruit.py
ENV FRUIT_COUNT_PYTHON=/opt/fruit-count/bin/python
USER node
