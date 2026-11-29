#!/usr/bin/env bash
# The whole test suite inside a throw-away container: packages, Node, `npm ci`, then test/ci.sh.
# Started by scripts/ci-container.sh (Docker, on a developer machine or a GitHub runner) or run directly as root
# in a CI job that already is a container. The repository is read from $1 (default: current folder).
set -euo pipefail
src=$(cd "${1:-.}" && pwd)
. "$src/test/container/prepare.sh"
work=$(mktemp -d)
cp -a "$src/." "$work/"
rm -rf "$work/node_modules" "$work/test-dist" "$work/.test-tmp"
cd "$work"
git config --global --add safe.directory '*'
npm ci --no-audit --no-fund --loglevel=error
bash test/ci.sh
