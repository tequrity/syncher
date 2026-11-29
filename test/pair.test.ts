// "Add a phone": key, setup link, authorized_keys handling and the whole flow against a real sshd.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phoneLine, addPhoneKey, listPhones, removePhoneKey } from '../src/pair/authorized';
import { privateKeyText, publicLine, randomBytes } from '../src/pair/keygen';
import { SetupCodeError, SetupData, newCode, openSetup, sealSetup, setupPayload } from '../src/pair/link';
import { addPhone, PairError, PairRequest } from '../src/pair/pair';
import { fromBase64, fromUtf8, utf8 } from '../src/ssh/buffer';
import { SshClient } from '../src/ssh/client';
import { exec } from '../src/ssh/exec';
import { parsePrivateKey } from '../src/ssh/keys';
import { Sftp } from '../src/ssh/sftp';
import { connectWebSocket } from '../src/ssh/socket';
import { TEST_PORT, TEST_USER, connect, serverAvailable } from './helpers';

// asked inside each test: the key derivation of the tests above blocks the event loop for seconds
const avail = () => serverAvailable();
const RELAY = process.env.SYNCHER_TEST_WS ?? 'ws://127.0.0.1:8023';

const sample: SetupData = {
	v: 1,
	host: 'notes.example.org',
	port: 22,
	user: 'alice',
	dir: '/home/alice/vaults/notes',
	relay: 'ws://notes.example.org:8022',
	hostKey: 'ssh-ed25519 SHA256:abc',
	seed: 'c2VlZA==',
	name: 'Phone',
};

test('a generated key parses and signs like any OpenSSH key', () => {
	const seed = randomBytes(32);
	const key = parsePrivateKey(privateKeyText(seed, 'my phone'));
	assert.equal(`ssh-ed25519 ${Buffer.from(key.publicBlob).toString('base64')}`, publicLine(seed));
});

test('setup link round trip; the code is typed forgivingly', () => {
	const code = newCode();
	assert.match(code, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
	const link = sealSetup(sample, code);
	assert.ok(link.startsWith('obsidian://syncher-setup?d='));
	assert.ok(!link.includes(sample.seed) && !link.includes('alice'));
	assert.deepEqual(openSetup(link, code.toLowerCase().replace('-', ' ')), sample);
	assert.deepEqual(openSetup(setupPayload(link)!, code), sample);
});

test('wrong code, damaged link and foreign text are refused', () => {
	const link = sealSetup(sample, 'AAAA-AAAA');
	assert.throws(() => openSetup(link, 'AAAA-AAAB'), SetupCodeError);
	assert.throws(() => openSetup(link.slice(0, -4), 'AAAA-AAAA'), SetupCodeError);
	assert.throws(() => openSetup('https://example.org', 'AAAA-AAAA'), SetupCodeError);
	assert.throws(() => openSetup(sealSetup({ ...sample, host: '' }, 'AAAA-AAAA'), 'AAAA-AAAA'), SetupCodeError);
});

async function keysPath(s: Sftp): Promise<string> {
	return `${await s.realpath('.')}/.ssh/authorized_keys`;
}

test('phone keys are added and removed without touching other lines', async (t) => {
	if (!(await avail())) return t.skip('test sshd not reachable');
	const c = await connect();
	try {
		const s = await Sftp.open(c);
		await s.mkdirp(`${await s.realpath('.')}/.ssh`);
		const path = await keysPath(s);
		const mine = '# my keys\nssh-ed25519 AAAAmine me@pc'; // no trailing newline on purpose
		await s.writeFile(path, utf8(mine));
		await addPhoneKey(s, 'ssh-ed25519 AAAAone', { id: 'a1', name: 'Téléphone №1' });
		await addPhoneKey(s, 'ssh-ed25519 AAAAtwo', { id: 'b2', name: 'Tablet' });
		assert.deepEqual(await listPhones(s), [{ id: 'a1', name: 'Téléphone №1' }, { id: 'b2', name: 'Tablet' }]);
		assert.equal(((await s.stat(path)).permissions ?? 0) & 0o777, 0o600);
		assert.equal(await removePhoneKey(s, 'a1'), true);
		assert.equal(await removePhoneKey(s, 'a1'), false);
		assert.equal(fromUtf8((await s.readFile(path)).data), `${mine}\n${phoneLine('ssh-ed25519 AAAAtwo', { id: 'b2', name: 'Tablet' })}\n`);
		await s.remove(path);
		assert.deepEqual(await listPhones(s), []);
	} finally {
		c.close();
	}
});

async function request(c: SshClient, over: Partial<PairRequest> = {}): Promise<PairRequest> {
	const s = await Sftp.open(c);
	return {
		client: c,
		host: 'notes.example.org',
		port: TEST_PORT,
		user: TEST_USER,
		dir: await s.realpath('.'),
		relayUrl: RELAY,
		hostKey: `${c.hostKey!.type} ${c.hostKey!.fingerprint}`,
		name: 'Phone',
		openWebSocket: (url) => connectWebSocket(url, 3000),
		installRelay: async () => {
			throw new Error('install not expected');
		},
		...over,
	};
}

/** The test sshd reads authorized_keys from its own folder: point it at ~/.ssh for these tests. */
const sshdUsesHomeKeys = process.env.SYNCHER_TEST_HOME_KEYS === '1';

test('adding a phone yields a link whose key logs in through the relay, limited to SFTP', async (t) => {
	if (!(await avail()) || !sshdUsesHomeKeys) return t.skip('needs the test sshd with ~/.ssh/authorized_keys and a relay');
	const c = await connect();
	try {
		const req = await request(c);
		const r = await addPhone(req);
		const data = openSetup(r.link, r.code);
		assert.equal(data.relay, RELAY);
		assert.equal(data.dir, req.dir);
		const key = parsePrivateKey(privateKeyText(fromBase64(data.seed), data.name));
		const phone = await SshClient.connect(await connectWebSocket(data.relay, 3000), {
			username: data.user,
			privateKey: key,
			verifyHostKey: (i) => data.hostKey.endsWith(i.fingerprint),
			keepaliveMs: 0,
		});
		try {
			await (await Sftp.open(phone)).readdir(data.dir);
			const cmd = await exec(phone, 'echo shell').catch((e: Error) => ({ stdout: '', code: -1, stderr: e.message }));
			assert.ok(!cmd.stdout.includes('shell'), 'the phone key must not run commands');
		} finally {
			phone.close();
		}
		const s = await Sftp.open(c);
		await removePhoneKey(s, r.phone.id);
		await assert.rejects(SshClient.connect(await connectWebSocket(data.relay, 3000), { username: data.user, privateKey: key, verifyHostKey: () => true, keepaliveMs: 0 }));
	} finally {
		c.close();
	}
});

test('a failed pairing leaves no key behind', async (t) => {
	if (!(await avail())) return t.skip('test sshd not reachable');
	const c = await connect();
	try {
		const s = await Sftp.open(c);
		const before = await listPhones(s);
		await assert.rejects(addPhone(await request(c, { relayUrl: 'ws://127.0.0.1:1' })), PairError);
		await assert.rejects(addPhone(await request(c, { relayUrl: '', host: 'host.invalid', installRelay: async () => Promise.reject(new Error('no python')) })), /no python/);
		await assert.rejects(addPhone(await request(c, { host: 'localhost' })), PairError);
		assert.deepEqual(await listPhones(s), before);
	} finally {
		c.close();
	}
});

test('commands report output and exit status', async (t) => {
	if (!(await avail())) return t.skip('test sshd not reachable');
	const c = await connect();
	try {
		assert.deepEqual(await exec(c, 'echo out; echo err >&2; exit 3'), { code: 3, stdout: 'out\n', stderr: 'err\n' });
	} finally {
		c.close();
	}
});
