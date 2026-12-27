#!/bin/sh
# Makes the certificate the TLS test presents and the authority it trusts. The key here is public;
# the authority's is left in a temporary directory and belongs to nobody.
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 36500 -subj "/CN=authority" \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" \
  -keyout "$work/authority.key" -out authority.pem
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=app.test" \
  -keyout server-key.pem -out "$work/server.csr"
printf 'subjectAltName=DNS:app.test\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' > "$work/ext"
openssl x509 -req -in "$work/server.csr" -CA authority.pem -CAkey "$work/authority.key" -CAcreateserial \
  -CAserial "$work/serial" -days 36500 -extfile "$work/ext" -out server.pem
