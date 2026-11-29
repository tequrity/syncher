#!/usr/bin/env bash
# Publishes a release from the private repository to GitHub. Run by a person, from the private working copy:
#
#   bash scripts/publish.sh <version> [--title "short summary"] [--dry-run]
#
# 1. checks: on master, clean, pushed to origin, versions agree, the version is not released yet;
# 2. makes a clean export without the private files (private/files) and scans it (check-secrets --tree);
# 3. commits it on top of GitHub master as one commit and pushes it to the branch release-<version>;
# 4. waits for GitHub CI on that branch (the public API, no login needed);
# 5. pushes GitHub master + tag <version> atomically, and tag v<version> to origin (the private release);
# 6. waits for the GitHub release, compares its files with dist/syncher byte by byte, deletes the branch.
# Asks before every push. --dry-run stops after step 3 without pushing and leaves the export for review.
set -euo pipefail
cd "$(dirname "$0")/.."

version=
title=
dry=
while [ $# -gt 0 ]; do
	case "$1" in
	--title) title=${2:?}; shift 2 ;;
	--dry-run) dry=1; shift ;;
	-h | --help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
	*) version=$1; shift ;;
	esac
done
[ -n "$version" ] || { echo "usage: bash scripts/publish.sh <version> [--title \"…\"] [--dry-run]" >&2; exit 2; }

say() { printf '\n== %s\n' "$*"; }
fail() { echo "publish: $*" >&2; exit 1; }
confirm() {
	[ -z "$dry" ] || return 1
	read -r -p "$1 [y/N] " a
	[ "$a" = y ] || [ "$a" = Y ] || fail "stopped, nothing more was pushed"
}

github_url=$(git remote get-url github 2>/dev/null) || fail "no git remote 'github'"
repo=$(printf '%s' "$github_url" | sed -E 's#^.*github\.com[:/]##; s#\.git$##')
api="https://api.github.com/repos/$repo"
author_name=$(git config user.name)
author_email=$(git config user.email)

say "1/6 checks"
[ "$(git rev-parse --abbrev-ref HEAD)" = master ] || fail "not on master"
[ -z "$(git status --porcelain)" ] || fail "uncommitted changes: commit them (or stash) first"
git fetch -q origin master
[ "$(git rev-parse HEAD)" = "$(git rev-parse origin/master)" ] || fail "master is not the same as origin/master: push (or pull) first"
[ "$(node -p "require('./manifest.json').version")" = "$version" ] || fail "manifest.json says $(node -p "require('./manifest.json').version"), not $version"
node scripts/check-version.mjs
[[ "$author_email" == *noreply* ]] || fail "git user.email '$author_email' is not a noreply address"
git ls-remote --exit-code --tags "$github_url" "refs/tags/$version" >/dev/null && fail "GitHub already has the tag $version"
# default title: the first CHANGELOG line of this version, without markup and asides
[ -n "$title" ] || title=$(awk -v v="$version" 'index($0, "## [" v "]") == 1 {f=1; next} f && /^- / {sub(/^- /, ""); print; exit}' CHANGELOG.md |
	sed -E 's/[*`_]//g; s/ *[(:].*$//' | cut -c1-70)

say "2/6 clean export"
tmp=$(mktemp -d)
[ -n "$dry" ] || trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/export"
git archive HEAD | tar -x -C "$tmp/export"
grep -vE '^\s*(#|$)' private/files | sed 's/\s*#.*//' | while read -r p; do rm -rf "${tmp:?}/export/$p"; done
node scripts/check-secrets.mjs --tree "$tmp/export"
echo "export: $(find "$tmp/export" -type f | wc -l) files, private ones removed, scan clean"

say "3/6 commit on top of GitHub master"
git clone -q "$github_url" "$tmp/github"
(
	cd "$tmp/github"
	find . -mindepth 1 -maxdepth 1 ! -name .git ! -name LICENSE -exec rm -rf {} +
	tar -C "$tmp/export" --exclude=./LICENSE -c . | tar -x
	cmp -s "$tmp/export/LICENSE" LICENSE || echo "note: LICENSE differs from GitHub's, GitHub's is kept"
	git add -A
	git -c user.name="$author_name" -c user.email="$author_email" commit -q -m "Syncher $version${title:+ — $title}"
	git --no-pager show --stat --format='%h %an <%ae>%n%s' HEAD | tail -n 25
)
if [ -n "$dry" ]; then
	echo
	echo "dry run: nothing pushed. Export: $tmp/export   GitHub commit: $tmp/github"
	exit 0
fi
sha=$(git -C "$tmp/github" rev-parse HEAD)

confirm "Push it to GitHub branch release-$version for CI?"
git -C "$tmp/github" push -q --force "$github_url" "HEAD:refs/heads/release-$version"

say "4/6 waiting for GitHub CI on release-$version"
wait_run() { # <workflow file> <ref name> -> the run's conclusion
	local conclusion=
	for _ in $(seq 1 60); do
		sleep 60
		conclusion=$(curl -fsS "$api/actions/workflows/$1/runs?branch=$2&per_page=5" | node -e '
			let d = ""; process.stdin.on("data", (c) => (d += c)).on("end", () => {
				const r = JSON.parse(d).workflow_runs.find((x) => x.head_sha === process.argv[1]);
				process.stdout.write(!r ? "" : r.status === "completed" ? r.conclusion : "running");
			});' "$sha") || true
		echo "  $(date +%H:%M) ${conclusion:-not started}" >&2
		case "$conclusion" in success | failure | cancelled | timed_out) break ;; esac
	done
	echo "$conclusion"
}
[ "$(wait_run ci.yml "release-$version")" = success ] || fail "CI did not pass: https://github.com/$repo/actions?query=branch%3Arelease-$version"

say "5/6 publish"
confirm "CI is green. Push GitHub master + tag $version, and tag v$version to origin?"
git -C "$tmp/github" tag "$version"
git -C "$tmp/github" push -q --atomic "$github_url" HEAD:refs/heads/master "refs/tags/$version"
git tag "v$version"
git push -q origin "refs/tags/v$version"

say "6/6 waiting for the GitHub release"
[ "$(wait_run release.yml "$version")" = success ] || fail "the release workflow failed: https://github.com/$repo/actions"
for f in main.js manifest.json styles.css; do
	curl -fsSL -o "$tmp/$f" "https://github.com/$repo/releases/download/$version/$f"
	cmp "$tmp/$f" "dist/syncher/$f" || fail "release file $f differs from dist/syncher/$f"
done
git push -q "$github_url" --delete "release-$version" || true
echo
echo "Published: https://github.com/$repo/releases/tag/$version (files identical to dist/syncher)"
