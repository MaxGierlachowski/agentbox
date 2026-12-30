# Build context: the repo root (the workspace lockfile pins the dependencies).
FROM --platform=$BUILDPLATFORM oven/bun:1.4.2-slim AS build
ARG TARGETARCH
WORKDIR /repo
COPY . .
# iroh-fetch has a native part for each processor.
RUN bun install --frozen-lockfile --production --filter @workspace/signin --os linux \
  --cpu "$(echo "$TARGETARCH" | sed s/amd64/x64/)"

FROM oven/bun:1.4.2-slim
LABEL org.opencontainers.image.source=https://github.com/MaxGierlachowski/agentbox
LABEL org.opencontainers.image.description="Agentbox: signing in from outside for a box behind NAT"
LABEL org.opencontainers.image.licenses=MIT
WORKDIR /app
COPY --from=build /repo/LICENSE ./
COPY --from=build /repo/node_modules ./node_modules
COPY --from=build /repo/apps/signin ./apps/signin
USER bun
EXPOSE 8793
CMD ["bun", "apps/signin/src/main.ts"]
