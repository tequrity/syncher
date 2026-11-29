#!/usr/bin/env bash
# End-to-end tests in a real Obsidian inside a throw-away container, plus the README screenshots.
#   bash test/container/e2e.sh <repository> <screenshots folder> [all|screenshots|setup]
#   (setup: prepare everything and stop before the tests — for debugging inside a kept container)
# Started by scripts/e2e-container.sh / scripts/screenshots.sh (Docker) or directly as root in a CI container.
# Sets up: user alice, the fake server notes.example.org (this container) with sshd on 22 and a relay on 8022
# (for the screenshots), the test sshd on 2299 with a relay on 8023 (for the tests), Obsidian under Xvfb, and the
# previous release's build for the upgrade test. A skipped test counts as a failure.
set -euo pipefail
src=$(cd "${1:?repository}" && pwd)
out=${2:?screenshots folder}
what=${3:-all}
. "$src/test/container/prepare.sh" e2e
git config --system --add safe.directory '*'

echo '127.0.0.1 notes.example.org' >>/etc/hosts
id alice >/dev/null 2>&1 || useradd -m alice
work=$(mktemp -d)
cp -a "$src/." "$work/"
rm -rf "$work/node_modules" "$work/test-dist" "$work/.test-tmp"
chown -R alice "$work"
cd "$work"
as_alice() { runuser -u alice -- env "PATH=$PATH" HOME=/home/alice "$@"; }

as_alice bash -s <<'KEYS'
set -euo pipefail
mkdir -p .test-tmp/keys .test-tmp/old ~/.ssh
ssh-keygen -q -t ed25519 -N '' -f .test-tmp/keys/id_ed25519
cat .test-tmp/keys/id_ed25519.pub >>~/.ssh/authorized_keys
chmod 700 ~/.ssh && chmod 600 ~/.ssh/authorized_keys
KEYS
mkdir -p /run/sshd
/usr/sbin/sshd
as_alice sh test/sshd/start-wsl-sshd.sh .test-tmp/keys 2299
runuser -u alice -- python3 server/syncher-relay.py --listen 0.0.0.0:8022 --target 127.0.0.1:22 >/tmp/relay-22.log 2>&1 &
runuser -u alice -- python3 server/syncher-relay.py --listen 0.0.0.0:8023 --target 127.0.0.1:2299 >/tmp/relay-2299.log 2>&1 &
Xvfb :99 -screen 0 1280x900x24 >/dev/null 2>&1 &
sleep 2

as_alice npm ci --no-audit --no-fund --loglevel=error
as_alice npm run -s build
as_alice node esbuild.config.mjs test
export DISPLAY=:99 SYNCHER_OBSIDIAN=/usr/local/bin/obsidian-test
if [ "$what" = setup ]; then
	echo "ready: $work"
	exit 0
fi

obsidian_log() {
	echo "--- Obsidian log" >&2
	tail -n 60 .test-tmp/*/obsidian.log 2>/dev/null >&2 || true
}
run() { # <log> <env...> -- <test files...>
	local log=$1
	shift
	if ! as_alice env "$@" | tee "$log"; then
		obsidian_log
		return 1
	fi
	grep -qx '# skipped 0' "$log" || { echo "tests were skipped:" >&2; grep '# SKIP' "$log" >&2 || true; return 1; }
}

if [ "$what" = all ]; then
	version=$(node -p "require('./manifest.json').version")
	previous=$(git tag --sort=-v:refname | grep -E '^v?[0-9]+\.[0-9]+\.[0-9]+$' | sed 's/^v//' | grep -vx "$version" | head -n 1)
	[ -n "$previous" ] || { echo "no previous release tag for the upgrade test (fetch the tags)" >&2; exit 1; }
	tag=$(git tag | grep -Ex "v?$previous" | head -n 1)
	for f in main.js manifest.json styles.css; do git show "$tag:dist/syncher/$f" >".test-tmp/old/$f"; done
	echo "upgrade test: $previous -> $version"
	run .test-tmp/e2e.log SYNCHER_TEST_SSH=127.0.0.1:2299:alice SYNCHER_TEST_KEYS="$work/.test-tmp/keys" \
		SYNCHER_TEST_HOME_KEYS=1 SYNCHER_TEST_PUBLIC_HOST="$(hostname -I | awk '{print $1}')" \
		SYNCHER_OLD_PLUGIN="$work/.test-tmp/old" \
		node --test --test-concurrency=1 --test-reporter=tap \
		test-dist/obsidian.e2e.cjs test-dist/phone.e2e.cjs test-dist/upgrade.e2e.cjs
fi

as_alice mkdir -p .test-tmp/out
run .test-tmp/shots.log SYNCHER_TEST_SSH=notes.example.org:22:alice SYNCHER_TEST_KEYS="$work/.test-tmp/keys" \
	SYNCHER_SHOTS="$work/.test-tmp/out" node --test --test-reporter=tap test-dist/screenshots.e2e.cjs
mkdir -p "$out"
cp .test-tmp/out/*.png "$out/"
# the files belong to whoever started the container, not to root
if [ -n "${HOST_UID:-}" ]; then chown "$HOST_UID" "$out"/*.png; fi
