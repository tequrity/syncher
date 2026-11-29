#!/usr/bin/env bash
# Prepares a throw-away Debian/Ubuntu container (root) for the tests: system packages and a pinned Node.js.
# Sourced by test/container/*.sh. Usage: . test/container/prepare.sh [e2e]
#   e2e  also a virtual display, the libraries Obsidian needs, zbar (reads QR codes) and Obsidian itself.
set -euo pipefail
[ "${CI:-}" = true ] || { echo "test/container: changes the system, only inside a throw-away container (CI=true)" >&2; exit 2; }
[ "$(id -u)" = 0 ] || { echo "test/container: needs root inside the container" >&2; exit 2; }

NODE_VERSION=22.21.1
OBSIDIAN_VERSION=1.15.1
# sha256 as published with the release (GitHub asset digest)
OBSIDIAN_SHA256_X64=515ff49bb263d08841069adc46002dae94562e5041fb7762b3a1dcb7be10a51a
OBSIDIAN_SHA256_ARM64=2a0c0cae8329c708035c8aff905ba6bdec4153be300657cccb5a94ff0bbba898

export DEBIAN_FRONTEND=noninteractive
# the first name of each pair is the current Debian/Ubuntu one, the second the older one
pick() { for p in "$@"; do apt-cache show "$p" >/dev/null 2>&1 && { echo "$p"; return; }; done; }
apt-get update -qq --error-on=any >/dev/null || { echo "test/container: the package mirrors are not reachable" >&2; exit 1; }
pkgs="ca-certificates curl xz-utils git openssh-server openssh-client python3"
if [ "${1:-}" = e2e ]; then
	pkgs="$pkgs xvfb zbar-tools libnss3 libgbm1 libxss1 libsecret-1-0 libdrm2 libxkbcommon0 fonts-noto-core fonts-noto-color-emoji"
	pkgs="$pkgs $(pick libgtk-3-0t64 libgtk-3-0) $(pick libasound2t64 libasound2)"
fi
# shellcheck disable=SC2086
apt-get install -y -qq --no-install-recommends $pkgs >/dev/null

if ! node --version 2>/dev/null | grep -q '^v22\.'; then
	arch=$(uname -m | sed 's/x86_64/x64/; s/aarch64/arm64/')
	curl -fsSL "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$arch.tar.xz" | tar -xJ -C /opt
	export PATH="/opt/node-v$NODE_VERSION-linux-$arch/bin:$PATH"
fi

if [ "${1:-}" = e2e ]; then
	if [ "$(uname -m)" = x86_64 ]; then suffix='' sha=$OBSIDIAN_SHA256_X64; else suffix=-arm64 sha=$OBSIDIAN_SHA256_ARM64; fi
	appimage=/opt/Obsidian.AppImage
	curl -fsSL -o "$appimage" "https://github.com/obsidianmd/obsidian-releases/releases/download/v$OBSIDIAN_VERSION/Obsidian-$OBSIDIAN_VERSION$suffix.AppImage"
	echo "$sha  $appimage" | sha256sum -c --quiet -
	chmod +x "$appimage"
	(cd /opt && "$appimage" --appimage-extract >/dev/null)
	chmod -R a+rX /opt/squashfs-root # extracted with a private top folder
	cat >/usr/local/bin/obsidian-test <<'SH'
#!/bin/sh
# a container has no user namespaces for the Chromium sandbox, and its /dev/shm (64 MB in Docker) is too small:
# one high-density screenshot nearly fills it, and the next one crashed the page
exec /opt/squashfs-root/obsidian --no-sandbox --disable-gpu --disable-dev-shm-usage "$@"
SH
	chmod +x /usr/local/bin/obsidian-test
fi
