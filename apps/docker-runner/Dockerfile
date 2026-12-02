# The session supervisor every app container runs: one static musl executable
# per target architecture, built on the build platform (see
# packages/runner-core/supervisor/README.md). The build platform's own musl
# target links natively; another architecture is cross-linked with rust-lld —
# set for that target only, since proc-macros still link for the host. The whole
# context is copied because cargo reads every workspace member's manifest.
FROM --platform=$BUILDPLATFORM rust:1-alpine AS supervisor
ARG TARGETARCH
WORKDIR /src
COPY . .
RUN case "$TARGETARCH" in \
      amd64) triple=x86_64-unknown-linux-musl ;; \
      arm64) triple=aarch64-unknown-linux-musl ;; \
      *) echo "no session supervisor target for TARGETARCH '$TARGETARCH'" >&2; exit 1 ;; \
    esac \
 && if [ "$triple" != "$(uname -m)-unknown-linux-musl" ]; then \
      rustup target add "$triple" \
      && export "CARGO_TARGET_$(echo "$triple" | tr 'a-z-' 'A-Z_')_LINKER=rust-lld"; \
    fi \
 && cargo build --release --locked -p telo-runner-supervisor --target "$triple" \
 && install -D -m 0755 "target/$triple/release/supervisor" /out/supervisor

FROM node:24 AS development

WORKDIR /app

RUN corepack enable
# The runner writes this onto the bundle volume at boot, for every app
# container to mount; the development stack runs this stage.
COPY --from=supervisor /out/supervisor /opt/telo-runner/supervisor

CMD ["pnpm", "run", "--filter", "@telorun/docker-runner", "dev"]

FROM development AS build

COPY . .

# Only this image's workspace packages are in the context (Dockerfile.dockerignore).
RUN pnpm install --frozen-lockfile --filter @telorun/docker-runner...
# `...` builds the @telorun/runner-core workspace dependency first; without it
# tsc cannot resolve runner-core's dist/index.d.ts.
RUN pnpm run --filter @telorun/docker-runner... build
# pnpm deploy produces a self-contained, hoisted node_modules for a single
# workspace package at /out, rewriting workspace:* deps and pruning devDeps.
# Sidesteps the isolated-node-linker / symlinked-store issue in a
# single-stage copy.
RUN pnpm deploy --legacy --filter=@telorun/docker-runner --prod /out

FROM node:24-slim AS production

# The base is rebuilt upstream less often than Debian publishes fixes, so the release
# scan would refuse it between rebuilds.
RUN apt-get update \
 && apt-get upgrade -y --no-install-recommends \
 && rm -rf /var/lib/apt/lists/*
# The service runs `node` alone, so the base image's package managers only carry advisories.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg \
 && for tool in npm npx corepack yarn yarnpkg; do if command -v "$tool"; then exit 1; fi; done

WORKDIR /app
COPY --from=build /out ./
COPY --from=supervisor /out/supervisor /opt/telo-runner/supervisor

ENV PORT=8061 BUNDLE_ROOT=/bundles
# Deliberately NO `VOLUME ["/bundles"]`:
# A VOLUME directive makes Docker auto-create an anonymous volume at /bundles
# if the operator runs the image without -v <named>:/bundles. That anonymous
# volume is invisible to spawned sibling containers, which then see an empty
# workspace. The runner's boot-time BUNDLE_VOLUME check is the sole enforcement
# point.
# Deliberately NO default BUNDLE_VOLUME / RUNNER_CHILD_NETWORK in ENV:
# There is no safe default. Every deployment mode (compose / standalone) must
# make a deliberate choice and pass it in; the runner refuses to start when
# unset.

EXPOSE 8061
CMD ["node", "dist/server.js"]
