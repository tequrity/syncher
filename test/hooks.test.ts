// The git hooks in scripts/hooks: secrets, private details and the CHANGELOG rule, each in a throw-away repository.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';

const ROOT = resolve('.');
const NOREPLY = '1+someone@users.noreply.github.com';
// built at run time, so this file itself holds no secret-looking text
const FAKE_KEY = ['-----BEGIN OPENSSH', 'PRIVATE KEY-----\n', 'b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\n', '-----END OPENSSH', 'PRIVATE KEY-----\n'].join(' ').replace(/ \n/g, '\n').replace(/\n /g, '\n');
const FAKE_TOKEN = 'gh' + 'p_' + 'x'.repeat(36);
const TRAILER = 'Co-' + 'Authored-By: Someone <someone@example.org>';
const PRIVATE_IP = ['192', '168', '1', '20'].join('.');
const CYRILLIC = String.fromCodePoint(0x41f, 0x440, 0x438, 0x432, 0x456, 0x442);
const MAIL = 'someone' + '@' + 'gmail.com';

type Repo = { dir: string; git: (...args: string[]) => { ok: boolean; out: string } };

function repo(email = NOREPLY): Repo {
	const dir = mkdtempSync(join(tmpdir(), 'syncher-hooks-'));
	for (const f of ['scripts/check-secrets.mjs', 'scripts/check-docs.mjs', 'scripts/hooks']) cpSync(join(ROOT, f), join(dir, f), { recursive: true });
	const git = (...args: string[]) => {
		const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: dir } });
		return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
	};
	git('init', '-q', '-b', 'master');
	git('config', 'user.name', 'Someone');
	git('config', 'user.email', email);
	git('config', 'core.hooksPath', 'scripts/hooks');
	git('add', '.');
	assert.ok(git('commit', '-q', '-m', 'chore: scripts').ok);
	return { dir, git };
}

function put(r: Repo, path: string, text: string): void {
	mkdirSync(dirname(join(r.dir, path)), { recursive: true });
	writeFileSync(join(r.dir, path), text);
	r.git('add', '-f', path);
}

function withRepo(fn: (r: Repo) => void, email?: string): void {
	const r = repo(email);
	try {
		fn(r);
	} finally {
		rmSync(r.dir, { recursive: true, force: true });
	}
}

test('a clean commit passes', () =>
	withRepo((r) => {
		put(r, 'notes.txt', 'Plain text, a server at notes.example.org.\n');
		assert.ok(r.git('commit', '-q', '-m', 'docs: notes').ok);
	}));

test('a private key, a token, a private address or Cyrillic text are refused', () => {
	for (const [file, text, why] of [
		['key.txt', FAKE_KEY, 'a private key'],
		['conf.ts', `const t = '${FAKE_TOKEN}';\n`, 'a GitHub token'],
		['README.md', `Server: ${PRIVATE_IP}\n`, 'a private network address'],
		['README.md', `${CYRILLIC}\n`, 'non-English text'],
		['README.md', `Write to ${MAIL}\n`, 'an e-mail address'],
	]) {
		withRepo((r) => {
			put(r, file, text);
			const res = r.git('commit', '-q', '-m', 'docs: x');
			assert.equal(res.ok, false, `${why} was committed`);
			assert.match(res.out, new RegExp(why));
		});
	}
});

test('files that must never be committed are refused even when forced', () =>
	withRepo((r) => {
		put(r, '.env', 'PORT=1\n');
		const res = r.git('commit', '-q', '-m', 'chore: env');
		assert.equal(res.ok, false);
		assert.match(res.out, /environment file/);
	}));

test('a commit author without a noreply address is refused', () =>
	withRepo((r) => {
		r.git('config', 'user.email', 'someone@example.org');
		put(r, 'a.txt', 'a\n');
		const res = r.git('commit', '-q', '-m', 'docs: a');
		assert.equal(res.ok, false);
		assert.match(res.out, /not a noreply address/);
	}));

test('a co-author trailer in the message is refused', () =>
	withRepo((r) => {
		put(r, 'a.txt', 'a\n');
		const res = r.git('commit', '-q', '-m', `docs: a\n\n${TRAILER}`);
		assert.equal(res.ok, false);
		assert.match(res.out, /co-author trailer/);
	}));

test('a visible change needs a CHANGELOG entry or a Docs-skip line', () =>
	withRepo((r) => {
		put(r, 'src/main.ts', 'export const a = 1;\n');
		const refused = r.git('commit', '-q', '-m', 'feat: a');
		assert.equal(refused.ok, false);
		assert.match(refused.out, /CHANGELOG\.md is not part of the commit/);
		assert.ok(r.git('commit', '-q', '-m', 'refactor: a\n\nDocs-skip: nothing visible changed').ok);
		put(r, 'src/main.ts', 'export const a = 2;\n');
		put(r, 'CHANGELOG.md', '## [1.0.1]\n- a is 2\n');
		assert.ok(r.git('commit', '-q', '-m', 'feat: a is 2').ok);
	}));

test('private details and private files: allowed in private files, never pushed to GitHub', () =>
	withRepo((r) => {
		put(r, 'private/files', 'HANDOFF.md\n');
		put(r, 'private/patterns', 'secret-host\\.lan\n');
		r.git('commit', '-q', '-m', 'chore: private lists');
		put(r, 'README.md', 'see secret-host.lan\n');
		const refused = r.git('commit', '-q', '-m', 'docs: readme');
		assert.equal(refused.ok, false);
		assert.match(refused.out, /a private detail/);
		r.git('reset', '-q', 'README.md');
		put(r, 'HANDOFF.md', 'see secret-host.lan\n');
		assert.ok(r.git('commit', '-q', '-m', 'docs: handoff').ok);

		const remote = mkdtempSync(join(tmpdir(), 'syncher-remote-'));
		try {
			execFileSync('git', ['init', '-q', '--bare', remote]);
			const head = r.git('rev-parse', 'HEAD').out.trim();
			const hook = (url: string) =>
				spawnSync('node', ['scripts/check-secrets.mjs', '--push', url], { cwd: r.dir, encoding: 'utf8', input: `refs/heads/master ${head} refs/heads/master ${'0'.repeat(40)}\n` });
			assert.equal(hook(remote).status, 0, 'the private repository takes it');
			const github = hook('git@github.com:someone/project.git');
			assert.equal(github.status, 1);
			assert.match(github.stderr, /HANDOFF\.md: a private file must not be pushed to GitHub/);
		} finally {
			rmSync(remote, { recursive: true, force: true });
		}
	}));
