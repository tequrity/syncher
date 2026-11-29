// The two windows of "Add a phone": on the computer (QR code + code, list of phones) and on the
// device being set up (link + code).

import { App, Modal, Notice, Setting } from 'obsidian';
import { encode } from 'uqr';
import { t } from '../i18n';
import type SyncherPlugin from '../main';
import { Phone } from './authorized';
import { SetupData, openSetup } from './link';
import { PairResult } from './pair';

/** Dark modules on white with a quiet zone, whatever the theme: cameras need the contrast. */
function drawQr(parent: HTMLElement, text: string): void {
	const { data, size } = encode(text, { ecc: 'L', border: 3 });
	const scale = Math.max(3, Math.floor(480 / size));
	const canvas = parent.createEl('canvas', { cls: 'syncher-qr' });
	canvas.width = canvas.height = size * scale;
	const g = canvas.getContext('2d');
	if (!g) return;
	g.fillStyle = '#ffffff';
	g.fillRect(0, 0, canvas.width, canvas.height);
	g.fillStyle = '#000000';
	for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (data[y][x]) g.fillRect(x * scale, y * scale, scale, scale);
}

export class PhonesModal extends Modal {
	constructor(
		app: App,
		private plugin: SyncherPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(t('phonesTitle'));
		this.showStart();
	}

	onClose(): void {
		this.contentEl.empty(); // the code and the link do not outlive the window
	}

	private showStart(): void {
		const el = this.contentEl;
		el.empty();
		el.createEl('p', { text: t('phonesIntro') });
		let name = 'Phone';
		let busy = false;
		new Setting(el)
			.setName(t('phoneName'))
			.addText((c) => c.setValue(name).onChange((v) => (name = v)))
			.addButton((b) =>
				b
					.setButtonText(t('bCreateCode'))
					.setCta()
					.onClick(async () => {
						if (busy) return;
						busy = true;
						b.setDisabled(true);
						try {
							const result = await this.plugin.addPhone(name, (step) => status.setText(t(`step_${step}`)));
							this.showResult(result);
						} catch (e) {
							status.setText(t('phoneFailed', { msg: (e as Error).message }));
							busy = false;
							b.setDisabled(false);
						}
					}),
			);
		const status = el.createEl('p', { cls: 'syncher-pair-status' });
		const list = el.createDiv();
		void this.showPhones(list);
	}

	private async showPhones(list: HTMLElement): Promise<void> {
		list.empty();
		let phones: Phone[];
		try {
			phones = await this.plugin.listPhones();
		} catch (e) {
			list.createEl('p', { text: t('connectFailed', { msg: (e as Error).message }) });
			return;
		}
		if (!phones.length) return;
		new Setting(list).setName(t('phonesAdded')).setHeading();
		for (const phone of phones) {
			let sure = false;
			new Setting(list).setName(phone.name).addButton((b) =>
				b.setButtonText(t('bRemove')).onClick(async () => {
					if (!sure) {
						sure = true;
						b.setButtonText(t('bRemoveSure'));
						return;
					}
					b.setDisabled(true);
					try {
						await this.plugin.removePhone(phone.id);
						new Notice(t('phoneRemoved', { name: phone.name }), 8000);
					} catch (e) {
						new Notice(t('connectFailed', { msg: (e as Error).message }), 8000);
					}
					await this.showPhones(list);
				}),
			);
		}
	}

	private showResult(r: PairResult): void {
		const el = this.contentEl;
		el.empty();
		el.createEl('p', { text: t('pairScan') });
		drawQr(el, r.link);
		el.createEl('p', { text: t('pairCode') });
		el.createDiv({ cls: 'syncher-code', text: r.code });
		if (r.lingerCommand) el.createEl('p', { text: t('pairLinger', { cmd: r.lingerCommand }), cls: 'syncher-selectable' });
		new Setting(el)
			.addButton((b) =>
				b.setButtonText(t('bCopyLink')).onClick(async () => {
					await navigator.clipboard.writeText(r.link);
					new Notice(t('linkCopied'));
				}),
			)
			.addButton((b) =>
				b
					.setButtonText(t('bDone'))
					.setCta()
					.onClick(() => this.close()),
			);
	}
}

export class SetupModal extends Modal {
	constructor(
		app: App,
		private plugin: SyncherPlugin,
		private link = '',
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(t('setupTitle'));
		const el = this.contentEl;
		el.createEl('p', { text: t('setupBody') });
		let code = '';
		if (!this.link) {
			const area = el.createEl('textarea', { cls: 'syncher-key-input' });
			area.rows = 4;
			area.placeholder = t('setupPaste');
			area.spellcheck = false;
			area.addEventListener('input', () => (this.link = area.value));
		}
		new Setting(el).setName(t('setupCode')).addText((c) => {
			c.inputEl.autocomplete = 'off';
			c.inputEl.autocapitalize = 'characters';
			c.setPlaceholder('XXXX-XXXX').onChange((v) => (code = v));
		});
		new Setting(el).addButton((b) =>
			b
				.setButtonText(t('bContinue'))
				.setCta()
				.onClick(() => {
					b.setDisabled(true);
					// let the button repaint before the (deliberately slow) key derivation
					window.setTimeout(() => {
						try {
							this.confirm(openSetup(this.link, code));
						} catch (e) {
							new Notice(t('phoneFailed', { msg: (e as Error).message }), 8000);
							b.setDisabled(false);
						}
					}, 50);
				}),
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}

	/** A link can come from anywhere: say where the vault will be sent before using it. */
	private confirm(data: SetupData): void {
		const el = this.contentEl;
		el.empty();
		el.createEl('p', { text: t('setupConfirm', { user: data.user, host: data.host, dir: data.dir, vault: this.app.vault.getName() }) });
		if (this.plugin.settings.host || this.plugin.settings.keyDataEnc) el.createEl('p', { text: t('setupReplaces') });
		new Setting(el)
			.addButton((b) => b.setButtonText(t('bCancel')).onClick(() => this.close()))
			.addButton((b) =>
				b
					.setButtonText(t('bConnect'))
					.setCta()
					.onClick(async () => {
						b.setDisabled(true);
						this.close();
						await this.plugin.applySetup(data);
					}),
			);
	}
}
