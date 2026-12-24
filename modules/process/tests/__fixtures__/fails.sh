#!/bin/sh
# Writes its token to both streams, then fails.
echo "starting with $TOKEN"
echo "a first complaint" >&2
echo "cannot start with $TOKEN: no such account" >&2
exit 3
