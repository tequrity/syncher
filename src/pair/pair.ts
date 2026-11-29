// "Add a phone": gives the phone its own key, makes sure a relay serves this server, proves that
// the phone's way in really works, and only then produces the setup link.

import { toBase64, toHex } from '../ssh/buffer';
import { SshClient } from '../ssh/client';
import { parsePrivateKey } from '../ssh/keys';
import { Sftp } from '../ssh/sftp';
import { Duplex } from '../ssh/socket';
import { defaultRelayUrl } from '../relay-url';
import { Phone, addPhoneKey, removePhoneKey } from './authorized';
import { privateKeyText, publicLine, randomBytes } from './keygen';
import { newCode, sealSetup } from './link';
import { RELAY_PORTS, RelayInstall } from './relay';

export interface PairRequest {
	/** an open, verified connection to the server */
	client: SshClient;
	/** how the phone will reach the server */
	host: string;
	port: number;
	user: string;
	/** absolute remote folder */
	dir: string;
	/** relay address from the settings, empty to find or install one */
	relayUrl: string;
	/** pinned server key */
	hostKey: string;
	name: string;
	openWebSocket(url: string): Promise<Duplex>;
	installRelay(client: SshClient, sftp: Sftp): Promise<RelayInstall>;
	progress?(step: 'key' | 'relay' | 'install' | 'verify'): void;
}

export interface PairResult {
	link: string;
	code: string;
	phone: Phone;
	relayUrl: string;
	lingerCommand?: string;
}

export class PairError extends Error {}

export async function addPhone(req: PairRequest): Promise<PairResult> {
	if (/^(localhost|127\.|::1$|\[::1\]$)/i.test(req.host.trim()))
		throw new PairError('the server address points at this computer only; enter an address the phone can reach too');
	if (!req.hostKey) throw new PairError('connect to the server once first, so that its key is trusted');
	const sftp = await Sftp.open(req.client);
	const seed = randomBytes(32);
	const phone: Phone = { id: toHex(randomBytes(6)), name: req.name.trim() || 'Phone' };
	const key = parsePrivateKey(privateKeyText(seed, phone.name));

	/** Logs in exactly as the phone will; returns why it failed. */
	const tryRelay = async (url: string): Promise<string | null> => {
		let client: SshClient | undefined;
		try {
			const sock = await req.openWebSocket(url);
			client = await SshClient.connect(sock, {
				username: req.user,
				privateKey: key,
				verifyHostKey: (info) => req.hostKey.split(' ').pop() === info.fingerprint,
				keepaliveMs: 0,
				timeoutMs: 10000,
			});
			const phoneSftp = await Sftp.open(client);
			await phoneSftp.stat(req.dir);
			return null;
		} catch (e) {
			return (e as Error).message;
		} finally {
			client?.close();
		}
	};

	req.progress?.('key');
	await addPhoneKey(sftp, publicLine(seed), phone);
	try {
		req.progress?.('relay');
		const candidates = req.relayUrl ? [req.relayUrl] : [defaultRelayUrl(req.host)];
		let relayUrl = '';
		let why = '';
		for (const url of candidates) {
			const problem = await tryRelay(url);
			if (problem === null) relayUrl = url;
			else why = problem;
		}
		let lingerCommand: string | undefined;
		if (!relayUrl) {
			if (req.relayUrl) throw new PairError(`the relay ${req.relayUrl} from the settings does not work: ${why}`);
			req.progress?.('install');
			const installed = await req.installRelay(req.client, sftp);
			lingerCommand = installed.lingerCommand;
			relayUrl = defaultRelayUrl(req.host).replace(new RegExp(`:${RELAY_PORTS[0]}$`), `:${installed.port}`);
			req.progress?.('verify');
			const problem = await tryRelay(relayUrl);
			if (problem !== null)
				throw new PairError(
					`the relay runs on the server but ${relayUrl} cannot be used (${problem}). If the server has a firewall, ` +
						`allow TCP port ${installed.port}, then try again.`,
				);
		}
		const code = newCode();
		const link = sealSetup(
			{ v: 1, host: req.host, port: req.port, user: req.user, dir: req.dir, relay: relayUrl, hostKey: req.hostKey, seed: toBase64(seed), name: phone.name },
			code,
		);
		return { link, code, phone, relayUrl, lingerCommand };
	} catch (e) {
		await removePhoneKey(sftp, phone.id).catch(() => undefined); // leave no unused key behind
		throw e;
	}
}
