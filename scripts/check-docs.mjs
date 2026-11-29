// A change people can see must come with its CHANGELOG entry (commit-msg hook).
//
//   node scripts/check-docs.mjs <commit message file>
//
// "Visible" = the plugin code, its styles and manifest, the relay. Such a commit must also stage CHANGELOG.md,
// unless its message has a line "Docs-skip: <why>" (a refactoring, a test-only change, ...).
// A change to a screen should also update its README section and screenshot; that part is reviewed by people.
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';

const VISIBLE = [/^src\//, /^server\//, /^styles\.css$/, /^manifest\.json$/];

const file = process.argv[2];
if (!file) {
	console.error('usage: node scripts/check-docs.mjs <commit message file>');
	process.exit(2);
}
const message = readFileSync(file, 'utf8')
	.split('\n')
	.filter((l) => !l.startsWith('#'))
	.join('\n');
if (/^Docs-skip:\s*\S/m.test(message)) process.exit(0);

const staged = execFileSync('git', ['diff', '--cached', '--name-only', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const visible = staged.filter((p) => VISIBLE.some((re) => re.test(p)));
if (visible.length && !staged.includes('CHANGELOG.md')) {
	console.error(`check-docs: refused — these files change what people see, but CHANGELOG.md is not part of the commit:\n  ${visible.join('\n  ')}`);
	console.error('Add a CHANGELOG.md entry (and update README.md if a screen or a step changed),');
	console.error('or add a line "Docs-skip: <why>" to the commit message if nothing visible changed.');
	process.exit(1);
}
