#!/bin/sh
# Installs and starts telo-studio-server on macOS or Linux:
#
#   curl -fsSL https://telo.sh/studio.sh | sh
#
# It downloads the executable of this release for this machine into <root>/bin, holds it to checksums.txt of the
# same release, and starts it, which opens the browser signed in. Run again, it downloads only a newer release,
# then starts. Everything is written under the root, the per-user directory the server itself keeps its state in
# (~/Library/Application Support/telo-studio-server, or $XDG_DATA_HOME/telo-studio-server on Linux); there are no
# PATH or shell-rc edits and no services. Arguments after `sh -s --` go to the server unchanged (`--port`,
# `--no-open`, ...); `--state-dir <dir>` (or `--state-dir=<dir>`) is the one setting the script reads too: the root is
# <dir> in place of the per-user one. It needs `sh`, `curl`, `uname`, `awk` and `sha256sum` or `shasum`.
#
# The release renders the version and the address of its files in below; a copy that still holds a placeholder is a
# template.
set -eu

VERSION='@TELO_STUDIO_SERVER_VERSION@'
RELEASE_URL='@TELO_STUDIO_SERVER_RELEASE_URL@'
NAME=telo-studio-server

fail() {
  printf 'studio.sh: %s\n' "$1" >&2
  exit 1
}

case "$VERSION$RELEASE_URL" in
  *@TELO_STUDIO_SERVER_*@*) fail 'this copy is a template; run the one at https://telo.sh/studio.sh' ;;
esac

os=$(uname -s | tr '[:upper:]' '[:lower:]')
case "$(uname -m)" in
  x86_64 | amd64) arch=amd64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) arch=$(uname -m | tr '[:upper:]' '[:lower:]') ;;
esac
case "$os-$arch" in
  linux-amd64 | linux-arm64 | darwin-amd64 | darwin-arm64) ;;
  mingw* | msys* | cygwin*)
    fail "no $NAME for $os-$arch. Builds exist for linux, darwin and windows on amd64 and arm64. On Windows, run studio.ps1 in PowerShell."
    ;;
  *) fail "no $NAME for $os-$arch. Builds exist for linux, darwin and windows on amd64 and arm64." ;;
esac
# A Linux build is linked for the system's libc.
suffix=''
if [ "$os" = linux ]; then
  if ldd --version 2>&1 | grep -qi musl; then suffix=-musl; else suffix=-gnu; fi
fi

# --state-dir is read here and still passed on, so the server and the install agree on the root.
state_dir=''
given=''
want=''
for argument in "$@"; do
  if [ -n "$want" ]; then
    state_dir=$argument
    want=''
    continue
  fi
  case "$argument" in
    --state-dir) want=1; given=1 ;;
    --state-dir=*) state_dir=${argument#--state-dir=}; given=1 ;;
  esac
done
if [ -n "$given" ] && { [ -n "$want" ] || [ -z "$state_dir" ]; }; then
  fail '--state-dir needs a directory; nothing was installed.'
fi

if [ -n "$given" ]; then
  root="$state_dir"
else
  [ -n "${HOME:-}" ] || fail 'HOME is not set; pass --state-dir <directory> to install in.'
  if [ "$os" = darwin ]; then
    root="$HOME/Library/Application Support/$NAME"
  else
    case "${XDG_DATA_HOME:-}" in
      /*) root="$XDG_DATA_HOME/$NAME" ;;
      *) root="$HOME/.local/share/$NAME" ;;
    esac
  fi
fi
bin="$root/bin"
program="$bin/$NAME"
asset="$NAME-$VERSION-$os-$arch$suffix"
url="$RELEASE_URL"

# The numeric part of a version, as three numbers.
core() {
  printf '%s' "${1%%[-+]*}" | awk -F. '{ printf "%d %d %d", $1, $2, $3 }'
}

# Whether an installed version is no older than this release's.
installed_is_current() {
  [ "$1" = "$VERSION" ] && return 0
  set -- $(core "$1") $(core "$VERSION")
  [ "$1" -gt "$4" ] && return 0
  [ "$1" -eq "$4" ] && [ "$2" -gt "$5" ] && return 0
  [ "$1" -eq "$4" ] && [ "$2" -eq "$5" ] && [ "$3" -gt "$6" ] && return 0
  return 1
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{ print $1 }'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{ print $1 }'
  else
    fail 'neither sha256sum nor shasum is here, so a download cannot be verified; nothing was installed.'
  fi
}

work=''
finish() {
  [ -z "$work" ] || rm -rf "$work"
}
trap finish EXIT
trap 'exit 130' INT TERM HUP

current=''
if [ -x "$program" ]; then
  current=$("$program" version 2>/dev/null || true)
fi

if [ -z "$current" ] || ! installed_is_current "$current"; then
  command -v curl >/dev/null 2>&1 || fail 'curl is not here; nothing was installed.'
  mkdir -p "$bin"
  work=$(mktemp -d "$bin/.download.XXXXXX")
  printf 'Downloading %s %s (%s-%s)… ' "$NAME" "$VERSION" "$os" "$arch$suffix"
  curl -fsSL "$url/checksums.txt" -o "$work/checksums.txt" || { printf '\n'; fail "$url/checksums.txt could not be downloaded; nothing was installed."; }
  curl -fsSL "$url/$asset" -o "$work/$asset" || { printf '\n'; fail "$url/$asset could not be downloaded; nothing was installed."; }
  expected=$(awk -v name="$asset" '$2 == name { print $1 }' "$work/checksums.txt")
  if [ -z "$expected" ]; then
    printf '\n'
    fail "checksums.txt lists no $asset; nothing was installed."
  fi
  if [ "$(sha256_of "$work/$asset")" != "$expected" ]; then
    printf '\n'
    fail "$asset does not match checksums.txt; nothing was installed."
  fi
  chmod 0755 "$work/$asset"
  mv -f "$work/$asset" "$program"
  printf 'verified against checksums.txt\n'
  printf 'Installed in %s\n' "$root"
fi

# exec skips the EXIT trap.
finish
work=''
exec "$program" "$@" </dev/null
