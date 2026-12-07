#!/bin/sh
# Runs Telo's agent as a service of this Linux machine, with no container engine of its own. The control plane
# renders this file when it serves it (`/agent/install.sh`), writing in its own address and, where no public
# authority vouches for it, the SHA-256 of its authority. `telo deploy targets enroll` prints the line that
# fetches it and holds it to the hash of exactly those bytes:
#
#   curl -fsSL https://<control plane>/agent/install.sh -o install.sh &&
#     echo '<sha256>  install.sh' | sha256sum -c - && sudo sh install.sh [options]
#
# It fetches the agent's executable and the proxy and certificate programs it runs from that control plane
# (refusing a server whose authority is not the one written in) and holds each to checksums.txt, which this file
# holds to the hash its release signed. `telo-agent enroll` then lists the drivers it found, asks which and asks
# the enrollment token last (TELO_AGENT_DRIVER names the driver and TELO_AGENT_TOKEN_FILE the token's file, to
# ask nothing), and telo-agent.service is written only after it succeeded. Running it again upgrades, with no
# question. It needs `sh`, `curl`, `base64`, `sha256sum`, `tar`, `uname` and systemd.
set -eu

ROOT="${TELO_AGENT_INSTALL_ROOT:-}"
VERSION='@TELO_CONTROL_PLANE_VERSION@'
ADDRESS='@TELO_CONTROL_PLANE_ADDRESS@'
CA='@TELO_CONTROL_PLANE_CA@'
CHECKSUMS_SHA256='@TELO_AGENT_CHECKSUMS_SHA256@'
DOCKER_SCRIPT_SHA256='@TELO_DOCKER_SCRIPT_SHA256@'
STATE=/var/lib/telo-agent
ETC=/etc/telo-agent
CONFIG="$ETC/config.yaml"
BIN=/usr/local/bin/telo-agent
LIB=/usr/local/lib/telo-agent
UNIT=/etc/systemd/system/telo-agent.service
DEFAULT_BEHIND=127.0.0.1:8080
AUTHORITIES_BYTES=1048576

usage() {
  cat <<'EOF'
Usage: install.sh [options]

  --behind-proxy[=<address:port>]  behind a proxy of yours: one plain-HTTP listener (127.0.0.1:8080 by
                                   default) it forwards this machine's hosts to, Host kept
  --trusted-proxies <CIDR,...>     the addresses of your proxy, whose X-Forwarded-For is believed
  --uninstall                      removes telo-agent.service and what the agent made on this machine
  --purge                          with --uninstall: also /var/lib/telo-agent and /etc/telo-agent

TELO_AGENT_DRIVER names the driver without asking, TELO_AGENT_TOKEN_FILE the file holding the token.
/etc/telo-agent/config.yaml, when it is there, is the agent's configuration.
EOF
}

refuse() {
  printf 'install.sh: %s\n' "$1" >&2
  printf 'Nothing was changed.\n' >&2
  exit 1
}

fail() {
  printf 'install.sh: %s\n' "$1" >&2
  exit 1
}

work=''
finish() {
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
trusted=''
uninstall=''
purge=''
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage; exit 0 ;;
    --behind-proxy) behind="$DEFAULT_BEHIND"; shift ;;
    --behind-proxy=*) behind="${1#--behind-proxy=}"; shift ;;
    --trusted-proxies) [ $# -ge 2 ] || refuse '--trusted-proxies names nothing'; trusted="$2"; shift 2 ;;
    --trusted-proxies=*) trusted="${1#--trusted-proxies=}"; shift ;;
    --uninstall) uninstall=1; shift ;;
    --purge) purge=1; shift ;;
    *) usage >&2; refuse "$1 is no option of this script" ;;
  esac
done
[ -z "$purge" ] || [ -n "$uninstall" ] || refuse '--purge is for --uninstall'
if [ -n "$uninstall" ] && { [ -n "$behind" ] || [ -n "$trusted" ]; }; then
  refuse '--uninstall takes no --behind-proxy or --trusted-proxies'
fi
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

[ "$(uname -s)" = Linux ] || refuse 'the agent runs on Linux'
[ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || refuse 'run it as root, with sudo'

# The units of what the agent made, which uninstalling removes where they are.
count_units() {
  systemctl list-units --all --plain --no-legend --type=service "$1" 2>/dev/null | awk 'NF { n++ } END { print n + 0 }'
}

plural() {
  if [ "$1" -eq 1 ]; then printf '1 %s unit' "$2"; else printf '%s %s units' "$1" "$2"; fi
}

if [ -n "$uninstall" ]; then
  command -v systemctl >/dev/null 2>&1 || refuse 'systemd is not here: there is no telo-agent.service to remove'
  removed=''
  note() { removed="${removed:+$removed, }$1"; }
  apps=$(count_units 'telo-app-*.service')
  sessions=$(count_units 'telo-session-*.service')
  routers=$(count_units 'telo-router-*.service')
  has_unit() { [ -f "$ROOT/etc/systemd/system/$1" ]; }
  # Its next release, if one is taking over, first: it starts the service again where it ends.
  systemctl stop telo-agent-next.service 2>/dev/null || true
  systemctl stop telo-agent.service 2>/dev/null || true
  # What the agent made goes by its own teardown, which needs the executable and its identity.
  if [ -x "$ROOT$BIN" ] && [ -f "$ROOT$STATE/identity.json" ]; then
    teardown="--yes"
    [ -z "$purge" ] || teardown="--yes --purge"
    # shellcheck disable=SC2086
    "$ROOT$BIN" teardown $teardown || fail 'the agent could not remove what it made; nothing else was removed'
  fi
  for name in telo-agent.service telo-edge@.service; do
    if has_unit "$name"; then
      systemctl disable "$name" >/dev/null 2>&1 || true
      rm -f "$ROOT/etc/systemd/system/$name"
      note "$name"
    fi
  done
  systemctl stop 'telo-app-*.service' 'telo-session-*.service' 'telo-router-*.service' 'telo-edge@*.service' 2>/dev/null || true
  # A session router unit is started again until it is stopped, and outlives a failed one's record.
  systemctl reset-failed 'telo-router-*.service' 2>/dev/null || true
  rm -f "$ROOT"/etc/systemd/system/telo-app-*.service "$ROOT"/etc/systemd/system/telo-session-*.service
  rm -rf "$ROOT$STATE/router"
  [ "$apps" -eq 0 ] || note "$(plural "$apps" app)"
  [ "$sessions" -eq 0 ] || note "$(plural "$sessions" session)"
  [ "$routers" -eq 0 ] || note "$(plural "$routers" router)"
  rm -f "$ROOT$BIN" "$ROOT$BIN.previous" "$ROOT$BIN.next"
  rm -rf "$ROOT$LIB"
  systemctl daemon-reload 2>/dev/null || true
  if [ -n "$purge" ]; then
    [ ! -d "$ROOT$STATE" ] || { rm -rf "$ROOT$STATE"; note "$STATE"; }
    [ ! -d "$ROOT$ETC" ] || { rm -rf "$ROOT$ETC"; note "$ETC"; }
  fi
  if [ -z "$removed" ]; then
    printf 'Nothing of the agent is installed here.\n'
  else
    printf 'Removed %s.\n' "$(printf '%s' "$removed" | sed 's/, \([^,]*\)$/ and \1/')"
  fi
  exit 0
fi

# Where this machine is sent when the native agent cannot run here.
docker_line() {
  printf 'Run the agent as a container instead, on a machine with Docker:\n' >&2
  printf "  curl -fsSL%s %s/agent/docker.sh -o docker.sh && echo '%s  docker.sh' | sha256sum -c - && sudo sh docker.sh\n" \
    "${CA:+k}" "${ADDRESS%/}" "$DOCKER_SCRIPT_SHA256" >&2
}

musl=''
for loader in "$ROOT"/lib/ld-musl-* "$ROOT"/usr/lib/ld-musl-*; do
  [ ! -e "$loader" ] || musl=1
done
if [ -z "$musl" ] && command -v ldd >/dev/null 2>&1 && ldd --version 2>&1 | grep -qi musl; then musl=1; fi
if [ -n "$musl" ]; then
  printf 'install.sh: this machine runs musl, which the native agent does not.\n' >&2
  docker_line
  exit 1
fi
if ! command -v systemctl >/dev/null 2>&1 || [ ! -d "$ROOT/run/systemd/system" ]; then
  printf 'install.sh: systemd does not run here, and the native agent runs as its service.\n' >&2
  docker_line
  exit 1
fi
for tool in curl base64 sha256sum tar; do
  command -v "$tool" >/dev/null 2>&1 || refuse "$tool is not installed, and the agent is fetched with it"
done
case "$(uname -m)" in
  x86_64 | amd64) architecture=amd64 ;;
  aarch64 | arm64) architecture=arm64 ;;
  *) refuse "the agent is built for amd64 and arm64, and this machine is $(uname -m)" ;;
esac
if [ -f "$ROOT$CONFIG" ] && [ -n "$behind" ]; then
  refuse "$CONFIG is this agent's configuration: write proxy.behind there instead of --behind-proxy"
fi

identity="$ROOT$STATE/identity.json"
# A member of identity.json, written one to a line by the agent; empty where it has none.
of_identity() {
  [ -f "$identity" ] || return 0
  sed -n "s/^[[:space:]]*\"$1\": \"\\(.*\\)\",\\{0,1\\}\$/\\1/p" "$identity" | head -n 1
}

address="${ADDRESS%/}"
enrolled=''
if [ -n "$(of_identity agentId)" ]; then
  # Enrolled here already: this is an upgrade, from the control plane the agent is of.
  enrolled=1
  here=$(of_identity controlPlane)
  here="${here%/}"
  [ -n "$here" ] || refuse "$STATE/identity.json names no control plane to fetch the agent from"
  [ "$here" = "$address" ] || refuse "this machine is enrolled with the control plane at $here, and this install.sh \
is the one $address serves. Run \`telo-agent teardown\` first to enroll with $address, or run the install.sh $here serves \
to upgrade."
fi

work=$(mktemp -d)
chmod 0700 "$work"
get() {
  curl -fsS --proto =https,http ${authority:+--cacert "$authority"} -o "$work/$1" "$address/agent/download/$2" \
    || refuse "$address cannot give $2"
}

# Where no public authority vouches for the address, what it presents is held to the authority written into this
# file, so a server that is not that control plane is refused whatever hash its files have.
authority=''
if [ -n "$CA" ]; then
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
    if [ "$found" = "$CA" ]; then
      mv "$candidate" "$work/authority.pem"
      authority="$work/authority.pem"
      break
    fi
  done
  [ -n "$authority" ] || refuse "$origin answers with no authority this install.sh names: it is not the control plane \
that served it"
fi

get checksums.txt checksums.txt
[ "$(sha256sum "$work/checksums.txt" | cut -d ' ' -f 1)" = "$CHECKSUMS_SHA256" ] \
  || refuse "checksums.txt of $address is not the one this script was released with"
executable="telo-agent-$VERSION-linux-$architecture"
caddy=$(sed -n "s/^[0-9a-f]*  \\(caddy_[0-9.]*_linux_$architecture\\.tar\\.gz\\)\$/\\1/p" "$work/checksums.txt" | head -n 1)
lego=$(sed -n "s/^[0-9a-f]*  \\(lego_v[0-9.]*_linux_$architecture\\.tar\\.gz\\)\$/\\1/p" "$work/checksums.txt" | head -n 1)
[ -n "$caddy" ] && [ -n "$lego" ] || refuse 'checksums.txt lists no caddy or lego for this machine'
for file in "$executable" "$caddy" "$lego"; do
  get "$file" "$file"
  expected=$(sed -n "s/^\\([0-9a-f]\\{64\\}\\)  $file\$/\\1/p" "$work/checksums.txt")
  [ -n "$expected" ] || refuse "checksums.txt lists no $file"
  [ "$(sha256sum "$work/$file" | cut -d ' ' -f 1)" = "$expected" ] || refuse "$file is not what checksums.txt says it is"
done
printf 'install.sh: OK\n'
caddy_version=${caddy#caddy_}
caddy_version=${caddy_version%%_*}
lego_version=${lego#lego_v}
lego_version=${lego_version%%_*}
printf 'Verified telo-agent %s (linux-%s), caddy %s, lego %s\n' "$VERSION" "$architecture" "$caddy_version" "$lego_version"

# Nothing of the machine is changed before this point.
mkdir -p "$work/caddy" "$work/lego"
tar -xzf "$work/$caddy" -C "$work/caddy" caddy
tar -xzf "$work/$lego" -C "$work/lego" lego
mkdir -p "$ROOT$LIB" "$ROOT$(dirname "$BIN")"
install -m 0755 "$work/caddy/caddy" "$ROOT$LIB/caddy"
install -m 0755 "$work/lego/lego" "$ROOT$LIB/lego"
install -m 0755 "$work/$executable" "$ROOT$BIN.new"
mv "$ROOT$BIN.new" "$ROOT$BIN"

if [ -n "$behind" ]; then
  list=''
  [ -z "$trusted" ] || list=$(printf '%s' "$trusted" | sed 's/[^,][^,]*/"&"/g; s/,/, /g')
  mkdir -p "$ROOT$ETC"
  printf 'proxy:\n  behind:\n    listen: "%s"\n    trustedProxies: [%s]\n' "$behind" "$list" > "$ROOT$CONFIG"
fi

if [ -z "$enrolled" ]; then
  # It lists the drivers, asks which and then for the token; a refusal ends here and no unit is written.
  if [ -n "${TELO_AGENT_TOKEN_FILE:-}" ]; then
    "$ROOT$BIN" enroll --token-file "$TELO_AGENT_TOKEN_FILE" || fail 'the agent was not enrolled; telo-agent.service was not written'
  else
    "$ROOT$BIN" enroll || fail 'the agent was not enrolled; telo-agent.service was not written'
  fi
fi

cat > "$ROOT$UNIT" <<EOF
[Unit]
Description=Telo agent
After=network-online.target
Wants=network-online.target

[Service]
EnvironmentFile=$ETC/agent.env
ExecStart=$BIN run
Restart=always
RestartSec=5
# What the agent started goes on running while it is stopped or replaced.
KillMode=process

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable telo-agent.service >/dev/null 2>&1
systemctl restart telo-agent.service
if [ -n "$enrolled" ]; then
  printf 'Upgraded to telo-agent %s; telo-agent.service restarted.\n' "$VERSION"
elif [ -n "$behind" ]; then
  printf 'Started telo-agent.service; the edge listens on %s%s.\n' "$behind" "${trusted:+ for $trusted}"
else
  printf 'Started telo-agent.service.\n'
fi
