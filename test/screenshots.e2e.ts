// The README screenshots, made in a real Obsidian on fake data (never by hand).
//
//   bash scripts/screenshots.sh        (runs this in a throw-away container and updates docs/screenshots)
//
// Expects what test/container/e2e.sh prepares: the server notes.example.org (resolving to this machine) with the
// SSH user alice, a relay on ws://notes.example.org:8022, SYNCHER_OBSIDIAN and SYNCHER_SHOTS (output folder).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChildProcess, spawn } from 'child_process';
import { promises as fs, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { Sftp } from '../src/ssh/sftp';
import { RemoteStore } from '../src/sync/remote';
import { connect, keyText } from './helpers';
import { Cdp, PORT, sleep } from './cdp';

const OBSIDIAN = process.env.SYNCHER_OBSIDIAN;
const SHOTS = process.env.SYNCHER_SHOTS;
const ROOT = resolve('.test-tmp/shots');
const P = 'app.plugins.plugins.syncher';
const HOST = 'notes.example.org';
const USER = 'alice';
const VERSION = (JSON.parse(readFileSync('manifest.json', 'utf8')) as { version: string }).version;

const NOTES: Record<string, string> = {
	'Welcome.md': 'These notes live on my own server and on every device.\n',
	'Recipes/Pancakes.md': '# Pancakes\n\n- 2 eggs\n- 250 ml milk\n- 120 g flour\n',
	'Recipes/Tomato soup.md': '# Tomato soup\n',
	'Journal/2026-11-28.md': '# Friday\n\nFinished the garden fence.\n',
	'Projects/Garden.md': '# Garden\n\n- [x] fence\n- [ ] raised beds\n',
};

async function profile(name: string, data: object): Promise<{ vault: string; userData: string }> {
	const vault = join(ROOT, name, 'My Notes');
	const dir = join(vault, '.obsidian', 'plugins', 'syncher');
	const userData = join(ROOT, name, 'userdata');
	await fs.mkdir(dir, { recursive: true });
	await fs.mkdir(userData, { recursive: true });
	for (const f of ['main.js', 'manifest.json', 'styles.css']) await fs.copyFile(f, join(dir, f));
	await fs.writeFile(join(dir, 'data.json'), JSON.stringify(data));
	await fs.writeFile(join(vault, '.obsidian', 'community-plugins.json'), JSON.stringify(['syncher']));
	await fs.writeFile(join(vault, '.obsidian', 'appearance.json'), JSON.stringify({ theme: 'obsidian' }));
	// Obsidian 1.15 may open the settings in a window of their own, which a picture of the main window would miss;
	// a container has no system trash, and Obsidian's own warning about it does not belong in the pictures
	await fs.writeFile(join(vault, '.obsidian', 'app.json'), JSON.stringify({ settingsPopoutWindow: false, trashOption: 'local' }));
	await fs.writeFile(join(userData, 'obsidian.json'), JSON.stringify({ vaults: { [`${name}000000000001`]: { path: vault, ts: Date.now(), open: true } } }));
	return { vault, userData };
}

const step = (what: string) => console.log(`STEP ${new Date().toISOString().slice(11, 19)} ${what}`);
const button = (text: string) => `[...activeDocument.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(text)})`;

let proc: ChildProcess | undefined;

async function start(userData: string): Promise<Cdp> {
	const log = await fs.open(join(ROOT, 'obsidian.log'), 'a');
	// own process group: its helper processes are stopped together with it (see stop())
	proc = spawn(OBSIDIAN!, [`--user-data-dir=${userData}`, `--remote-debugging-port=${PORT}`], { stdio: ['ignore', log.fd, log.fd], detached: true });
	proc.once('exit', () => void log.close());
	const cdp = await Cdp.attach();
	await cdp.until('return !!window.app?.workspace?.layoutReady', 'workspace', 60000);
	return cdp;
}

async function stop(cdp: Cdp): Promise<void> {
	const p = proc!;
	const gone = new Promise((r) => (p.exitCode === null ? p.once('exit', r) : r(0)));
	await cdp.eval(`setTimeout(() => window.close(), 100); return 1`).catch(() => undefined);
	await Promise.race([gone, sleep(15000)]);
	cdp.close();
	// helper processes left behind keep the profile in use: the next start with it would hang without a window.
	// End the whole process group and wait until it is really gone.
	const alive = () => {
		try {
			process.kill(-p.pid!, 0);
			return true;
		} catch {
			return false;
		}
	};
	if (alive()) process.kill(-p.pid!, 'SIGKILL');
	for (let i = 0; i < 50 && alive(); i++) await sleep(200);
	await sleep(2000);
}

/** Answers "Do you trust the author of this vault?" with yes. */
async function enable(cdp: Cdp): Promise<void> {
	await cdp.until(`return !!${button('Trust author and enable plugins')} || !!${P}?.settings`, 'trust question', 30000);
	await cdp.eval(`${button('Trust author and enable plugins')}?.click(); return 1`);
	await cdp.until(`return !!${P}?.settings`, 'plugin loaded', 30000);
	// trusting the author opens the Community plugins settings: close them before the pictures
	await cdp.until(`app.setting.close(); return !activeDocument.querySelector('.modal-container')`, 'no open window', 30000);
}

async function size(cdp: Cdp, width: number, height: number, mobile = false): Promise<void> {
	await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
	await sleep(800);
}

/** Saves the window, or one element of it, as docs image `name`. */
async function shot(cdp: Cdp, name: string, selector?: string, keepNotices = false): Promise<void> {
	if (!keepNotices) await cdp.eval(`activeDocument.querySelectorAll('.notice').forEach((n) => n.remove()); return 1`);
	await cdp.eval(`activeDocument.activeElement?.blur?.(); return 1`);
	// without a visible, focused page Chromium keeps showing its last frame: the picture would miss what was opened
	await cdp.send('Page.bringToFront', {});
	await sleep(500);
	await cdp.eval(`await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); return 1`, 10000);
	const clip = selector
		? await cdp.eval<object>(`const r = activeDocument.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 }`)
		: undefined;
	const res = await cdp.send<{ data: string }>('Page.captureScreenshot', clip ? { format: 'png', clip } : { format: 'png' });
	await fs.writeFile(join(SHOTS!, name), Buffer.from(res.data, 'base64'));
}

const settingsText = `activeDocument.querySelector('.modal.mod-settings')?.textContent ?? ''`;

async function openSettings(cdp: Cdp): Promise<void> {
	await cdp.eval(`app.setting.open(); app.setting.openTabById('syncher'); return 1`);
	await cdp.until(`return ${settingsText}.includes('Syncher v${VERSION}')`, 'settings tab');
}

test('README screenshots', { skip: !OBSIDIAN || !SHOTS }, async () => {
	await fs.rm(ROOT, { recursive: true, force: true });
	const c = await connect();
	const sftp = await Sftp.open(c);
	const remoteDir = `${await sftp.realpath('.')}/vaults/notes`;
	assert.equal(remoteDir, `/home/${USER}/vaults/notes`, 'the screenshots must show the fake user');
	await sftp.rmrf(remoteDir);
	const settings = { host: HOST, username: USER, remoteDir };
	const laptop = await profile('laptop', { ...settings, deviceName: 'Laptop', autoSync: false });
	for (const [p, text] of Object.entries(NOTES)) {
		await fs.mkdir(join(laptop.vault, p, '..'), { recursive: true });
		await fs.writeFile(join(laptop.vault, p), text);
	}

	// another device on the same server: a heartbeat as a phone sends it
	const phoneStore = await RemoteStore.open(sftp, remoteDir, 'phone-device-0001');
	let beating = true;
	const beat = (async () => {
		while (beating) {
			await phoneStore.heartbeat('Phone', false, VERSION).catch(() => undefined);
			await sleep(5000);
		}
	})();

	let cdp: Cdp | undefined;
	try {
		cdp = await start(laptop.userData);
		await enable(cdp);
		await size(cdp, 1280, 900);
		await cdp.eval(`const p = ${P}; p.settings.keyDataEnc = p.secrets.seal('keyDataEnc', ${JSON.stringify(keyText('id_ed25519'))}); p.settings.autoSync = true; await p.saveSettings(); await p.reconnect(); return 1`);
		await cdp.until(`return ${P}.engine?.connected && ${P}.status === 'idle'`, 'laptop synced', 60000);
		await cdp.eval(`await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath('Welcome.md')); return 1`);

		await cdp.eval(`activeDocument.querySelectorAll('.notice').forEach((n) => n.remove()); return 1`);
		await openSettings(cdp);
		await shot(cdp, 'settings-desktop.png', '.modal.mod-settings');
		step('settings-desktop');

		// the devices list at the bottom, and a deletion made by the phone
		await cdp.until(`app.setting.activeTab?.refresh?.(); return ${settingsText}.includes('Phone (v${VERSION})')`, 'devices list', 30000);
		await cdp.eval(`const s = activeDocument.querySelector('.modal.mod-settings .vertical-tab-content'); s.scrollTop = s.scrollHeight; return 1`);
		await cdp.eval(`activeDocument.querySelectorAll('.notice').forEach((n) => n.remove()); return 1`);
		await sftp.remove(`${remoteDir}/Recipes/Pancakes.md`);
		await phoneStore.appendJournal({ t: 'del', p: 'Recipes/Pancakes.md', ts: Date.now() });
		await cdp.until(`return [...activeDocument.querySelectorAll('.notice')].some((n) => n.textContent.includes('Pancakes'))`, 'deletion pop-up', 30000);
		await shot(cdp, 'devices-and-deletion.png', undefined, true);
		step('devices-and-deletion');
		await cdp.eval(`app.setting.close(); return 1`);

		// add a phone: the window with the QR code (the relay on the server is reused)
		await cdp.eval(`app.commands.executeCommandById('syncher:add-phone'); return 1`);
		await cdp.until(`return !!${button('Show QR code')}`, 'phones window');
		await cdp.eval(`${button('Show QR code')}.click(); return 1`);
		await cdp.until(
			`return !!activeDocument.querySelector('.modal canvas.syncher-qr') || (activeDocument.querySelector('.syncher-pair-status')?.textContent.startsWith('Syncher:') && (() => { throw new Error(activeDocument.querySelector('.syncher-pair-status').textContent) })())`,
			'QR code',
			60000,
		);
		await shot(cdp, 'add-phone.png', '.modal:has(canvas.syncher-qr)');
		step('add-phone');
		await cdp.eval(`${button('Done')}?.click(); return 1`);
		await stop(cdp);

		// ---- the phone: Obsidian in mobile mode
		const phone = await profile('phone', { ...settings, deviceName: 'Phone', autoSync: false });
		cdp = await start(phone.userData);
		step('phone: first start');
		await enable(cdp);
		// mobile mode starts with the next launch (app.emulateMobile() reloads the running window, which hangs here)
		await cdp.eval(`localStorage.setItem('EmulateMobile', '1'); return 1`);
		step('phone: mobile mode set');
		await stop(cdp);
		cdp = await start(phone.userData);
		step('phone: second start');
		await cdp.until(`return app.isMobile && !!${P}?.settings`, 'phone mode', 60000);
		step('phone: mobile mode on');
		await size(cdp, 412, 915, true);
		step('phone: size');
		await openSettings(cdp);
		await shot(cdp, 'settings-phone.png');
		step('settings-phone');
		await cdp.eval(`${button('Import key…')}.click(); return 1`);
		await cdp.until(`return !!activeDocument.querySelector('.modal textarea.syncher-key-input')`, 'key import window');
		await shot(cdp, 'import-key-phone.png');
		await stop(cdp);
	} finally {
		beating = false;
		await Promise.race([beat, sleep(10000)]);
		cdp?.close();
		try {
			if (proc?.pid) process.kill(-proc.pid, 'SIGKILL');
		} catch {
			// already gone
		}
		c.close();
	}
});
