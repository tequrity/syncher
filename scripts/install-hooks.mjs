// Points git at the hooks in scripts/hooks (runs on `npm install`). Does nothing outside a git work tree,
// e.g. in CI exports or a downloaded source archive.
import { execFileSync } from 'child_process';

try {
	const inside = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	if (inside === 'true') {
		execFileSync('git', ['config', 'core.hooksPath', 'scripts/hooks']);
		console.log('git hooks: scripts/hooks (secrets, private details, CHANGELOG)');
	}
} catch {
	// no git, or not a repository: nothing to install
}
