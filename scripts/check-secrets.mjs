// Refuses secrets and private details before they leave this machine.
//
//   node scripts/check-secrets.mjs --staged            files staged for the next commit (pre-commit hook)
//   node scripts/check-secrets.mjs --message <file>    a commit message (commit-msg hook)
//   node scripts/check-secrets.mjs --push <remote url> refs from stdin, as git passes them to pre-push
//   node scripts/check-secrets.mjs --tree <dir>        every file of a folder (e.g. a public export)
//   node scripts/check-secrets.mjs --files             every file git would commit, as it is now (npm run check, CI)
//
// Everywhere: private keys, access tokens, files that must never be committed, a commit author that is not a
// noreply address. In public files: non-English text, private network addresses, e-mail addresses, traces of
// generated commits, and the extra patterns of `private/patterns`.
// The `private/` folder exists only in the private repository. Its `files` list names the private files: they are
// checked for secrets only, and must not be pushed to GitHub at all.
// Exit code: 0 clean, 1 something found (printed to stderr), 2 wrong usage.
import { execFileSync } from 'child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

const git = (...args) => execFileSync('git', args, { encoding: 'buffer', maxBuffer: 1 << 28 });
const gitText = (...args) => git(...args).toString('utf8');
const ZERO = /^0+$/;

/** Lines of a local list file; '#' starts a comment. */
function listFile(path) {
	if (!existsSync(path)) return [];
	return readFileSync(path, 'utf8')
		.split(/\r?\n/)
		.map((l) => l.replace(/(^|\s)#.*$/, '').trim())
		.filter(Boolean);
}

const PRIVATE = ['private/', ...listFile('private/files')];
const isPrivate = (path) => PRIVATE.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
const EXTRA = listFile('private/patterns').map((p) => new RegExp(p, 'i'));

// Written so that this file does not match its own patterns.
const SECRETS = [
	// a header alone (code that writes keys) is fine; a header followed by key data is not
	[/-----BEGIN [A-Z ]*PRIVATE KEY-----\r?\n(?:[A-Za-z-]+: .*\r?\n|\r?\n)*[A-Za-z0-9+/]{40,}/, 'a private key'],
	[/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, 'a GitHub token'],
	[/\bgithub_pat_[A-Za-z0-9_]{60,}\b/, 'a GitHub token'],
	[/\bglpat-[A-Za-z0-9_-]{20,}\b/, 'a GitLab token'],
	[/\bAKIA[0-9A-Z]{16}\b/, 'an AWS key'],
	[/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/, 'a Slack token'],
	[/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}\b/, 'an API key'],
	[/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
];
const FORBIDDEN_FILES = [
	[/(^|\/)\.env(\.(?!example$)[^/]+)?$/, 'an environment file'],
	[/(^|\/)secrets\//, 'the secrets folder'],
	[/(^|\/)\.cla[u]de\//, 'local assistant settings'],
	[/\.(jks|keystore|p12|pfx|mobileprovision)$/, 'a signing key'],
	[/(^|\/)data\.json$/, 'plugin settings with sealed secrets'],
	[/(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/.]*$/, 'an SSH private key'],
];
// git@host is an SSH remote, not an e-mail address
const EMAIL_OK = /^git@|@(openssh\.com|libssh\.org|example\.(org|com|net)|(users\.)?noreply\.github\.com)$/i;
const PUBLIC = [
	[/\p{Script=Cyrillic}/u, 'non-English text (the repository is English only)'],
	[/\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b/, 'a private network address'],
	[/\bCo-Author[e]d-By:/i, 'a co-author trailer'],
	[/noreply@anthrop[i]c\.com|\b(Claud[e]|Anthrop[i]c|ChatGP[T]|Copilo[t])\b|Generate[d] with/i, 'a trace of generated content'],
];

const problems = [];
const report = (where, what) => problems.push(`${where}: ${what}`);

function lineOf(text, index) {
	return text.slice(0, index).split('\n').length;
}

function checkContent(path, buf) {
	if (buf.subarray(0, 8000).includes(0)) return; // binary
	const text = buf.toString('utf8');
	for (const [re, what] of SECRETS) {
		const m = re.exec(text);
		if (m) report(`${path}:${lineOf(text, m.index)}`, what);
	}
	if (isPrivate(path)) return;
	for (const [re, what] of PUBLIC) {
		const m = re.exec(text);
		if (m) report(`${path}:${lineOf(text, m.index)}`, what);
	}
	for (const m of text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g)) {
		if (!EMAIL_OK.test(m[0])) {
			report(`${path}:${lineOf(text, m.index)}`, 'an e-mail address');
			break;
		}
	}
	for (const re of EXTRA) {
		const m = re.exec(text);
		if (m) report(`${path}:${lineOf(text, m.index)}`, `a private detail (${re.source})`);
	}
}

function checkPath(path) {
	for (const [re, what] of FORBIDDEN_FILES) if (re.test(path)) report(path, `${what} must not be committed`);
}

function checkMessage(where, text) {
	const body = text
		.split('\n')
		.filter((l) => !l.startsWith('#'))
		.join('\n');
	for (const [re, what] of PUBLIC.slice(2)) if (re.test(body)) report(where, what);
	for (const [re, what] of SECRETS) if (re.test(body)) report(where, what);
}

function checkAuthor(where, email) {
	if (!/noreply/i.test(email)) report(where, `author e-mail "${email}" is not a noreply address`);
}

function staged() {
	const names = gitText('diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z').split('\0').filter(Boolean);
	for (const p of names) {
		checkPath(p);
		checkContent(p, git('show', `:${p}`));
	}
	const ident = gitText('var', 'GIT_AUTHOR_IDENT');
	checkAuthor('commit author', (/<([^>]*)>/.exec(ident) ?? [])[1] ?? '');
}

function push(url) {
	const toGitHub = /github\.com[:/]/i.test(url);
	const input = readFileSync(0, 'utf8');
	for (const line of input.split('\n')) {
		const [, local, , remote] = line.trim().split(/\s+/);
		if (!local || ZERO.test(local)) continue; // a deletion
		const range = ZERO.test(remote ?? '0') ? [local, '--not', '--remotes'] : [`${remote}..${local}`];
		const commits = gitText('rev-list', ...range).split('\n').filter(Boolean);
		for (const c of commits) {
			const short = c.slice(0, 7);
			checkMessage(`commit ${short} message`, gitText('log', '-1', '--format=%B', c));
			checkAuthor(`commit ${short}`, gitText('log', '-1', '--format=%ae', c).trim());
			checkAuthor(`commit ${short} (committer)`, gitText('log', '-1', '--format=%ce', c).trim());
		}
		const files = ZERO.test(remote ?? '0') || commits.length === 0
			? gitText('ls-tree', '-r', '--name-only', '-z', local).split('\0')
			: gitText('diff', '--name-only', '--diff-filter=ACMR', '-z', remote, local).split('\0');
		for (const p of files.filter(Boolean)) {
			checkPath(p);
			checkContent(p, git('show', `${local}:${p}`));
		}
		if (toGitHub) {
			for (const p of gitText('ls-tree', '-r', '--name-only', '-z', local).split('\0').filter(Boolean)) {
				if (isPrivate(p)) report(p, 'a private file must not be pushed to GitHub (publish a clean export instead)');
			}
		}
	}
}

function files() {
	for (const p of gitText('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0').filter(Boolean)) {
		checkPath(p);
		if (existsSync(p)) checkContent(p, readFileSync(p));
	}
}

function tree(dir) {
	const walk = (d) => {
		for (const name of readdirSync(d)) {
			if (name === '.git' || name === 'node_modules') continue;
			const full = join(d, name);
			const rel = relative(dir, full).split(sep).join('/');
			if (statSync(full).isDirectory()) walk(full);
			else {
				checkPath(rel);
				if (isPrivate(rel)) report(rel, 'a private file in a public export');
				checkContent(rel, readFileSync(full));
			}
		}
	};
	walk(dir);
}

const [mode, arg] = process.argv.slice(2);
if (mode === '--staged') staged();
else if (mode === '--message' && arg) checkMessage('commit message', readFileSync(arg, 'utf8'));
else if (mode === '--push') push(arg ?? '');
else if (mode === '--tree' && arg) tree(arg);
else if (mode === '--files') files();
else {
	console.error('usage: node scripts/check-secrets.mjs --staged | --message <file> | --push <remote url> | --tree <dir> | --files');
	process.exit(2);
}
if (problems.length) {
	console.error(`check-secrets: refused\n  ${problems.join('\n  ')}`);
	console.error('Remove or mask it. A false alarm: rephrase it, or adjust scripts/check-secrets.mjs in its own commit.');
	process.exit(1);
}
