# The control plane image: one binary, started as `api`, `worker` or `edge` (ECS command).
#   docker buildx build --platform linux/arm64 -f apps/cloud/Dockerfile -t agentbox-cloud .
# Build context is the repository root. The binary is cross-compiled on the build platform, so an
# ARM64 image builds on an x64 runner without emulation. It embeds the target's iroh-fetch native
# addon (the edge's iroh client; compile.ts fetches it from npm and checks bun.lock's hash), which
# Bun unpacks to /tmp at start. Check an image with `docker run --rm <image> keys --check`.

FROM --platform=$BUILDPLATFORM oven/bun:1.4.4 AS build
ARG TARGETARCH
WORKDIR /src
COPY . .
RUN bun install --frozen-lockfile --filter @workspace/cloud --filter @workspace/cloud-web
RUN case "$TARGETARCH" in \
      arm64) target=linux-arm64 ;; \
      amd64) target=linux-x64 ;; \
      *) echo "unsupported arch $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && bun run --cwd apps/cloud compile --target "$target" \
 && mv "apps/cloud/dist/cloud-$target" /cloud

# glibc, libstdc++ and CA certificates, no shell; runs as uid 65532.
FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=build /cloud /usr/local/bin/cloud
USER nonroot
ENV PORT=8080
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/cloud"]
CMD ["api"]
