// CI: the version is the same everywhere, and a change to the plugin since the last release raised it,
// so every build that reaches a device tells which one it is.
//   node scripts/check-version.mjs        (needs the git tags: fetch with full history)
import { execFileSync } from 'child_process';
import { compareVersions, versionProblems } from './versions.mjs';

const PLUGIN = ['src', 'server', 'styles.css', 'manifest.json'];
const { version, problems } = versionProblems();
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const tags = git('tag', '--merged', 'HEAD')
	.split('\n')
	.map((t) => [t, t.replace(/^v/, '')])
	.filter(([, v]) => /^\d+\.\d+\.\d+$/.test(v))
	.sort((a, b) => compareVersions(b[1], a[1]));
if (tags.length) {
	const [tag, last] = tags[0];
	const changed = git('diff', '--name-only', tag, 'HEAD', '--', ...PLUGIN);
	if (compareVersions(version, last) < 0) problems.push(`version ${version} is lower than the released ${last}`);
	else if (changed && compareVersions(version, last) === 0)
		problems.push(`the plugin changed since release ${last}, but the version is still ${version}:\n    ${changed.split('\n').join('\n    ')}`);
} else console.log('no release tag reachable: only the version files are compared');
if (problems.length) {
	console.error(`check-version: refused\n  - ${problems.join('\n  - ')}`);
	process.exit(1);
}
console.log(`version ${version}: consistent${tags.length ? `, released before: ${tags[0][1]}` : ''}`);
