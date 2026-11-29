# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

The plugin has exactly one version, kept identical in `manifest.json`, `package.json`, `versions.json`
and a section of this file; `npm run release` refuses to build when they disagree. The installed version is
shown in the plugin settings header ("Syncher vX.Y.Z") and in the status bar tooltip, and every device
publishes its version so the others can see it under "Devices seen on the server".

## [0.4.1] — 2026-11-29

### Fixed
- A note deleted on another device stayed on a computer without a system trash (some Linux desktops), and the next
  full sync uploaded it again — so it came back everywhere. Such deletions now go to the vault's `.trash` folder.

### Changed
- Development and release process (no change for users): every test now runs in the same throw-away container on
  CI and on developer machines (`npm run ci`); releases also run the end-to-end tests in a real Obsidian; git hooks
  and CI refuse secrets and private details; screenshots are made by a test.
- README screenshots renewed for 0.4.1 (desktop settings, devices and a deletion pop-up, adding a phone, the
  phone settings).

## [0.4.0] — 2026-11-29

### Added
- **Add a phone** (Settings → Syncher, or the command of the same name): a QR code and a one-time code set up a phone —
  no key files to copy, no addresses to type. Each phone gets its own key, limited to file transfer (SFTP), and can be
  removed again from the same window.
- If the server has no relay yet, the computer installs it for your server user as a systemd user service — **no
  `sudo`**. An existing relay is reused; a busy port is skipped. The phone's way in is tested before the code is shown.
- **Set up from a link** on the new device, for cameras that cannot open `obsidian://` links.

### Changed
- Every push and pull request on GitHub is now checked: build, the committed `dist/`, known vulnerabilities, secrets
  and private details, the version (a changed plugin needs a new one), the Obsidian directory lint rules and all tests
  against a real SSH server in a throw-away container — the same one `npm run ci` starts on your machine. A release is
  published only when all of it and the end-to-end tests in a real Obsidian pass (desktop, phone mode, upgrade from
  the previous release); a skipped test counts as a failure, and the release files must equal `dist/syncher`.
- README: phone setup rewritten around "Add a phone"; Disclosures explain what is written on the server and why the
  plugin lists the vault's files. The manual relay setup still works. Screenshots renewed for this version.
- Development: `npm install` now enables git hooks that refuse secrets, private addresses and other private details,
  and a change to the plugin without a CHANGELOG entry; `npm run check` runs the same scan over the whole tree.

## [0.3.1] — 2026-11-29

### Fixed
- A note edited or created while a sync was running could be overwritten by the older state seen at its start.
- **Permanent save:** a recreated note in a kept folder could be moved to `.old` and then deleted on the server;
  several new files under one kept folder could fail to arrive; renaming a folder brought kept (deleted) files back
  on every device; parallel saves could lose the list of kept files.
- Deleting a folder removed server files that this device only excluded from sync. They are now left alone.
- A change could stay unseen by other devices when the sender reconnected before they read it.
- A lost connection while the mass-deletion question was open could stop automatic reconnection, and a late answer
  could apply an outdated list of deletions.
- Sync stopped silently when only the SFTP channel closed.
- Exclude patterns with `**/` now also match at zero folder depth (`**/*.tmp` excludes `a.tmp`).

### Changed
- Build: the `builtin-modules` package (flagged by the directory review) replaced with Node's own module list;
  development dependencies updated.

## [0.3.0] — 2026-09-29

**Renamed from Obsyncher to Syncher** (plugin id `syncher`): the Obsidian directory rejects plugin names that contain
parts of "Obsidian". The repository moved to `github.com/tequrity/syncher`.

### Changed
- New name everywhere: plugin id and name, UI texts, the server metadata folder (`.syncher`), the relay
  (`server/syncher-relay.py`, service `syncher-relay`), the config file (`syncher.config.json`), `dist/syncher`.
- **SSH keys are no longer read from files on disk.** The key is imported once in the settings
  (**Import key…** — file picker or pasted text) and stored encrypted. The "Key file" setting and the `keysDir`/`keyFile`
  config entries are gone, so the plugin never reads files outside the vault.
- The default device name no longer uses the computer's name (`Desktop-xxxx` / `Android-xxxx` instead); the plugin
  reads no system identity information.

### Added
- **Automatic migration from Obsyncher:** on its first start Syncher takes over the old plugin's settings, sync base,
  `sync_ignore` and config, keeps the device identity and the encrypted secrets (old master key id and HKDF label are
  still accepted), disables the old plugin, and renames the server's `.obsyncher` folder to `.syncher`.
  `install-relay.sh` removes a relay installed under the old name.
- Signed build provenance (GitHub artifact attestations) for the release assets.

## [0.2.1] — 2026-09-29

Prepared for the Obsidian community plugin directory: the code now passes the official
`eslint-plugin-obsidianmd` rule set (the one the directory's automated review is based on) with no errors or warnings.

### Changed
- **Requires Obsidian 1.8.7 or newer** (`minAppVersion`), because the plugin uses APIs introduced in 1.6.6 and 1.8.7.
- The settings tab is described with Obsidian's declarative settings API: on Obsidian 1.13+ all Obsyncher
  settings show up in the settings search; older versions draw the same rows the classic way. Looks and works as before.
- Node.js APIs are loaded only in the desktop app, from one guarded place; nothing Node-specific runs on phones.
- Manifest description no longer contains characters the directory does not allow.
- README: new **Disclosures** section (network use, files outside the vault, no telemetry).

### Fixed
- Timers use `window` timers (work correctly in Obsidian pop-out windows).
- Stricter typing of everything read from JSON (config file, server metadata, journal).
- Plugin unloading no longer returns a promise Obsidian does not wait for.

## [0.2.0] — 2026-09-29

First public release.

### Changed
- The user interface is English only (the Ukrainian translation was removed).
- All documentation rewritten in English; the README is now a step-by-step guide for every platform.
- `manifest.json`: author **Mr.Racoon**, `authorUrl` added. `package.json`: author, repository and keywords.

### Added
- GitHub Actions workflow that builds the plugin and attaches `main.js`, `manifest.json` and `styles.css`
  to a GitHub release when a version tag is pushed.

## [0.1.4] — 2026-09-29

### Changed
- `manifest.json` author set to **Mr.Racoon**.

## [0.1.3] — 2026-09-29

### Fixed
- A full scan listed the server folders one by one. Over the phone relay every folder listing is a slow
  round trip, so even a repeated scan took about a minute. Folders are now listed in parallel (up to 8):
  1430 entries over a real relay went from 49 s to 8 s, a full sync on the phone from 65 s to 20 s.

## [0.1.2] — 2026-09-29

### Fixed
- The first sync of a phone (~1300 notes) took more than 25 minutes because files were compared one at a time,
  each costing several round trips through the relay. A full scan now reconciles up to 8 files in parallel.
- During a long sync the device stopped sending its heartbeat and looked offline to the others, so
  "Device … deleted file …" pop-ups did not appear. The heartbeat now runs outside the task queue.
- A file another device had just deleted could come back. This happened when this device had no sync base for
  it yet (first sync, or a copy put there by another tool): the copy looked new and was uploaded again. Now a
  local copy that is not newer than the deletion is removed; a newer local edit still wins over the deletion.
- Saving the key import dialog with an empty field showed a confusing "Not a PEM/OpenSSH private key".

### Added
- The plugin version is shown in the settings header, the status bar tooltip and the console on load.
- Every device publishes its version; "Devices seen on the server" shows each one and marks a device ⚠
  when it runs a different version than this one.
- `CHANGELOG.md` and a version consistency check in `npm run release`.

## [0.1.1] — 2026-09-29

### Fixed
- Desktop: "Test connection" said OK, but "Sync" failed with an SFTP channel error and kept reconnecting forever.
  One file that could not be synced (for example `bad:name.md`, a name Windows does not allow) dropped the whole
  connection. Such items are now skipped and listed under "Not synced"; everything else is synced.
- Files whose names differ only by letter case (`Note.md` / `note.md`) no longer overwrite each other.
- A server folder that cannot be read is no longer treated as "deleted" (which would have deleted local copies).
- Races between "Sync", "Reconnect" and closing the settings window.
- "SFTP channel closed" now includes the real reason the connection dropped.
- Phone: a key given by an explicit path was never found, because plugins on Android cannot read files outside
  the vault.

### Added
- "Import key…": the private key is stored encrypted on the device (AES-256-GCM, device-bound).
- The relay address defaults to `ws://<server address>:8022`; phones no longer show a transport choice.
- `server/install-relay.sh`: installs, reinstalls (run it again) and removes (`--uninstall`) the relay.
- "Test connection" also checks that the remote folder is writable.

## [0.1.0] — 2026-09-29

First working version: an SSH/SFTP client in pure TypeScript (Windows, Linux, and Android through a WebSocket
relay), three-way sync with a local hash base, a live journal between devices, deletion pop-ups, last writer wins,
Permanent save with `sync_ignore` and `*.old` files, a mass-deletion guard and encrypted passwords.
