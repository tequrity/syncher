// One version everywhere: manifest.json, package.json (+ lock), versions.json and a CHANGELOG.md section.
// Shared by scripts/release.mjs and scripts/check-version.mjs.
import { readFileSync } from 'fs';

const json = (f) => JSON.parse(readFileSync(f, 'utf8'));

/** The manifest version and everything that disagrees with it. */
export function versionProblems() {
	const { version, minAppVersion } = json('manifest.json');
	const problems = [];
	if (json('package.json').version !== version) problems.push(`package.json version is not ${version}`);
	const lock = json('package-lock.json');
	if (lock.version !== version || lock.packages?.['']?.version !== version) problems.push(`package-lock.json version is not ${version} (run npm install)`);
	if (json('versions.json')[version] !== minAppVersion) problems.push(`versions.json has no "${version}": "${minAppVersion}"`);
	if (!readFileSync('CHANGELOG.md', 'utf8').includes(`## [${version}]`)) problems.push(`CHANGELOG.md has no "## [${version}]" section`);
	return { version, problems };
}

/** -1, 0 or 1 for semver core versions "x.y.z". */
export function compareVersions(a, b) {
	const pa = a.split('.').map(Number);
	const pb = b.split('.').map(Number);
	for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
	return 0;
}
