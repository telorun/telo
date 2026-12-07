#!/bin/sh
# Runs Telo's agent on another machine with Docker. `telo deploy targets enroll` prints the line that
# fetches this file from the control plane and holds it to the hash its release signed:
#
#   curl -fsSL https://<control plane>/agent/docker.sh -o docker.sh &&
#     echo '<sha256>  docker.sh' | sha256sum -c - && sudo sh docker.sh [options]
#
# It asks for the enrollment token at the terminal, hidden, so no process list or shell history shows it, and
# takes the agent's image from the control plane the token names, by the authority the token pins: the
# machine needs no registry, and Docker's own configuration is never touched. The agent runs as a plain
# container, telo-agent, and moves itself to the control plane's release. It needs `sh`, `docker`,
# `curl`, `base64` and `sha256sum`. Running it again with the same arguments changes nothing; a refusal
# changes nothing.
set -eu

ROOT="${TELO_CONTROL_PLANE_TEST_ROOT:-}"
STATE=/var/lib/telo-agent
CONFIG_DIR=/etc/telo-agent
CONFIG="$CONFIG_DIR/config.yaml"
NAME=telo-agent
ENV_PREFIX=TELO_AGENT_
PROGRAM=/telo-agent
DEFAULT_BEHIND=127.0.0.1:8080
API_LEAST=1.45
# What is read of the control plane's authorities.
AUTHORITIES_BYTES=65536

usage() {
  cat <<'EOF'
Usage: docker.sh [options]

  --behind-proxy[=<address:port>]  behind a proxy of yours: one plain-HTTP listener (127.0.0.1:8080 by
                                   default) it forwards this machine's hosts to, Host kept
  --behind-proxy=off               back to answering on ports 80 and 443 itself
  --trusted-proxies <CIDR,...>     the addresses of your proxy, whose X-Forwarded-For is believed

/etc/telo-agent/config.yaml, when it is there, is the agent's configuration; every file it names is
given to the agent at its own path.
EOF
}

refuse() {
  printf 'docker.sh: %s\n' "$1" >&2
  printf 'Nothing was changed.\n' >&2
  exit 1
}

fail() {
  printf 'docker.sh: %s\n' "$1" >&2
  exit 1
}

# The terminal's echo, and the directory of what is fetched, are put back however the script ends.
silenced=''
work=''
finish() {
  [ -z "$silenced" ] || stty echo < /dev/tty 2>/dev/null || true
  [ -z "$work" ] || rm -rf "$work"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP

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
  address="${1%:*}"
  case "$port" in '' | *[!0-9]* | 0*) return 1 ;; esac
  [ "${#port}" -le 5 ] && [ "$port" -le 65535 ] || return 1
  case "$address" in
    \[*\]) address="${address#\[}"; is_ipv6 "${address%\]}" ;;
    *) is_ipv4 "$address" || is_host_name "$address" ;;
  esac
}

behind=''
behind_given=''
trusted=''
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage; exit 0 ;;
    --behind-proxy) behind="$DEFAULT_BEHIND"; behind_given=1; shift ;;
    --behind-proxy=*) behind="${1#--behind-proxy=}"; behind_given=1; shift ;;
    --trusted-proxies) [ $# -ge 2 ] || refuse '--trusted-proxies names nothing'; trusted="$2"; shift 2 ;;
    --trusted-proxies=*) trusted="${1#--trusted-proxies=}"; shift ;;
    *) usage >&2; refuse "$1 is no option of this script" ;;
  esac
done
[ "$behind" != off ] || behind=''
if [ -n "$behind" ]; then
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
if [ -n "$behind_given" ] && [ -f "$ROOT$CONFIG" ]; then
  refuse "$CONFIG is this agent's configuration: write proxy.behind there instead of --behind-proxy"
fi

[ "$(uname -s)" = Linux ] || refuse 'the agent runs on Linux'
[ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || refuse 'run it as root, with sudo'
command -v docker >/dev/null 2>&1 || refuse 'Docker is not installed: https://docs.docker.com/engine/install/'
api=$(docker version --format '{{.Server.APIVersion}}' 2>/dev/null) || refuse 'Docker does not answer: is it running?'
api_major=${api%%.*}
api_minor=${api#*.}
if [ "$api_major" -lt 1 ] || { [ "$api_major" -eq 1 ] && [ "${api_minor%%.*}" -lt 45 ]; }; then
  refuse "Docker's API is $api, and $API_LEAST (Docker 26) or newer is needed"
fi
for tool in curl base64 sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || refuse "$tool is not installed, and the agent is fetched with it"
done

# An agent installed before it was called the agent runs as `telo-deploy-agent`, with its state and its
# configuration under the names it had, and moves itself to each release: it is that one this script finds, and
# the one it changes only when asked to.
if [ -z "$(docker ps --all --quiet --filter "name=^$NAME\$" 2>/dev/null || true)" ] \
  && [ -n "$(docker ps --all --quiet --filter 'name=^telo-deploy-agent$' 2>/dev/null || true)" ]; then
  NAME=telo-deploy-agent
  STATE=/var/lib/telo-deploy-agent
  CONFIG_DIR=/etc/telo-deploy-agent
  CONFIG="$CONFIG_DIR/config.yaml"
  ENV_PREFIX=TELO_DEPLOY_AGENT_
  PROGRAM=/telo-deploy-agent
fi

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

configured_behind() {
  [ -f "$ROOT$CONFIG" ] && grep -q '^[[:space:]]*behind:' "$ROOT$CONFIG"
}

if [ -z "$behind" ] && ! configured_behind; then
  for port in 80 443; do
    held=$(holder "$port")
    [ -z "$held" ] || refuse "port $port is held by $held, and this machine's applications are answered on 80 and \
443. Behind that proxy, route this machine's hosts to it with Host kept, and run this script again with \
--behind-proxy:
  sudo sh docker.sh --behind-proxy"
  done
fi

# The agent's configuration, where the flags say it: otherwise config.yaml, or nothing.
agent_config=''
if [ -n "$behind" ]; then
  list=''
  [ -z "$trusted" ] || list=$(printf '%s' "$trusted" | sed 's/[^,][^,]*/"&"/g; s/,/, /g')
  agent_config="{proxy: {behind: {listen: \"$behind\", trustedProxies: [$list]}}}"
fi

existing=$(docker ps --all --quiet --filter "name=^$NAME\$" 2>/dev/null || true)
IMAGE=''
if [ -n "$existing" ]; then
  had=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$NAME" | sed -n "s/^${ENV_PREFIX}CONFIG=//p")
  if [ -z "$behind_given" ] || [ "$had" = "$agent_config" ]; then
    printf 'The agent runs here already; nothing was changed. `docker exec %s %s status` says what it runs.\n' "$NAME" "$PROGRAM" >&2
    exit 0
  fi
  # Another mode: the same release, which the agent may have moved to itself, with the new configuration.
  IMAGE=$(docker inspect --format '{{.Image}}' "$NAME")
fi

token_file="$STATE/enrollment-token"
identity="$ROOT$STATE/identity.json"
# A member of identity.json, written one to a line by the agent; empty where it has none.
of_identity() {
  [ -f "$identity" ] || return 0
  sed -n "s/^[[:space:]]*\"$1\": \"\\(.*\\)\",\\{0,1\\}\$/\\1/p" "$identity" | head -n 1
}

token=''
asked=''
agent_id=$(of_identity agentId)
if [ ! -f "$identity" ] && [ ! -s "$ROOT$token_file" ]; then
  if ! { : < /dev/tty; } 2>/dev/null; then
    refuse 'the enrollment token is asked for at a terminal, and there is none'
  fi
  printf 'Enrollment token (from `telo deploy targets enroll`, shown nowhere): ' > /dev/tty
  silenced=1
  stty -echo < /dev/tty
  read -r token < /dev/tty || token=''
  stty echo < /dev/tty
  silenced=''
  printf '\n' > /dev/tty
  asked=1
elif [ -z "$agent_id" ] && [ -s "$ROOT$token_file" ]; then
  token=$(head -n 1 "$ROOT$token_file")
fi
if [ -n "$asked" ] || [ -n "$token" ]; then
  case "$token" in
    tet_*) ;;
    *) refuse 'that is no enrollment token: it begins with tet_' ;;
  esac
fi

# The agent's image, from the control plane, unless the agent's own is run again.
if [ -z "$existing" ]; then
  case "$(uname -m)" in
    x86_64 | amd64) architecture=amd64 ;;
    aarch64 | arm64) architecture=arm64 ;;
    *) refuse "the agent is built for amd64 and arm64, and this machine is $(uname -m)" ;;
  esac
  work=$(mktemp -d)
  chmod 0700 "$work"
  if [ -n "$agent_id" ]; then
    # Enrolled before: by the agent's own credential, and the authority it trusts.
    address=$(of_identity controlPlane)
    secret=$(of_identity secret)
    [ -n "$address" ] && [ -n "$secret" ] || refuse "$STATE/identity.json names no control plane to fetch the agent from"
    printf 'Authorization: Basic %s\n' "$(printf '%s:%s' "$agent_id" "$secret" | base64 | tr -d '\n')" > "$work/authorization"
    certificates=$(of_identity certificates)
    if [ -n "$certificates" ]; then
      printf '%s\n' "$certificates" | awk '{ gsub(/\\n/, "\n"); printf "%s", $0 }' > "$work/authority.pem"
    fi
  elif [ -n "$token" ]; then
    # The token is the address and, where no public authority vouches for it, the SHA-256 of its authority.
    encoded=$(printf '%s' "${token#tet_}" | tr '_-' '/+')
    case $((${#encoded} % 4)) in
      2) encoded="$encoded==" ;;
      3) encoded="$encoded=" ;;
    esac
    document=$(printf '%s' "$encoded" | base64 -d 2>/dev/null) || refuse 'that is no enrollment token: it does not read'
    address=$(printf '%s' "$document" | sed -n 's/.*"address":"\([^"\\]*\)".*/\1/p')
    pinned=$(printf '%s' "$document" | sed -n 's/.*"ca":"\([0-9a-f]\{64\}\)".*/\1/p')
    case "$address" in
      https://* | http://*) ;;
      *) refuse 'that is no enrollment token: it names no control plane' ;;
    esac
    printf 'Authorization: Bearer %s\n' "$token" > "$work/authorization"
    if [ -n "$pinned" ]; then
      rest="${address#*://}"
      origin="${address%%://*}://${rest%%/*}"
      curl -fsSk --max-filesize "$AUTHORITIES_BYTES" -o "$work/authorities.pem" "$origin/.well-known/telo-ca.pem" \
        || refuse "$origin does not answer with its authorities"
      awk -v into="$work/authority-" '
        /-----BEGIN CERTIFICATE-----/ { count++; file = into count ".pem" }
        file { print > file }
        /-----END CERTIFICATE-----/ { close(file); file = "" }' "$work/authorities.pem"
      for candidate in "$work"/authority-*.pem; do
        [ -f "$candidate" ] || continue
        found=$(sed '/-----/d' "$candidate" | tr -d ' \t\r\n' | base64 -d 2>/dev/null | sha256sum | cut -d ' ' -f 1)
        if [ "$found" = "$pinned" ]; then
          mv "$candidate" "$work/authority.pem"
          break
        fi
      done
      [ -f "$work/authority.pem" ] || refuse "$origin answers with no authority the token names: it is not the \
control plane the token was given by"
    fi
  else
    refuse "$STATE/identity.json holds no enrolled agent and there is no enrollment token in $token_file"
  fi
  set -- -sS --proto =https,http -o "$work/agent.tar" -w '%{http_code}' -H "@$work/authorization"
  [ ! -f "$work/authority.pem" ] || set -- "$@" --cacert "$work/authority.pem"
  printf 'Fetching the agent from %s.\n' "$address" >&2
  status=$(curl "$@" "${address%/}/agent/download/telo-agent-@TELO_CONTROL_PLANE_VERSION@-linux-$architecture.tar") \
    || refuse "$address cannot be reached"
  if [ "$status" != 200 ]; then
    said=$(sed -n 's/.*"detail":"\([^"]*\)".*/\1/p' "$work/agent.tar" 2>/dev/null | head -n 1)
    refuse "the control plane gave no agent (HTTP $status)${said:+: $said}"
  fi
  loaded=$(docker load --input "$work/agent.tar")
  IMAGE=$(printf '%s\n' "$loaded" | sed -n 's/^Loaded image: //p' | tail -n 1)
  [ -n "$IMAGE" ] || fail "Docker loaded no named image from what the control plane sent: $loaded"
fi

mkdir -p "$ROOT$STATE"
chmod 0700 "$ROOT$STATE"
if [ -n "$asked" ]; then
  umask 077
  printf '%s\n' "$token" > "$ROOT$token_file.next"
  mv "$ROOT$token_file.next" "$ROOT$token_file"
  umask 022
fi

set -- --detach --name "$NAME" --restart unless-stopped --network host --cap-add NET_ADMIN \
  --volume /var/run/docker.sock:/var/run/docker.sock --volume "$STATE:$STATE" \
  --env "${ENV_PREFIX}DRIVER=docker" --env "${ENV_PREFIX}TOKEN_FILE=$token_file"
if [ -n "$agent_config" ]; then
  set -- "$@" --env "${ENV_PREFIX}CONFIG=$agent_config"
elif [ -f "$ROOT$CONFIG" ]; then
  set -- "$@" --volume "$CONFIG_DIR:$CONFIG_DIR:ro"
  # Every file the configuration names, at its own path.
  for path in $(grep -o '/[A-Za-z0-9._/-]*' "$ROOT$CONFIG" | sort -u); do
    case "$path" in "$CONFIG_DIR"/*) continue ;; esac
    [ -e "$ROOT$path" ] && set -- "$@" --volume "$path:$path:ro"
  done
fi
if [ -n "$existing" ]; then
  docker stop --time 30 "$NAME" >/dev/null
  docker rm "$NAME" >/dev/null
fi
docker run "$@" "$IMAGE" run >/dev/null
printf 'The agent runs. `telo deploy targets list` shows this machine once it has enrolled.\n' >&2
