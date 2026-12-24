# Build context: the repo root (the workspace lockfile pins the dependencies).
FROM oven/bun:1.4.2-slim
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --production --filter @workspace/cloud-edge
USER bun
EXPOSE 8791
CMD ["bun", "apps/cloud-edge/src/main.ts"]
