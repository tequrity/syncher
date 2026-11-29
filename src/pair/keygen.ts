// A fresh Ed25519 key for one phone, in the formats OpenSSH understands.

import { ed25519 } from '@noble/curves/ed25519.js';
import { Writer, concat, toBase64, utf8 } from '../ssh/buffer';

export function randomBytes(n: number): Uint8Array {
	return crypto.getRandomValues(new Uint8Array(n));
}

function publicBlob(seed: Uint8Array): Uint8Array {
	return new Writer().string('ssh-ed25519').string(ed25519.getPublicKey(seed)).bytes();
}

/** The `ssh-ed25519 AAAA…` part of an authorized_keys line. */
export function publicLine(seed: Uint8Array): string {
	return `ssh-ed25519 ${toBase64(publicBlob(seed))}`;
}

/** Unencrypted OpenSSH private key (on the phone it is stored sealed with SecretBox). */
export function privateKeyText(seed: Uint8Array, comment: string): string {
	const pub = ed25519.getPublicKey(seed);
	const check = randomBytes(4);
	let priv = new Writer().raw(check).raw(check).string('ssh-ed25519').string(pub).string(concat(seed, pub)).string(comment).bytes();
	const pad = (8 - (priv.length % 8)) % 8;
	priv = concat(priv, Uint8Array.from({ length: pad }, (_, i) => i + 1));
	const body = concat(
		utf8('openssh-key-v1\0'),
		new Writer().string('none').string('none').string('').u32(1).string(publicBlob(seed)).string(priv).bytes(),
	);
	const lines = toBase64(body).match(/.{1,70}/g) ?? [];
	return `-----BEGIN OPENSSH PRIVATE KEY-----\n${lines.join('\n')}\n-----END OPENSSH PRIVATE KEY-----\n`;
}
