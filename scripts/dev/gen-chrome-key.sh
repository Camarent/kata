#!/usr/bin/env bash
# Generate the RSA 2048 key pair that pins the Chrome extension id (manifest "key" field).
#
#   scripts/dev/gen-chrome-key.sh OUT_DIR
#
# Writes the private key as PEM to OUT_DIR/chrome-key.pem (mode 0600) and prints the base64 DER
# public key on stdout. The private key never enters the repo: the owner keeps it in OUT_DIR.
# Run it once: it refuses to run when OUT_DIR/chrome-key.pem exists, because a new pair changes the extension id.
set -euo pipefail

die() { echo "gen-chrome-key: $*" >&2; exit 1; }

[ "$#" -eq 1 ] && [ -n "$1" ] || { echo "usage: gen-chrome-key.sh OUT_DIR" >&2; exit 2; }
out_dir="$1"
mkdir -p "$out_dir" || die "cannot create $out_dir"
key="$out_dir/chrome-key.pem"
[ ! -e "$key" ] || die "$key already exists; refusing to overwrite the private key (a new pair changes the extension id). Move it by hand if a new pair is meant."

umask 077
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$key" 2>/dev/null \
  || die "openssl could not write the private key to $key"

echo "private key kept at: $out_dir (chrome-key.pem, not in the repo)"
echo "public key (base64 DER):"
openssl pkey -in "$key" -pubout -outform DER | base64 -w0
echo
