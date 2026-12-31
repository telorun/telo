#!/bin/sh
# Answers the reads of an origin partly or wholly out of reach the way a CLI
# does, and runs the rest of its arguments for any other.
case "$*" in
  *example.test/partial*)
    # Exit 75 with the document: one digest could not be read for now.
    printf '[{"version":"2.0.0","digest":"sha256:partial-2.0.0"},{"version":"1.0.0","error":"digest read unavailable"}]\n'
    exit 75 ;;
  *example.test/down*)
    echo "origin unreachable" >&2
    exit 75 ;;
  *"module manifest oci://example.test/unreadable-for-now@"*)
    echo "origin unreachable" >&2
    exit 75 ;;
  *example.test/garbled*)
    echo "[{ not: a: document"
    exit 0 ;;
esac
exec "$@"
