#!/usr/bin/env bash
# The whole test suite for CI: a throw-away OpenSSH server, the WebSocket relay and every test.
# A skipped test counts as a failure, so a server that did not start cannot look like success.
# Needs a disposable Linux machine or container: root, node, openssh-server, python3, and `npm ci` done.
# It creates the user "ci" and refuses to run unless CI=true.
set -euo pipefail
[ "${CI:-}" = true ] || { echo "test/ci.sh changes the system: run it only in CI (CI=true)" >&2; exit 2; }
[ "$(id -u)" = 0 ] || { echo "test/ci.sh needs root" >&2; exit 2; }

src=$(cd "$(dirname "$0")/.." && pwd)
# Whatever fails, the end of the output also becomes an annotation: readable on the run page
# without opening the log.
output=$(mktemp)
exec > >(tee "$output") 2>&1
report() {
	local code=$? text
	[ "$code" = 0 ] && return
	sleep 1
	text=$(tail -n 60 "$output")
	text=${text//'%'/'%25'}
	echo "::error title=test/ci.sh failed::${text//$'\n'/'%0A'}"
}
trap report EXIT

mkdir -p /run/sshd
id ci >/dev/null 2>&1 || useradd -m ci
# Tests run as an unprivileged user (root ignores file permissions, which one test relies on),
# in a copy that this user owns.
work=$(mktemp -d)
cp -a "$src/." "$work/"
rm -rf "$work/.test-tmp" "$work/test-dist"
chown -R ci "$work"
cd "$work"

as_ci() { runuser -u ci -- env "PATH=$PATH" HOME=/home/ci "$@"; }

as_ci bash -s <<'KEYS'
set -euo pipefail
mkdir -p .test-tmp/keys
cd .test-tmp/keys
ssh-keygen -q -t ed25519 -N '' -f id_ed25519
ssh-keygen -q -t ed25519 -N 'secret pass' -f id_ed25519_enc
ssh-keygen -q -t rsa -b 2048 -N 'rsapass' -f id_rsa_enc
ssh-keygen -q -t rsa -b 2048 -m PEM -N '' -f id_rsa_pem
ssh-keygen -q -t ecdsa -b 256 -N '' -f id_ecdsa
ssh-keygen -q -t ecdsa -b 384 -N 'ec' -f id_ecdsa384
KEYS
as_ci sh test/sshd/start-wsl-sshd.sh .test-tmp/keys 2299
# started without the helper function, so $! is runuser itself, which passes the kill on to the relay
runuser -u ci -- env "PATH=$PATH" HOME=/home/ci python3 server/syncher-relay.py --listen 127.0.0.1:8023 --target 127.0.0.1:2299 >/tmp/syncher-relay.log 2>&1 &
relay=$!
stop() {
	kill "$relay" 2>/dev/null || true
	kill "$(cat /home/ci/.syncher-test/sshd.pid)" 2>/dev/null || true
}
trap 'code=$?; set +e; stop; (exit "$code"); report' EXIT
sleep 2

as_ci node esbuild.config.mjs test
log=$(mktemp)
status=0
as_ci env SYNCHER_TEST_SSH=127.0.0.1:2299:ci SYNCHER_TEST_HOME_KEYS=1 \
	sh -c 'node --test --test-reporter=tap test-dist/*.test.cjs' | tee "$log" || status=$?
if [ "$status" = 0 ] && grep -qx '# skipped 0' "$log"; then exit 0; fi

{
	node --version
	grep -E -A14 '^ *not ok ' "$log" | grep -E 'not ok |error:|expected|actual|code:|  at ' || true
	grep -E '# SKIP' "$log" || true
} | head -60
exit 1
