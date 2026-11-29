// Upgrade from an older build inside a real Obsidian, plus behaviour only the real app shows.
//
//   SYNCHER_OBSIDIAN=<Obsidian> SYNCHER_OLD_PLUGIN=<folder with an older release's main.js, manifest.json, styles.css> \
//   node --test test-dist/upgrade.e2e.cjs      (needs the test sshd and a relay on ws://127.0.0.1:8023)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, ChildProcess } from 'child_process';
import { promises as fs } from 'fs';
import { join, resolve } from 'path';
import { Sftp } from '../src/ssh/sftp';
import { RemoteStore } from '../src/sync/remote';
import { SyncEngine } from '../src/sync/engine';
import { TEST_HOST, TEST_PORT, TEST_USER, connect, serverAvailable, keyText } from './helpers';
import { MemoryPersistence, NodeFs } from './nodefs';
import { Cdp, PORT, sleep } from './cdp';

const OBSIDIAN = process.env.SYNCHER_OBSIDIAN;
const ROOT = resolve('.test-tmp/up');
const OLD = process.env.SYNCHER_OLD_PLUGIN;

test('an older release -> new version in real Obsidian, changed behaviour, phone mode through the relay', { skip: !OBSIDIAN || !OLD }, async () => {
	assert.ok(await serverAvailable());
	const c0 = await connect();
	const s0 = await Sftp.open(c0);
	const remoteDir = `${await s0.realpath('.')}/.syncher-test/vault-up`;
	await s0.rmrf(remoteDir);
	c0.close();
	await fs.rm(ROOT, { recursive: true, force: true });
	const vault = join(ROOT, 'vault');
	const pluginDir = join(vault, '.obsidian', 'plugins', 'syncher');
	await fs.mkdir(pluginDir, { recursive: true });
	const install = async (dir: string) => {
		for (const f of ['main.js', 'manifest.json', 'styles.css']) await fs.copyFile(join(dir, f), join(pluginDir, f));
	};
	await install(OLD!);
	await fs.writeFile(join(pluginDir, 'syncher.config.json'), JSON.stringify({ host: TEST_HOST, port: TEST_PORT, username: TEST_USER }));
	await fs.writeFile(join(pluginDir, 'data.json'), JSON.stringify({ remoteDir, deviceName: 'E2E', pollSeconds: 1, debounceMs: 300 }));
	await fs.writeFile(join(vault, '.obsidian', 'community-plugins.json'), JSON.stringify(['syncher']));
	await fs.mkdir(join(vault, 'dir'), { recursive: true });
	for (let i = 0; i < 25; i++) await fs.writeFile(join(vault, `m${i}.md`), `m${i}`);
	await fs.writeFile(join(vault, 'dir', 'old.md'), 'old');
	await fs.writeFile(join(vault, 'dir', 'live.md'), 'live');
	const userData = join(ROOT, 'userdata');
	await fs.mkdir(userData, { recursive: true });
	await fs.writeFile(join(userData, 'obsidian.json'), JSON.stringify({ vaults: { e2etestvault0001: { path: vault, ts: Date.now(), open: true } } }));

	let proc!: ChildProcess;
	let cdp!: Cdp;
	const errors: string[] = [];
	const P = 'app.plugins.plugins.syncher';
	const start = async () => {
		proc = spawn(OBSIDIAN!, [`--user-data-dir=${userData}`, `--remote-debugging-port=${PORT}`], { stdio: 'ignore' });
		cdp = await Cdp.attach();
		await cdp.until('return !!window.app?.workspace?.layoutReady', 'workspace', 60000);
		await cdp.eval(`window.__err = []; const o = console.error; console.error = (...a) => { window.__err.push(a.map(String).join(' ')); o(...a) }; window.addEventListener('unhandledrejection', (e) => window.__err.push('unhandled ' + e.reason)); return 1`);
	};
	const stop = async () => {
		errors.push(...(await cdp.eval<string[]>('return window.__err')));
		const gone = new Promise((r) => proc.once('exit', r));
		await cdp.eval(`setTimeout(() => window.close(), 100); return 1`);
		await Promise.race([gone, sleep(15000).then(() => proc.kill())]);
		cdp.close();
		await sleep(1500);
	};
	const devFs = new NodeFs(join(ROOT, 'deviceB'));
	await fs.mkdir(devFs.root, { recursive: true });
	const b = new SyncEngine(devFs, new MemoryPersistence(), { deviceId: 'id-b', deviceName: 'B', permanentSave: false, exclude: [], presenceWindowSec: 60 });
	await b.init();
	let cb = await connect();
	const bPoll = async () => { b.poll(); await b.whenIdle(); };
	const eventually = async (fn: () => Promise<boolean>, what: string, ms = 30000) => {
		const end = Date.now() + ms;
		while (!(await fn())) { if (Date.now() > end) throw new Error('timeout: ' + what); await bPoll(); await sleep(300); }
	};
	const step = (s: string) => console.log('STEP ' + s);
	try {
		await start();
		await cdp.eval(`app.plugins.setEnable(true); await app.plugins.loadManifests(); await app.plugins.enablePluginAndSave('syncher'); return 1`);
		await cdp.eval(`const p = ${P}; p.settings.keyDataEnc = p.secrets.seal('keyDataEnc', ${JSON.stringify(keyText('id_ed25519'))}); await p.saveSettings(); await p.reconnect(); return 1`);
		await cdp.until(`return ${P}.engine.connected && ${P}.status === 'idle'`, 'old version synced', 60000);
		await b.attach(await RemoteStore.open(await Sftp.open(cb), remoteDir, 'id-b'));
		assert.ok(await devFs.stat('m0.md'));
		await sleep(1500);
		const stateFile = join(pluginDir, 'state.json');
		const before = JSON.parse(await fs.readFile(stateFile, 'utf8'));
		const dataBefore = JSON.parse(await fs.readFile(join(pluginDir, 'data.json'), 'utf8'));
		await stop();
		step('older release installed, synced, closed');

		await install('.');
		await start();
		await cdp.until(`return ${P}?.engine?.connected && ${P}.status === 'idle'`, 'new version connected by itself', 60000);
		assert.equal(await cdp.eval(`return ${P}.manifest.version`), JSON.parse(await fs.readFile('manifest.json', 'utf8')).version);
		await sleep(1500);
		const after = JSON.parse(await fs.readFile(stateFile, 'utf8'));
		assert.equal(after.deviceId, before.deviceId);
		assert.equal(after.remoteVaultId, before.remoteVaultId);
		assert.deepEqual(after.files, before.files, 'upgrade must not transfer anything again');
		const dataAfter = JSON.parse(await fs.readFile(join(pluginDir, 'data.json'), 'utf8'));
		for (const k of ['keyDataEnc', 'hostKey', 'remoteDir', 'deviceName']) assert.equal(dataAfter[k], dataBefore[k], k);
		step('upgrade keeps key, host key, settings and sync base');

		await cdp.eval(`const p = ${P}; p.settings.permanentSave = true; await p.saveSettings(); await p.engine.setPermanentSave(true); return 1`);
		await fs.rm(join(devFs.root, 'dir', 'old.md'));
		b.localDeleted('dir/old.md', false);
		await b.whenIdle();
		await cdp.until(`return ${P}.engine.ignoreList.includes('dir/old.md')`, 'kept');
		await cdp.eval(`await app.fileManager.renameFile(app.vault.getAbstractFileByPath('dir'), 'archive'); return 1`);
		await eventually(async () => !!(await devFs.stat('archive/live.md')), 'rename reaches B');
		await cdp.eval(`${P}.engine.requestFullSync(); await ${P}.engine.whenIdle(); return 1`);
		await sleep(1500); await bPoll();
		assert.equal(await devFs.stat('archive/old.md'), null);
		assert.deepEqual(JSON.parse(await fs.readFile(join(pluginDir, 'sync_ignore.json'), 'utf8')), ['archive/old.md']);
		assert.deepEqual((await fs.readdir(pluginDir)).filter((n) => n.endsWith('.tmp')), []);
		step('Permanent save: kept file stays local after a folder rename, files saved');
		await cdp.eval(`const p = ${P}; p.settings.permanentSave = false; await p.saveSettings(); await p.engine.setPermanentSave(false); await p.engine.whenIdle(); return 1`);

		const first = await cdp.eval<string>(`window.__c = ${P}.client; ${P}.engine.remote.sftp.close(); return 'closed'`);
		assert.equal(first, 'closed');
		await cdp.until(`return ${P}.client && ${P}.client !== window.__c && ${P}.engine.connected && ${P}.status === 'idle'`, 'reconnect after SFTP close', 40000);
		step('closed SFTP channel -> reconnects by itself');

		await cdp.eval(`${P}.disconnect(); return 1`);
		await sleep(1000); await bPoll();
		for (let i = 0; i < 25; i++) { await fs.rm(join(devFs.root, `m${i}.md`)); b.localDeleted(`m${i}.md`, false); }
		await b.whenIdle();
		const modals = `return [...activeDocument.querySelectorAll('.modal')].length`;
		await cdp.eval(`void ${P}.reconnect(); return 1`);
		await cdp.until(`return !!activeDocument.querySelector('.modal button')`, 'mass delete dialog', 30000);
		await cdp.eval(`${P}.disconnect(); return 1`);
		await sleep(1000);
		assert.equal(await cdp.eval(modals), 0, 'dialog closes with the connection');
		await cdp.eval(`void ${P}.reconnect(); return 1`);
		await cdp.until(`return !!activeDocument.querySelector('.modal button')`, 'dialog again', 30000);
		await cdp.eval(`activeDocument.querySelector('.modal button.mod-cta').click(); return 1`);
		await cdp.until(`return ${P}.engine.connected && ${P}.status === 'idle'`, 'merge without deletions', 40000);
		await sleep(500); await bPoll();
		assert.ok(await cdp.eval(`return !!app.vault.getAbstractFileByPath('m24.md')`));
		step('mass-deletion dialog: closed on disconnect, asked again, "no" keeps files');

		await cdp.eval(`const p = ${P}; p.settings.relayUrl = 'ws://127.0.0.1:8023'; await p.saveSettings(); app.emulateMobile(true); return 1`).catch(() => undefined);
		await sleep(4000);
		cdp.close();
		if (proc.exitCode === null) proc.kill();
		await sleep(2000);
		await start();
		console.log('DBG mobile=' + (await cdp.eval(`return JSON.stringify({m: app.isMobile, cls: document.body.className.includes('is-mobile'), plugin: !!${P}, status: ${P}?.status, detail: ${P}?.statusDetail})`)));
		await cdp.until(`return window.app?.workspace?.layoutReady && ${P}?.engine?.connected && ${P}.status === 'idle'`, 'phone mode connected', 60000);
		await cdp.eval(`window.__err ??= []; return 1`);
		assert.equal(await cdp.eval(`return ${P}.usesRelay()`), true);
		await cdp.eval(`await app.vault.create('From phone.md', 'hi from the phone'); return 1`);
		await eventually(async () => !!(await devFs.stat('From phone.md')), 'phone note reaches B');
		await devFs.write('To phone.md', new TextEncoder().encode('to phone'), Date.now());
		b.localChanged('To phone.md');
		await b.whenIdle();
		await cdp.until(`return !!app.vault.getAbstractFileByPath('To phone.md')`, 'note reaches the phone');
		step('mobile emulation: syncs both ways through the relay');
		await cdp.eval(`app.emulateMobile(false); return 1`).catch(() => undefined);
		await sleep(3000);
		cdp.close();
		cdp = await Cdp.attach();
		await cdp.until('return !!window.app?.workspace?.layoutReady', 'desktop again', 60000);
		errors.push(...(await cdp.eval<string[]>('return window.__err ?? []')));
		console.log('console errors: ' + JSON.stringify(errors));
	} finally {
		cb.close();
		cdp?.close();
		proc?.kill();
	}
});
