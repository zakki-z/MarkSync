# Production image for the Bun collaboration service, run as the image's non-root `bun` user.
FROM oven/bun:1.3.14
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY --chown=bun:bun . .
USER bun
CMD ["bun", "index.ts"]
