#!/usr/bin/env bash
# Build from the pinned, already-verified recipe. If Docker Hub will not
# authorize the optional external Dockerfile frontend, try the runner's
# built-in BuildKit frontend. Never retry an unrelated compilation failure.
set -euo pipefail
IMAGE="${1:?missing image name}"
RECIPE="${2:?missing generated Dockerfile}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
if docker build --progress=plain -t "$IMAGE" - < "$RECIPE" 2>&1 | tee "$TMP/primary.log"; then
    exit 0
fi
if ! grep -Eq 'failed to resolve source metadata for docker[.]io/docker/dockerfile:1[.]5:.*401 Unauthorized' "$TMP/primary.log"; then
    echo "Docker build failed for a reason other than external frontend authorization" >&2
    exit 1
fi
IFS= read -r directive < "$RECIPE"
if [[ "$directive" != '# syntax = docker/dockerfile:1.5' ]]; then
    echo "Refusing frontend fallback: unexpected Dockerfile syntax directive" >&2
    exit 1
fi
# All recipe instructions, pinned versions, and integrity checks are unchanged.
# The GitHub ubuntu-24.04 runner's built-in BuildKit must support these features.
# If it does not, fail honestly; do not modify the Dockerfile instructions.
tail -n +2 "$RECIPE" > "$TMP/builtin.Dockerfile"
echo "Retrying with built-in Dockerfile frontend; all build instructions unchanged"
docker build --progress=plain -t "$IMAGE" - < "$TMP/builtin.Dockerfile"
