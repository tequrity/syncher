import { App, Modal, Notice, Platform, Plugin, Setting, TAbstractFile, TFile, TFolder, requireApiVersion } from 'obsidian';
import { CONFIG_FILE, ConfigManager } from './config';
import { LEGACY_ID, migrateLegacyPlugin } from './migrate';
import { t } from './i18n';
import { defaultRelayUrl } from './relay-url';
import { ObsidianFs, PluginPersistence } from './obsidian-fs';
import { SecretBox } from './secrets';
import { DEFAULT_SETTINGS, SyncherSettingTab, SyncherSettings } from './settings';
import { fromBase64 } from './ssh/buffer';
import { HostKeyInfo, HostKeyMismatchError, SshAuthError, SshClient } from './ssh/client';
import { KeyPassphraseError, PrivateKey, parsePrivateKey } from './ssh/keys';
import { Sftp } from './ssh/sftp';
import { Duplex, connectTcp, connectWebSocket } from './ssh/socket';
import { nodeNet } from './node';
import { Phone, listPhones, removePhoneKey } from './pair/authorized';
import { privateKeyText } from './pair/keygen';
import { SETUP_ACTION, SetupData } from './pair/link';
import { PhonesModal, SetupModal } from './pair/modals';
import { PairError, PairResult, addPhone } from './pair/pair';
import { installRelay } from './pair/relay';
import { SyncEngine } from './sync/engine';
import { RemoteStore } from './sync/remote';
import { DeviceInfo, SyncStatus } from './sync/types';

/** Errors that retrying cannot fix: wait for the user to change settings. */
class FatalConnectError extends Error {}

export default class SyncherPlugin extends Plugin {
	settings: SyncherSettings = { ...DEFAULT_SETTINGS };
	config!: ConfigManager;
	secrets!: SecretBox;
	engine?: SyncEngine;
	private client?: SshClient;
	private deviceId = '';
	private status: SyncStatus = 'offline';
	private statusDetail = '';
	private statusEl?: HTMLElement;
	private ribbonEl?: HTMLElement;
	/** Bumped by every disconnect: a connect attempt from an older generation gives up silently. */
	private gen = 0;
	/** Generation of the connect attempt in flight, -1 when none. */
	private connectingGen = -1;
	private stopped = false;
	private reconnectTimer?: number;
	private backoff = 0;
	private pollTimer?: number;
	private fullTimer?: number;
	private debounce = new Map<string, number>();
	private lastConnectError = '';

	async onload(): Promise<void> {
		const pluginDir = this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`;
		await this.loadSettings(pluginDir);
		this.secrets = new SecretBox(this.app);
		this.config = new ConfigManager(this.app, pluginDir);
		await this.config.load();
		this.deviceId = this.ensureDeviceId();

		this.engine = new SyncEngine(
			new ObsidianFs(this.app),
			new PluginPersistence(this.app, this.config.path.replace(/\/[^/]+$/, '')),
			{
				deviceId: this.deviceId,
				deviceName: this.deviceName(),
				permanentSave: this.settings.permanentSave,
				exclude: this.excludePatterns(),
				presenceWindowSec: 45,
				version: this.manifest.version,
			},
			{
				onRemoteDelete: (device, file, kept) => {
					if (this.settings.notifyDeletes) new Notice(t(kept ? 'deletedByKept' : 'deletedBy', { device, file }), 8000);
				},
				onProblems: (problems) => {
					const shown = problems.slice(0, 5).map((p) => `• ${p.path || '/'}: ${p.message}`);
					if (problems.length > shown.length) shown.push('…');
					const lines = [t('problems', { n: problems.length }), ...shown].join('\n');
					new Notice(createFragment((el) => el.createDiv({ cls: 'syncher-notice-lines', text: lines })), 15000);
				},
				onStatus: (s, detail) => this.setStatus(s, detail),
				log: (m) => console.debug(`Syncher: ${m}`),
				confirmMassDelete: (side, count, total, signal) => confirmModal(this.app, side, count, total, signal),
			},
		);
		await this.engine.init();
		this.engine.onDisconnect = () => this.scheduleReconnect();

		this.addSettingTab(new SyncherSettingTab(this.app, this));
		if (!Platform.isMobile) {
			this.statusEl = this.addStatusBarItem();
			this.statusEl.addClass('syncher-status');
			this.statusEl.onClickEvent(() => this.syncNow());
		}
		this.ribbonEl = this.addRibbonIcon('refresh-cw', 'Syncher', () => this.syncNow());
		this.addCommand({ id: 'sync-now', name: t('cmdSyncNow'), callback: () => this.syncNow() });
		this.addCommand({ id: 'reconnect', name: t('cmdReconnect'), callback: () => void this.reconnect() });
		this.addCommand({
			id: 'toggle',
			name: t('cmdToggle'),
			callback: async () => {
				this.settings.autoSync = !this.settings.autoSync;
				await this.saveSettings();
				if (this.settings.autoSync) void this.connect();
				else this.disconnect();
			},
		});
		this.addCommand({ id: 'add-phone', name: t('cmdAddPhone'), callback: () => this.openPhones() });
		this.addCommand({ id: 'setup-from-link', name: t('cmdSetupLink'), callback: () => this.openSetup() });
		this.setStatus('offline');

		this.app.workspace.onLayoutReady(() => {
			this.registerVaultEvents();
			if (this.settings.autoSync) void this.connect();
		});
		// Mobile suspends sockets in background: reconnect as soon as we're visible / online again.
		this.registerDomEvent(activeDocument, 'visibilitychange', () => {
			if (activeDocument.visibilityState === 'visible') this.kick();
		});
		this.registerDomEvent(window, 'online', () => this.kick());
		this.restartTimers();
		// obsidian://syncher-setup?d=… — what the QR code shown on the computer contains.
		// Last and guarded: Obsidian throws when the action is still taken (the plugin being loaded
		// twice), and that must never stop the syncing part of the start-up.
		try {
			this.registerObsidianProtocolHandler(SETUP_ACTION, (params) => this.openSetup(params.d));
		} catch (e) {
			console.warn('Syncher: setup links are not handled by this instance', e);
		}
	}

	onunload(): void {
		this.stopped = true;
		for (const h of this.debounce.values()) window.clearTimeout(h);
		this.disconnect();
		void this.engine?.flush();
	}

	// ---------------------------------------------------------------- settings

	async loadSettings(pluginDir?: string): Promise<void> {
		let stored = (await this.loadData()) as Partial<SyncherSettings> | null;
		if (!stored && pluginDir) {
			// first start after the rename from Syncher: take over its settings and sync base
			const legacy = await migrateLegacyPlugin(this.app, pluginDir, CONFIG_FILE);
			if (legacy) {
				stored = legacy;
				await this.saveData(stored);
				new Notice(t('migrated'), 12000);
			}
		}
		this.settings = { ...DEFAULT_SETTINGS, ...(stored ?? {}) };
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	private ensureDeviceId(): string {
		const valid = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9-]{8,}$/.test(v);
		let id: unknown = this.app.loadLocalStorage('syncher-device-id');
		if (!valid(id)) {
			// keep the identity the device had under the plugin's former name
			const legacy: unknown = this.app.loadLocalStorage(`${LEGACY_ID}-device-id`);
			if (valid(legacy)) id = legacy;
			else {
				const b = crypto.getRandomValues(new Uint8Array(8));
				id = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
			}
			this.app.saveLocalStorage('syncher-device-id', id);
		}
		return id as string;
	}

	/** A neutral default name: the plugin does not read the computer's name or other system identity. */
	defaultDeviceName(): string {
		const kind = Platform.isAndroidApp ? 'Android' : Platform.isIosApp ? 'iOS' : Platform.isMobile ? 'Mobile' : 'Desktop';
		return `${kind}-${this.deviceId.slice(0, 4)}`;
	}

	deviceName(): string {
		return this.settings.deviceName || this.defaultDeviceName();
	}

	excludePatterns(): string[] {
		return this.settings.exclude.split(/\r?\n/).filter((l) => l.trim());
	}

	private effective() {
		const s = this.settings;
		const c = this.config.cfg;
		return {
			remoteDir: s.remoteDir || c.remoteDir,
			host: s.host || c.host,
			port: s.port || c.port || 22,
			username: s.username || c.username,
			relayUrl: s.relayUrl || c.relayUrl || defaultRelayUrl(s.host || c.host),
		};
	}

	isDeviceOnline(d: DeviceInfo): boolean {
		return this.engine?.isOnline(d) ?? false;
	}

	// ---------------------------------------------------------------- status

	private setStatus(s: SyncStatus, detail = ''): void {
		this.status = s;
		this.statusDetail = detail;
		const text = this.statusText();
		if (this.statusEl) {
			this.statusEl.setText(text);
			this.statusEl.setAttr('title', `${detail || text} · v${this.manifest.version}`);
		}
		this.ribbonEl?.setAttr('aria-label', `${text} · v${this.manifest.version}`);
	}

	statusText(): string {
		if (!this.settings.autoSync && !this.engine?.connected) return t('statusDisabled');
		switch (this.status) {
			case 'idle':
				return t('statusIdle');
			case 'syncing':
				return t('statusSyncing');
			case 'connecting':
				return t('statusConnecting');
			case 'error':
				return `${t('statusError')}${this.statusDetail ? `: ${this.statusDetail}` : ''}`;
			default:
				return t('statusOffline');
		}
	}

	restartTimers(): void {
		if (this.pollTimer) window.clearInterval(this.pollTimer);
		if (this.fullTimer) window.clearInterval(this.fullTimer);
		this.pollTimer = window.setInterval(() => {
			if (this.engine?.connected) this.engine.poll();
		}, Math.max(1, this.settings.pollSeconds) * 1000);
		this.registerInterval(this.pollTimer);
		if (this.settings.fullSyncMinutes > 0) {
			this.fullTimer = window.setInterval(() => {
				if (this.engine?.connected) this.engine.requestFullSync();
			}, this.settings.fullSyncMinutes * 60000);
			this.registerInterval(this.fullTimer);
		}
	}

	// ---------------------------------------------------------------- vault events

	private registerVaultEvents(): void {
		const vault = this.app.vault;
		const onFile = (f: TAbstractFile): void => {
			if (f instanceof TFolder) {
				this.engine?.localFolderChanged(f.path);
				return;
			}
			const prev = this.debounce.get(f.path);
			if (prev) window.clearTimeout(prev);
			this.debounce.set(
				f.path,
				window.setTimeout(() => {
					this.debounce.delete(f.path);
					this.engine?.localChanged(f.path);
				}, this.settings.debounceMs),
			);
		};
		this.registerEvent(vault.on('create', onFile));
		this.registerEvent(vault.on('modify', onFile));
		this.registerEvent(
			vault.on('delete', (f) => {
				const prev = this.debounce.get(f.path);
				if (prev) window.clearTimeout(prev);
				this.debounce.delete(f.path);
				this.engine?.localDeleted(f.path, f instanceof TFolder);
			}),
		);
		this.registerEvent(
			vault.on('rename', (f, oldPath) => {
				const prev = this.debounce.get(oldPath);
				if (prev) window.clearTimeout(prev);
				this.debounce.delete(oldPath);
				this.engine?.localRenamed(oldPath, f.path, f instanceof TFolder);
				if (f instanceof TFile && prev) onFile(f);
			}),
		);
	}

	// ---------------------------------------------------------------- connection

	syncNow(): void {
		if (this.engine?.connected) this.engine.requestFullSync();
		else if (this.connecting) new Notice(t('statusConnecting'));
		else void this.reconnect();
	}

	get connecting(): boolean {
		return this.connectingGen === this.gen;
	}

	private kick(): void {
		if (this.stopped || !this.settings.autoSync || this.engine?.connected || this.connecting) return;
		if (this.lastConnectError === 'fatal') return;
		void this.connect();
	}

	private scheduleReconnect(): void {
		const old = this.client;
		this.client = undefined;
		old?.close();
		if (this.stopped || !this.settings.autoSync || this.reconnectTimer) return;
		const delay = [2, 5, 10, 20, 40, 60][Math.min(this.backoff, 5)] * 1000;
		this.backoff++;
		this.reconnectTimer = window.setTimeout(() => {
			this.reconnectTimer = undefined;
			void this.connect();
		}, delay);
	}

	disconnect(): void {
		this.gen++;
		if (this.reconnectTimer) window.clearTimeout(this.reconnectTimer);
		this.reconnectTimer = undefined;
		const c = this.client;
		this.client = undefined;
		this.engine?.detach();
		c?.close();
		this.setStatus('offline');
	}

	async reconnect(): Promise<void> {
		this.lastConnectError = '';
		this.backoff = 0;
		this.disconnect();
		await this.connect(true);
	}

	/** Direct TCP where the platform has it (desktop); Obsidian mobile has no TCP API, only WebSocket. */
	usesRelay(): boolean {
		return !nodeNet() || this.settings.transport === 'websocket';
	}

	private async openSocket(e: ReturnType<SyncherPlugin['effective']>): Promise<Duplex> {
		if (this.usesRelay()) {
			if (!e.relayUrl) throw new FatalConnectError(t('noRelay'));
			try {
				return await connectWebSocket(e.relayUrl, 15000);
			} catch (err) {
				throw new Error(t('relayFailed', { url: e.relayUrl, msg: (err as Error).message }));
			}
		}
		const net = nodeNet();
		if (!net) throw new FatalConnectError(t('noRelay'));
		return connectTcp(net, e.host, e.port, 15000);
	}

	/** The imported key (key files are no longer read from disk: the plugin stays inside the vault). */
	private loadKey(): PrivateKey | undefined {
		if (!this.settings.keyDataEnc) {
			if (this.settings.keyFile) throw new FatalConnectError(t('keyFileRemoved'));
			return undefined;
		}
		const text = this.secrets.open('keyDataEnc', this.settings.keyDataEnc);
		if (text === null) throw new FatalConnectError(t('secretLost'));
		const pass = this.secrets.open('keyPassEnc', this.settings.keyPassEnc);
		if (pass === null) throw new FatalConnectError(t('secretLost'));
		return parsePrivateKey(text, pass || undefined);
	}

	private verifyHostKey(info: HostKeyInfo, pin: boolean): boolean {
		const id = `${info.type} ${info.fingerprint}`;
		const pinned = this.settings.hostKey;
		if (!pinned) {
			if (pin) {
				this.settings.hostKey = id;
				void this.saveSettings();
				new Notice(t('newHostKey', { fp: id }), 10000);
			}
			return true;
		}
		return pinned.split(' ').pop() === info.fingerprint;
	}

	private async openClient(pin: boolean): Promise<{ client: SshClient; e: ReturnType<SyncherPlugin['effective']> }> {
		const e = this.effective();
		if (!e.host || !e.username || !e.remoteDir) throw new FatalConnectError(t('notConfigured'));
		const password = this.secrets.open('passwordEnc', this.settings.passwordEnc);
		if (password === null) throw new FatalConnectError(t('secretLost'));
		let privateKey: PrivateKey | undefined;
		try {
			privateKey = this.loadKey();
		} catch (err) {
			if (err instanceof KeyPassphraseError)
				throw new FatalConnectError(t(/required/.test(err.message) ? 'keyPassNeeded' : 'keyPassWrong'));
			if (err instanceof FatalConnectError) throw err;
			throw new FatalConnectError(t('keyBad', { msg: (err as Error).message }));
		}
		const sock = await this.openSocket(e);
		try {
			const client = await SshClient.connect(sock, {
				username: e.username,
				password: password || undefined,
				privateKey,
				verifyHostKey: (info) => this.verifyHostKey(info, pin),
				keepaliveMs: 15000,
				timeoutMs: 20000,
			});
			return { client, e };
		} catch (err) {
			if (err instanceof HostKeyMismatchError)
				throw new FatalConnectError(t('hostKeyMismatch', { fp: `${err.info.type} ${err.info.fingerprint}` }));
			if (err instanceof SshAuthError) throw new FatalConnectError(t('authFailed', { msg: err.message }));
			throw err;
		}
	}

	async connect(manual = false): Promise<void> {
		if (this.stopped || this.engine?.connected || this.connecting) return;
		const gen = this.gen;
		this.connectingGen = gen;
		// disconnect()/reconnect() happened while we were waiting: this attempt is obsolete
		const stale = (): boolean => gen !== this.gen || this.stopped;
		this.setStatus('connecting');
		let client: SshClient | undefined;
		try {
			const opened = await this.openClient(true);
			client = opened.client;
			if (stale()) return;
			const own = client;
			const lost = (err?: Error): void => {
				if (this.client !== own) return;
				this.engine?.detach();
				this.setStatus('offline', err?.message ?? '');
				this.scheduleReconnect(); // closes the client
			};
			client.onClose = lost;
			this.client = client;
			const sftp = await Sftp.open(client);
			sftp.onClose = lost; // the SFTP channel can end while SSH itself stays up
			const store = await RemoteStore.open(sftp, opened.e.remoteDir, this.deviceId);
			if (stale()) return;
			this.backoff = 0;
			if (manual || this.lastConnectError) new Notice(t('connected', { host: opened.e.host }));
			this.lastConnectError = '';
			// Resolves once the initial full sync is done. Problems with single files are reported
			// by the engine and do NOT drop the connection; only a lost connection throws here.
			await this.engine!.attach(store);
		} catch (err) {
			if (stale()) return;
			const msg = (err as Error).message;
			console.error('Syncher: connect failed', err);
			if (this.client === client) this.client = undefined;
			client?.close();
			this.engine?.detach();
			if (err instanceof FatalConnectError) {
				this.lastConnectError = 'fatal';
				this.setStatus('error', msg);
				new Notice(msg, 12000);
			} else {
				if (manual || !this.lastConnectError) new Notice(t('connectFailed', { msg }), 8000);
				this.lastConnectError = msg;
				this.setStatus('offline', msg);
				this.scheduleReconnect();
			}
		} finally {
			if (stale() && client && this.client !== client) client.close();
			if (this.connectingGen === gen) this.connectingGen = -1;
		}
	}

	// ---------------------------------------------------------------- phones

	openPhones(): void {
		new PhonesModal(this.app, this).open();
	}

	openSetup(link?: string): void {
		new SetupModal(this.app, this, link).open();
	}

	/** Runs `fn` over a short-lived connection of its own, so a running sync is not disturbed. */
	private async withServer<T>(fn: (client: SshClient, e: ReturnType<SyncherPlugin['effective']>) => Promise<T>): Promise<T> {
		const { client, e } = await this.openClient(false);
		try {
			return await fn(client, e);
		} finally {
			client.close();
		}
	}

	addPhone(name: string, progress: (step: 'key' | 'relay' | 'install' | 'verify') => void): Promise<PairResult> {
		if (!this.settings.hostKey) return Promise.reject(new PairError(t('pairConnectFirst')));
		return this.withServer(async (client, e) => {
			const store = await RemoteStore.open(await Sftp.open(client), e.remoteDir, this.deviceId);
			return addPhone({
				client,
				host: e.host,
				port: e.port,
				user: e.username,
				dir: store.root,
				relayUrl: this.settings.relayUrl || this.config.cfg.relayUrl || '',
				hostKey: this.settings.hostKey,
				name,
				openWebSocket: (url) => connectWebSocket(url, 8000),
				installRelay,
				progress,
			});
		});
	}

	listPhones(): Promise<Phone[]> {
		return this.withServer(async (client) => listPhones(await Sftp.open(client)));
	}

	async removePhone(id: string): Promise<void> {
		await this.withServer(async (client) => removePhoneKey(await Sftp.open(client), id));
	}

	/** Takes over the connection settings and the key from a setup link, then connects. */
	async applySetup(data: SetupData): Promise<void> {
		this.disconnect();
		Object.assign(this.settings, {
			host: data.host,
			port: data.port,
			username: data.user,
			remoteDir: data.dir,
			relayUrl: data.relay,
			hostKey: data.hostKey,
			keyDataEnc: this.secrets.seal('keyDataEnc', privateKeyText(fromBase64(data.seed), data.name)),
			keyPassEnc: '',
			passwordEnc: '',
			keyFile: '',
			transport: 'auto',
			autoSync: true,
			deviceName: this.settings.deviceName || data.name,
		});
		await this.saveSettings();
		this.engine?.setDeviceName(this.deviceName());
		await this.reconnect();
	}

	/** Checks everything a sync needs: transport, host key, login, SFTP, remote folder and write access. */
	async testConnection(): Promise<void> {
		let client: SshClient | undefined;
		try {
			const opened = await this.openClient(false);
			client = opened.client;
			const e = opened.e;
			const sftp = await Sftp.open(client);
			const store = await RemoteStore.open(sftp, e.remoteDir, this.deviceId);
			await store.checkWritable();
			const via = this.usesRelay() ? e.relayUrl : `${e.host}:${e.port}`;
			new Notice(t('testOk', { user: e.username, via, dir: store.root, fp: client.hostKey?.fingerprint ?? '?' }), 12000);
		} catch (err) {
			new Notice(err instanceof FatalConnectError ? err.message : t('connectFailed', { msg: (err as Error).message }), 12000);
		} finally {
			client?.close();
		}
	}
}

function confirmModal(app: App, side: 'local' | 'remote', count: number, total: number, signal?: AbortSignal): Promise<boolean> {
	return new Promise((resolve) => {
		const m = new Modal(app);
		let answered = false;
		const done = (v: boolean): void => {
			answered = true;
			resolve(v);
			m.close();
		};
		m.titleEl.setText(t('massDeleteTitle'));
		m.contentEl.createEl('p', {
			text: t('massDeleteBody', { count, total, side: side === 'local' ? t('sideLocal') : t('sideRemote') }),
		});
		new Setting(m.contentEl)
			.addButton((b) => b.setButtonText(t('massDeleteNo')).setCta().onClick(() => done(false)))
			.addButton((b) => {
				b.setButtonText(t('massDeleteYes')).onClick(() => done(true));
				// red destructive style: setDestructive() since 1.13, the same CSS class before
				if (requireApiVersion('1.13.0')) b.setDestructive();
				else b.buttonEl.addClass('mod-warning');
			});
		m.onClose = () => {
			if (!answered) resolve(false);
		};
		// the connection dropped: the question is obsolete
		signal?.addEventListener('abort', () => m.close(), { once: true });
		m.open();
	});
}
