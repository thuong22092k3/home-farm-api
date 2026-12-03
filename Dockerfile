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
