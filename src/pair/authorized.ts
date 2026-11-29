// The phones' keys in the server's ~/.ssh/authorized_keys. Every line Syncher adds is marked and
// limited to SFTP, so it can be listed and removed; all other lines are left exactly as they are.

import { fromUtf8, utf8 } from '../ssh/buffer';
import { Sftp, isNoSuchFile } from '../ssh/sftp';

const OPTIONS = 'restrict,command="internal-sftp"';
const MARK = /\ssyncher-phone:([0-9a-f]+):(\S*)\s*$/;

export interface Phone {
	id: string;
	name: string;
}

export function phoneLine(publicLine: string, phone: Phone): string {
	return `${OPTIONS} ${publicLine} syncher-phone:${phone.id}:${encodeURIComponent(phone.name)}`;
}

async function keysFile(sftp: Sftp): Promise<{ path: string; text: string }> {
	const dir = `${await sftp.realpath('.')}/.ssh`;
	await sftp.mkdirp(dir);
	let path = `${dir}/authorized_keys`;
	try {
		path = await sftp.realpath(path); // keep a symlinked file a symlink
		return { path, text: fromUtf8((await sftp.readFile(path)).data) };
	} catch (e) {
		// only a missing file may be treated as empty: anything else must not lead to overwriting it
		if (!isNoSuchFile(e)) throw e;
		return { path, text: '' };
	}
}

async function save(sftp: Sftp, path: string, text: string): Promise<void> {
	const tmp = `${path}.syncher-tmp`;
	await sftp.writeFile(tmp, utf8(text), { permissions: 0o600 });
	await sftp.setstat(tmp, { permissions: 0o600 });
	await sftp.rename(tmp, path, true);
}

export async function addPhoneKey(sftp: Sftp, publicLine: string, phone: Phone): Promise<void> {
	const { path, text } = await keysFile(sftp);
	const head = text && !text.endsWith('\n') ? `${text}\n` : text;
	await save(sftp, path, `${head}${phoneLine(publicLine, phone)}\n`);
}

export async function listPhones(sftp: Sftp): Promise<Phone[]> {
	const { text } = await keysFile(sftp);
	return text.split('\n').flatMap((line) => {
		const m = MARK.exec(line);
		if (!m) return [];
		let name = m[2];
		try {
			name = decodeURIComponent(name);
		} catch {
			/* edited by hand */
		}
		return [{ id: m[1], name }];
	});
}

export async function removePhoneKey(sftp: Sftp, id: string): Promise<boolean> {
	const { path, text } = await keysFile(sftp);
	const lines = text.split('\n');
	const left = lines.filter((line) => MARK.exec(line)?.[1] !== id);
	if (left.length === lines.length) return false;
	await save(sftp, path, left.join('\n'));
	return true;
}
