# Build context: the repo root (the workspace lockfile pins the dependencies).
FROM oven/bun:1.4.2-slim
WORKDIR /repo
COPY . .
RUN bun install --frozen-lockfile --production --filter @workspace/cloud-relay
RUN mkdir /data && chown bun /data
USER bun
EXPOSE 8792
CMD ["bun", "apps/cloud-relay/src/main.ts"]
