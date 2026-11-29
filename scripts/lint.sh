#!/usr/bin/env bash
# Lints src/ with the rules of the Obsidian community directory review; any warning fails.
# Works in a temporary copy: the linter needs TypeScript 5, the plugin is built with a newer one.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cp -r src manifest.json package.json package-lock.json tsconfig.json eslint.config.mjs LICENSE "$tmp/"
cd "$tmp"
npm ci --ignore-scripts --no-audit --no-fund --loglevel=error # no git hooks in a temp copy
npm install --no-save --no-audit --no-fund --loglevel=error \
	eslint@9.39.5 eslint-plugin-obsidianmd@0.6.0 typescript-eslint@8.74.0 typescript@5.9.3
npx eslint --max-warnings 0 src
echo "lint: clean"
