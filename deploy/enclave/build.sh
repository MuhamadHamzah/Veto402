#!/usr/bin/env bash
# Builds the image of the guard and prints its digest. The same source code always gives the same digest,
# so anyone can check which program an enclave runs. Needs Docker.
# Usage: bash deploy/enclave/build.sh [name to push it to]
set -euo pipefail
cd "$(dirname "$0")/../.."
builder=veto402-guard
docker buildx inspect "$builder" > /dev/null 2>&1 ||
  docker buildx create --name "$builder" --driver-opt image=moby/buildkit:v0.35.2 > /dev/null
result=$(mktemp)
# All files get the date 1970, because the time of the build would change the digest.
docker buildx build --builder "$builder" --no-cache --platform linux/amd64 --provenance=false \
  --file deploy/enclave/Dockerfile --build-arg SOURCE_DATE_EPOCH=0 --metadata-file "$result" \
  --output "type=image,rewrite-timestamp=true${1:+,name=$1,push=true}" . >&2
grep -o '"containerimage.digest": *"sha256:[0-9a-f]*"' "$result" | grep -o 'sha256:[0-9a-f]*'
