import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FileAdapter, JsonFiles } from '../src/sync/jsonfile';

/** In-memory adapter with the strictness of the real one: no rename of a missing file or onto an existing one. */
class Mem implements FileAdapter {
	files = new Map<string, string>();
	private later = () => new Promise<void>((r) => setImmediate(r));
	async exists(p: string) {
		await this.later();
		return this.files.has(p);
	}
	async read(p: string) {
		const v = this.files.get(p);
		if (v === undefined) throw new Error(`ENOENT ${p}`);
		return v;
	}
	async write(p: string, data: string) {
		await this.later();
		this.files.set(p, data);
	}
	async remove(p: string) {
		await this.later();
		if (!this.files.delete(p)) throw new Error(`ENOENT ${p}`);
	}
	async rename(from: string, to: string) {
		await this.later();
		const v = this.files.get(from);
		if (v === undefined) throw new Error(`ENOENT ${from}`);
		if (this.files.has(to)) throw new Error(`EEXIST ${to}`);
		this.files.delete(from);
		this.files.set(to, v);
	}
}

test('overlapping saves of one file all succeed and the last one wins', async () => {
	const a = new Mem();
	const j = new JsonFiles(a);
	await Promise.all(Array.from({ length: 8 }, (_, i) => j.write('x.json', [i])));
	assert.deepEqual(await j.read('x.json'), [7]);
});

test('an interrupted save is recovered from the temporary file', async () => {
	const a = new Mem();
	a.files.set('x.json.tmp', '[1]');
	assert.deepEqual(await new JsonFiles(a).read('x.json'), [1]);
});

test('a missing file reads as null', async () => {
	assert.equal(await new JsonFiles(new Mem()).read('x.json'), null);
});
