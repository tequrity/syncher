// Small JSON files written atomically enough for the Obsidian adapter (no overwriting rename).

export interface FileAdapter {
	exists(path: string): Promise<boolean>;
	read(path: string): Promise<string>;
	write(path: string, data: string): Promise<void>;
	remove(path: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
}

export class JsonFiles {
	/** last queued write per file: parallel saves must not share the temporary file */
	private chains = new Map<string, Promise<unknown>>();

	constructor(private a: FileAdapter) {}

	async read<T>(path: string): Promise<T | null> {
		await this.chains.get(path);
		// the temporary file is all that is left when a save stopped between remove and rename
		for (const p of [path, `${path}.tmp`]) if (await this.a.exists(p)) return JSON.parse(await this.a.read(p)) as T;
		return null;
	}

	write(path: string, v: unknown): Promise<void> {
		const data = JSON.stringify(v);
		const run = (this.chains.get(path) ?? Promise.resolve()).then(async () => {
			const tmp = `${path}.tmp`;
			await this.a.write(tmp, data);
			if (await this.a.exists(path)) await this.a.remove(path);
			await this.a.rename(tmp, path);
		});
		this.chains.set(path, run.catch(() => undefined));
		return run;
	}
}
