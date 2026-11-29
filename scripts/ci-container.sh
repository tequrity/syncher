#!/usr/bin/env bash
# All tests exactly as CI runs them, in a throw-away ubuntu:24.04 container (npm run ci).
# Needs Docker; nothing on this machine changes. The log is also kept in ci.log (gitignored by *.log).
set -euo pipefail
cd "$(dirname "$0")/.."
docker run --rm -e CI=true -v "$PWD":/src:ro ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b bash /src/test/container/tests.sh /src 2>&1 | tee ci.log
