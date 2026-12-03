#!/bin/sh
# Makes the certificates the tests present and trust. Every key here is public; the authorities' keys
# are left in a temporary directory and belong to nobody.
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
authority() {
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 36500 -subj "/CN=$1" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign" \
    -keyout "$work/$1.key" -out "$1.pem"
}
authority authority
authority other-authority
openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj "/CN=localhost" \
  -keyout server-key.pem -out "$work/server.csr"
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n' > "$work/ext"
openssl x509 -req -in "$work/server.csr" -CA authority.pem -CAkey "$work/authority.key" -CAcreateserial \
  -CAserial "$work/serial" -days 36500 -extfile "$work/ext" -out server.pem
