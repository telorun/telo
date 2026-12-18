# syntax=docker/dockerfile:1.7
#
# The agent's image: one static musl executable and the session router it carries, nothing else. It runs as root: it holds the
# engine's socket and the machine's packet filter. A successor of it runs `run --successor-of …` under the entrypoint of its own image.
#
# Built natively per architecture (the C of aws-lc is compiled for the build's own
# machine), with the release-program profile, and by `cargo auditable` so a scan of the image finds the crates.
# TELO_REQUIRE_RELEASE_ROOTS=1 refuses an executable that would trust test root keys (the cargo feature test-roots,
# named by CARGO_FEATURES, which a development or CI build passes with 0). The session router it
# carries is built first by its reproducible build and embedded (TELO_AGENT_ROUTER); the same bytes are
# /telo-router, which a cluster's router pods run from this image. The whole admitted context is copied because cargo reads every workspace member's manifest.
# The cargo step keeps `/src/target` in a cache mount shared by both images, so a rebuild on one builder compiles only what changed; nothing from it is in the image.
FROM rust:1.95.0-alpine@sha256:606fd313a0f49743ee2a7bd49a0914bab7deedb12791f3a846a34a4711db7ed2 AS build
ARG TELO_REQUIRE_RELEASE_ROOTS=1
ARG CARGO_FEATURES=
ARG CARGO_AUDITABLE_VERSION=0.7.8
RUN apk add --no-cache musl-dev
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    cargo install cargo-auditable --locked --version "$CARGO_AUDITABLE_VERSION"
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,id=cargo-target,target=/src/target,sharing=locked \
    triple="$(uname -m)-unknown-linux-musl" \
 && set -- \
 && if [ -n "$CARGO_FEATURES" ]; then set -- --features "$CARGO_FEATURES"; fi \
 && apps/router/scripts/build.sh "$triple" /router/telo-router \
 && TELO_REQUIRE_RELEASE_ROOTS="$TELO_REQUIRE_RELEASE_ROOTS" TELO_AGENT_ROUTER=/router/telo-router \
    cargo auditable build --profile release-program --locked -p telo-agent --target "$triple" "$@" \
 && install -D -m 0755 "target/$triple/release-program/telo-agent" /out/telo-agent \
 && install -m 0755 /router/telo-router /out/telo-router \
 && ln /out/telo-agent /out/telo-deploy-agent

FROM scratch AS production
# `/telo-deploy-agent` is the same file under the name an agent installed before this one asks its successor to
# start by: it keeps its own container's entrypoint, and moves to this image without enrolling again.
COPY --from=build /out/ /
COPY apps/agent/LICENSE /LICENSE
LABEL org.opencontainers.image.source="https://github.com/telorun/telo" \
      org.opencontainers.image.licenses="LicenseRef-Sustainable-Use"
ENTRYPOINT ["/telo-agent"]
CMD ["run"]
