# The WEB build of Telo Studio as a static-file image (`ghcr.io/telorun/studio-web`).
# Build context: the repository root (`docker build -f apps/studio/Dockerfile .`).
# The desktop build is not made here — see `.github/workflows/studio-release.yml`.

FROM node:24-slim AS build

WORKDIR /telo

RUN corepack enable

COPY . .

RUN pnpm install --frozen-lockfile --filter "@telorun/studio..."
# The starters gallery a released build loads (its release tag's); unset, main's.
ARG VITE_TELO_STARTERS_URL
ENV VITE_TELO_STARTERS_URL=${VITE_TELO_STARTERS_URL}
# Studio's own build imports the built output of its workspace dependencies.
RUN pnpm --filter "@telorun/studio..." build

# Unprivileged: listens on 8080 and runs as a non-root user out of the box.
# Mainline: the stable image pins an nginx release older than its security fixes.
FROM nginxinc/nginx-unprivileged:mainline-alpine AS production

# The base is rebuilt upstream less often than Alpine publishes fixes.
USER root
RUN apk upgrade --no-cache
USER 101

# The entrypoint renders /etc/nginx/templates/*.template into /etc/nginx/conf.d
# at start (which must therefore be writable). /config.json is rendered from
# `CONTROL_PLANE_URL` and `ACCOUNTS_URL` (empty is null) by the sourced
# `05-studio-config.envsh`; only its `STUDIO_CONFIG_JSON` is substituted, so
# nginx's own `$uri` and friends are left alone.
ENV ACCOUNTS_URL=https://accounts.telo.run \
    CONTROL_PLANE_URL="" \
    NGINX_ENVSUBST_FILTER="^STUDIO_CONFIG_JSON\$"
COPY --chmod=755 apps/studio/web/05-studio-config.envsh /docker-entrypoint.d/05-studio-config.envsh

COPY apps/studio/web/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY apps/studio/web/default.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /telo/apps/studio/dist /usr/share/nginx/html

EXPOSE 8080
