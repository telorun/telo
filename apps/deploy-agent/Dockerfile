# syntax=docker/dockerfile:1.7
#
# The deploy agent's image: one static musl executable and nothing else. It runs as root: it holds the
# engine's socket and the machine's packet filter. A successor of it keeps this entrypoint and runs `run --successor-of …`.
#
# Built natively per architecture (the C of aws-lc is compiled for the build's own
# machine), with the release-program profile, and by `cargo auditable` so a scan of the image finds the crates.
# TELO_REQUIRE_RELEASE_ROOTS=1 refuses an executable that would trust the committed test root keys; only a local
# build passes 0. The whole admitted context is copied because cargo reads every workspace member's manifest.
FROM rust:1.95.0-alpine@sha256:606fd313a0f49743ee2a7bd49a0914bab7deedb12791f3a846a34a4711db7ed2 AS build
ARG TELO_REQUIRE_RELEASE_ROOTS=1
ARG CARGO_AUDITABLE_VERSION=0.7.8
RUN apk add --no-cache musl-dev
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    cargo install cargo-auditable --locked --version "$CARGO_AUDITABLE_VERSION"
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    triple="$(uname -m)-unknown-linux-musl" \
 && TELO_REQUIRE_RELEASE_ROOTS="$TELO_REQUIRE_RELEASE_ROOTS" \
    cargo auditable build --profile release-program --locked -p telo-deploy-agent --target "$triple" \
 && install -D -m 0755 "target/$triple/release-program/telo-deploy-agent" /out/telo-deploy-agent

FROM scratch AS production
COPY --from=build /out/telo-deploy-agent /telo-deploy-agent
COPY LICENSE /LICENSE
LABEL org.opencontainers.image.source="https://github.com/telorun/telo" \
      org.opencontainers.image.licenses="LicenseRef-Sustainable-Use"
ENTRYPOINT ["/telo-deploy-agent"]
CMD ["run"]
