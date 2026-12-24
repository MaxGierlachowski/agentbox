# Build context: the repo root (the workspace lockfile pins the dependencies).
FROM oven/bun:1.4.2-slim
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --production --filter @workspace/box-runner
USER bun
EXPOSE 8790
CMD ["bun", "apps/box-runner/src/main.ts"]
