#!/bin/sh
# Writes its variables to both streams, each line beginning with $RUN, and stays.
echo "$RUN token is $TOKEN"
echo "$RUN token is $TOKEN" >&2
echo "$KEY" | while read -r half; do echo "$RUN key holds $half"; done
echo "$RUN ${HOME-has no HOME}"
exec sleep 1000
