#!/usr/bin/env bash
# End-to-end tests in a real Obsidian, exactly as the release CI runs them (npm run e2e:container).
# Needs Docker; nothing on this machine changes. The screenshots it makes go to .test-tmp/screenshots for review
# (use scripts/screenshots.sh to update docs/screenshots).
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .test-tmp/screenshots
docker run --rm -e CI=true -e HOST_UID="$(id -u)" -v "$PWD":/src:ro -v "$PWD/.test-tmp/screenshots":/out \
	ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b bash /src/test/container/e2e.sh /src /out all 2>&1 | tee e2e.log
