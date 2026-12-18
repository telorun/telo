#!/bin/sh
# Builds telo-router so that one source tree gives the same bytes wherever it is checked out: the lockfile,
# the release-program profile, and the checkout and Cargo home remapped out of every path the build embeds.
# Usage: apps/router/scripts/build.sh <target triple> <output file>
set -eu
[ "$#" -eq 2 ] || { echo "usage: $0 <target triple> <output file>" >&2; exit 2; }
target="$1"
out="$2"
root="$(cd "$(dirname "$0")/../../.." && pwd -P)"
cargo_home="${CARGO_HOME:-$HOME/.cargo}"
mkdir -p "$cargo_home"
cargo_home="$(cd "$cargo_home" && pwd -P)"
target_dir="${CARGO_TARGET_DIR:-$root/target}"
cd "$root"
RUSTFLAGS="--remap-path-prefix=$root=/src --remap-path-prefix=$cargo_home=/cargo" \
  cargo build --locked --profile release-program -p telo-router --target "$target" --target-dir "$target_dir"
mkdir -p "$(dirname "$out")"
cp "$target_dir/$target/release-program/telo-router" "$out"
chmod 0755 "$out"
