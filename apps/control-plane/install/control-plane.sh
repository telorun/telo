#!/bin/sh
# Installs Telo's control plane, and this machine's agent, on a machine with Docker:
#
#   curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- <domain | IP address> [options]
#
# The release this file belongs to is written into it when it is published (the @…@ words below). It needs
# `sh` and `docker` alone. Running it again with the same arguments changes nothing; a refusal changes nothing.
# It never writes /etc/telo-agent.
set -eu

VERSION='@TELO_CONTROL_PLANE_VERSION@'
IMAGE='@TELO_CONTROL_PLANE_IMAGE@'
AGENT_IMAGE='@TELO_AGENT_IMAGE@'

# Every path the install writes is below this; only a test sets it.
ROOT="${TELO_CONTROL_PLANE_TEST_ROOT:-}"
OPT=/opt/telo-control-plane
STATE=/var/lib/telo-control-plane
AGENT_STATE=/var/lib/telo-agent
# An install made before the agent was called so keeps its state, and so its identity and its volumes, where it is.
LEGACY_AGENT_STATE=/var/lib/telo-deploy-agent
LEGACY_AGENT=telo-deploy-agent
BIN=/usr/local/bin/telo-control-plane
# The control plane's user, and the group the machine's proxy and agent reach its socket by.
OWNER=65532:0
DEFAULT_BEHIND=127.0.0.1:8080
API_LEAST=1.45

usage() {
  cat <<'EOF'
Usage: control-plane.sh <domain | IP address> [options]

  <domain>                         the control plane answers at telo.<domain>, applications at
                                   <label>.<domain>: one wildcard DNS record, *.<domain>, to this machine
  <IP address>                     no domain: the control plane answers at https://<IP address>, applications
                                   at ports 20000-29999, under this machine's own certificate authority
  --bundle <file>                  installs from an air-gapped bundle instead of the registry, and serves
                                   what it holds from the control plane's mirror
  --behind-proxy[=<address:port>]  behind a proxy of yours: one plain-HTTP listener (127.0.0.1:8080 by
                                   default) it forwards *.<domain> to, Host kept; needs a domain
  --behind-proxy=off               back to answering on ports 80 and 443 itself
  --trusted-proxies <CIDR,...>     the addresses of your proxy, whose X-Forwarded-For is believed
  --ca <file>                      the PEM certificates of the authority your proxy's certificate is from,
                                   when no public one vouches for it
EOF
}

refuse() {
  printf 'control-plane.sh: %s\n' "$1" >&2
  printf 'Nothing was changed.\n' >&2
  exit 1
}

say() {
  printf '%s\n' "$1" >&2
}

# --- What was asked -----------------------------------------------------------------------------------------

address=''
bundle=''
behind=''
behind_given=''
trusted=''
trusted_given=''
ca=''
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage; exit 0 ;;
    --bundle) [ $# -ge 2 ] || refuse '--bundle names no file'; bundle="$2"; shift 2 ;;
    --bundle=*) bundle="${1#--bundle=}"; shift ;;
    --behind-proxy) behind="$DEFAULT_BEHIND"; behind_given=1; shift ;;
    --behind-proxy=*) behind="${1#--behind-proxy=}"; behind_given=1; shift ;;
    --trusted-proxies) [ $# -ge 2 ] || refuse '--trusted-proxies names nothing'; trusted="$2"; trusted_given=1; shift 2 ;;
    --trusted-proxies=*) trusted="${1#--trusted-proxies=}"; trusted_given=1; shift ;;
    --ca) [ $# -ge 2 ] || refuse '--ca names no file'; ca="$2"; shift 2 ;;
    --ca=*) ca="${1#--ca=}"; shift ;;
    -*) usage >&2; refuse "$1 is no option of this script" ;;
    *) [ -z "$address" ] || refuse "one address is asked for, and $address and $1 are two"; address="$1"; shift ;;
  esac
done
[ -n "$address" ] || { usage >&2; refuse 'name the domain or the IP address this machine is reached at'; }

is_ipv4() {
  case "$1" in *[!0-9.]* | .* | *. | *..*) return 1 ;; esac
  [ "$(printf '%s' "$1" | tr -cd . | wc -c)" -eq 3 ] || return 1
  for part in $(printf '%s' "$1" | tr . ' '); do
    [ "${#part}" -le 3 ] && [ "$part" -le 255 ] || return 1
  done
}

is_ipv6() {
  case "$1" in *:*) ;; *) return 1 ;; esac
  case "$1" in *[!0-9a-fA-F:.]*) return 1 ;; esac
}

is_host_name() {
  case "$1" in '' | *[!A-Za-z0-9.-]* | .* | *. | *..* | -* | *-.* | *.-*) return 1 ;; esac
  [ "${#1}" -le 253 ]
}

# <address:port>: a DNS name, an IPv4 address or an IPv6 one in brackets, and a port of 1-65535.
is_listen_address() {
  port="${1##*:}"
  listen="${1%:*}"
  case "$port" in '' | *[!0-9]* | 0*) return 1 ;; esac
  [ "${#port}" -le 5 ] && [ "$port" -le 65535 ] || return 1
  case "$listen" in
    \[*\]) listen="${listen#\[}"; is_ipv6 "${listen%\]}" ;;
    *) is_ipv4 "$listen" || is_host_name "$listen" ;;
  esac
}

is_domain() {
  case "$1" in *.*) ;; *) return 1 ;; esac
  case "$1" in *[!a-z0-9.-]* | .* | *. | *..* | -* | *-.* | *.-*) return 1 ;; esac
  [ "${#1}" -le 245 ]
}

# Whether a public authority can vouch for a host: the control plane's own rule.
is_public_name() {
  for suffix in localhost local internal lan home corp intranet home.arpa test example invalid; do
    case "$1" in "$suffix" | *."$suffix") return 1 ;; esac
  done
}

address=$(printf '%s' "$address" | tr '[:upper:]' '[:lower:]')
address="${address#[}"
address="${address%]}"
if is_ipv4 "$address"; then
  mode=ip
  host="$address"
elif is_ipv6 "$address"; then
  mode=ip
  host="[$address]"
elif is_domain "$address"; then
  mode=domain
  host="telo.$address"
else
  refuse "$address is neither a domain nor an IP address"
fi
public_url="https://$host"

# --- What is there --------------------------------------------------------------------------------------------

# A value of the install's own file, empty where there is none.
installed() {
  [ -f "$ROOT$OPT/.env" ] || return 0
  sed -n "s/^$1='\\(.*\\)'\$/\\1/p" "$ROOT$OPT/.env"
}

installed_address=$(installed INSTALL_ADDRESS)
if [ -n "$installed_address" ] && [ "$installed_address" != "$address" ]; then
  refuse "this machine's control plane is installed for $installed_address. Its address is in every token and \
enrollment it gave, so it is not moved; \`telo-control-plane uninstall\` removes it."
fi
# A run without the flag keeps the mode.
if [ -z "$behind_given" ]; then
  behind=$(installed INSTALL_BEHIND_PROXY)
  [ -n "$trusted_given" ] || trusted=$(installed INSTALL_TRUSTED_PROXIES)
fi
[ "$behind" != off ] || behind=''

if [ -n "$behind" ]; then
  [ "$mode" = domain ] || refuse "behind a proxy of yours the control plane needs a domain: your proxy routes \
*.<domain> to this machine, and an IP address names no host to route by"
  case "$behind" in
    *:*) ;;
    *) refuse "--behind-proxy=$behind names no port; it is <address:port>, 127.0.0.1:8080 when left out" ;;
  esac
  is_listen_address "$behind" || refuse "--behind-proxy=$behind is no <address:port>: the address is a DNS name, \
an IPv4 address or an IPv6 address in brackets, and the port 1-65535"
  case "$behind" in
    127.* | '[::1]':*) ;;
    *) [ -n "$trusted" ] || refuse "$behind is reached from other machines, so name your proxy's addresses with \
--trusted-proxies; what anybody else writes in X-Forwarded-For is never believed" ;;
  esac
fi
if [ -n "$trusted" ]; then
  case "$trusted" in
    *[!0-9a-fA-F.:/,]* | ,* | *, | *,,*) refuse "--trusted-proxies is addresses or CIDRs separated by commas" ;;
  esac
  [ -n "$behind" ] || refuse '--trusted-proxies is for --behind-proxy'
fi
if [ -n "$ca" ]; then
  [ -f "$ca" ] && [ -r "$ca" ] || refuse "--ca names $ca, which cannot be read"
fi
if [ -n "$bundle" ]; then
  [ -f "$bundle" ] && [ -r "$bundle" ] || refuse "--bundle names $bundle, which cannot be read"
fi

[ "$(uname -s)" = Linux ] || refuse 'the control plane installs on Linux'
[ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || refuse 'run it as root, with sudo'
command -v docker >/dev/null 2>&1 || refuse 'Docker is not installed: https://docs.docker.com/engine/install/'
api=$(docker version --format '{{.Server.APIVersion}}' 2>/dev/null) || refuse 'Docker does not answer: is it running?'
api_major=${api%%.*}
api_minor=${api#*.}
if [ "$api_major" -lt 1 ] || { [ "$api_major" -eq 1 ] && [ "${api_minor%%.*}" -lt 45 ]; }; then
  refuse "Docker's API is $api, and $API_LEAST (Docker 26) or newer is needed"
fi
docker compose version >/dev/null 2>&1 || refuse 'Docker Compose is not installed: the docker-compose-plugin package'

# Who holds a TCP port of this machine: nobody, the machine's own proxy, or a sentence naming who.
holder() {
  hex=$(printf '%04X' "$1")
  for table in "$ROOT/proc/net/tcp" "$ROOT/proc/net/tcp6"; do
    [ -r "$table" ] || continue
    inode=$(awk -v port=":$hex" '$4 == "0A" && substr($2, length($2) - 4) == port { print $10; exit }' "$table")
    [ -n "$inode" ] || continue
    if [ -n "$(docker ps --quiet --filter name='^telo-deploy-proxy$' 2>/dev/null)" ]; then
      return 0
    fi
    name=$(docker ps --filter "publish=$1" --format '{{.Names}}' 2>/dev/null | head -n 1)
    if [ -n "$name" ]; then
      printf 'the container %s' "$name"
      return 0
    fi
    for descriptor in "$ROOT"/proc/[0-9]*/fd/*; do
      if [ "$(readlink "$descriptor" 2>/dev/null)" = "socket:[$inode]" ]; then
        process="${descriptor%/fd/*}"
        printf 'the process %s (%s)' "$(cat "$process/comm" 2>/dev/null)" "${process##*/}"
        return 0
      fi
    done
    printf 'a process of this machine'
    return 0
  done
}

if [ -z "$behind" ]; then
  for port in 80 443; do
    held=$(holder "$port")
    [ -z "$held" ] || refuse "port $port is held by $held, and this machine answers on 80 and 443 itself. \
Behind that proxy, route *.$address to this machine with Host kept, and run:
  curl -fsSL https://telo.sh/control-plane.sh | sudo sh -s -- $address --behind-proxy"
  done
fi

current=''
[ ! -L "$ROOT$OPT/current" ] || current=$(basename "$(readlink "$ROOT$OPT/current")")
if [ -n "$current" ] && [ "$current" != "$VERSION" ]; then
  refuse "release $current is installed, and this script installs $VERSION; \`telo-control-plane upgrade\` moves it"
fi

compose() {
  docker compose --project-name telo-control-plane --project-directory "$OPT" -f "$OPT/current/compose.yaml" "$@"
}

# Behind your proxy, a token names the authority of its certificate; none public is one only --ca can name.
if [ -n "$behind" ] && [ -z "$ca" ] && ! is_public_name "$address"; then
  shown=''
  [ -z "$current" ] || shown=$(compose exec -T control-plane /telo-control-plane ca show 2>/dev/null || true)
  [ -n "$shown" ] || refuse "no public authority vouches for $host, so every token would name the wrong one: \
name your proxy's with --ca <file>"
fi

# --- Laying it down -------------------------------------------------------------------------------------------

directory() {
  [ -d "$ROOT$1" ] || mkdir -p "$ROOT$1"
  chmod "$2" "$ROOT$1"
  [ -z "$3" ] || [ -n "$ROOT" ] || chown "$3" "$ROOT$1"
}

directory "$OPT" 0755 ''
directory "$STATE" 0700 "$OWNER"
# The machine's proxy dials the socket in run/ (group 0), the agent reads ca/ and the enrollment token.
directory "$STATE/run" 0750 "$OWNER"
directory "$STATE/ca" 0700 "$OWNER"
if [ ! -e "$ROOT$AGENT_STATE" ] && [ -d "$ROOT$LEGACY_AGENT_STATE" ]; then
  AGENT_STATE=$LEGACY_AGENT_STATE
fi
directory "$AGENT_STATE" 0700 ''

agent_config="{controlPlane: {upstream: $STATE/run/control-plane.sock}, update: manual"
trusted_by_control_plane=''
if [ -n "$behind" ]; then
  list=''
  if [ -n "$trusted" ]; then
    list=$(printf '%s' "$trusted" | sed 's/[^,][^,]*/"&"/g; s/,/, /g')
  fi
  agent_config="$agent_config, proxy: {behind: {listen: \"$behind\", trustedProxies: [$list]}}"
  # The machine's proxy appends whom it heard from, so the control plane believes it and yours.
  trusted_by_control_plane="${trusted:-127.0.0.0/8,::1/128}"
fi
agent_config="$agent_config}"

# The machine's own target, which the control plane makes at its first start; one made before stays as it is.
name=$(uname -n | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n-' '-' | sed 's/^-*//; s/-*$//' | cut -c 1-63 | sed 's/-*$//')
[ -n "$name" ] || name=local
local_base_domain=''
[ "$mode" != domain ] || local_base_domain="$address"

# Docker keeps no digest of an image it loads, so one from a bundle is named by the tag the bundle gives it,
# and an install from a bundle keeps those names while both images are there.
loaded_image=''
loaded_agent_image=''
if [ -n "$bundle" ]; then
  loaded_image="${IMAGE%@*}:$VERSION"
  loaded_agent_image="${AGENT_IMAGE%@*}:$VERSION"
elif [ "$(installed TELO_CONTROL_PLANE_IMAGE)" = "${IMAGE%@*}:$VERSION" ] \
  && [ "$(installed TELO_AGENT_IMAGE)" = "${AGENT_IMAGE%@*}:$VERSION" ] \
  && docker image inspect "${IMAGE%@*}:$VERSION" >/dev/null 2>&1 \
  && docker image inspect "${AGENT_IMAGE%@*}:$VERSION" >/dev/null 2>&1; then
  loaded_image="${IMAGE%@*}:$VERSION"
  loaded_agent_image="${AGENT_IMAGE%@*}:$VERSION"
fi
[ -z "$loaded_image" ] || IMAGE="$loaded_image"

env_text=$(cat <<EOF
# Written by control-plane.sh; read by Docker Compose. INSTALL_* are what the install was asked for.
INSTALL_ADDRESS='$address'
INSTALL_BEHIND_PROXY='$behind'
INSTALL_TRUSTED_PROXIES='$trusted'
TELO_CONTROL_PLANE_PUBLIC_URL='$public_url'
TELO_CONTROL_PLANE_TRUSTED_PROXIES='$trusted_by_control_plane'
TELO_CONTROL_PLANE_LOCAL_TARGET='$name'
TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN='$local_base_domain'
TELO_AGENT_CONFIG='$agent_config'
TELO_AGENT_STATE='$AGENT_STATE'
TELO_CONTROL_PLANE_IMAGE='$loaded_image'
TELO_AGENT_IMAGE='$loaded_agent_image'
EOF
)
# What the operator set beside these, as the session agent or the package upstream, is theirs and stays.
if [ -f "$ROOT$OPT/.env" ]; then
  kept=$(grep -E '^[A-Za-z_][A-Za-z0-9_]*=' "$ROOT$OPT/.env" \
    | grep -Ev '^(INSTALL_ADDRESS|INSTALL_BEHIND_PROXY|INSTALL_TRUSTED_PROXIES|TELO_CONTROL_PLANE_PUBLIC_URL|TELO_CONTROL_PLANE_TRUSTED_PROXIES|TELO_CONTROL_PLANE_LOCAL_TARGET|TELO_CONTROL_PLANE_LOCAL_TARGET_BASE_DOMAIN|TELO_AGENT_CONFIG|TELO_AGENT_STATE|TELO_CONTROL_PLANE_IMAGE|TELO_AGENT_IMAGE|TELO_DEPLOY_AGENT_[A-Za-z0-9_]*)=' || true)
  [ -z "$kept" ] || env_text="$env_text
$kept"
fi
if [ ! -f "$ROOT$OPT/.env" ] || [ "$(cat "$ROOT$OPT/.env")" != "$env_text" ]; then
  umask 077
  printf '%s\n' "$env_text" > "$ROOT$OPT/.env.next"
  mv "$ROOT$OPT/.env.next" "$ROOT$OPT/.env"
  umask 022
fi

if [ -n "$bundle" ]; then
  say "Loading the images of $bundle."
  docker load --input "$bundle" >/dev/null
elif ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  say "Pulling the control plane $VERSION."
  docker pull --quiet "$IMAGE" >/dev/null
fi

if [ "$current" != "$VERSION" ]; then
  # The installed build verifies its own release, and every later one.
  if [ -n "$bundle" ]; then
    fetched=$(docker run --rm --user 0:0 --volume "$ROOT$OPT:$OPT" --volume "$bundle:/bundle.tar:ro" \
      "$IMAGE" release fetch --bundle /bundle.tar --version "$VERSION" --into "$OPT")
  else
    fetched=$(docker run --rm --user 0:0 --volume "$ROOT$OPT:$OPT" \
      "$IMAGE" release fetch --version "$VERSION" --into "$OPT")
  fi
  if [ -z "$bundle" ]; then
    for image in $(printf '%s\n' "$fetched" | sed -n 's/^image //p'); do
      docker image inspect "$image" >/dev/null 2>&1 || docker pull --quiet "$image" >/dev/null
    done
  fi
  docker run --rm --user 0:0 --volume "$ROOT$OPT:$OPT" "$IMAGE" release activate "$VERSION" --into "$OPT"
fi
if [ "$(readlink "$ROOT$BIN" 2>/dev/null || true)" != "$OPT/current/telo-control-plane" ]; then
  mkdir -p "$ROOT${BIN%/*}"
  ln -sfn "$OPT/current/telo-control-plane" "$ROOT$BIN"
fi

say 'Starting the control plane.'
compose up --detach --quiet-pull control-plane
# The store answers once the control plane has opened it.
tries=0
until compose exec -T control-plane /telo-control-plane tokens list >/dev/null 2>&1; do
  tries=$((tries + 1))
  [ "$tries" -lt 120 ] || refuse "the control plane did not start; \`docker compose --project-directory $OPT logs control-plane\` says why"
  sleep 1
done

# What the machine's agent and preparations pull is served from the bundle, verified by the running build.
if [ -n "$bundle" ]; then
  say "Bringing the releases of $bundle into the control plane's mirror."
  compose exec -T control-plane /telo-control-plane release import --bundle - < "$bundle" >/dev/null
fi

if [ -n "$ca" ]; then
  compose exec -T control-plane /telo-control-plane ca set --input - < "$ca" >/dev/null
elif [ -n "$behind_given" ] && [ -z "$behind" ]; then
  compose exec -T control-plane /telo-control-plane ca unset
fi

# The share relay serves this machine's target, which the control plane made as it started.
compose up --detach --quiet-pull relay

say "Starting this machine's agent."
if [ "$AGENT_STATE" = "$LEGACY_AGENT_STATE" ] && [ -n "$(docker ps --all --quiet --filter "name=^$LEGACY_AGENT\$")" ]; then
  # The agent of the install before: this one takes its place, on the state it left.
  docker stop --time 30 "$LEGACY_AGENT" >/dev/null
  docker rm "$LEGACY_AGENT" >/dev/null
fi
compose up --detach --quiet-pull agent

line=$(compose exec -T control-plane /telo-control-plane sign-in)
say ''
say "The control plane $VERSION answers at $public_url."
if [ "$mode" = ip ]; then
  say "Applications answer at ports 20000-29999 of $address: let your firewall admit TCP 443 and 20000-29999."
elif [ -n "$behind" ]; then
  say "Route *.$address from your proxy to $behind, keeping Host."
else
  say "Point *.$address at this machine (one wildcard DNS record), if it is not done yet."
fi
say 'On your computer, sign in once with the line below; it works once, for 15 minutes.'
say "\`sudo telo-control-plane sign-in\` prints another."
printf '%s\n' "$line"
