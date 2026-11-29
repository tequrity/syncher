// Runs one command on the server (used only to set up the phone relay).

import { Writer, concat, fromUtf8 } from './buffer';
import { SshClient } from './client';

export interface ExecResult {
	code: number;
	stdout: string;
	stderr: string;
}

export async function exec(client: SshClient, command: string, timeoutMs = 30000): Promise<ExecResult> {
	const ch = await client.openSession();
	const out: Uint8Array[] = [];
	const err: Uint8Array[] = [];
	ch.onData = (d) => out.push(d.slice());
	ch.onStderr = (d) => err.push(d.slice());
	let timer: number | undefined;
	const done = new Promise<void>((resolve, reject) => {
		ch.onClose = (e) => (e ? reject(e) : resolve());
		timer = window.setTimeout(() => reject(new Error('the command on the server did not finish in time')), timeoutMs);
	});
	done.catch(() => undefined);
	try {
		if (!(await ch.request('exec', true, new Writer().string(command).bytes()))) throw new Error('the server refused to run commands');
		await done;
	} finally {
		window.clearTimeout(timer);
		ch.close();
	}
	return { code: ch.exitStatus ?? -1, stdout: fromUtf8(concat(...out)), stderr: fromUtf8(concat(...err)) };
}
