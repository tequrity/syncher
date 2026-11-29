#!/usr/bin/env bash
# Renews docs/screenshots: a real Obsidian on fake data (notes.example.org, alice) in a throw-away container.
# Needs Docker; nothing on this machine is changed except the images in docs/screenshots.
set -euo pipefail
cd "$(dirname "$0")/.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
docker run --rm -e CI=true -e HOST_UID="$(id -u)" -v "$PWD":/src:ro -v "$out":/out \
	ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b bash /src/test/container/e2e.sh /src /out screenshots
for f in "$out"/*.png; do
	cp "$f" docs/screenshots/
	echo "updated docs/screenshots/$(basename "$f")"
done
