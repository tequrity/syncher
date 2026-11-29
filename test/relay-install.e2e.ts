// Installing the relay on a clean server with systemd, without sudo.
//
//   SYNCHER_TEST_SYSTEMD=1 SYNCHER_TEST_SSH=<host>:22:<user> node --test test-dist/relay-install.e2e.cjs
//
// The user must accept .test-tmp/keys/id_ed25519 and must not have a relay yet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'net';
import { listPhones } from '../src/pair/authorized';
import { openSetup } from '../src/pair/link';
import { PairRequest, addPhone } from '../src/pair/pair';
import { installRelay } from '../src/pair/relay';
import { exec } from '../src/ssh/exec';
import { Sftp } from '../src/ssh/sftp';
import { connectWebSocket } from '../src/ssh/socket';
import { TEST_HOST, TEST_PORT, TEST_USER, connect } from './helpers';

const run = process.env.SYNCHER_TEST_SYSTEMD === '1';

test('first phone installs a user relay, the second one reuses it, a busy port is skipped', { skip: !run }, async () => {
	const c = await connect();
	// somebody else already listens on the default port
	const squatter = createServer((s) => s.end('not a relay\r\n'));
	await new Promise<void>((r) => squatter.listen(8022, '0.0.0.0', r));
	try {
		const sftp = await Sftp.open(c);
		let installs = 0;
		const req = (relayUrl: string): PairRequest => ({
			client: c,
			host: process.env.SYNCHER_TEST_PUBLIC_HOST ?? TEST_HOST,
			port: TEST_PORT,
			user: TEST_USER,
			dir: '/tmp',
			relayUrl,
			hostKey: `${c.hostKey!.type} ${c.hostKey!.fingerprint}`,
			name: 'Phone',
			openWebSocket: (url) => connectWebSocket(url, 4000),
			installRelay: (client, s) => (installs++, installRelay(client, s)),
		});
		const first = await addPhone(req(''));
		assert.equal(installs, 1);
		assert.match(first.relayUrl, /:8023$/);
		// linger needs polkit to work without sudo: otherwise the user is told the one command to run
		const linger = first.lingerCommand === undefined;
		if (!linger) assert.equal(first.lingerCommand, `sudo loginctl enable-linger ${TEST_USER}`);
		console.log(`linger enabled without sudo: ${linger}`);
		assert.equal(openSetup(first.link, first.code).relay, first.relayUrl);
		const state = await exec(c, 'export XDG_RUNTIME_DIR=/run/user/$(id -u); systemctl --user is-active syncher-relay; systemctl --user is-enabled syncher-relay; loginctl show-user $(id -un) -p Linger');
		assert.equal(state.stdout, `active\nenabled\nLinger=${linger ? 'yes' : 'no'}\n`);

		await addPhone(req(first.relayUrl));
		assert.equal(installs, 1);
		assert.equal((await listPhones(sftp)).length, 2);

		// installing again over a running relay keeps one service on the same port
		const again = await installRelay(c, sftp);
		assert.equal(again.port, 8023);
	} finally {
		squatter.close();
		c.close();
	}
});
