// Copies the production build into dist/syncher (committed, so devices can install without building).
// Refuses to release when the version is not the same everywhere or has no CHANGELOG entry:
// the version shown in the plugin must always tell which build a device runs.
import { copyFileSync, mkdirSync, writeFileSync } from 'fs';
import { versionProblems } from './versions.mjs';

const { version, problems } = versionProblems();
if (problems.length) {
	console.error(`release refused (manifest.json version ${version}):\n  - ${problems.join('\n  - ')}`);
	process.exit(1);
}

const dst = 'dist/syncher';
mkdirSync(dst, { recursive: true });
for (const f of ['main.js', 'manifest.json', 'styles.css']) copyFileSync(f, `${dst}/${f}`);
writeFileSync('dist/VERSION', `${version}\n`);
console.log(`dist/syncher updated (v${version})`);
