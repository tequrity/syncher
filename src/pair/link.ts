// The setup link a phone receives (as a QR code): connection data and the phone's own key,
// encrypted with a one-time code that is typed on the phone by hand and is not part of the link.

import { gcm } from '@noble/ciphers/aes.js';
import { scrypt } from '@noble/hashes/scrypt.js';
import { concat, fromBase64, fromUtf8, toBase64, utf8 } from '../ssh/buffer';
import { randomBytes } from './keygen';

export const SETUP_ACTION = 'syncher-setup';

export interface SetupData {
	v: 1;
	host: string;
	port: number;
	user: string;
	dir: string;
	relay: string;
	/** pinned server key: "<type> SHA256:<fingerprint>" */
	hostKey: string;
	/** Ed25519 seed of the phone's key, base64 */
	seed: string;
	name: string;
}

export class SetupCodeError extends Error {}

/** No 0/O or 1/I/L confusion when read from one screen and typed on another. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 8;

/** 40 random bits, shown as XXXX-XXXX: too many to guess offline against scrypt. */
export function newCode(): string {
	const c = Array.from(randomBytes(CODE_LENGTH), (b) => ALPHABET[b & 31]).join('');
	return `${c.slice(0, 4)}-${c.slice(4)}`;
}

function normalise(code: string): string {
	return code.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

function keyFor(code: string, salt: Uint8Array): Uint8Array {
	return scrypt(utf8(normalise(code)), salt, { N: 2 ** 15, r: 8, p: 1, dkLen: 32 });
}

const urlSafe = (b: Uint8Array): string => toBase64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function sealSetup(data: SetupData, code: string): string {
	const salt = randomBytes(16);
	const nonce = randomBytes(12);
	const sealed = gcm(keyFor(code, salt), nonce).encrypt(utf8(JSON.stringify(data)));
	return `obsidian://${SETUP_ACTION}?d=${urlSafe(concat(salt, nonce, sealed))}`;
}

/** The encrypted part of a pasted link (or of the value Obsidian hands to the protocol handler). */
export function setupPayload(text: string): string | null {
	const t = text.trim();
	const m = /[?&]d=([A-Za-z0-9_-]+)/.exec(t);
	if (m) return m[1];
	return /^[A-Za-z0-9_-]{60,}$/.test(t) ? t : null;
}

export function openSetup(text: string, code: string): SetupData {
	const payload = setupPayload(text);
	if (!payload) throw new SetupCodeError('this is not a Syncher setup link');
	let data: SetupData;
	try {
		const raw = fromBase64(payload.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (payload.length % 4)) % 4));
		const plain = gcm(keyFor(code, raw.subarray(0, 16)), raw.subarray(16, 28)).decrypt(raw.subarray(28));
		data = JSON.parse(fromUtf8(plain)) as SetupData;
	} catch {
		throw new SetupCodeError('wrong code, or the link is incomplete');
	}
	if (data.v !== 1) throw new SetupCodeError('this link was made by a newer Syncher: update the plugin on this device');
	for (const k of ['host', 'user', 'dir', 'relay', 'hostKey', 'seed'] as const)
		if (typeof data[k] !== 'string' || !data[k]) throw new SetupCodeError('the setup link is incomplete');
	return data;
}
