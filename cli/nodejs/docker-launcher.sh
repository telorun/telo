#!/bin/sh
# The image's `telo`: node with a 4 MiB young generation (it saves ~120-145 MB resident) unless the
# operator named the flag in NODE_OPTIONS. exec keeps the PID, so signals reach node.
case "${NODE_OPTIONS:-}" in
  *max-semi-space-size* | *max_semi_space_size*) exec node /opt/telo/bin/telo.mjs "$@" ;;
esac
exec node --max-semi-space-size=4 /opt/telo/bin/telo.mjs "$@"
