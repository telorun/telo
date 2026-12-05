# syntax=docker/dockerfile:1.7
#
# The control plane's image: one static musl executable and nothing else. It runs as user 65532 with group 0,
# the group the machine's proxy and agent reach its socket by.
#
# Built natively per architecture (the C of aws-lc and SQLite is compiled for the build's own
# machine), with the release-program profile, and by `cargo auditable` so a scan of the image finds the crates.
# TELO_REQUIRE_RELEASE_ROOTS=1 refuses an executable that would trust test root keys or run an unreleased telo; only
# a local development build with CARGO_FEATURES=unreleased-runtime passes 0. CARGO_FEATURES names cargo features
# to build with, none by default. The whole admitted context is
# copied because cargo reads every workspace member's manifest.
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
    triple="$(uname -m)-unknown-linux-musl" \
 && set -- \
 && if [ -n "$CARGO_FEATURES" ]; then set -- --features "$CARGO_FEATURES"; fi \
 && TELO_REQUIRE_RELEASE_ROOTS="$TELO_REQUIRE_RELEASE_ROOTS" \
    cargo auditable build --profile release-program --locked -p telo-control-plane --target "$triple" "$@" \
 && install -D -m 0755 "target/$triple/release-program/telo-control-plane" /out/telo-control-plane

FROM scratch AS production
COPY --from=build /out/telo-control-plane /telo-control-plane
COPY LICENSE /LICENSE
LABEL org.opencontainers.image.source="https://github.com/telorun/telo" \
      org.opencontainers.image.licenses="LicenseRef-Sustainable-Use"
USER 65532:0
ENTRYPOINT ["/telo-control-plane"]
CMD ["serve"]
