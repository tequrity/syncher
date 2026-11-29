// "Add a phone" end to end in a real Obsidian: the computer shows a QR code, an external decoder
// reads it, a second Obsidian in phone mode is set up from it, syncs, and is then removed.
//
//   SYNCHER_OBSIDIAN=<Obsidian> SYNCHER_TEST_PUBLIC_HOST=<this machine's non-loopback address> \
//   node --test test-dist/phone.e2e.cjs
// Needs zbarimg, the test sshd (reading ~/.ssh/authorized_keys) and a relay on ws://127.0.0.1:8023.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, execFileSync, spawn } from 'child_process';
import { promises as fs } from 'fs';
import { join, resolve } from 'path';
import { Sftp } from '../src/ssh/sftp';
import { TEST_PORT, TEST_USER, connect, keyText } from './helpers';
import { Cdp, PORT, sleep } from './cdp';

const OBSIDIAN = process.env.SYNCHER_OBSIDIAN;
const HOST = process.env.SYNCHER_TEST_PUBLIC_HOST;
const ROOT = resolve('.test-tmp/phone');
const RELAY = 'ws://127.0.0.1:8023';
const P = 'app.plugins.plugins.syncher';

async function profile(name: string, data: object | null): Promise<{ vault: string; userData: string }> {
	const vault = join(ROOT, name, 'vault');
	const dir = join(vault, '.obsidian', 'plugins', 'syncher');
	const userData = join(ROOT, name, 'userdata');
	await fs.mkdir(dir, { recursive: true });
	await fs.mkdir(userData, { recursive: true });
	for (const f of ['main.js', 'manifest.json', 'styles.css']) await fs.copyFile(f, join(dir, f));
	if (data) await fs.writeFile(join(dir, 'data.json'), JSON.stringify(data));
	await fs.writeFile(join(vault, '.obsidian', 'community-plugins.json'), JSON.stringify(['syncher']));
	await fs.writeFile(join(userData, 'obsidian.json'), JSON.stringify({ vaults: { [`${name}0000000001`]: { path: vault, ts: Date.now(), open: true } } }));
	return { vault, userData };
}

let proc: ChildProcess | undefined;

async function start(userData: string): Promise<Cdp> {
	proc = spawn(OBSIDIAN!, [`--user-data-dir=${userData}`, `--remote-debugging-port=${PORT}`], { stdio: 'ignore' });
	const cdp = await Cdp.attach();
	await cdp.until('return !!window.app?.workspace?.layoutReady', 'workspace', 60000);
	return cdp;
}

async function stop(cdp: Cdp): Promise<void> {
	const p = proc!;
	const gone = new Promise((r) => (p.exitCode === null ? p.once('exit', r) : r(0)));
	await cdp.eval(`setTimeout(() => window.close(), 100); return 1`).catch(() => undefined);
	await Promise.race([gone, sleep(15000).then(() => p.kill())]);
	cdp.close();
	await sleep(1500);
}

/** Leaves restricted mode (the plugin is already listed as enabled in the vault). */
async function enable(cdp: Cdp): Promise<void> {
	await cdp.eval(`app.plugins.setEnable(true); return 1`);
	await cdp.until(`return !!${P}?.engine`, 'plugin loaded');
}

const button = (text: string) => `[...activeDocument.querySelectorAll('.modal button')].find((b) => b.textContent === ${JSON.stringify(text)})`;

test('a phone set up from the QR code syncs, and loses access when removed', { skip: !OBSIDIAN || !HOST }, async () => {
	await fs.rm(ROOT, { recursive: true, force: true });
	const c = await connect();
	const sftp = await Sftp.open(c);
	const remoteDir = `${await sftp.realpath('.')}/.syncher-test/vault-phone`;
	await sftp.rmrf(remoteDir);
	c.close();
	const desktop = await profile('desktop', { host: HOST, port: TEST_PORT, username: TEST_USER, remoteDir, relayUrl: RELAY, deviceName: 'Computer' });
	await fs.writeFile(join(desktop.vault, 'From computer.md'), 'written on the computer');
	const phone = await profile('phone', null);
	let cdp = await start(desktop.userData);
	try {
		await enable(cdp);
		await cdp.eval(`const p = ${P}; p.settings.keyDataEnc = p.secrets.seal('keyDataEnc', ${JSON.stringify(keyText('id_ed25519'))}); await p.saveSettings(); await p.reconnect(); return 1`);
		await cdp.until(`return ${P}.engine.connected && ${P}.status === 'idle'`, 'computer synced', 60000);

		await cdp.eval(`app.commands.executeCommandById('syncher:add-phone'); return 1`);
		await cdp.until(`return !!${button('Show QR code')}`, 'phones window');
		await cdp.eval(`${button('Show QR code')}.click(); return 1`);
		await cdp.until(`return !!activeDocument.querySelector('.modal canvas.syncher-qr') || (activeDocument.querySelector('.syncher-pair-status')?.textContent.startsWith('Syncher:') && (() => { throw new Error(activeDocument.querySelector('.syncher-pair-status').textContent) })())`, 'QR code', 60000);
		const png = await cdp.eval<string>(`return activeDocument.querySelector('.modal canvas.syncher-qr').toDataURL('image/png').split(',')[1]`);
		await fs.writeFile(join(ROOT, 'qr.png'), Buffer.from(png, 'base64'));
		if (process.env.SYNCHER_SHOTS) {
			await cdp.eval(`activeDocument.querySelectorAll('.notice').forEach((n) => n.remove()); return 1`);
			const shot = await cdp.send<{ data: string }>('Page.captureScreenshot', {});
			await fs.writeFile(join(process.env.SYNCHER_SHOTS, 'add-phone.png'), Buffer.from(shot.data, 'base64'));
		}
		const link = execFileSync('zbarimg', ['--quiet', '--raw', join(ROOT, 'qr.png')]).toString().trim();
		assert.match(link, /^obsidian:\/\/syncher-setup\?d=/);
		const code = await cdp.eval<string>(`return activeDocument.querySelector('.syncher-code').textContent`);
		await stop(cdp);

		// ---- the phone
		cdp = await start(phone.userData);
		await enable(cdp);
		await cdp.eval(`app.emulateMobile(true); return 1`).catch(() => undefined);
		await stop(cdp);
		cdp = await start(phone.userData);
		await cdp.until(`return app.isMobile && !!${P}`, 'phone mode', 30000);
		await cdp.eval(`app.commands.executeCommandById('syncher:setup-from-link'); return 1`);
		await cdp.until(`return !!activeDocument.querySelector('.modal textarea')`, 'setup window');
		const typeCode = (value: string) => `const i = [...activeDocument.querySelectorAll('.modal input[type=text]')].pop(); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input'));`;
		await cdp.eval(`const a = activeDocument.querySelector('.modal textarea'); a.value = ${JSON.stringify(link)}; a.dispatchEvent(new Event('input')); ${typeCode('0000-0000')} ${button('Continue')}.click(); return 1`);
		await cdp.until(`return [...activeDocument.querySelectorAll('.notice')].some((n) => n.textContent.includes('wrong code'))`, 'wrong code refused');
		await cdp.until(`return !${button('Continue')}.disabled`, 'button back');
		await cdp.eval(`${typeCode(code.toLowerCase())} ${button('Continue')}.click(); return 1`);
		await cdp.until(`return !!${button('Connect')}`, 'confirmation');
		assert.ok((await cdp.eval<string>(`return activeDocument.querySelector('.modal').textContent`)).includes(remoteDir));
		await cdp.eval(`${button('Connect')}.click(); return 1`);
		await cdp.until(`return ${P}.engine.connected && ${P}.status === 'idle' && !!app.vault.getAbstractFileByPath('From computer.md')`, 'phone synced', 60000);
		assert.equal(await cdp.eval(`return ${P}.usesRelay()`), true);
		await cdp.eval(`await app.vault.create('From phone.md', 'written on the phone'); return 1`);
		const check = await connect();
		const s2 = await Sftp.open(check);
		for (let i = 0; i < 60 && !(await s2.stat(`${remoteDir}/From phone.md`).catch(() => null)); i++) await sleep(250);
		assert.ok(await s2.stat(`${remoteDir}/From phone.md`));
		check.close();
		// the link Obsidian receives from the camera opens the same window, without the paste field
		await cdp.eval(`window.OBS_ACT({ action: 'syncher-setup', d: ${JSON.stringify(link.split('?d=')[1])} }); return 1`);
		await cdp.until(`return !!${button('Continue')} && !activeDocument.querySelector('.modal textarea')`, 'opened by link');
		await stop(cdp);

		// ---- the computer removes the phone
		cdp = await start(desktop.userData);
		await cdp.until(`return ${P}?.engine?.connected`, 'computer back', 60000);
		await cdp.eval(`app.commands.executeCommandById('syncher:add-phone'); return 1`);
		await cdp.until(`return !!${button('Remove')}`, 'phone listed', 30000);
		await cdp.eval(`${button('Remove')}.click(); return 1`);
		await cdp.eval(`${button('Click again to remove')}.click(); return 1`);
		await cdp.until(`return !${button('Click again to remove')} && !${button('Remove')}`, 'phone removed', 30000);
		await stop(cdp);

		cdp = await start(phone.userData);
		await cdp.until(`return ${P}?.status === 'error' && /authentication failed/.test(${P}.statusDetail)`, 'phone refused', 60000);
		await cdp.eval(`app.emulateMobile(false); return 1`).catch(() => undefined);
	} finally {
		cdp.close();
		proc?.kill();
	}
});
