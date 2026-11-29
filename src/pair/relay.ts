// Installs the WebSocket relay for the SSH user alone (a systemd user service): no sudo, nothing
// outside the user's home. A relay that already serves this server is reused instead.

import relaySource from '../../server/syncher-relay.py';
import { utf8 } from '../ssh/buffer';
import { SshClient } from '../ssh/client';
import { exec } from '../ssh/exec';
import { Sftp } from '../ssh/sftp';

export const RELAY_PORTS = Array.from({ length: 10 }, (_, i) => 8022 + i);

export class RelayInstallError extends Error {}

export interface RelayInstall {
	port: number;
	/** set when the service stops at logout until an administrator runs this command */
	lingerCommand?: string;
}

const USER_SYSTEMD = 'export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; ';

function unit(script: string, port: number, sshPort: number): string {
	return `# Added by the Syncher plugin ("Add a phone"). Remove with:
#   systemctl --user disable --now syncher-relay
[Unit]
Description=Syncher WebSocket to SSH relay

[Service]
ExecStart=/usr/bin/env python3 "${script}" --listen 0.0.0.0:${port} --target 127.0.0.1:${sshPort}
Restart=always
RestartSec=3
NoNewPrivileges=yes

[Install]
WantedBy=default.target
`;
}

export async function installRelay(client: SshClient, sftp: Sftp): Promise<RelayInstall> {
	const run = (cmd: string) => exec(client, cmd);
	const probe = await run(
		'command -v python3 >/dev/null || echo NO_PYTHON; ' +
			USER_SYSTEMD +
			'systemctl --user show-environment >/dev/null 2>&1 || echo NO_SYSTEMD; echo "USER=$(id -un)"; echo "SSH=$SSH_CONNECTION"',
	);
	if (probe.stdout.includes('NO_PYTHON')) throw new RelayInstallError('python3 is not installed on the server');
	if (probe.stdout.includes('NO_SYSTEMD'))
		throw new RelayInstallError('this server has no systemd user services; install the relay by hand: sudo sh server/install-relay.sh');
	const user = /^USER=(.+)$/m.exec(probe.stdout)?.[1] ?? '';
	const sshPort = Number(/^SSH=\S+ \S+ \S+ (\d+)/m.exec(probe.stdout)?.[1] ?? 22);

	const home = await sftp.realpath('.');
	const script = `${home}/.local/share/syncher/syncher-relay.py`;
	await sftp.mkdirp(`${home}/.local/share/syncher`);
	await sftp.mkdirp(`${home}/.config/systemd/user`);
	await sftp.writeFile(script, utf8(relaySource), { permissions: 0o644 });

	// our own service must not count as "port busy"
	await run(`${USER_SYSTEMD}systemctl --user stop syncher-relay 2>/dev/null; true`);
	const free = await run(
		`python3 -c 'import socket\nfor p in (${RELAY_PORTS.join(',')}):\n  s=socket.socket()\n  s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)\n  try:\n    s.bind(("0.0.0.0",p))\n  except OSError:\n    continue\n  print(p); break'`.replace(
			/\\n/g,
			'\n',
		),
	);
	const port = Number(free.stdout.trim());
	if (!port) throw new RelayInstallError(`ports ${RELAY_PORTS[0]}-${RELAY_PORTS[RELAY_PORTS.length - 1]} are all busy on the server`);
	await sftp.writeFile(`${home}/.config/systemd/user/syncher-relay.service`, utf8(unit(script, port, sshPort)), { permissions: 0o644 });

	const start = await run(
		`${USER_SYSTEMD}systemctl --user daemon-reload && systemctl --user enable syncher-relay 2>&1 && ` +
			'systemctl --user restart syncher-relay && sleep 1 && systemctl --user is-active syncher-relay',
	);
	if (start.code !== 0) throw new RelayInstallError(`the relay did not start: ${(start.stderr || start.stdout).trim().slice(-300)}`);
	// "linger" keeps user services running after logout and starts them at boot
	const linger = await run('loginctl --no-ask-password enable-linger 2>/dev/null; loginctl show-user "$(id -un)" -p Linger 2>/dev/null');
	return { port, lingerCommand: linger.stdout.includes('Linger=yes') ? undefined : `sudo loginctl enable-linger ${user}` };
}
