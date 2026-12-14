#!/bin/sh
# usage: flaky-origin.sh <count-file> <ref-part> <command...>
# Answers the first read naming <ref-part> as a temporary failure (exit 75), counted
# in <count-file>, and runs <command> for it from then on and for every other read.
# A read naming example.test/unparseable answers a document no reader can parse, exit 0.
count_file=$1
flaky=$2
shift 2
case "$*" in
  *example.test/unparseable*)
    echo "{ not: a: document"
    exit 0 ;;
  *"$flaky"*)
    n=$(cat "$count_file" 2>/dev/null || echo 0)
    n=$((n + 1))
    echo "$n" > "$count_file"
    if [ "$n" -le 1 ]; then
      echo "origin unreachable" >&2
      exit 75
    fi ;;
esac
exec "$@"
